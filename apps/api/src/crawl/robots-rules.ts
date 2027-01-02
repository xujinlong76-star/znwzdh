/**
 * robots.txt 规则集缓存与按 path 判定（P1-2 线A）。
 *
 * 背景：site-probe 的旧缓存按 origin 只存一个 disallowed 布尔——首个被判
 * path 的结论被套用到整站所有 path（先判 /allowed 得 false，/private/
 * 也被放行）。探活场景每站只探一个 URL 没暴露问题，采集按 path 逐条
 * 判定时这是合规漏洞。本模块把缓存升级为「解析后规则集按 origin 缓存
 * 1h、按 path 判定」，site-probe 与采集执行器共用同一缓存与同一解析口径。
 *
 * 判定分级（采集口径，探活侧映射见 site-probe）：
 *   - 200 且有正文 → 解析规则集，按 path 判 allowed/disallowed；
 *   - 4xx（无 robots.txt）→ allowed（RFC 9309：4xx 视为无限制）；
 *   - 5xx / 超时 / 网络错误 → skip（本轮跳过该 host，下轮重试）：
 *     采集源是运营登记的，读不到 robots 时既不误抓也不永久放弃；
 *   - SSRF 拦截 → skip 且 reason=ssrf_blocked（目标本身不可达，
 *     执行器据此把任务置 hold_for_review，而不是当普通跳过反复重试）。
 *
 * 解析口径与旧 isRobotsDisallowed 一致（探活行为不变）：
 * 适用组 = User-agent 为 `*` 或含 navhubbot 的组（多组规则合并）；
 * 最长前缀匹配获胜，Allow/Disallow 同长时 Disallow 获胜；
 * 空 Disallow 表示允许一切；含 * / $ 的规则按字面缀比对（宁可漏判
 * 一条花哨规则，也不把正常路径误判为禁抓）。
 */
import { guardedFetch, SsrfBlockedError, type FetchGuardOptions } from "@navhub/ai";

/** 规则集缓存时长：与旧探活缓存一致（1 小时）。 */
export const ROBOTS_RULES_CACHE_TTL_MS = 60 * 60 * 1000;
/** robots 不可用（5xx/网络错误）的短缓存：避免一轮内对同一 host 反复试探。 */
export const ROBOTS_UNAVAILABLE_CACHE_TTL_MS = 5 * 60 * 1000;
/** robots.txt 抓取超时：比探活的 2.5s 宽一档，采集不赶同步响应。 */
export const ROBOTS_FETCH_TIMEOUT_MS = 5_000;

export interface RobotsRules {
  allow: string[];
  disallow: string[];
  /** 适用组声明的 Crawl-delay（毫秒）；未声明为 null。 */
  crawlDelayMs: number | null;
}

/**
 * 解析 robots.txt 为适用规则集（NavHubBot 口径：认 `*` 与含 navhubbot 的组）。
 * 纯函数，便于契约测试。
 */
export function parseRobotsRules(robotsTxt: string): RobotsRules {
  const allow: string[] = [];
  const disallow: string[] = [];
  let crawlDelayMs: number | null = null;
  let pendingAgents: string[] = [];
  let groupApplies = false;
  let groupHasRule = false;
  const flushGroup = () => {
    if (pendingAgents.length > 0) {
      groupApplies = pendingAgents.some(
        (ua) => ua === "*" || ua.toLowerCase().includes("navhubbot"),
      );
      groupHasRule = false;
    }
  };
  for (const rawLine of robotsTxt.split(/\r?\n/)) {
    const line = rawLine.split("#")[0]?.trim() ?? "";
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const field = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (field === "user-agent") {
      if (pendingAgents.length > 0 && groupHasRule) {
        // 上一组已有规则：新 User-agent 行开启新组
        pendingAgents = [value.toLowerCase()];
        groupHasRule = false;
        groupApplies = pendingAgents.some(
          (ua) => ua === "*" || ua.toLowerCase().includes("navhubbot"),
        );
      } else {
        pendingAgents.push(value.toLowerCase());
      }
      continue;
    }
    if (field === "allow" || field === "disallow" || field === "crawl-delay") {
      flushGroup();
      if (!groupApplies) continue;
      groupHasRule = true;
      if (field === "crawl-delay") {
        const seconds = Number(value);
        if (Number.isFinite(seconds) && seconds >= 0) {
          // 多组声明时取最大（最礼貌口径）
          crawlDelayMs = Math.max(crawlDelayMs ?? 0, Math.round(seconds * 1000));
        }
        continue;
      }
      if (!value) continue; // 空规则：Disallow 空 = 允许，Allow 空无意义
      if (field === "allow") allow.push(value);
      else disallow.push(value);
    }
  }
  return { allow, disallow, crawlDelayMs };
}

