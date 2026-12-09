/**
 * 插件市场撤销入口（批 F B5，协调者裁决形态）。
 *
 * 形态裁决：不另建一套 toast 撤销体系。全局撤销条 UndoBar（components/undo-bar.tsx）
 * 已实现且刻意不用 toast（layout.tsx:304 挂载说明），调用方此前只覆盖收藏/分类/
 * 书签导入；插件市场操作无一接入。本模块是插件市场侧接入 UndoBar 的唯一入口：
 * 各 destructive 操作成功后调 pushPluginUndo，把真实逆操作（重装 / 重新启用 /
 * 审核通过恢复上架）以 UndoEntry 形式压进全局栈；撤销条上的「撤销」按钮与
 * 全局 Ctrl+Z（hooks/use-global-undo.ts 的 undoLast）共用同一条目，8 秒窗口
 * 内点撤销即执行逆操作。
 *
 * 约定：
 *  - 逆操作必须是真实的：调回同一服务端接口并校验返回（如重装 success、
 *    下架撤销后 status 回到 published），只报 toast 不算撤销；
 *  - 单 flight：同一条目重复执行只跑一次逆操作（撤销条按钮与 Ctrl+Z 各自
 *    pop，正常路径本就只跑一次；守卫防的是闭包被两路同时拿到）；
 *  - 失败可重试：逆操作失败不锁死，下一次执行仍可跑（条目已 pop 时重试
 *    口径由调用方另给，如失败 toast 的「重试」）；
 *  - 不碰 installed/page.tsx 的停用撤销（批 E K15 的 sonner action，本线
 *    范围外）；删除评价不可逆（服务端 DELETE，无恢复接口），不接。
 */

import {
  UNDO_WINDOW_MS,
  newUndoBatchId,
  newUndoId,
  pushGlobalUndo,
  type UndoEntry,
} from './undo-stack'

/** 本线实际压栈的 kind（undo-stack.ts 的 UndoableKind 子集）。 */
export type PluginUndoKind =
  | 'plugin.uninstall'
  | 'plugin.rollback'
  | 'plugin.version-install'
  | 'plugin.delist'
  | 'plugin.quarantine'

/**
 * 插件撤销条副标题：UndoBar 默认文案含「回收站保留 30 天」，那是收藏的
 * 持久恢复口径；插件撤销没有回收站兜底，条目必须自带副标题，不许冒用。
 */
export const PLUGIN_UNDO_SUBLABEL = '8 秒内可撤销 · Ctrl+Z 也可以'

export type UndoResult = { ok: boolean; message?: string }

export interface PluginUndoOptions {
  kind: PluginUndoKind
  /** 条上显示的人话，如 `已卸载「XX」` */
  label: string
  /** 缺省用 PLUGIN_UNDO_SUBLABEL；不要传收藏的回收站文案 */
  sublabel?: string
  /** 真实逆操作：成功返回 { ok: true }，失败返回 { ok: false, message } */
  undo: () => Promise<UndoResult>
}

/**
 * 纯构造：不碰全局单例，供单元测试直接断言条目形状（kind/label/窗口）。
 * 调用方不要直接 push 自己造的条目，走 pushPluginUndo。
 */
export function buildPluginUndoEntry(options: PluginUndoOptions): UndoEntry {
  const now = Date.now()
  return {
    id: newUndoId(),
    batchId: newUndoBatchId(),
    kind: options.kind,
    label: options.label,
    sublabel: options.sublabel ?? PLUGIN_UNDO_SUBLABEL,
    createdAt: now,
    expiresAt: now + UNDO_WINDOW_MS,
    count: 1,
    undo: guardPluginUndo(options.undo),
  }
}

/**
 * 单 flight 守卫：成功执行一次后再次调用直接返回成功，不再重跑逆操作；
 * 失败（ok:false 或抛错）不锁死，允许下一次调用重试。
 * 抛错统一收敛成 { ok: false, message }，不向调用方抛。
 */
export function guardPluginUndo(
  undo: () => Promise<UndoResult>,
): () => Promise<UndoResult> {
  let done = false
  let running: Promise<UndoResult> | null = null
  return async () => {
    if (done) return { ok: true, message: '已撤销' }
    if (running) return running
    running = (async () => {
      try {
        const result = await undo()
        if (result.ok) done = true
        return result
      } catch (err) {
        return {
          ok: false,
          message: err instanceof Error ? err.message : '撤销失败',
        }
      } finally {
        running = null
      }
    })()
    return running
  }
}

/** 插件市场 destructive 操作的唯一入栈口：构造条目并压进全局撤销栈。 */
export function pushPluginUndo(options: PluginUndoOptions): UndoEntry {
  return pushGlobalUndo(buildPluginUndoEntry(options))
}
