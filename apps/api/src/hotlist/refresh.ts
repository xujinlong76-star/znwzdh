/**
 * 热榜刷新：逐源低频拉取 → 解析 → 整表替换缓存。
 *
 * 失败口径（与链接巡检一致）：单源失败只标该源 failed 并保留上次成功
 * 的条目，绝不清空、绝不让一个源拖垮整轮；刷新本身不抛错，
 * 结果以 summary 形式回给任务/日志。
 */
import { guardedFetch } from "@navhub/ai";
import type { AppContext } from "../context.ts";
import { HOTLIST_SOURCES, HOTLIST_TRUSTED_HOSTS, type HotlistSourceDef } from "./sources.ts";

export type HotlistFetch = (
  url: string,
  headers: Record<string, string>,
) => Promise<{ status: number; body: string }>;

/**
 * 生产取数：走站内统一的 SSRF 安全抓取（与 health_check 同一套 guard 配置）。
 *
 * U-284：只对热榜源注册表里写死的六个精确主机名跳过 DNS-IP 校验
 * （出口网关合成地址 198.18.246.x 否则全拦）；协议/端口/凭证/超时/
 * 响应体上限与重定向逐跳校验全部保留。drama 三任务共用本入口，但其
 * 取数主机（www.soduanju.com、www.zongyimi.com）不在此白名单内，
 * 仍会被拦，需另行裁决是否纳入。
 */
export function makeGuardedHotlistFetch(ctx: AppContext): HotlistFetch {
  return async (url, headers) => {
    const res = await guardedFetch(url, { ...ctx.config.fetch, trustedHosts: HOTLIST_TRUSTED_HOSTS }, { headers });
    return { status: res.status, body: res.body };
  };
}

export interface HotlistRefreshEntry {
  source: string;
  ok: boolean;
  items?: number;
  error?: string;
  /** 本轮实际尝试次数（1 = 首轮即成功；>1 说明命中瞬断后重试恢复） */
  attempts: number;
}

/**
 * 单源重试间隔（毫秒）：首轮失败后 1 秒、再失败后 2 秒，共最多 3 次尝试。
 *
 * 为什么需要：2026-12-03 20:00–12-04 01:00 六批里百度/抖音/B站反复 stale，
 * 22:00 批甚至 0/6 全灭，但 02:23 批又 5/6 全 ok——失败是共享出站路径
 * （8.8.8.8 UDP DNS / egress 代理 / 本机负载）的瞬断，不是单源上游改版
 * （探针走生产同款 guardedFetch 路径 15/15 成功）。旧逻辑一次失败就让
 * 该源 stale 整整一小时；重试只对瞬断生效，持续失败仍记 failed、保留旧缓存。
 */
export const HOTLIST_RETRY_DELAYS_MS: readonly number[] = [1000, 2000];

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export interface HotlistRefreshSummary {
  at: number;
  entries: HotlistRefreshEntry[];
  okCount: number;
}

export async function refreshHotlistSource(
  ctx: AppContext,
  def: HotlistSourceDef,
  fetchImpl: HotlistFetch,
  now: number,
  retryDelaysMs: readonly number[] = HOTLIST_RETRY_DELAYS_MS,
): Promise<HotlistRefreshEntry> {
  // 配置类错误（未配端点、知乎缺密钥）不重试：重试也一定失败，且缺密钥时
  // 根本不应发请求（fail-closed）。取数/解析阶段的失败才进重试循环。
  let headers: Record<string, string>;
  try {
    if (!def.endpoint || !def.parse) throw new Error("源未配置采集端点");
    // headers 可能是工厂函数（知乎：每次请求现算 Bearer + 秒级时间戳）；缺密钥时
    // 工厂抛错，落入本函数已有的 try/catch → 记 failed、保留旧缓存，不发匿名请求。
    headers = typeof def.headers === "function" ? def.headers() : (def.headers ?? {});
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await ctx.repo.markHotlistSourceFailed(def.id, message, now).catch(() => {
      // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
    });
    return { source: def.id, ok: false, error: message, attempts: 1 };
  }
  let lastError = "";
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt++) {
    try {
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
      return { source: def.id, ok: true, items: items.length, attempts: attempt + 1 };
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      if (attempt < retryDelaysMs.length) await sleep(retryDelaysMs[attempt] ?? 0);
    }
  }
  await ctx.repo.markHotlistSourceFailed(def.id, lastError, now).catch(() => {
    // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
  });
  return { source: def.id, ok: false, error: lastError, attempts: retryDelaysMs.length + 1 };
}

/** 全源刷新（并行；单源最长受 guard 超时约束，整轮不会被某个源拖死） */
export async function refreshHotlist(
  ctx: AppContext,
  opts: { fetchImpl?: HotlistFetch; now?: number; retryDelaysMs?: readonly number[] } = {},
): Promise<HotlistRefreshSummary> {
  const now = opts.now ?? Date.now();
  const fetchImpl = opts.fetchImpl ?? makeGuardedHotlistFetch(ctx);
  const covered = HOTLIST_SOURCES.filter((s) => s.covered);
  const entries = await Promise.all(
    covered.map((def) => refreshHotlistSource(ctx, def, fetchImpl, now, opts.retryDelaysMs)),
  );
  return { at: now, entries, okCount: entries.filter((e) => e.ok).length };
}
