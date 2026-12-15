/**
 * /drama 页共享取数：真榜单 + 开播日历（三路 live，P2-4 后 /drama 页不再使用，
 * 仅保留作回退/调试与其它调用方；不要删除）。
 *
 * 两个区块（榜单区、日历区）与页内搜索共用同一份数据：模块级缓存保证
 * 同一页只拉一次（首个调用者触发 fetch，其余复用同一个 promise）。
 * 状态机与日历区老口径一致：loading / failed / ready；失败不挂页，
 * 各自区块只留一行说明。
 *
 * 重试（2026-12-10 58q8 巡检修复）：每个状态都带 reload——失效该 URL
 * 的模块缓存、回到 loading、推进 attempt 让 effect 真的重发请求。
 * 修复前没有 reload 出口：failed 后 effect 依赖 [url] 不再变化，请求
 * 永不重发，失败区只有「刷新页面再试」文案、没有可点的重试按钮，
 * 用户点了没反应。reload 写进 DramaDataState 类型层，漏绑在编译期就红。
 */
import { useCallback, useEffect, useState } from "react";
import type {
  DramaCalendarResponse,
  DramaRankingsResponse,
} from "@/lib/rest-contracts.generated";
import type { DramaUnifiedResponse } from "@/lib/drama-unified";

export type DramaDataState<T> = (
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "ready"; data: T }
) & {
  /** 原地重试：失效缓存并重发请求（失败区与空快照区的重试按钮绑它）。 */
  reload: () => void;
};

const cache = new Map<string, Promise<unknown>>();
// 榜单/日历是每 30 秒级更新的数据：成功结果只缓存一小段时间，离开页面再回来
// 能拿到新数据；此前永久缓存要硬刷新才更新，列表陈旧。同会话内并发挂载仍共享同一请求。
const CACHE_TTL_MS = 30_000;

/**
 * 失效某 URL 的模块缓存：下一次 fetchDramaJsonOnce 必发新请求。
 * reload 用它保证重试不吃 30 秒 TTL 内的旧成功结果（空快照重试同理）。
 */
export function invalidateDramaDataCache(url: string): void {
  cache.delete(url);
}

/**
 * 同 URL 并发去重的取数核心（导出供守卫测试钉死缓存/重发语义）。
 * 失败的 promise 不缓存；成功按 TTL 失效。
 */
export function fetchDramaJsonOnce<T>(url: string): Promise<T> {
  const hit = cache.get(url) as Promise<T> | undefined;
  if (hit) return hit;
  const promise = fetch(url, { headers: { Accept: "application/json" } }).then(
    async (res) => {
      if (!res.ok) { /* 响应体无需读取：释放 keep-alive 连接，避免 networkidle 卡死；取消失败说明连接已断开，可忽略 */
          void res.body?.cancel().catch(() => { /* 连接已断开，无需处理 */ }); throw new Error(`HTTP ${res.status}`); }
      return (await res.json()) as T;
    },
  );
  // 失败的 promise 不缓存：下次挂载可重试。
  promise.catch(() => {
    if (cache.get(url) === promise) cache.delete(url);
  });
  // 成功后按 TTL 失效：只删仍属于自己的那一项，避免误删后来覆盖的新请求。
  promise.then(() => {
    setTimeout(() => {
      if (cache.get(url) === promise) cache.delete(url);
    }, CACHE_TTL_MS).unref?.();
  }).catch(() => { /* 失败分支上面已清理，这里仅避免 then 链未处理拒绝 */ });
  cache.set(url, promise);
  return promise;
}

type InternalState<T> =
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "ready"; data: T };

function useDramaData<T>(url: string, initial?: T | null): DramaDataState<T> {
  // SSR 已带数据时直接 ready（/drama 首屏真内容，不再空壳等客户端取数）；
  // reload 仍可强制重拉。initial 为 null/undefined 走原 loading 取数。
  const [state, setState] = useState<InternalState<T>>(
    initial ? { kind: "ready", data: initial } : { kind: "loading" },
  );
  const [attempt, setAttempt] = useState(0);
  const reload = useCallback(() => {
    invalidateDramaDataCache(url);
    setState({ kind: "loading" });
    setAttempt((a) => a + 1);
  }, [url]);
  useEffect(() => {
    if (initial && attempt === 0) return;
    let alive = true;
    fetchDramaJsonOnce<T>(url)
      .then((data) => {
        if (alive) setState({ kind: "ready", data });
      })
      .catch(() => {
        if (alive) setState({ kind: "failed" });
      });
    return () => {
      alive = false;
    };
  }, [url, attempt]);
  return { ...state, reload };
}

/** 搜短剧真榜单（三榜快照）：/drama 榜单区 + 页内搜索语料共用。 */
export function useDramaRankings(): DramaDataState<DramaRankingsResponse> {
  return useDramaData<DramaRankingsResponse>("/api/hub/drama/rankings");
}

/** 开播日历（预约榜快照）：/drama 日历区 + 页内搜索语料共用。 */
export function useDramaCalendar(): DramaDataState<DramaCalendarResponse> {
  return useDramaData<DramaCalendarResponse>("/api/hub/drama/calendar");
}

/**
 * 统一数据（2026-11-30 短剧重构 P2-4）：/drama 页的唯一数据源。
 * 构建时清洗产物 data/dist/dramas.unified.json 的每日快照（经 BFF 转发），
 * 与三路 live 同一套取数状态机；失败不挂页，各区只留一行说明。
 */
export function useDramaUnified(
  initial?: DramaUnifiedResponse | null,
): DramaDataState<DramaUnifiedResponse> {
  return useDramaData<DramaUnifiedResponse>("/api/hub/drama/unified", initial);
}
