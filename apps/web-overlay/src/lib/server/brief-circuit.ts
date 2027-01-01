/**
 * /brief 取数失败熔断（2026-12-29 方案 A，纯模块无 next/cache 依赖）。
 *
 * 背景：三 cached loader 旧口径双层重试（内层 'use cache' 两枪抛错 →
 * 外层 catch 再直取两枪），hub 故障时每 loader 最坏 40.5s，失败不进
 * 缓存又无熔断，每请求重走全程。熔断后首失败最坏 20.25s（内层两枪），
 * 30s 窗内直接降级 null、~0s 返回；恢复延迟 ≤30s（简报日更可接受，
 * 勿拉长到 60s+，窗内爬虫可能命中 noindex 兜底）。
 *
 * 语义：只存 key→失败到期戳，不存数据——降级结果不进 'use cache'/
 * HTTP 缓存，「不缓存降级页」不变量保留。窗内未到期直接 return null
 * 且不调用 load（关键：只在 catch 查熔断没用，内层失败不进
 * 'use cache'，每请求仍会重打内层两枪）。load 抛错或返回 null 设
 * 到期 now()+30s 并 return null；成功清 key 并返回。
 *
 * 不做 half-open 单探针锁：冷启动并发（metadata+BriefBody 同 key）
 * 若锁探针，后到者会误拿 null（metadata 可能误 noindex 而正文成功）；
 * 窗过期瞬间并发探活靠 hub 单飞（hub.ts 同 path+timeout 同键）合并。
 * per-process 口径：多实例各熔断，最坏每进程各探活一次。
 */
export const BRIEF_CIRCUIT_MS = 30_000

export interface BriefCircuit {
  run<T>(key: string, load: () => Promise<T>): Promise<T | null>
}

export function createBriefCircuit(now: () => number = Date.now): BriefCircuit {
  const untilByKey = new Map<string, number>()
  return {
    async run<T>(key: string, load: () => Promise<T>): Promise<T | null> {
      const until = untilByKey.get(key)
      if (until !== undefined && now() < until) return null
      try {
        const result = await load()
        if (result === null || result === undefined) {
          untilByKey.set(key, now() + BRIEF_CIRCUIT_MS)
          return null
        }
        untilByKey.delete(key)
        return result
      } catch {
        untilByKey.set(key, now() + BRIEF_CIRCUIT_MS)
        return null
      }
    },
  }
}
