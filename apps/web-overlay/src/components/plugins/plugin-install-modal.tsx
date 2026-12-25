'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { type HubPluginItem, type PluginInstallConflict, installPlugin, uninstallPlugin, fetchPluginDetail } from '@/lib/navhub-api/plugins';
import { hubGet } from '@/lib/navhub-api/core';
import {
  Dialog,
  DialogFooter,
} from '@/components/ui/dialog'
import { AccessibleDialogContent } from '@/components/ui/accessible-dialog'
import { Badge } from '@/components/ui/badge'
import { pluginKindLabel } from '@/lib/plugins/plugin-manifest'
import { resolveInstallAction } from '@/lib/plugins/install-state'
import { Globe, LayoutGrid, Palette, Boxes, AlertTriangle, Check, Trash2, Download, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { failureDescription, failureToastOptions } from '@/lib/failure-guidance'
import { ModularPreviewGrid } from '@/components/modular/modular-preview-grid'
import {
  cancelPreviewDraft,
  commitPreviewDraft,
  computePreviewDraft,
  getActivePreviewDraft,
  normalizeWorkspaceState,
  startPreviewDraft,
  type PreviewSession,
} from '@/lib/modular/preview-draft'
import { applyPreviewToggles, readBrowserWorkspaceState } from '@/lib/modular/preview-toggles'
import { formatLayoutReport } from '@/lib/modular/layout-report'
import {
  browserWorkspaceSnapshotStorage,
  browserWorkspaceWorkbenchIO,
  saveInstallAutoBackup,
} from '@/lib/modular/workspace-snapshots'
import { pushPluginUndo } from '@/lib/plugin-undo'
import { getActiveTheme, setActiveTheme, resetTheme } from '@/lib/plugins/theme-runtime'
import {
  registerSearchPackEngines,
  unregisterSearchPackEngines,
} from '@/lib/plugins/search-pack-runtime'
import { getIdentity } from '@/lib/identity'
import {
  REVIEW_PROMPT_DURATION_MS,
  takeReviewPromptAction,
} from '@/lib/plugins/review-prompt'

interface PluginInstallModalProps {
  plugin: HubPluginItem | null
  mode: 'install' | 'uninstall' | 'upgrade'
  identity?: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onSuccess?: () => void
  onApplyPreset?: (preset: any, mode: 'append' | 'replace') => void
}

/**
 * 插件安装弹窗：选择要安装的站点、确认冲突后执行安装。
 * @param plugin 待安装的插件
 * @param mode 安装模式
 * @param identity 当前用户身份
 * @param open 是否打开弹窗
 * @param onOpenChange 开关变化回调
 * @param onSuccess 安装成功后的回调
 * @param onApplyPreset 应用工作台预设的回调
 * @returns 插件安装弹窗
 */
export function PluginInstallModal({
  plugin,
  mode,
  identity,
  open,
  onOpenChange,
  onSuccess,
  onApplyPreset,
}: PluginInstallModalProps) {
  const [loading, setLoading] = useState(false)
  const [removeSites, setRemoveSites] = useState(true)
  const [presetMode, setPresetMode] = useState<'append' | 'replace'>('append')
  /**
   * 安装前预览（C 线，Draft Sandbox 的弹窗挂点）：
   * 折叠展开后按所选 mode 算草稿，只读展示；采用走提交路径（先快照、再写），
   * 不在弹窗内直接写盘。草稿与 base 只放内存会话，live state 从未动过。
   */
  const [previewOpen, setPreviewOpen] = useState(false)
  const [previewSession, setPreviewSession] = useState<PreviewSession | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  /** 本次不纳入应用的新增模块 id（逐个勾选维护；重算草稿时清空） */
  const [disabledWidgetIds, setDisabledWidgetIds] = useState<Set<string>>(new Set())
  /** 按住 B 键对比：true 时网格显示 live 工作台（base），松开回到 draft */
  const [comparingBase, setComparingBase] = useState(false)
  /** 安装耗时（每 100ms 刷新一次），让「点了没反应」变成「看得见在处理」 */
  const [elapsedMs, setElapsedMs] = useState(0)
  const [selectedUrls, setSelectedUrls] = useState<Set<string> | null>(null)
  /**
   * 换插件 / 重新打开时清空旧勾选（A-2）：旧包 URL 与新包无交集时残留选择
   * 会让新包复选框几乎全灭、用户不察觉点安装即 0 站点“成功”。
   * null = 未自定义过，默认全选。
   */
  const pluginSlug = plugin?.slug
  useEffect(() => {
    setSelectedUrls(null)
  }, [pluginSlug, open])
  /**
   * 安装冲突（D 批）：服务端 409 返回的冲突清单。非空时弹窗内展示清单，
   * 由用户决定「仍要安装」（带 acknowledgeConflicts 重试）还是返回；
   * 绝不静默覆盖。
   */
  const [conflicts, setConflicts] = useState<PluginInstallConflict[] | null>(null)
  /** 换插件 / 重新打开时清掉上一次的冲突清单，避免旧冲突误展示在新插件上。 */
  useEffect(() => {
    setConflicts(null)
  }, [pluginSlug, open])
  /** 换插件 / 关闭弹窗时丢弃预览会话：草稿只放内存，刷新即丢是正确语义 */
  useEffect(() => {
    setPreviewOpen(false)
    setPreviewSession(null)
    setPreviewError(null)
    setDisabledWidgetIds(new Set())
    setComparingBase(false)
    cancelPreviewDraft()
  }, [pluginSlug, open])
  /**
   * 网址包 0 选拦截（A-2）：selectedUrls 为 null 表示未自定义（默认全选），
   * 非 null 空集才是用户「全不选」。空集时确认按钮禁用、handleConfirm 拦截，
   * 绝不再把 `{ selectedSites: [] }` 发出去。
   */
  const emptySiteSelection =
    plugin?.kind === 'site-pack' &&
    mode !== 'uninstall' &&
    Array.isArray(plugin.manifest?.payload?.sites) &&
    plugin.manifest.payload.sites.length > 0 &&
    selectedUrls !== null &&
    selectedUrls.size === 0
  /**
   * 安装前重复预览（P0-2）：这一包里有多少条已经在本地库里了。
   *
   * 结果与「它属于哪个 slug」一起存：slug 变了旧结果自然失效，
   * 因此不需要在 effect 里同步清空 state（同步 setState 会触发级联渲染）。
   */
  const [overlapResult, setOverlapResult] = useState<
    { slug: string; unique: number; existing: number; fresh: number } | null
  >(null)

  const externalDomains = useMemo(() => {
    if (!plugin) return []
    const domains = new Set<string>()
    if (plugin.kind === 'site-pack' && Array.isArray(plugin.manifest?.payload?.sites)) {
      for (const s of plugin.manifest.payload.sites) {
        try {
          if (s.url) domains.add(new URL(s.url).hostname)
        } catch {
          // 忽略非法站点 URL 解析失败，外部域名统计仅作展示
        }
      }
    } else if (plugin.kind === 'search-pack' && Array.isArray(plugin.manifest?.payload?.engines)) {
      for (const e of plugin.manifest.payload.engines) {
        try {
          if (e.searchUrl) domains.add(new URL(e.searchUrl).hostname)
        } catch {
          // 忽略非法搜索引擎 URL 解析失败，外部域名统计仅作展示
        }
      }
    }
    return Array.from(domains)
  }, [plugin])
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  // 只在「打开 + 网址包 + 非卸载」时取预览
  const overlapSlug = open && plugin && plugin.kind === 'site-pack' && mode !== 'uninstall' ? plugin.slug : null
  /** null = 还没取到（加载中或接口失败）：预览只是体感优化，失败不拦安装 */
  const overlap = overlapResult && overlapResult.slug === overlapSlug ? overlapResult : null

  useEffect(() => {
    if (!overlapSlug) return
    let cancelled = false
    void hubGet<{ unique: number; existing: number; fresh: number }>(
      `/plugins/${encodeURIComponent(overlapSlug)}/overlap`,
    )
      .then((res) => {
        if (!cancelled) setOverlapResult({ slug: overlapSlug, ...res })
      })
      .catch(() => {
        // 预览失败不影响安装能力，保持 null 即可
      })
    return () => {
      cancelled = true
    }
  }, [overlapSlug])

  // 组件卸载时清掉计时器，避免关闭弹窗后继续 setState
  useEffect(
    () => () => {
      if (timerRef.current) clearInterval(timerRef.current)
    },
    [],
  )

  /**
   * 开关过滤后的草稿与台账：始终以会话原始 draft + 全量 disabled 集合重算，
   * 数字与画面永不脱节；重开一个模块即还原（见 preview-toggles 单测）。
   * （Hooks 必须在 `if (!plugin) return null` 之前调用，顺序每轮一致。）
   */
  const toggledPreview = useMemo(() => {
    if (!previewSession) return null
    return applyPreviewToggles({
      draft: previewSession.draft,
      report: previewSession.report,
      base: previewSession.base,
      mode: previewSession.mode,
      disabledWidgetIds,
    })
  }, [previewSession, disabledWidgetIds])

  /** 按住 B 键对比：显示 live 工作台（base），松开回到 draft；不写盘、不改 state */
  useEffect(() => {
    if (!previewOpen || !previewSession) return
    const isEditableTarget = (t: EventTarget | null) =>
      t instanceof HTMLElement &&
      (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)
    const down = (e: KeyboardEvent) => {
      if (e.code !== 'KeyB' || e.repeat || e.metaKey || e.ctrlKey || e.altKey || isEditableTarget(e.target)) return
      setComparingBase(true)
    }
    const up = (e: KeyboardEvent) => {
      if (e.code === 'KeyB') setComparingBase(false)
    }
    const reset = () => setComparingBase(false)
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', reset)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', reset)
    }
  }, [previewOpen, previewSession])

  if (!plugin) return null

  const summary = plugin.summary
  // 详情接口把 summary 放在响应外层，plugin 上没有 summary。此时若回退成 1/0，
  // 会把「4 个看板 / 22 个模块」说成「1 个 / 0 个」——安装确认属于承诺范围，
  // 摘要缺失时按清单实际结构计数。
  const presetBoards: Array<{ widgets?: unknown[] }> | null =
    plugin.kind === 'workspace-preset' && Array.isArray(plugin.manifest?.payload?.boards)
      ? plugin.manifest.payload.boards
      : null
  const presetBoardCount = summary?.boardCount ?? presetBoards?.length ?? 0
  const presetWidgetCount =
    summary?.widgetCount ??
    (presetBoards
      ? presetBoards.reduce((n, board) => n + (Array.isArray(board?.widgets) ? board.widgets.length : 0), 0)
      : 0)
  // 主题变量数与强调色：详情接口把 summary 放在响应外层，plugin 上没有 summary，
  // 列表项虽带 summary，但详情页打开的弹窗拿不到——缺失时按清单实际结构计数，
  // 与详情页「影响评估」Tab 的兜底口径一致（:3001 实测：弹窗「0 项」vs 详情「21 项」）。
  const themeTokenCount =
    summary?.themeTokenCount ??
    (plugin.kind === 'theme' ? Object.keys(plugin.manifest?.payload?.tokens ?? {}).length : 0)
  const themeAccent =
    summary?.accent ?? (plugin.kind === 'theme' ? plugin.manifest?.payload?.accent : undefined)
  // 网址包站点/分类数：详情接口把 summary 放在响应外层，plugin 上没有 summary，
  // 详情页打开的弹窗拿不到——缺失时按清单实际结构计数，与本文件预设/主题
  // 的兜底口径一致（U-404 实测：弹窗「新增约 0 个」vs 下方预览「2 个站点全部新增」）。
  // 兜底与服务端 summarizePluginManifest 同口径：站点数 = payload.sites 长度，
  // 分类数 = payload.categories 长度（未声明分类数组时为 0，与服务端摘要一致）。
  const sitePackSites: Array<{ url: string; title?: string; category?: string }> | null =
    plugin.kind === 'site-pack' && Array.isArray(plugin.manifest?.payload?.sites)
      ? plugin.manifest.payload.sites
      : null
  const sitePackSiteCount = summary?.siteCount ?? sitePackSites?.length ?? 0
  const sitePackCategoryCount =
    summary?.categoryCount ??
    (Array.isArray(plugin.manifest?.payload?.categories)
      ? plugin.manifest.payload.categories.length
      : 0)
  // D1 更新链路：已安装且市场版本更高时，本弹窗以「更新」语义呈现
  // （执行通道不变——重装即升级，服务端幂等增量，只增不删）
  const isUpdate =
    mode === 'upgrade' ||
    (mode === 'install' && resolveInstallAction(plugin.installedVersion, plugin.version) === 'update')

  // 组合包任一成员失效（下架/隔离/删除/类型漂移）即 fail closed，安装按钮禁用；
  // 卸载不受影响，避免用户被失效组合包"锁死"。
  const bundleBlocked = plugin.kind === 'bundle' && plugin.bundleReady === false
  const memberKindLabels: Record<string, string> = {
    'site-pack': '网址包',
    'search-pack': '搜索引擎包',
    theme: '主题',
  }

  /** 按所选 mode 算一次草稿并记为当前会话（注册表动态 import，不进首屏 chunk） */
  const ensurePreview = async (mode: 'append' | 'replace') => {
    const target = plugin
    if (!target || target.kind !== 'workspace-preset') return
    setPreviewLoading(true)
    setPreviewError(null)
    try {
      const base = readBrowserWorkspaceState() ?? { version: 2, activeBoardId: '', boards: [] }
      let isKnownType: (type: string) => boolean
      try {
        const { isKnownWidgetType } = await import('@/lib/modular/registry')
        isKnownType = (type: string) => isKnownWidgetType(type)
      } catch {
        setPreviewError('预览组件加载失败，请关闭后重试；不影响直接安装。')
        return
      }
      const payload = target.manifest?.payload as Parameters<typeof computePreviewDraft>[0]
      const probe = computePreviewDraft(payload, base, mode, isKnownType)
      if (!probe.report.ok) {
        setPreviewError(probe.report.reason ?? '这个预设里没有当前可用的模块')
        return
      }
      const session = startPreviewDraft(payload, base, mode, isKnownType, target.slug)
      if (!session) {
        setPreviewError('预览会话创建失败，请关闭后重试；不影响直接安装。')
        return
      }
      setPreviewSession(session)
    } finally {
      setPreviewLoading(false)
    }
  }

  const togglePreviewSection = () => {
    if (previewOpen) {
      setPreviewOpen(false)
      return
    }
    setPreviewOpen(true)
    if (!previewSession || previewSession.pluginSlug !== plugin?.slug || previewSession.mode !== presetMode) {
      setDisabledWidgetIds(new Set())
      void ensurePreview(presetMode)
    }
  }

  const togglePreviewWidget = (widgetId: string) => {
    setDisabledWidgetIds((prev) => {
      const next = new Set(prev)
      if (next.has(widgetId)) next.delete(widgetId)
      else next.add(widgetId)
      return next
    })
  }

  const togglePreviewBoard = (boardId: string) => {
    const board = previewSession?.draft.boards.find((b) => b.id === boardId)
    if (!board) return
    const ids = board.widgets.map((w) => w.id)
    setDisabledWidgetIds((prev) => {
      const next = new Set(prev)
      const allOff = ids.length > 0 && ids.every((id) => next.has(id))
      for (const id of ids) {
        if (allOff) next.delete(id)
        else next.add(id)
      }
      return next
    })
  }

  /**
   * 预览采用的提交路径（B 线落地后对齐点）：
   * 会话有效时走 `commitPreviewDraft(persist)`——persist 里先对 `session.base`
   * 抓一份 install-auto 快照（A 线 `saveInstallAutoBackup`，与 B 线
   * `snapshotBeforeWrite` 同语义），再把开关过滤后的 draft 写进 STORAGE_KEY
   * 并派发 `navhub_workbench_updated`。写盘责任全在 persist，`commitPreviewDraft`
   * 本人不写盘；persist 返回 false 时会话保留、调用方可重试。
   *
   * fail-closed：预览期间 live 工作台被别的入口改过（当前 state 与 session.base
   * 不一致）时不按过期草稿写盘，让用户重开预览再装；快照写不进不阻断写入
   * 本身（B 线同一口径），但如实提示。
   */
  const commitPreviewSession = (): {
    used: boolean
    ok: boolean
    failReason: 'changed' | 'all-off' | 'storage' | 'write' | null
    notice: { text: string; tone: 'ok' | 'warn' } | null
  } => {
    const session = getActivePreviewDraft()
    if (!session || session.pluginSlug !== plugin?.slug || session.mode !== presetMode) {
      return { used: false, ok: false, failReason: null, notice: null }
    }
    let failReason: 'changed' | 'all-off' | 'storage' | 'write' | null = null
    let notice: { text: string; tone: 'ok' | 'warn' } | null = null
    const committed = commitPreviewDraft((s) => {
      const storage = browserWorkspaceSnapshotStorage()
      if (!storage) {
        failReason = 'storage'
        return false
      }
      const io = browserWorkspaceWorkbenchIO(storage)
      const current = io.readCurrentState()
      const currentJson = JSON.stringify(
        current ? normalizeWorkspaceState(current) : { version: 2, activeBoardId: '', boards: [] },
      )
      if (currentJson !== JSON.stringify(normalizeWorkspaceState(s.base))) {
        failReason = 'changed'
        return false
      }
      const toggled = applyPreviewToggles({
        draft: s.draft,
        report: s.report,
        base: s.base,
        mode: s.mode,
        disabledWidgetIds,
      })
      if (!toggled.report.ok) {
        failReason = 'all-off'
        return false
      }
      const backup = saveInstallAutoBackup(storage, s.base, s.pluginSlug)
      if (!backup) {
        toast.warning('安装前自动备份没能保存', {
          description: '已继续安装，但本次安装无法一键回到安装前的工作台。',
        })
      }
      if (!io.applyState(toggled.draft)) {
        failReason = 'write'
        return false
      }
      notice = formatLayoutReport(toggled.report, `工作台预设「${plugin?.name ?? s.pluginSlug}」`)
      return true
    })
    if (!committed) return { used: true, ok: false, failReason, notice: null }
    setPreviewSession(null)
    return { used: true, ok: true, failReason: null, notice }
  }

  /** 在调用服务端 installPlugin 前预检预览会话，防止服务端已登记而本地布局无法落盘造成状态撕裂。 */
  const preflightPreviewSession = (): 'changed' | 'all-off' | 'storage' | null => {
    const session = getActivePreviewDraft()
    if (!session || session.pluginSlug !== plugin?.slug || session.mode !== presetMode) {
      return null
    }
    const storage = browserWorkspaceSnapshotStorage()
    if (!storage) return 'storage'
    const io = browserWorkspaceWorkbenchIO(storage)
    const current = io.readCurrentState()
    const currentJson = JSON.stringify(
      current ? normalizeWorkspaceState(current) : { version: 2, activeBoardId: '', boards: [] },
    )
    if (currentJson !== JSON.stringify(normalizeWorkspaceState(session.base))) {
      return 'changed'
    }
    const toggled = applyPreviewToggles({
      draft: session.draft,
      report: session.report,
      base: session.base,
      mode: session.mode,
      disabledWidgetIds,
    })
    return toggled.report.ok ? null : 'all-off'
  }

  // 确认安装：未选站点先提示；否则调安装接口，遇冲突时等用户二次确认
  const handleConfirm = async (acknowledgeConflicts = false) => {
    if (emptySiteSelection) {
      toast.error('请至少选择一个站点', {
        description: "当前未勾选任何站点，全不选不会安装任何内容。",
      })
      return
    }
    if (mode !== 'uninstall' && plugin.kind === 'workspace-preset') {
      const preflightFail = preflightPreviewSession()
      if (preflightFail) {
        const reasonText =
          preflightFail === 'changed'
            ? '工作台在预览期间被改动，请重新打开预览、确认最新布局后再安装。'
            : preflightFail === 'all-off'
              ? '已关闭全部新增模块，本次安装不会改动工作台。'
              : '浏览器存储不可用，工作台布局没能写入。'
        toast.error('未执行安装', { description: reasonText })
        return
      }
    }
    setLoading(true)
    const startedAt = Date.now()
    setElapsedMs(0)
    if (timerRef.current) clearInterval(timerRef.current)
    timerRef.current = setInterval(() => setElapsedMs(Date.now() - startedAt), 100)
    try {
      const effectiveIdentity = identity || getIdentity()
      if (mode !== 'uninstall') {
        // 1. 服务端状态登记与 site-pack 增量写库
        //    bundle 由服务端逐个成员复用同一条安装管道（预检失败即拒绝，无半安装）
        const installOpts =
          selectedUrls || acknowledgeConflicts
            ? {
                ...(selectedUrls ? { selectedSites: Array.from(selectedUrls) } : {}),
                ...(acknowledgeConflicts ? { acknowledgeConflicts: true } : {}),
              }
            : undefined
        const res = await installPlugin(plugin.slug, effectiveIdentity, installOpts)

        // 2. 客户端工作台预设消费（组合包不含 workspace-preset，此分支不会被 bundle 命中）
        //    预览会话有效（用户展开过预览、或点了「采用此布局」）时走快照提交路径：
        //    先抓 install-auto 快照、再写开关过滤后的 draft；会话无效时沿用旧路。
        let presetNotice: { text: string; tone: 'ok' | 'warn' } | null = null
        if (plugin.kind === 'workspace-preset') {
          const committed = commitPreviewSession()
          if (committed.used) {
            if (!committed.ok) {
              const reasonText =
                committed.failReason === 'changed'
                  ? '工作台在预览期间被改动，请重新打开预览、确认最新布局后再安装。'
                  : committed.failReason === 'all-off'
                    ? '已关闭全部新增模块，本次安装不会改动工作台。'
                    : committed.failReason === 'storage'
                      ? '浏览器存储不可用，工作台布局没能写入。'
                      : '工作台布局写入失败，当前工作台未改动。'
              toast.error('插件已登记，但工作台布局没能应用', { description: reasonText })
              return
            }
            presetNotice = committed.notice
          } else if (onApplyPreset) {
            onApplyPreset(plugin.manifest.payload, presetMode)
          }
        }

        // 3. 客户端主题运行时激活（组合包只登记安装，主题需用户在已安装页显式启用）
        if (plugin.kind === 'theme') {
          const payload = plugin.manifest.payload
          setActiveTheme({
            slug: plugin.slug,
            name: plugin.name,
            tokens: payload.tokens,
            accent: payload.accent,
          })
        }

        // 4. 搜索引擎包运行时注册：`!前缀` 直达写入本地运行时并持久化
        if (plugin.kind === 'search-pack') {
          registerSearchPackEngines(plugin.slug, plugin.manifest?.payload?.engines)
        }

        // 5. 组合包内的搜索引擎包成员：逐成员补注册 `!前缀`（尽力而为，失败不阻断安装结果）
        if (plugin.kind === 'bundle') {
          const searchPacks = (plugin.bundleItems ?? []).filter(
            (item) => item.kind === 'search-pack' && item.available,
          )
          await Promise.allSettled(
            searchPacks.map(async (item) => {
              const detail = await fetchPluginDetail(item.slug)
              const engines = detail?.plugin?.manifest?.payload?.engines
              if (engines) registerSearchPackEngines(item.slug, engines)
            }),
          )
        }

        const bundleItems: Array<{ alreadyInstalled?: boolean }> = Array.isArray(res?.applied?.bundleItems)
          ? res.applied.bundleItems
          : []
        const installedCount = bundleItems.filter((item) => !item.alreadyInstalled).length

        /**
         * 成功提示要回答「到底发生了什么」，而不是只说「装好了」。
         * 服务端 `applied.sitesSkipped` 是等价 URL 去重后的跳过数 ——
         * 它正是跨包重复的量化结果（A 包装过、B 包又声明了同一条 URL），
         * 此前这个数字只写进审计日志，用户完全看不到。
         */
        const applied = res?.applied ?? {}
        /**
         * 诚实 toast（A-2）：网址包显式勾选后 0 新增 0 跳过，说明所选 URL 与
         * 当前插件无交集（残留选择/包内容已变），不是「装好了」——报错、不关弹窗、
         * 让用户重新勾选；不走 onSuccess，避免列表刷新掩盖这次空安装。
         * （0 选已在确认前拦截；这里兜住的是非空错选。）
         */
        const explicitSelectionMatchedNothing =
          plugin.kind === 'site-pack' &&
          !res.alreadyInstalled &&
          selectedUrls !== null &&
          (applied.sitesAdded ?? 0) === 0 &&
          (applied.sitesSkipped ?? 0) === 0
        if (explicitSelectionMatchedNothing) {
          toast.error('未安装任何站点', {
            description: "所选站点与当前插件不匹配，请重新勾选后再安装。",
          })
          return
        }
        const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1)
        const sitePackDescription =
          plugin.kind === 'site-pack' && !res.alreadyInstalled
            ? `新增 ${applied.sitesAdded ?? 0} 个站点` +
              ((applied.sitesSkipped ?? 0) > 0 ? `，跳过 ${applied.sitesSkipped} 个已存在` : '') +
              ((applied.categoriesCreated ?? 0) > 0 ? `，新建 ${applied.categoriesCreated} 个分类` : '') +
              ` · 用时 ${elapsedSec}s`
            : undefined

        /**
         * P1-5 邀评：新装 / 升级成功才提示（alreadyInstalled 什么都没新装，
         * 不打扰）；同一插件只提示一次（takeReviewPromptAction 内部记
         * localStorage，提示过返回 null）。入口指向该插件详情页评价区
         *（?tab=reviews 深链），不编造任何评分 / 安装量 / 评论。
         */
        const reviewAction = res.alreadyInstalled
          ? null
          : takeReviewPromptAction(plugin.slug)
        const successOptions = presetNotice
          ? {
              description: `${presetNotice.text}（安装前已自动备份，可在工作台时光机里恢复）`,
            }
          : sitePackDescription
          ? { description: sitePackDescription }
          : plugin.kind === 'bundle' && !res.alreadyInstalled
            ? {
                description:
                  (installedCount > 0
                    ? `已安装 ${installedCount} 个新成员；主题类成员可在「已安装」页启用。`
                    : '所有成员此前均已安装，无需重复引入。') + `用时 ${elapsedSec}s`,
              }
            : res.alreadyInstalled
              ? { description: `未产生重复数据 · 用时 ${elapsedSec}s` }
              : undefined

        toast.success(
          isUpdate
            ? `已更新到 v${plugin.version}！`
            : res.alreadyInstalled
              ? '插件已处于安装状态'
              : plugin.kind === 'bundle'
                ? `组合包「${plugin.name}」处理完成`
                : `成功安装「${plugin.name}」！`,
          reviewAction
            ? {
                ...successOptions,
                duration: REVIEW_PROMPT_DURATION_MS,
                closeButton: true,
                action: reviewAction,
              }
            : successOptions,
        )
      } else {
        // 卸载
        const res = await uninstallPlugin(plugin.slug, effectiveIdentity, removeSites)

        // 若卸载的正是当前生效的主题，回退系统默认（避免卸载未生效主题时误清当前主题）
        if (plugin.kind === 'theme' && getActiveTheme()?.slug === plugin.slug) {
          resetTheme()
        }

        // 卸载搜索引擎包时移除其注册的 `!前缀`；其它类型不涉及客户端注册
        if (plugin.kind === 'search-pack') {
          unregisterSearchPackEngines(plugin.slug)
        }

        // 卸载的是主题/预设/引擎包时根本没有关联站点；以前只要是 removeSites
        // 就写「已清理关联站点」，0 个站点也照报。按实际结果说话。
        const removedSites = res.sitesRemoved ?? 0
        const removedCategories = res.categoriesRemoved ?? 0
        const uninstallDescription =
          removedSites > 0
            ? `已清理关联站点（${removedSites} 个站点已移至回收站）` +
              (removedCategories ? `，并同步删除 ${removedCategories} 个网址分类` : '')
            : removedCategories > 0
              ? `未移除站点，已同步删除 ${removedCategories} 个网址分类`
              : removeSites
                ? '没有需要移除的关联站点'
                : '站点数据已保留在您的实例中'

        toast.success(`已卸载「${plugin.name}」`, { description: uninstallDescription })
        // 批 F B5：弹窗内卸载同样接撤销条：撤销 = 重装直卸前的已装版本
        // （搜索包另重注册引擎；主题不自动重新激活，与启用同口径），
        // 并调 onSuccess 让父级列表刷新回装回的状态。
        pushPluginUndo({
          kind: 'plugin.uninstall',
          label: `已卸载「${plugin.name}」`,
          undo: async () => {
            try {
              const installedRes = await installPlugin(plugin.slug, effectiveIdentity, {
                version: plugin.installedVersion ?? plugin.version,
              })
              if (!installedRes.ok) {
                return { ok: false, message: `撤销失败：请在市场重新安装「${plugin.name}」` }
              }
              if (plugin.kind === 'search-pack') {
                try {
                  const detail = await fetchPluginDetail(plugin.slug)
                  const engines = detail?.plugin?.manifest?.payload?.engines
                  if (engines) registerSearchPackEngines(plugin.slug, engines)
                } catch {
                  // 引擎重注册失败不否定重装本身。
                }
              }
              onSuccess?.()
              return { ok: true }
            } catch (err) {
              return { ok: false, message: `撤销失败：${failureDescription(err)}` }
            }
          },
        })
      }

      onOpenChange(false)
      onSuccess?.()
    } catch (err) {
      // 安装冲突（D 批）：服务端 409 + conflicts 清单时不关弹窗、不报通用失败，
      // 在弹窗内展示清单、由用户决定是否「仍要安装」。
      const status = (err as { status?: number })?.status
      const payload = (err as { payload?: { conflicts?: unknown } })?.payload
      if (
        mode !== 'uninstall' &&
        status === 409 &&
        Array.isArray(payload?.conflicts) &&
        payload.conflicts.length > 0
      ) {
        setConflicts(payload.conflicts as PluginInstallConflict[])
        return
      }
      toast.error(
        mode === 'uninstall' ? '卸载失败' : isUpdate ? '升级失败' : '安装失败',
        failureToastOptions(err, () => void handleConfirm()),
      )
    } finally {
      if (timerRef.current) {
        clearInterval(timerRef.current)
        timerRef.current = null
      }
      setLoading(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <AccessibleDialogContent
        className={`p-4 sm:p-6 ${plugin.kind === 'workspace-preset' && mode !== 'uninstall' ? 'max-w-lg' : 'max-w-md'}`}
        eyebrow={
          <div className="flex items-center gap-2">
            <Badge variant="outline" className="text-xs">
              {pluginKindLabel(plugin.kind)}
            </Badge>
            <span className="text-xs font-mono text-muted-foreground">v{plugin.version}</span>
          </div>
        }
        title={
          mode === 'uninstall'
            ? `确认卸载「${plugin.name}」`
            : `确认${isUpdate ? '更新' : '安装'}「${plugin.name}」`
        }
        description={
          mode === 'uninstall'
            ? '卸载后您可以随时在插件市场重新安装。'
            : isUpdate
              ? '将增量导入新版本内容（等价 URL 去重，不覆盖或删除您已有的数据）：'
              : '请确认以下将要引入的数据变更与生效范围：'
        }
      >

        {/* 详情影响说明 */}
        <div className="py-3 space-y-3">
          {mode !== 'uninstall' ? (
            <>
              {plugin.kind === 'site-pack' && (
                <div className="rounded-xl border border-sky-500/20 bg-sky-500/5 p-4 space-y-2">
                  <div className="flex items-center gap-2 text-sky-700 dark:text-sky-400 font-medium text-xs">
                    <Globe className="w-4 h-4" />
                    <span>增量站点与分类导入</span>
                  </div>
                  <ul className="text-xs text-muted-foreground space-y-1 list-disc list-inside">
                    <li>将新增约 <strong className="text-foreground">{sitePackSiteCount}</strong> 个精选站点</li>
                    <li>将新增约 <strong className="text-foreground">{sitePackCategoryCount}</strong> 个分类导航</li>
                    {/* 跨包重复预览：装第二个包时最需要的一句话，避免「以为装了两百个，实际只多三个」 */}
                    {overlap && overlap.existing > 0 ? (
                      <li>
                        其中 <strong className="text-amber-700 dark:text-amber-400">{overlap.existing}</strong> 个已在您的库中
                        （跨包重复），将自动跳过；<strong className="text-foreground">预计实际新增 {overlap.fresh}</strong> 个
                      </li>
                    ) : overlap ? (
                      <li>
                        这 {overlap.unique} 个站点在您的库中<strong className="text-foreground">都不重复</strong>，
                        安装后将全部新增
                      </li>
                    ) : null}
                    <li>遵循等价 URL 去重原则，绝不覆盖您已存在的同名或同地址站点</li>
                  </ul>

                  {Array.isArray(plugin.manifest?.payload?.sites) && plugin.manifest.payload.sites.length > 0 && (() => {
                    const rawSites = plugin.manifest.payload.sites as Array<{ url: string; title?: string; category?: string }>
                    const currentSelected = selectedUrls ?? new Set(rawSites.map((s) => s.url))
                    return (
                      <details className="pt-1 text-xs">
                        <summary className="cursor-pointer text-sky-700 dark:text-sky-400 font-medium select-none hover:underline">
                          自定义站点勾选（已选 {currentSelected.size} / {rawSites.length}）
                        </summary>
                        <div className="mt-2 max-h-44 overflow-y-auto rounded-lg border border-border/60 bg-background/60 p-2 space-y-1">
                          <div className="flex items-center justify-between pb-1 border-b border-border/40 text-[10px] text-muted-foreground">
                            <button
                              type="button"
                              onClick={() => setSelectedUrls(new Set(rawSites.map((s) => s.url)))}
                              className="min-h-11 min-w-11 inline-flex items-center px-2 hover:text-foreground font-medium"
                            >
                              全选
                            </button>
                            <button
                              type="button"
                              onClick={() => setSelectedUrls(new Set())}
                              className="min-h-11 min-w-11 inline-flex items-center px-2 hover:text-foreground font-medium"
                            >
                              全不选
                            </button>
                          </div>
                          {rawSites.map((s) => {
                            const isChecked = currentSelected.has(s.url)
                            return (
                              <label
                                key={s.url}
                                className="flex items-center gap-2 p-1 rounded hover:bg-muted/50 cursor-pointer text-xs"
                              >
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  onChange={(e) => {
                                    const next = new Set(currentSelected)
                                    if (e.target.checked) next.add(s.url)
                                    else next.delete(s.url)
                                    setSelectedUrls(next)
                                  }}
                                  className="rounded border-border"
                                />
                                <span className="truncate flex-1 text-[11px] text-foreground">{s.title || s.url}</span>
                                {s.category && (
                                  <span className="text-[9px] px-1 py-0.2 rounded bg-muted text-muted-foreground shrink-0">
                                    {s.category}
                                  </span>
                                )}
                              </label>
                            )
                          })}
                        </div>
                      </details>
                    )
                  })()}
                </div>
              )}

              {plugin.kind === 'workspace-preset' && (
                <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-4 space-y-3">
                  <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-400 font-medium text-xs">
                    <LayoutGrid className="w-4 h-4" />
                    <span>工作台看板预设</span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    包含 <strong className="text-foreground">{presetBoardCount}</strong> 个看板布局和{' '}
                    <strong className="text-foreground">{presetWidgetCount}</strong> 个实用小组件。
                  </p>
                  <div className="space-y-1.5 pt-1">
                    <div className="text-xs font-medium text-foreground block">导入模式：</div>
                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => {
                          setPresetMode('append')
                          if (previewOpen) {
                            setDisabledWidgetIds(new Set())
                            void ensurePreview('append')
                          }
                        }}
                        className={`p-2 rounded-lg border text-left transition-all ${
                          presetMode === 'append'
                            ? 'border-emerald-500 bg-emerald-500/10 text-foreground font-medium'
                            : 'border-border text-muted-foreground hover:bg-muted/50'
                        }`}
                      >
                        <div>追加新看板</div>
                        <div className="text-[10px] text-muted-foreground">保留当前工作台</div>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPresetMode('replace')
                          if (previewOpen) {
                            setDisabledWidgetIds(new Set())
                            void ensurePreview('replace')
                          }
                        }}
                        className={`p-2 rounded-lg border text-left transition-all ${
                          presetMode === 'replace'
                            ? 'border-emerald-500 bg-emerald-500/10 text-foreground font-medium'
                            : 'border-border text-muted-foreground hover:bg-muted/50'
                        }`}
                      >
                        <div>覆盖当前工作台</div>
                        <div className="text-[10px] text-muted-foreground">覆盖前自动备份，可在工作台「时光机」里恢复本机布局（跨会话有效）；撤销请用 10 秒撤销条或工作台「时光机」恢复</div>
                      </button>
                    </div>
                  </div>
                  {/* 安装前预览（C 线）：折叠式第三分区，只读芯片网格 + 逐因台账 */}
                  <div className="pt-2 mt-1 border-t border-emerald-500/10">
                    <button
                      type="button"
                      onClick={togglePreviewSection}
                      disabled={loading}
                      aria-expanded={previewOpen}
                      className="min-h-11 w-full inline-flex items-center justify-between px-2 py-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/5 rounded-lg transition-colors disabled:opacity-50"
                    >
                      <span>{previewOpen ? '▾ 收起布局预览' : '▸ 预览此预设在工作台的样子'}</span>
                      <span className="text-[10px] text-muted-foreground font-normal">只读 · 不运行真实小组件</span>
                    </button>
                    {previewOpen && (
                      <div className="pt-2 space-y-2" data-testid="preset-preview">
                        {previewLoading && (
                          <p className="text-xs text-muted-foreground">正在计算预览…</p>
                        )}
                        {previewError && !previewLoading && (
                          <p className="text-xs text-destructive-text">{previewError}</p>
                        )}
                        {previewSession && toggledPreview && !previewLoading && (
                          <>
                            <p className="text-[11px] leading-relaxed text-muted-foreground">
                              {comparingBase ? (
                                <>
                                  正在查看<strong className="text-foreground">当前工作台</strong>：
                                  {previewSession.base.boards.length} 个看板 ·{' '}
                                  {previewSession.base.boards.reduce((n, b) => n + b.widgets.length, 0)} 个模块。
                                  松开 B 键回到预览。
                                </>
                              ) : (
                                <>
                                  {previewSession.mode === 'append' ? '追加模式' : '覆盖模式'}：
                                  声明 {toggledPreview.report.declaredBoards} 板 · 装入{' '}
                                  <strong className="text-foreground">{toggledPreview.report.importedBoards}</strong>{' '}
                                  板（<strong className="text-foreground">{toggledPreview.report.importedWidgets}</strong>{' '}
                                  模块）
                                  {toggledPreview.report.emptiedBoards > 0 &&
                                    ` · ${toggledPreview.report.emptiedBoards} 板被剔空`}
                                  {toggledPreview.report.invalidBoards > 0 &&
                                    ` · ${toggledPreview.report.invalidBoards} 项不是看板结构`}
                                  {toggledPreview.report.droppedWidgets > 0 &&
                                    ` · 丢弃 ${toggledPreview.report.droppedWidgets} 个模块`}
                                  {toggledPreview.report.unknownTypes.length > 0 &&
                                    `（下线类型：${toggledPreview.report.unknownTypes.join('、')}）`}
                                  {!toggledPreview.report.ok && ` · ${toggledPreview.report.reason ?? ''}`}
                                </>
                              )}
                            </p>
                            <p className="text-[11px] text-muted-foreground">
                              按住 <kbd className="px-1 py-0.5 rounded border border-border bg-muted font-mono">B</kbd>{' '}
                              键查看当前工作台对比；逐个勾选可排除本次不装的模块，计数随之同步变化。
                            </p>
                            <ModularPreviewGrid
                              draft={comparingBase ? previewSession.base : toggledPreview.draft}
                              base={previewSession.base}
                              mode={previewSession.mode}
                              disabledWidgetIds={comparingBase ? undefined : disabledWidgetIds}
                              onToggleWidget={comparingBase ? undefined : togglePreviewWidget}
                              onToggleBoard={comparingBase ? undefined : togglePreviewBoard}
                            />
                            <div className="flex items-center justify-end gap-2 pt-1">
                              <button
                                type="button"
                                onClick={() => {
                                  cancelPreviewDraft()
                                  setPreviewSession(null)
                                  setPreviewOpen(false)
                                  setDisabledWidgetIds(new Set())
                                  setComparingBase(false)
                                }}
                                disabled={loading}
                                className="min-h-11 px-4 py-2 text-xs font-medium text-muted-foreground hover:text-foreground rounded-lg border border-border/60 hover:bg-muted/60 transition-colors disabled:opacity-50"
                              >
                                取消预览
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleConfirm()}
                                disabled={loading || !toggledPreview.report.ok}
                                title={
                                  toggledPreview.report.ok
                                    ? '先抓安装前自动备份，再按预览布局写入工作台'
                                    : '已关闭全部新增模块，本次不会改动工作台'
                                }
                                className="min-h-11 px-4 py-2 text-xs font-medium rounded-lg bg-emerald-600 text-white hover:opacity-90 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                              >
                                采用此布局
                              </button>
                            </div>
                            <p className="text-[11px] leading-relaxed text-muted-foreground">
                              采用后先抓一份「安装前自动备份」，再按预览布局写入工作台；逐个关掉的模块不会装入。
                            </p>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {plugin.kind === 'theme' && (
                <div className="rounded-xl border border-violet-500/20 bg-violet-500/5 p-4 space-y-2">
                  <div className="flex items-center gap-2 text-violet-600 dark:text-violet-400 font-medium text-xs">
                    <Palette className="w-4 h-4" />
                    <span>即时主题激活</span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    将应用 {themeTokenCount} 项 CSS 颜色变量
                    {themeAccent ? `，主强调色设为 ${themeAccent}` : ''}。
                  </p>
                </div>
              )}

              {plugin.kind === 'bundle' && (
                <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 p-4 space-y-3">
                  <div className="flex items-center gap-2 text-amber-700 dark:text-amber-400 font-medium text-xs">
                    <Boxes className="w-4 h-4" />
                    <span>
                      组合包：一次登记 {summary?.bundleItemCount ?? plugin.bundleItems?.length ?? 0} 个成员插件
                    </span>
                  </div>
                  {bundleBlocked && (
                    <div className="flex items-start gap-1.5 text-[11px] text-destructive-text">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>部分成员已失效，安装已暂停；可等待作者更新组合包或选择单独安装其余插件。</span>
                    </div>
                  )}
                  {Array.isArray(plugin.bundleItems) && plugin.bundleItems.length > 0 && (
                    <ul className="text-xs text-muted-foreground space-y-1">
                      {plugin.bundleItems.map((item) => (
                        <li key={item.slug} className="flex items-center gap-1.5 min-w-0">
                          {item.available ? (
                            <Check className="w-3 h-3 shrink-0 text-emerald-500" />
                          ) : (
                            <AlertTriangle className="w-3 h-3 shrink-0 text-destructive-text" />
                          )}
                          <span className="text-foreground truncate">{item.name ?? item.slug}</span>
                          <span className="text-[10px] text-muted-foreground shrink-0">
                            {(Object.hasOwn(memberKindLabels, item.kind) ? memberKindLabels[item.kind] : undefined) ?? item.kind}
                          </span>
                          {!item.available && item.reason && (
                            <span className="text-[10px] text-destructive-text shrink-0">{item.reason}</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="text-[11px] text-muted-foreground leading-relaxed">
                    成员按清单顺序复用市场同一条安装管道：站点与搜索引擎立即生效；主题仅登记安装，可在「已安装」页显式启用。
                  </p>
                </div>
              )}
            </>
          ) : (
            <div className="space-y-3">
              {plugin.kind === 'site-pack' && (
                <label className="flex items-start gap-2.5 p-3 rounded-xl border border-border/80 bg-muted/40 cursor-pointer hover:bg-muted/60 transition-colors">
                  <input
                    type="checkbox"
                    checked={removeSites}
                    onChange={(e) => setRemoveSites(e.target.checked)}
                    className="mt-0.5 rounded border-border"
                  />
                  <div className="text-xs space-y-0.5">
                    <span className="font-medium text-foreground block">
                      同时清理该插件带来的站点与分类
                    </span>
                    <span className="text-muted-foreground block text-[11px]">
                      勾选后将软删除来源为本插件的所有站点（移动至回收站，可随时找回恢复），并同步清理对应的专属分类导航。不勾选则保留数据。
                    </span>
                  </div>
                </label>
              )}
              {plugin.kind === 'theme' && (
                <p className="text-xs text-muted-foreground">
                  卸载后系统将自动恢复为您原先的默认外观主题。
                </p>
              )}
              {plugin.kind === 'bundle' && (
                <p className="text-xs text-muted-foreground leading-relaxed">
                  卸载组合包只解除组合关系：<strong className="text-foreground">不会</strong>级联卸载成员插件，也不会删除成员已引入的站点。
                  如需清理，请在「已安装」页逐个处理成员。
                </p>
              )}
            </div>
          )}
        </div>

        {/* 装前安全与数据透明度营养成分表 (Nutrition Label) */}
        {mode !== 'uninstall' && (
          <div className="rounded-xl border border-border/80 bg-muted/30 p-3 space-y-2 text-xs">
            <div className="flex items-center justify-between text-muted-foreground">
              <div className="flex items-center gap-1.5 font-medium text-foreground">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
                <span>安全与隐私透明度 (Nutrition Label)</span>
              </div>
              <span className="text-[10px] px-1.5 py-0.2 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 font-mono">
                100% 声明式沙箱
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2 pt-0.5 text-[11px]">
              <div className="p-2 rounded-lg bg-background/60 border border-border/40 space-y-0.5">
                <span className="text-muted-foreground block text-[10px]">代码执行权限</span>
                <span className="font-medium text-emerald-700 dark:text-emerald-400">零脚本 · 零任意执行</span>
              </div>
              <div className="p-2 rounded-lg bg-background/60 border border-border/40 space-y-0.5">
                <span className="text-muted-foreground block text-[10px]">数据写入作用域</span>
                <span className="font-medium text-foreground">
                  {plugin.kind === 'site-pack'
                    ? '书签分类 (只增不删)'
                    : plugin.kind === 'theme'
                    ? '外观样式变量'
                    : plugin.kind === 'workspace-preset'
                    ? '本地看板布局'
                    : '快捷搜索拦截'}
                </span>
              </div>
            </div>

            {externalDomains.length > 0 && (
              <div className="pt-0.5 space-y-1">
                <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                  <span>涉及外部网络域 ({externalDomains.length})</span>
                  <span className="text-muted-foreground">同源数据沙箱隔离</span>
                </div>
                <div className="flex flex-wrap gap-1 max-h-16 overflow-y-auto">
                  {externalDomains.slice(0, 6).map((domain) => (
                    <span
                      key={domain}
                      className="text-[10px] px-1.5 py-0.2 rounded-md bg-background border border-border/60 text-muted-foreground font-mono"
                    >
                      {domain}
                    </span>
                  ))}
                  {externalDomains.length > 6 && (
                    <span className="text-[10px] px-1.5 py-0.2 rounded-md bg-background border border-border/60 text-muted-foreground">
                      +{externalDomains.length - 6} 更多
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* 安装冲突确认（D 批）：服务端 409 返回的冲突清单，绝不静默覆盖 */}
        {conflicts && mode !== 'uninstall' && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-4 space-y-2">
            <div className="flex items-center gap-2 text-amber-700 dark:text-amber-400 font-medium text-xs">
              <AlertTriangle className="w-4 h-4" />
              <span>检测到与已安装插件的冲突，请确认后再安装</span>
            </div>
            <ul className="text-xs text-muted-foreground space-y-1 list-disc list-inside">
              {conflicts.map((c, i) => (
                <li key={i}>{c.message}</li>
              ))}
            </ul>
            <p className="text-[11px] text-muted-foreground leading-relaxed">
              继续安装会按新插件的声明生效（例如搜索引擎前缀会被顶掉）。你也可以先去「已安装」页卸载对方插件，再回来安装。
            </p>
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                disabled={loading}
                onClick={() => {
                  setConflicts(null)
                  void handleConfirm(true)
                }}
                className="min-h-11 px-4 py-2 text-xs font-medium rounded-lg bg-amber-600 text-white hover:opacity-90 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
              >
                仍要安装
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={() => setConflicts(null)}
                className="min-h-11 px-4 py-2 text-xs font-medium text-muted-foreground hover:text-foreground rounded-lg border border-border/60 hover:bg-muted/60 transition-colors"
              >
                返回修改
              </button>
            </div>
          </div>
        )}

        <DialogFooter className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pt-2">
          {mode === 'uninstall' ? (
            <Link
              href="/marketplace/installed"
              onClick={() => onOpenChange(false)}
              className="text-xs text-muted-foreground hover:text-primary underline underline-offset-2 inline-flex items-center gap-1"
            >
              <span>前往已安装管家 →</span>
            </Link>
          ) : <div />}
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              disabled={loading}
              className="min-h-11 px-4 py-2 text-xs font-medium text-muted-foreground hover:text-foreground rounded-lg border border-border/60 hover:bg-muted/60 transition-colors"
            >
              取消
            </button>
          <button
            type="button"
            onClick={() => void handleConfirm()}
            disabled={loading || emptySiteSelection || conflicts !== null || (mode !== 'uninstall' && bundleBlocked)}
            className={`min-h-11 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg transition-all disabled:opacity-50 disabled:cursor-not-allowed ${
              mode === 'uninstall'
                ? 'bg-destructive text-destructive-foreground hover:opacity-90'
                : 'bg-primary text-primary-foreground hover:opacity-90'
            }`}
          >
            {loading ? (
              <span>
                处理中…
                {elapsedMs >= 200 ? ` ${(elapsedMs / 1000).toFixed(1)}s` : ''}
              </span>
            ) : mode === 'uninstall' ? (
              <>
                <Trash2 className="w-3.5 h-3.5" />
                <span>确认卸载</span>
              </>
            ) : (
              <>
                <Download className="w-3.5 h-3.5" />
                <span>{isUpdate ? '立即平滑升级' : '立即安装'}</span>
              </>
            )}
          </button>
          </div>
        </DialogFooter>
      </AccessibleDialogContent>
    </Dialog>
  )
}