/** 按规则集判 path 是否禁抓：最长匹配获胜，同长 Disallow 获胜，无匹配允许。 */
export function isPathDisallowedByRules(rules: RobotsRules, path: string): boolean {
  const targetPath = path || "/";
  let bestAllow = -1;
  let bestDisallow = -1;
  for (const rule of rules.allow) {
    if (targetPath.startsWith(rule)) bestAllow = Math.max(bestAllow, rule.length);
  }
  for (const rule of rules.disallow) {
    if (targetPath.startsWith(rule)) bestDisallow = Math.max(bestDisallow, rule.length);
  }
  if (bestDisallow < 0) return false;
  return bestDisallow >= bestAllow;
}

/**
 * robots.txt 纯解析判定（兼容旧 site-probe 导出签名）。
 * @param robotsTxt robots.txt 全文
 * @param path 待判路径（pathname）
 */
export function isRobotsDisallowed(robotsTxt: string, path: string): boolean {
  return isPathDisallowedByRules(parseRobotsRules(robotsTxt), path);
}

export type RobotsVerdictKind = "allowed" | "disallowed" | "skip";

export interface RobotsVerdict {
  verdict: RobotsVerdictKind;
  /** skip/disallowed 的可读原因（进任务 last_error / 源 last_error） */
  reason: string;
  /** 适用组 Crawl-delay（毫秒）；执行器限速取 max(配置间隔, 本值) */
  crawlDelayMs: number | null;
}

type CacheEntry =
  | { outcome: "rules"; rules: RobotsRules; expiresAt: number }
  | { outcome: "none"; expiresAt: number }
  | { outcome: "unavailable"; reason: string; expiresAt: number };

/** 规则集缓存上限：长驻进程持续探活/采集不同 origin，过期条目不淘汰会
 * 让内存随历史 origin 数单调增长（单条规则集可达数十 KB）。封顶 1000，
 * 写入前先清过期、仍超限按插入序 FIFO 淘汰最旧。 */
export const ROBOTS_CACHE_MAX_ENTRIES = 1000;

const robotsCache = new Map<string, CacheEntry>();

function pruneRobotsCache(now: number): void {
  if (robotsCache.size < ROBOTS_CACHE_MAX_ENTRIES) return;
  for (const [key, entry] of robotsCache) {
    if (now >= entry.expiresAt) robotsCache.delete(key);
  }
  while (robotsCache.size >= ROBOTS_CACHE_MAX_ENTRIES) {
    const oldest = robotsCache.keys().next().value;
    if (oldest === undefined) break;
    robotsCache.delete(oldest);
  }
}

type RobotsFetchFn = (
  origin: string,
  options: { fetchOptions: Partial<FetchGuardOptions>; signal?: AbortSignal },
) => Promise<{ status: number; body: string }>;

let robotsFetchOverride: RobotsFetchFn | null = null;

/** 仅测试用：注入假 robots 抓取（返回状态码+正文，或抛错模拟网络失败）。 */
export function setRobotsFetchForTests(fn: RobotsFetchFn | null): void {
  robotsFetchOverride = fn;
}

/** 仅测试用：清空规则集缓存。 */
export function resetRobotsRulesCacheForTests(): void {
  robotsCache.clear();
}

