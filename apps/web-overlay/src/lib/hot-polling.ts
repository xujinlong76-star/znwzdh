/**
 * /hot 全网热榜客户端轮询（2026-11-29 真实热榜轮）。
 *
 * 由 2026-11-28 polling 分支（fix/hot-client-polling-2026-11-28）的
 * 30 秒轮询骨架适配而来：取数一路从 fetchTrendingMeta(30) 换成
 * fetchHotlist，调度语义一字不动——
 *  - 挂载时若页面可见即启动 interval，首 tick 在 30 秒后（首帧是 SSR
 *    数据，不立即重取）；切到后台停轮询、回前台立刻补一次再续轮询；
 *  - 成功才换榜；失败静默——旧榜不动、不弹错，下次继续轮询。
 *    degrade() 把失败吞成 null 兜底，靠 onDegraded 标记区分「真取回」
 *    与「失败兜底」，与 hot-view 重试 effect 同口径；fetchHotlist
 *    返回 null（未失败标记却无数据）同样不换榜；
 *  - 请求在途时跳过下一 tick，不叠加；卸载时清 interval、摘监听。
 * 服务端两层缓存与 page.tsx revalidate=300 一律不动。
 *
 * 本模块是纯调度逻辑：定时器 / 可见性 / 监听全部由调用方注入，
 * 因此可在 node 环境单测（仓库 vitest 无 jsdom），hot-view.tsx
 * 只负责把真实浏览器 API 接进来。
 */
import type { DegradedHandler } from './degrade'
import type { HubHotlist } from './server/brief'

/** /hot 全网热榜轮询间隔：30 秒（与 polling 分支方案 C 同值）。 */
export const HOT_HOTLIST_POLL_MS = 30_000

export interface HotlistPollerDeps {
  /** 取全网热榜；失败时调 onDegraded（degrade 兜底语义，返回 null） */
  fetchHotlist: (onDegraded: DegradedHandler) => Promise<HubHotlist | null>
  /** 成功取回时调用（调用方据此换榜，generatedAt 随榜一起换） */
  onUpdate: (hotlist: HubHotlist) => void
  /** 当前页面是否可见（浏览器侧：document.visibilityState === 'visible'） */
  isVisible: () => boolean
  /** 订阅可见性变化（浏览器侧：document.addEventListener('visibilitychange', …)） */
  addVisibilityListener: (listener: () => void) => void
  removeVisibilityListener: (listener: () => void) => void
  /** 可注入的定时器（默认全局 setInterval/clearInterval；测试注入假时钟） */
  setIntervalFn?: (fn: () => void, ms: number) => unknown
  clearIntervalFn?: (id: unknown) => void
  /** 覆盖轮询间隔（默认 HOT_HOTLIST_POLL_MS；测试可缩短） */
  intervalMs?: number
}

/**
 * 启动 /hot 全网热榜轮询，返回停止函数（卸载时调用：清 interval、
 * 摘 visibilitychange 监听、在途请求的结果不再写回）。
 */
export function startHotlistPoller(deps: HotlistPollerDeps): () => void {
  const intervalMs = deps.intervalMs ?? HOT_HOTLIST_POLL_MS
  // 注意：不能写 `deps.clearIntervalFn ?? clearInterval` 再直接调用——
  // 那样局部变量是联合函数类型，调用时要同时满足全局 clearInterval 的
  // 全部重载，unknown 入参会报 TS2769；包一层 lambda 收敛成单一签名。
  const setIntervalFn: (fn: () => void, ms: number) => unknown =
    deps.setIntervalFn ?? ((fn, ms) => setInterval(fn, ms))
  const clearIntervalFn: (id: unknown) => void =
    deps.clearIntervalFn ?? ((id: unknown) => clearInterval(id as number))
  let timer: unknown = null
  let inFlight = false
  let stopped = false

  const poll = (): void => {
    if (stopped || inFlight || !deps.isVisible()) return
    inFlight = true
    let failed = false
    void deps
      .fetchHotlist(() => {
        failed = true
      })
      .then(
        (hotlist) => {
          inFlight = false
          if (!stopped && !failed && hotlist !== null) deps.onUpdate(hotlist)
        },
        () => {
          // degrade() 正常不抛；万一抛了也静默，旧榜不动，下次继续轮询。
          inFlight = false
        },
      )
  }

  const stopTimer = (): void => {
    if (timer !== null) {
      clearIntervalFn(timer)
      timer = null
    }
  }
  const startTimer = (): void => {
    stopTimer()
    timer = setIntervalFn(poll, intervalMs)
  }

  const onVisibilityChange = (): void => {
    if (stopped) return
    if (deps.isVisible()) {
      // 回到前台立刻补一次（后台期间榜可能已重算），再续 30 秒轮询。
      poll()
      startTimer()
    } else {
      stopTimer()
    }
  }

  deps.addVisibilityListener(onVisibilityChange)
  if (deps.isVisible()) startTimer()

  return () => {
    stopped = true
    stopTimer()
    deps.removeVisibilityListener(onVisibilityChange)
  }
}
