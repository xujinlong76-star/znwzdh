'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import type { WidgetInstance, ModularPageLayout } from '@/types/modular'
import { WIDGET_REGISTRY, PRESET_TEMPLATES, createWidgetInstance, isKnownWidgetType } from './registry'
import { sanitizeWidgetInstances } from './sanitize'
import { backupCorruptPayload } from './workspace-storage'
import { STORAGE_KEY } from './layout-storage'
import { registerCanvasUndoHandler } from './canvas-undo-registry'
import type { Board, LayoutImportReport, PresetInstallInput } from './layout-import-plan'
import { planLayoutImport, planPresetInstall } from './layout-import-plan'
import {
  browserWorkspaceSnapshotStorage,
  saveInstallAutoBackup,
  type WorkspaceSnapshot,
} from './workspace-snapshots'
import { decideSnapshotBeforeWrite } from './snapshot-before-write'
import { getBrowserStorage, onStorageChange, readRaw, writeRaw, writeRawOrThrow } from '@/lib/browser-storage'


export type { Board } from './layout-import-plan'

export { STORAGE_KEY }
const LEGACY_STORAGE_KEY = 'navhub_modular_layout_v1'
/** 撤销栈深度上限：一次拖拽/缩放只算一步，25 步足够回退整段编辑 */
const HISTORY_LIMIT = 25

export interface StoredWorkspaceState {
  version: number
  activeBoardId: string
  boards: Board[]
}

/**
 * 落盘形工作台状态的公开名：与 `StoredWorkspaceState` 同一类型，
 * 绝不另定义第四份。注意 `packages/core/src/modular.ts:510` 的
 * `ModularWorkspaceState` 是另一类型（`ModularBoardData[]`），前端不得
 * import 它；`install-preset-direct.ts` 里的内联 `StoredWorkspace`
 * 是旧的第三份，新增代码一律用本别名，不再复制。
 */
export type WorkspaceState = StoredWorkspaceState

/**
 * 多看板布局 Hook：维护看板列表、当前看板、编辑态与撤销/重做栈，自动从存储加载并跨标签同步。
 * @returns 看板、当前看板 id、编辑态、初始化完成标志与看板操作方法
 */