async function defaultRobotsFetch(
  origin: string,
  options: { fetchOptions: Partial<FetchGuardOptions>; signal?: AbortSignal },
): Promise<{ status: number; body: string }> {
  const res = await guardedFetch(
    origin + "/robots.txt",
    {
      timeoutMs: ROBOTS_FETCH_TIMEOUT_MS,
      maxBytes: 64 * 1024,
      maxRedirects: 3,
      ...options.fetchOptions,
    },
    { accept: "text/plain", signal: options.signal },
  );
  return { status: res.status, body: res.body };
}

async function loadRobotsEntry(
  origin: string,
  options: { fetchOptions: Partial<FetchGuardOptions>; signal?: AbortSignal; now: number },
): Promise<CacheEntry> {
  const cached = robotsCache.get(origin);
  if (cached && options.now < cached.expiresAt) return cached;
  const fetchFn = robotsFetchOverride ?? defaultRobotsFetch;
  let entry: CacheEntry;
  try {
    const res = await fetchFn(origin, options);
    if (res.status >= 200 && res.status < 300 && res.body) {
      entry = {
        outcome: "rules",
        rules: parseRobotsRules(res.body),
        expiresAt: options.now + ROBOTS_RULES_CACHE_TTL_MS,
      };
    } else if (res.status >= 400 && res.status < 500) {
      // 4xx = 无 robots.txt = 无限制（RFC 9309）
      entry = { outcome: "none", expiresAt: options.now + ROBOTS_RULES_CACHE_TTL_MS };
    } else if (res.status >= 500) {
      entry = {
        outcome: "unavailable",
        reason: `robots.txt 返回 HTTP ${res.status}，本轮跳过该 host`,
        expiresAt: options.now + ROBOTS_UNAVAILABLE_CACHE_TTL_MS,
      };
    } else {
      // 2xx 空正文/其它状态：按无 robots 处理（无规则可判）
      entry = { outcome: "none", expiresAt: options.now + ROBOTS_RULES_CACHE_TTL_MS };
    }
  } catch (err) {
    if (err instanceof SsrfBlockedError) {
      entry = {
        outcome: "unavailable",
        reason: "ssrf_blocked: robots.txt 抓取被 SSRF 防护拦截",
        expiresAt: options.now + ROBOTS_UNAVAILABLE_CACHE_TTL_MS,
      };
    } else {
      entry = {
        outcome: "unavailable",
        reason: `robots.txt 抓取失败（${err instanceof Error ? err.message : String(err)}），本轮跳过该 host`,
        expiresAt: options.now + ROBOTS_UNAVAILABLE_CACHE_TTL_MS,
      };
    }
  }
  // 同 origin 刷新时先删旧键，让插入序反映最近写入（FIFO 淘汰口径）
  robotsCache.delete(origin);
  pruneRobotsCache(options.now);
  robotsCache.set(origin, entry);
  return entry;
}

/**
 * 判某 URL 是否可抓（采集口径三态）。
 * 非法 URL 返回 skip（执行器入队前已校验，这里兜底不放行）。
 */
export async function getRobotsVerdict(
  url: string,
  options: { fetchOptions?: Partial<FetchGuardOptions>; signal?: AbortSignal; now?: number } = {},
): Promise<RobotsVerdict> {
  let origin: string;
  let path: string;
  try {
    const u = new URL(url);
    origin = u.origin;
    path = u.pathname || "/";
  } catch {
    return { verdict: "skip", reason: "URL 非法，无法判定 robots", crawlDelayMs: null };
  }
  const entry = await loadRobotsEntry(origin, {
    fetchOptions: options.fetchOptions ?? {},
    signal: options.signal,
    now: options.now ?? Date.now(),
  });
  if (entry.outcome === "none") {
    return { verdict: "allowed", reason: "无 robots.txt（4xx），无抓取限制", crawlDelayMs: null };
  }
  if (entry.outcome === "unavailable") {
    return { verdict: "skip", reason: entry.reason, crawlDelayMs: null };
  }
  const disallowed = isPathDisallowedByRules(entry.rules, path);
  return disallowed
    ? { verdict: "disallowed", reason: `robots.txt 禁抓路径 ${path}`, crawlDelayMs: entry.rules.crawlDelayMs }
    : { verdict: "allowed", reason: "robots.txt 允许抓取", crawlDelayMs: entry.rules.crawlDelayMs };
}
