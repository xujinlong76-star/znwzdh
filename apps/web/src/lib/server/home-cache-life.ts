/**
 * 首页缓存寿命分档（2026-12-18 降级复发根治）。
 *
 * 真实旧错：首页三处 'use cache' 无条件 30/60/600，API 慢（categories
 * 实测 3-6s、单线程排队）致取数超时生成 degraded 兜底/空结果，这份失败
 * 结果被 Next 缓存 60s 再验证、600s 过期，叠加 nginx 强缓存，降级页
 * 持续命中数分钟才自愈。
 *
 * 口径：正常结果守既有 60s 契约（后台改导航 ≤60s 可见）；降级/失败
 * 结果短命 5/5/30——API 恢复后至多约 5s 触发后台再生、30s 硬过期，
 * 不把一次抖动放大成分钟级降级。cacheLife 条件调用为 Next 官方支持
 * 形态（每 invocation 只执行一次，取数后按结果选档）。
 */
export interface HomeCacheLife {
  stale: number;
  revalidate: number;
  expire: number;
}

export function homeCacheLife(failed: boolean): HomeCacheLife {
  return failed
    ? { stale: 5, revalidate: 5, expire: 30 }
    : { stale: 30, revalidate: 60, expire: 600 };
}
