/**
 * 热榜刷新：逐源低频拉取 → 解析 → 整表替换缓存。
 *
 * 失败口径（与链接巡检一致）：单源失败只标该源 failed 并保留上次成功
 * 的条目，绝不清空、绝不让一个源拖垮整轮；刷新本身不抛错，
 * 结果以 summary 形式回给任务/日志。
 */
import { defineTrustedHosts, guardedFetch } from "@navhub/ai";
import type { AppContext } from "../context.ts";
import { HOTLIST_SOURCES, HOTLIST_TRUSTED_HOSTS, type HotlistSourceDef } from "./sources.ts";

export type HotlistFetch = (
  url: string,
  headers: Record<string, string>,
) => Promise<{ status: number; body: string }>;

/**
 * 生产取数：走站内统一的 SSRF 安全抓取（与 health_check 同一套 guard 配置）。
 *
 * U-284：只对注册表里写死的精确主机名放宽 DNS-IP 校验
 * （出口网关合成地址 198.18.246.x 否则全拦）；协议/端口/凭证/超时/
 * 响应体上限与重定向逐跳校验全部保留。drama 三任务共用本入口，其
 * 取数主机（www.soduanju.com、www.zongyimi.com）已于 2026-12-10
 * 裁决纳入同一白名单（sources.ts 的 DRAMA_TRUSTED_HOSTS，搜短剧
 * 主机从代码常量派生）；修复前两主机被拦、三任务快照恒空。
 *
 * 2026-12-05（R67）：白名单语义已收紧——信任主机仍做 DNS 解析与 IP 校验，
 * 仅豁免 198.18/15 一段，并保留连接级 pinning；“绝不用于用户可控 URL”
 * 由 defineTrustedHosts 的品牌类型在编译期约束，全仓唯一合法调用方即此处。
 */
export function makeGuardedHotlistFetch(ctx: AppContext): HotlistFetch {
  return async (url, headers) => {
    const res = await guardedFetch(url, { ...ctx.config.fetch, trustedHosts: defineTrustedHosts(HOTLIST_TRUSTED_HOSTS) }, { headers });
    return { status: res.status, body: res.body };
  };
}

export interface HotlistRefreshEntry {
  source: string;
  ok: boolean;
  items?: number;
  error?: string;
}

export interface HotlistRefreshSummary {
  at: number;
  entries: HotlistRefreshEntry[];
  okCount: number;
}

/**
 * 刷新单个热榜源：取数、解析、替换缓存；失败记 failed 并保留旧缓存，不抛错。
 * @param ctx 应用上下文
 * @param def 热榜源定义
 * @param fetchImpl 取数实现
 * @param now 当前时间戳
 * @returns 该源的刷新结果
 */
export async function refreshHotlistSource(
  ctx: AppContext,
  def: HotlistSourceDef,
  fetchImpl: HotlistFetch,
  now: number,
): Promise<HotlistRefreshEntry> {
  try {
    if (!def.endpoint || !def.parse) throw new Error("源未配置采集端点");
    // headers 可能是工厂函数（知乎：每次请求现算 Bearer + 秒级时间戳）；缺密钥时
    // 工厂抛错，落入本函数已有的 try/catch → 记 failed、保留旧缓存，不发匿名请求。
    const headers = typeof def.headers === "function" ? def.headers() : (def.headers ?? {});
    const res = await fetchImpl(def.endpoint, headers);
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
    let json: unknown;
    try {
      json = JSON.parse(res.body);
    } catch {
      throw new Error("响应不是合法 JSON");
    }
    const items = def.parse(json);
    await ctx.repo.replaceHotlistSource(def.id, items, now);
    return { source: def.id, ok: true, items: items.length };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await ctx.repo.markHotlistSourceFailed(def.id, message, now).catch(() => {
      // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
    });
    return { source: def.id, ok: false, error: message };
  }
}

/** 全源刷新（并行；单源最长受 guard 超时约束，整轮不会被某个源拖死） */
export async function refreshHotlist(
  ctx: AppContext,
  opts: { fetchImpl?: HotlistFetch | undefined; now?: number; signal?: AbortSignal } = {},
): Promise<HotlistRefreshSummary> {
  const now = opts.now ?? Date.now();
  const fetchImpl = opts.fetchImpl ?? makeGuardedHotlistFetch(ctx);
  const covered = HOTLIST_SOURCES.filter((s) => s.covered);
  // 停机信号已到时不再开新源：已在途的单源受 guard 超时约束会自行结束，
  // 未开的源如实记失败（保留旧缓存），整轮快速收尾而不是等每个源超时。
  const entries = await Promise.all(
    covered.map((def) =>
      opts.signal?.aborted
        ? Promise.resolve<HotlistRefreshEntry>({ source: def.id, ok: false, error: "停机中止，未开始抓取" })
        : refreshHotlistSource(ctx, def, fetchImpl, now),
    ),
  );
  return { at: now, entries, okCount: entries.filter((e) => e.ok).length };
}