export function useModularLayout() {
  const [boards, setBoards] = useState<Board[]>([])
  const [activeBoardId, setActiveBoardId] = useState<string>('default')
  const [isEditing, setIsEditing] = useState(false)
  const [initialized, setInitialized] = useState(false)
  const [history, setHistory] = useState<Board[][]>([])
  const [future, setFuture] = useState<Board[][]>([])
  /**
   * B 线：写前快照通道。`preWriteSnapshot` 是最近一次写前刚抓的
   * install-auto 快照 + 动作名，画布凭它展示 10 秒撤销条；
   * `snapshotWarning` 是快照写盘失败时的如实提示（写入本身不阻断，
   * 但这次没有写前备份可恢复），画布以 warn 浮层展示。
   */
  const [preWriteSnapshot, setPreWriteSnapshot] = useState<{
    snapshot: WorkspaceSnapshot
    label: string
  } | null>(null)
  const [snapshotWarning, setSnapshotWarning] = useState<string | null>(null)

  /**
   * boards / history / future 的 ref 镜像。
   *
   * 为什么需要：撤销、重做、删除看板、连续拖拽缩放都要求"一次事件里原子地
   * 读最新值 → 计算 → 一次性写回多个 state"。若沿用 setState updater 里
   * 嵌套调用其它 setState 的写法（本 hook 此前的实现），React 18 StrictMode
   * 下 updater 会被双跑，future / history 被重复入栈——表现为"每改一次，
   * 撤销要按两次""重做栈里出现重复快照"。ref 镜像让这些流程保持纯一次写入。
   * 渲染提交后由 effect 同步，事件处理器读到的永远是最新已提交值。
   */
  const boardsRef = useRef(boards)
  const historyRef = useRef(history)
  const futureRef = useRef(future)
  // B 线：activeBoardId 的 ref 镜像——写前快照要在事件处理器里读最新激活看板，
  // 与 boardsRef 同理，避免 useCallback 闭包里拿到旧值。
  const activeBoardIdRef = useRef(activeBoardId)
  /**
   * 加载阶段发现存储损坏时置位：抑制紧随其后的「默认模板回写」。
   * 该副作用本来会把默认布局写回同一个 key，把损坏但仍有救的原始数据彻底覆盖。
   */
  const skipNextPersistRef = useRef(false)
  useEffect(() => {
    boardsRef.current = boards
  }, [boards])
  useEffect(() => {
    activeBoardIdRef.current = activeBoardId
  }, [activeBoardId])
  useEffect(() => {
    historyRef.current = history
  }, [history])
  useEffect(() => {
    futureRef.current = future
  }, [future])

  /**
   * B 线 Snapshot-Before-Write：状态变更前抓当前 state 深拷贝、写一份
   * install-auto 快照。必须在 setBoards 之前调（自动持久化 effect 会在
   * boards 变化后立即落盘，写盘后补抓就来不及了）。
   * 快照写失败返回 null 并记一条 warning：写入本身不阻断，但这次没有
   * 写前备份可恢复，调用方（画布浮层）须如实提示，不静默丢数据。
   */
  const takePreWriteSnapshot = useCallback(
    (label: string, pluginSlug?: string): WorkspaceSnapshot | null => {
      const storage = browserWorkspaceSnapshotStorage()
      if (!storage) {
        setSnapshotWarning('浏览器存储不可用，本次写入前没能自动备份工作台布局')
        return null
      }
      const current: StoredWorkspaceState = {
        version: 2,
        activeBoardId: activeBoardIdRef.current,
        boards: JSON.parse(JSON.stringify(boardsRef.current)) as Board[],
      }
      const snapshot = saveInstallAutoBackup(storage, current, pluginSlug)
      if (!snapshot) {
        setSnapshotWarning('本次写入前自动备份失败：浏览器存储写不进去，仍可继续，但这次没有安装前备份可恢复')
        return null
      }
      setPreWriteSnapshot({ snapshot, label })
      return snapshot
    },
    [],
  )

  /** B 线：读当前工作台 state 深拷贝（时光机恢复的 IO 用）。 */
  const getCurrentWorkspaceState = useCallback((): StoredWorkspaceState => {
    return {
      version: 2,
      activeBoardId: activeBoardIdRef.current,
      boards: JSON.parse(JSON.stringify(boardsRef.current)) as Board[],
    }
  }, [])

  /**
   * B 线：把一份完整工作台 state 提交为当前状态（时光机恢复的提交路径）。
   * 照 `importLayoutJson` 的 replace 分支：压一份变更前历史，恢复后
   * Ctrl+Z 能撤回；不要用 browserWorkspaceWorkbenchIO 的直接写路径，
   * 那条只保证画布刷新、不进撤销栈（见 workspace-snapshots.ts 文件头）。
   */
  const replaceWorkspaceState = useCallback((state: StoredWorkspaceState): boolean => {
    const prevBoards = boardsRef.current
    const newHistory = [...historyRef.current.slice(-(HISTORY_LIMIT - 1)), prevBoards]
    historyRef.current = newHistory
    futureRef.current = []
    setHistory(newHistory)
    setFuture([])
    boardsRef.current = state.boards
    setBoards(state.boards)
    setActiveBoardId(state.activeBoardId)
    return true
  }, [])

  /**
   * 从 LocalStorage 读取工作台状态（初始化与外部写入刷新共用）。
   * 返回 null 表示没有可用数据，调用方应落到默认模版。
   */
  const loadWorkspaceFromStorage = useCallback((): { boards: Board[]; activeBoardId: string } | null => {
    const isKnownType = (type: string) => isKnownWidgetType(type)
    try {
      // 优先读取 v2 多看板格式
      const savedV2 = readRaw(STORAGE_KEY)
      if (savedV2) {
        const parsed: StoredWorkspaceState = JSON.parse(savedV2)
        if (parsed.boards && Array.isArray(parsed.boards) && parsed.boards.length > 0) {
          // 过滤掉已被删除的无效模块类型（防僵尸卡片）
          const cleanedBoards = parsed.boards.map((b) => ({
            ...b,
            widgets: sanitizeWidgetInstances<WidgetInstance>(b.widgets, isKnownType),
          }))
          const firstBoard = cleanedBoards[0]
          return { boards: cleanedBoards, activeBoardId: parsed.activeBoardId || firstBoard?.id || 'default' }
        }
      }

      // 尝试平滑迁移 v1 单看板数据
      const savedV1 = readRaw(LEGACY_STORAGE_KEY)
      if (savedV1) {
        const parsedV1: ModularPageLayout = JSON.parse(savedV1)
        if (parsedV1.widgets && Array.isArray(parsedV1.widgets)) {
          const migratedBoard: Board = {
            id: 'default',
            name: '默认工作台',
            widgets: sanitizeWidgetInstances<WidgetInstance>(parsedV1.widgets, isKnownType),
          }
          return { boards: [migratedBoard], activeBoardId: 'default' }
        }
      }
    } catch (e) {
      // 解析失败：先把现场备份下来再回退默认模板。
      // 否则紧接着的自动持久化会把默认模板写回同一个 key，用户布局再无迹可寻。
      let raw: string | null = null
      try {
        raw = readRaw(STORAGE_KEY)
      } catch {
        // 读都读不了（隐私模式）：没有现场可备份
      }
      const backupKey = raw ? backupCorruptPayload(STORAGE_KEY, raw, Date.now(), getBrowserStorage()) : null
      skipNextPersistRef.current = true
      console.warn('加载工作台配置失败，已备份原始数据并使用默认模版', { backupKey, error: e })
    }
    return null
  }, [])

  // 1. 初始化时从 LocalStorage 加载或迁移
  useEffect(() => {
    const loaded = loadWorkspaceFromStorage()
    if (loaded) {
      setBoards(loaded.boards)
      setActiveBoardId(loaded.activeBoardId)
      setInitialized(true)
      return
    }

    // 默认创建两套开箱即用的工作台
    const defaultTemplate = PRESET_TEMPLATES[0]
    const initialWidgets: WidgetInstance[] = (defaultTemplate?.widgets || []).map((w, idx) => ({
      ...w,
      id: `widget-${w.type}-${Date.now()}-${idx}`,
      createdAt: Date.now(),
    }))

    const secondTemplate = PRESET_TEMPLATES[1] || defaultTemplate
    const initialBoards: Board[] = [
      {
        id: 'default',
        name: '💻 全栈极客工作台',
        widgets: initialWidgets,
      },
      {
        id: 'focus',
        name: '⚡ 极速效率启动坞',
        widgets: (secondTemplate?.widgets || []).map((w, idx) => ({
          ...w,
          id: `widget-focus-${w.type}-${Date.now()}-${idx}`,
          createdAt: Date.now(),
        })),
      },
    ]

    setBoards(initialBoards)
    setActiveBoardId('default')
    setInitialized(true)
  }, [loadWorkspaceFromStorage])

  // 1.1 外部写入同步：站点卡片"固定到工作台"(workbench-bridge) 与其它标签页
  // 都会改 localStorage 后派发事件。此前 hook 不监听 → 用户在 /custom 页面
  // 上固定站点时，新模块要手动刷新才出现。这里监听事件并重新加载。
  // 防环：自身的持久化写入不会触发 storage 事件（同文档），bridge 事件只在
  // 外部写入时派发，重新加载也不会再派发，因此不会形成循环。
  useEffect(() => {
    if (!initialized) return
    // 从存储加载工作台：外部更新回调，加载成功才更新 state
    const handleExternalUpdate = () => {
      const loaded = loadWorkspaceFromStorage()
      if (!loaded) return
      boardsRef.current = loaded.boards
      setBoards(loaded.boards)
      setActiveBoardId(loaded.activeBoardId)
    }
    // storage 事件回调：工作台存储键变化时重新加载
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) handleExternalUpdate()
    }
    window.addEventListener('navhub_workbench_updated', handleExternalUpdate)
    const offStorageChange = onStorageChange(onStorage)
    return () => {
      window.removeEventListener('navhub_workbench_updated', handleExternalUpdate)
      offStorageChange()
    }
  }, [initialized, loadWorkspaceFromStorage])

  // 2. 状态改变自动持久化
  useEffect(() => {
    if (!initialized || boards.length === 0) return
    if (skipNextPersistRef.current) {
      // 加载阶段发现存储损坏：跳过这次「默认模板回写」，
      // 把原始（损坏但有备份）的数据留在原 key，等用户真正编辑时再覆盖。
      skipNextPersistRef.current = false
      return
    }
    try {
      const state: StoredWorkspaceState = {
        version: 2,
        activeBoardId,
        boards,
      }
      writeRawOrThrow(STORAGE_KEY, JSON.stringify(state))
    } catch (e) {
      console.error('保存多看板工作台布局失败', e)
    }
  }, [boards, activeBoardId, initialized])

  // 当前激活的看板与小部件列表
  const currentBoard = boards.find((b) => b.id === activeBoardId) || boards[0] || { id: 'default', name: '工作台', widgets: [] }
  const widgets = currentBoard.widgets

  // 更新当前看板的 widgets 辅助方法（ref 原子写入，无嵌套 setState）
  const updateCurrentWidgets = useCallback(
    (updater: (prev: WidgetInstance[]) => WidgetInstance[], recordHistory = true) => {
      const prevBoards = boardsRef.current
      if (recordHistory) {
        const newHistory = [...historyRef.current.slice(-(HISTORY_LIMIT - 1)), prevBoards]
        historyRef.current = newHistory
        futureRef.current = []
        setHistory(newHistory)
        setFuture([])
      }
      const nextBoards = prevBoards.map((b) => {
        if (b.id !== activeBoardId) return b
        return {
          ...b,
          widgets: updater(b.widgets),
        }
      })
      boardsRef.current = nextBoards
      setBoards(nextBoards)
    },
    [activeBoardId]
  )

  // 撤销 (Undo)
  const undo = useCallback(() => {
    if (historyRef.current.length === 0) return
    const previousState = historyRef.current[historyRef.current.length - 1]
    if (!previousState) return
    const newHistory = historyRef.current.slice(0, -1)
    const newFuture = [boardsRef.current, ...futureRef.current]

    historyRef.current = newHistory
    futureRef.current = newFuture
    boardsRef.current = previousState

    setHistory(newHistory)
    setFuture(newFuture)
    setBoards(previousState)
  }, [])

  // 重做 (Redo)
  const redo = useCallback(() => {
    if (futureRef.current.length === 0) return
    const nextState = futureRef.current[0]
    if (!nextState) return
    const newFuture = futureRef.current.slice(1)
    const newHistory = [...historyRef.current, boardsRef.current]

    historyRef.current = newHistory
    futureRef.current = newFuture
    boardsRef.current = nextState

    setHistory(newHistory)
    setFuture(newFuture)
    setBoards(nextState)
  }, [])

  // 把当前画布的撤销能力登记给全局 Ctrl+Z 分发（hooks/use-global-undo）；
  // 画布卸载时清掉。同一时间只有一个画布实例。
  // 注意：必须放在 redo 定义之后——deps 数组在渲染期求值，提前引用会撞 TDZ。
  useEffect(() => {
    registerCanvasUndoHandler({
      canUndo: history.length > 0,
      canRedo: future.length > 0,
      undo,
      redo,
    })
    return () => registerCanvasUndoHandler(null)
  }, [history.length, future.length, undo, redo])

  // 3. 添加模块
  const addWidget = useCallback(
    (type: string) => {
      const newInstance = createWidgetInstance(type)
      updateCurrentWidgets((prev) => [...prev, newInstance])
    },
    [updateCurrentWidgets]
  )

  // 4. 删除模块
  const removeWidget = useCallback(
    (id: string) => {
      updateCurrentWidgets((prev) => prev.filter((w) => w.id !== id))
    },
    [updateCurrentWidgets]
  )

  // 5. 拖拽重新排序
  // recordHistory=false 用于一次提交里的多步顺序移动（commitGridLayout）：
  // RGL 压实一次顶开多个组件时 planOrderMoves 拆成多步 reorder，每步都推
  // 历史会让一次拖拽变成多步撤销；拖拽开始时 beginInteraction 已压过一份
  // 拖拽前快照，提交里的各步不再推历史，一次拖拽 = 一步撤销。
  // 默认 true：单步移动（移位按钮 / dnd-kit 落点）仍是一步一历史。
  const reorderWidgets = useCallback(
    (sourceIndex: number, destinationIndex: number, recordHistory = true) => {
      if (sourceIndex === destinationIndex) return
      updateCurrentWidgets((prev) => {
        if (sourceIndex < 0 || sourceIndex >= prev.length) return prev
        if (destinationIndex < 0 || destinationIndex >= prev.length) return prev
        const next = [...prev]
        const removed = next.splice(sourceIndex, 1)
        const moved = removed[0]
        if (moved) {
          next.splice(destinationIndex, 0, moved)
        }
        return next
      }, recordHistory)
    },
    [updateCurrentWidgets]
  )

  // 6. 移动端/方向位移 (上移 / 下移)
  const shiftWidget = useCallback(
    (index: number, direction: 'up' | 'down') => {
      const targetIndex = direction === 'up' ? index - 1 : index + 1
      if (targetIndex < 0 || targetIndex >= widgets.length) return
      reorderWidgets(index, targetIndex)
    },
    [reorderWidgets, widgets.length]
  )

  /**
   * 开始一次连续交互（拖拽换位 / 拖拽缩放）。
   *
   * 为什么需要：缩放过程中每个栅格变化都会走 updateCurrentWidgets，
   * 若每次都记历史，一次拖拽会塞进十几条快照（且每次都要深拷贝 boards 数组），
   * 既拖慢拖拽、又让"撤销"只能回退一格。这里在开始时压入**一份**快照，
   * 过程中的更新用 recordHistory=false，于是：一次拖拽 = 一步撤销。
   */
  const beginInteraction = useCallback(() => {
    const newHistory = [...historyRef.current.slice(-(HISTORY_LIMIT - 1)), boardsRef.current]
    historyRef.current = newHistory
    futureRef.current = []
    setHistory(newHistory)
    setFuture([])
  }, [])

  // 7. 调整模块大小
  // recordHistory=false 用于拖拽过程中的连续更新（配合 beginInteraction 使用）
  const resizeWidget = useCallback(
    (id: string, colSpan: number, rowSpan?: number, recordHistory = true) => {
      updateCurrentWidgets(
        (prev) =>
          prev.map((w) => {
            if (w.id !== id) return w
            const def = WIDGET_REGISTRY[w.type]
            const clampedCol = Math.min(
              def?.maxColSpan ?? 12,
              Math.max(def?.minColSpan ?? 3, colSpan)
            )
            const clampedRow = rowSpan
              ? Math.min(Math.max(def?.maxRowSpan ?? 4, 6), Math.max(def?.minRowSpan ?? 1, rowSpan))
              : w.rowSpan

            return {
              ...w,
              colSpan: clampedCol,
              rowSpan: clampedRow,
            }
          }),
        recordHistory
      )
    },
    [updateCurrentWidgets]
  )

  // 7.1 更新模块个性化配置与自定义标题
  const updateWidgetConfig = useCallback(
    (id: string, newConfig: WidgetInstance['config'], newTitle?: string) => {
      updateCurrentWidgets((prev) =>
        prev.map((w) => {
          if (w.id !== id) return w
          return {
            ...w,
            config: { ...w.config, ...newConfig },
            customTitle: newTitle !== undefined ? newTitle : w.customTitle,
          }
        })
      )
    },
    [updateCurrentWidgets]
  )

  // 8. 套用预设模版
  const applyTemplate = useCallback(
    (templateId: string, snapshotLabel = '套用模板') => {
      const tpl = PRESET_TEMPLATES.find((t) => t.id === templateId)
      if (!tpl) return
      // B 线：整板覆盖，写前先抓 install-auto 快照。
      // 抓不抓先问判定表（apply-template：true；reset-default 经此委托，
      // 判定同为 true；判 false 时跳过抓快照）。
      if (decideSnapshotBeforeWrite('apply-template').snapshot) takePreWriteSnapshot(snapshotLabel)
      const newWidgets: WidgetInstance[] = tpl.widgets.map((w, idx) => ({
        ...w,
        id: `widget-${w.type}-${Date.now()}-${idx}`,
        createdAt: Date.now(),
      }))
      updateCurrentWidgets(() => newWidgets)
    },
    [updateCurrentWidgets, takePreWriteSnapshot]
  )

  // 9. 重置为默认模版
  const resetToDefault = useCallback(() => {
    applyTemplate(PRESET_TEMPLATES[0].id, '重置工作台')
  }, [applyTemplate])

  // 10. 多看板管理：新建看板
  const createBoard = useCallback((name: string) => {
    const newBoardId = `board-${Date.now()}`
    const defaultTemplate = PRESET_TEMPLATES[0]
    const newWidgets: WidgetInstance[] = defaultTemplate.widgets.map((w, idx) => ({
      ...w,
      id: `widget-${w.type}-${Date.now()}-${idx}`,
      createdAt: Date.now(),
    }))

    const newBoard: Board = {
      id: newBoardId,
      name: name.trim() || `新看板 ${new Date().toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' })}`,
      widgets: newWidgets,
    }

    const nextBoards = [...boardsRef.current, newBoard]
    boardsRef.current = nextBoards
    setBoards(nextBoards)
    setActiveBoardId(newBoardId)
  }, [])

  // 11. 切换看板
  const switchBoard = useCallback((boardId: string) => {
    setActiveBoardId(boardId)
  }, [])

  // 12. 重命名看板
  const renameBoard = useCallback((boardId: string, newName: string) => {
    const nextBoards = boardsRef.current.map((b) =>
      b.id === boardId ? { ...b, name: newName.trim() || b.name } : b
    )
    boardsRef.current = nextBoards
    setBoards(nextBoards)
  }, [])

  // 13. 删除看板 (保证至少保留 1 个看板)
  // 删前必须先确认（调用方 ModularCanvas 用 window.confirm，文案与
  // search-palette 的 DIY 重置确认同口径）：删看板是整板数据丢失，
  // 以前这里静默删除、没有历史、没有提示，误删只能手动重建。
  // 删板前压一份历史快照：确认删除后仍可按 Ctrl/Cmd+Z 撤销恢复整板。
  // 返回被删看板的信息供调用方报数（删了几个模块）；删不成（只剩 1 个
  // 看板、或 id 不存在）返回 null，调用方据此不报假成功。
  const deleteBoard = useCallback(
    (boardId: string): { id: string; name: string; widgetCount: number } | null => {
      const prev = boardsRef.current
      if (prev.length <= 1) return null
      const deleted = prev.find((b) => b.id === boardId)
      if (!deleted) return null
      const newHistory = [...historyRef.current.slice(-(HISTORY_LIMIT - 1)), prev]
      historyRef.current = newHistory
      futureRef.current = []
      setHistory(newHistory)
      setFuture([])
      const nextBoards = prev.filter((b) => b.id !== boardId)
      boardsRef.current = nextBoards
      setBoards(nextBoards)
      // 删的就是当前看板时同批切换激活项（React 自动批处理，无需 setTimeout）
      if (activeBoardId === boardId) {
        setActiveBoardId(nextBoards[0]?.id || 'default')
      }
      return { id: deleted.id, name: deleted.name, widgetCount: deleted.widgets.length }
    },
    [activeBoardId]
  )

  // 14. 导出多看板 JSON
  const exportLayoutJson = useCallback(() => {
    return JSON.stringify({ version: 2, exportedAt: Date.now(), activeBoardId, boards }, null, 2)
  }, [boards, activeBoardId])

  // 15. 导入多看板 JSON
  /**
   * 导入工作台 JSON，并如实申报「装了多少、丢了多少、为什么丢」。
   *
   * 为什么返回值不是 boolean：净化会剔掉下线的模块类型，整块被剔空的看板也会丢掉，
   * 这些都不体现在布尔值里。调用方只有一个 true 时就只能写「已成功还原」，
   * 而用户以为拿回了 6 个看板 40 个模块，实际画布上只剩 2 个 —— 谎报全量。
   */
  const importLayoutJson = useCallback((jsonStr: string): LayoutImportReport => {
    const plan = planLayoutImport(jsonStr, (type) => isKnownWidgetType(type))
    // 一条都没剩下时**不动 state**：把画布清空比什么都不做更糟
    if (!plan.report.ok) return plan.report

    // B 线：replace 分支整板覆盖，写前先抓 install-auto 快照；
    // append 只追加、不丢旧板，不抓（撤销栈已覆盖）。
    // 抓不抓问判定表：replace→import-replace（true），append→import-append（false）。
    const shouldSnapshot = decideSnapshotBeforeWrite(
      plan.mode === 'replace' ? 'import-replace' : 'import-append',
    ).snapshot
    if (shouldSnapshot) takePreWriteSnapshot('导入配置（覆盖）')
    const prevBoards = boardsRef.current
    const nextBoards = plan.mode === 'replace' ? plan.boards : [...prevBoards, ...plan.boards]
    if (plan.mode === 'replace') {
      const newHistory = [...historyRef.current.slice(-(HISTORY_LIMIT - 1)), prevBoards]
      historyRef.current = newHistory
      futureRef.current = []
      setHistory(newHistory)
      setFuture([])
    }
    boardsRef.current = nextBoards
    setBoards(nextBoards)
    if (plan.activeBoardId) setActiveBoardId(plan.activeBoardId)
    return plan.report
  }, [takePreWriteSnapshot])

  // 16. 智能紧凑网格重排
  const compactLayout = useCallback(() => {
    updateCurrentWidgets((prev) => {
      if (prev.length <= 1) return prev
      const remaining = [...prev]
      const compacted: WidgetInstance[] = []

      while (remaining.length > 0) {
        let currentRowCols = 0
        const rowItems: WidgetInstance[] = []

        for (let i = 0; i < remaining.length; ) {
          const item = remaining[i]
          if (!item) {
            i++
            continue
          }
          const span = Math.min(12, Math.max(1, item.colSpan || 4))

          if (currentRowCols + span <= 12) {
            rowItems.push(item)
            currentRowCols += span
            remaining.splice(i, 1)
          } else {
            i++
          }
        }

        if (rowItems.length === 0 && remaining.length > 0) {
          const first = remaining.shift()
          if (first) {
            compacted.push(first)
          }
        } else {
          compacted.push(...rowItems)
        }
      }

      return compacted
    })
  }, [updateCurrentWidgets])

  // 17. 插件市场工作台预设安装 (Plugin Preset Installer)
  /**
   * 安装 workspace-preset（插件市场清单 payload 或 AI 生成的布局）。
   *
   * payload 是**外部输入**：远端 tap 的清单、AI 返回的布局都可能带着已下线的模块类型，
   * 甚至带着 `null` 条目。以前这里既会静默剔空（然后调用方报「安装成功」），
   * 也会在 `w.type` 上直接抛 TypeError。现在逐因计数，并且认不出结构时不动 state。
   */
  const installWidgetPreset = useCallback(
    (preset?: PresetInstallInput | null, mode: 'append' | 'replace' = 'append'): LayoutImportReport => {
      const plan = planPresetInstall(preset, (type) => isKnownWidgetType(type))
      const report = plan.report
      if (!report.ok) return report

      // B 线：画布内消费暂存预设，写前先抓 install-auto 快照。
      // 抓不抓先问判定表（install-hook：true；AI 生成布局走同一函数，
      // ai-install 判定同为 true；判 false 时跳过抓快照）。
      if (decideSnapshotBeforeWrite('install-hook').snapshot) takePreWriteSnapshot('安装预设')
      const prevBoards = boardsRef.current
      const nextBoards = mode === 'replace' ? plan.boards : [...prevBoards, ...plan.boards]

      const newHistory = [...historyRef.current.slice(-(HISTORY_LIMIT - 1)), prevBoards]
      historyRef.current = newHistory
      futureRef.current = []
      boardsRef.current = nextBoards
      setHistory(newHistory)
      setFuture([])
      setBoards(nextBoards)
      if (plan.boards[0]) {
        // 切到这批里的第一个新看板（append 模式下 nextBoards[0] 是旧看板，不是用户想看的）
        setActiveBoardId(plan.boards[0].id)
      }
      return report
    },
    [takePreWriteSnapshot]
  )

  return {
    boards,
    activeBoardId,
    currentBoard,
    widgets,
    isEditing,
    setIsEditing,
    initialized,
    addWidget,
    removeWidget,
    reorderWidgets,
    shiftWidget,
    resizeWidget,
    beginInteraction,
    updateWidgetConfig,
    applyTemplate,
    resetToDefault,
    createBoard,
    switchBoard,
    renameBoard,
    deleteBoard,
    exportLayoutJson,
    importLayoutJson,
    compactLayout,
    installWidgetPreset,
    undo,
    redo,
    canUndo: history.length > 0,
    canRedo: future.length > 0,
    // B 线：写前快照通道（画布凭 preWriteSnapshot 展示 10 秒撤销条，
    // 凭 snapshotWarning 如实提示快照写盘失败）与时光机恢复提交路径
    preWriteSnapshot,
    snapshotWarning,
    clearSnapshotWarning: () => setSnapshotWarning(null),
    getCurrentWorkspaceState,
    replaceWorkspaceState,
  }
}

