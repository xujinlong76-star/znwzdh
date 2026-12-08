/**
 * 站点发现采集引擎（Sitemap / RSS-Atom / HTML 外链目录 + robots.txt + SSRF + 礼貌限速 + 去重 + Shadow AI 审核）。
 *
 * 彻底补齐「crawl_sources 注册表 → crawl_tasks 执行队列 → site_discovery_candidates 审核队列」
 * 真实抓取链路，同时提供 `probeCrawlUrl()` 一键试采诊断器与 `runCrawlSource(..., { dryRun: true })`
 * 试采预览能力，全部走 `@navhub/ai` 统一 SSRF 防护与 GB18030/UTF-8 自动解码。
 */
import { randomUUID } from "node:crypto";
import { isIP } from "node:net";
import {
  extractMetadata,
  extractReadableExcerpt,
  guardedFetch,
  isBlockedIp,
  moderateSiteWithAi,
  SsrfBlockedError,
  type ChatMessage,
  type GuardedFetchResult,
  type LlmProvider,
} from "@navhub/ai";
import { siteDedupeKey } from "@navhub/core";
import {
  recordCrawlAiModerationDecision,
  upsertSiteDiscoveryCandidate,
  type CrawlSourceKind,
  type CrawlSourceRecord,
} from "@navhub/store";
import type { AppContext } from "./context.ts";
import { loadCrawlAiModerationPolicy } from "./crawl-moderation-policy.ts";
import { llmProviderReady, resolveLlm } from "./llm-config.ts";
import { reserveLlmQuota, settleLlmQuota } from "./llm-quota.ts";
import { callLlm } from "./llm-usage.ts";

export type CrawlFetchImpl = (
  url: string,
  headers?: Record<string, string>,
) => Promise<Pick<GuardedFetchResult, "finalUrl" | "status" | "contentType" | "body" | "charset">>;

export interface DiscoveredLink {
  url: string;
  title?: string;
  description?: string;
  publishedAt?: string;
}

export interface DiscoveredFeed {
  url: string;
  title?: string;
  type: "rss" | "atom";
}

export interface CrawlCandidatePreview {
  url: string;
  canonicalUrl: string;
  title: string | null;
  description: string | null;
  tokenCount: number;
  alreadyInCatalog: boolean;
  existingSiteId: string | null;
  robotsAllowed: boolean;
  status: "ok" | "skipped_robots" | "failed";
  error?: string;
}

export interface CrawlSourceRunReport {
  sourceId: string;
  sourceUrl: string;
  kind: CrawlSourceKind;
  dryRun: boolean;
  discoveredCount: number;
  processedCount: number;
  upsertedCount: number;
  duplicateCount: number;
  robotsBlockedCount: number;
  failedCount: number;
  aiReviewedCount: number;
  status: "ok" | "partial" | "failed";
  error?: string;
  durationMs: number;
  previews: CrawlCandidatePreview[];
}

export interface CrawlProbePreviewResult {
  ok: boolean;
  url: string;
  finalUrl: string | null;
  status: number | null;
  contentType: string | null;
  charset: string | null;
  durationMs: number;
  ssrfBlocked: boolean;
  robotsAllowed: boolean;
  detectedKind: CrawlSourceKind;
  metadata: {
    title: string | null;
    description: string | null;
    icon: string | null;
    canonicalUrl: string | null;
    lang: string | null;
  } | null;
  excerpt: string;
  tokenCount: number;
  discoveredCount: number;
  discoveredSample: DiscoveredLink[];
  discoveredFeeds: DiscoveredFeed[];
  error: string | null;
}

const TRACKING_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "fbclid",
  "gclid",
  "spm",
  "from",
  "ref",
]);

const STATIC_EXT_RE =
  /\.(?:png|jpe?g|gif|webp|svg|ico|avif|css|js|mjs|map|woff2?|ttf|eot|pdf|zip|tar|gz|rar|7z|mp4|mp3|webm|mov|avi|exe|dmg|apk)$/i;

/** 归一化候选 URL：仅接受 http/https，去 hash 与常见追踪参数，主机名转小写。 */
export function canonicalizeCrawlUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    u.hash = "";
    u.hostname = u.hostname.toLowerCase();
    for (const k of [...u.searchParams.keys()]) {
      if (TRACKING_PARAMS.has(k.toLowerCase())) u.searchParams.delete(k);
    }
    if (u.pathname !== "/" && u.pathname.endsWith("/")) {
      u.pathname = u.pathname.replace(/\/+$/, "");
    }
    return u.toString();
  } catch {
    return null;
  }
}

function stripCdata(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** 解析 Sitemap XML（支持 `<urlset>` 与 `<sitemapindex>` 检测）。 */
export function parseSitemapXml(
  xml: string,
  maxUrls = 200,
): { urls: DiscoveredLink[]; childSitemaps: string[] } {
  const isIndex = /<sitemapindex\b/i.test(xml);
  const locRe = /<loc\b[^>]*>([\s\S]*?)<\/loc>/gi;
  const seen = new Set<string>();
  const urls: DiscoveredLink[] = [];
  const childSitemaps: string[] = [];

  let m: RegExpExecArray | null;
  while ((m = locRe.exec(xml)) !== null) {
    const raw = stripCdata(m[1] ?? "");
    const canon = canonicalizeCrawlUrl(raw);
    if (!canon || seen.has(canon)) continue;
    seen.add(canon);
    if (isIndex) {
      childSitemaps.push(canon);
      if (childSitemaps.length >= 5) break;
    } else {
      urls.push({ url: canon });
      if (urls.length >= maxUrls) break;
    }
  }
  return { urls, childSitemaps };
}

/** 解析 RSS 2.0 与 Atom 1.0 Feed，抽取链接、标题与摘要。 */
export function parseFeedXml(xml: string, baseUrl: string, maxUrls = 100): DiscoveredLink[] {
  const out: DiscoveredLink[] = [];
  const seen = new Set<string>();
  const blockRe = /<(?:item|entry)\b[^>]*>([\s\S]*?)<\/(?:item|entry)>/gi;
  let m: RegExpExecArray | null;

  while ((m = blockRe.exec(xml)) !== null && out.length < maxUrls) {
    const block = m[1] ?? "";
    // RSS <link>url</link> 或 Atom <link rel="alternate" href="url"/>（跳过 self/enclosure/replies/edit 等非正文链接）
    let atomHref =
      /<link\b[^>]*rel=["']?alternate["']?[^>]*href=["']([^"']+)["']/i.exec(block)?.[1] ??
      /<link\b[^>]*href=["']([^"']+)["'][^>]*rel=["']?alternate["']?/i.exec(block)?.[1];
    if (!atomHref) {
      const linkTagRe = /<link\b([^>]*)\/?>/gi;
      let lm: RegExpExecArray | null;
      while ((lm = linkTagRe.exec(block)) !== null) {
        const attrs = lm[1] ?? "";
        const rel = /\brel=["']?([^"'\s>]+)/i.exec(attrs)?.[1]?.toLowerCase();
        if (rel && rel !== "alternate") continue;
        const href = /\bhref=["']([^"']+)["']/i.exec(attrs)?.[1];
        if (href) {
          atomHref = href;
          break;
        }
      }
    }
    const rssLink = /<link\b[^>]*>([\s\S]*?)<\/link>/i.exec(block)?.[1];
    const guidMatch = /<guid\b([^>]*)>([\s\S]*?)<\/guid>/i.exec(block);
    const guidAttr = guidMatch?.[1] ?? "";
    const guidVal = stripCdata(guidMatch?.[2] ?? "");
    const guidAsUrl =
      !/isPermaLink=["']?false["']?/i.test(guidAttr) && /^https?:\/\//i.test(guidVal) ? guidVal : "";
    const rawUrl = stripCdata(atomHref ?? rssLink ?? "") || guidAsUrl;
    if (!rawUrl) continue;
    let resolved: string;
    try {
      resolved = new URL(rawUrl, baseUrl).toString();
    } catch {
      continue;
    }
    const canon = canonicalizeCrawlUrl(resolved);
    if (!canon || seen.has(canon)) continue;
    seen.add(canon);

    const title = stripCdata(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(block)?.[1] ?? "");
    const desc = stripCdata(
      /<(?:description|summary)\b[^>]*>([\s\S]*?)<\/(?:description|summary)>/i.exec(block)?.[1] ?? "",
    );
    const pubRaw = stripCdata(
      /<(?:pubDate|published|updated)\b[^>]*>([\s\S]*?)<\/(?:pubDate|published|updated)>/i.exec(block)?.[1] ?? "",
    );
    let publishedAt: string | undefined;
    if (pubRaw) {
      const d = new Date(pubRaw);
      if (!Number.isNaN(d.getTime())) publishedAt = d.toISOString();
    }
    out.push({
      url: canon,
      ...(title ? { title: title.slice(0, 200) } : {}),
      ...(desc ? { description: desc.slice(0, 600) } : {}),
      ...(publishedAt ? { publishedAt } : {}),
    });
  }
  return out;
}

/** 从普通目录/导航网页抽取外链（过滤站内导航锚点、同源子页优先保留外部网站，过滤静态资产）。 */
export function parseHtmlDirectoryLinks(html: string, baseUrl: string, maxUrls = 100): DiscoveredLink[] {
  let baseHost = "";
  try {
    baseHost = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    baseHost = "";
  }
  const external: DiscoveredLink[] = [];
  const sameHost: DiscoveredLink[] = [];
  const seen = new Set<string>();
  const aRe = /<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;

  while ((m = aRe.exec(html.slice(0, 500_000))) !== null) {
    const rawHref = (m[1] ?? "").trim();
    if (!rawHref || /^(?:mailto:|tel:|javascript:|data:)/i.test(rawHref)) continue;
    let abs: string;
    try {
      abs = new URL(rawHref, baseUrl).toString();
    } catch {
      continue;
    }
    const canon = canonicalizeCrawlUrl(abs);
    if (!canon || seen.has(canon)) continue;
    const u = new URL(canon);
    if (STATIC_EXT_RE.test(u.pathname)) continue;
    seen.add(canon);

    const anchorText = stripCdata(m[2] ?? "").slice(0, 160);
    const entry: DiscoveredLink = anchorText ? { url: canon, title: anchorText } : { url: canon };
    if (baseHost && u.hostname.toLowerCase() !== baseHost) {
      external.push(entry);
    } else if (u.pathname !== "/" && u.pathname.length > 1) {
      sameHost.push(entry);
    }
    if (external.length >= maxUrls) break;
  }

  // 导航/聚合页优先返回外链；若本页无外链（如站内目录页），回退同源子页
  return (external.length > 0 ? external : sameHost).slice(0, maxUrls);
}

/** 从 HTML `<head>` 自动发现 `<link rel="alternate" type="application/rss+xml|atom+xml">` 订阅源。 */
export function discoverFeedsFromHtml(html: string, baseUrl: string): DiscoveredFeed[] {
  const head = html.slice(0, 120_000);
  const linkRe = /<link\b([^>]*)\/?>/gi;
  const out: DiscoveredFeed[] = [];
  const seen = new Set<string>();
  let m: RegExpExecArray | null;

  while ((m = linkRe.exec(head)) !== null && out.length < 8) {
    const attrs = m[1] ?? "";
    const rel = /\brel=["']?([^"'>]+)["']?/i.exec(attrs)?.[1]?.toLowerCase() ?? "";
    if (!rel.split(/\s+/).includes("alternate")) continue;
    const typeRaw = /\btype=["']?([^"'\s>;]+)["']?/i.exec(attrs)?.[1]?.toLowerCase() ?? "";
    if (typeRaw !== "application/rss+xml" && typeRaw !== "application/atom+xml") continue;
    const hrefRaw = /\bhref=["']([^"']+)["']/i.exec(attrs)?.[1]?.trim() ?? "";
    if (!hrefRaw) continue;
    let abs: string;
    try {
      abs = new URL(hrefRaw, baseUrl).toString();
    } catch {
      continue;
    }
    const canon = canonicalizeCrawlUrl(abs);
    if (!canon || seen.has(canon)) continue;
    seen.add(canon);
    const titleRaw = /\btitle=["']([^"']+)["']/i.exec(attrs)?.[1];
    const title = titleRaw ? stripCdata(titleRaw).slice(0, 120) : "";
    out.push({
      url: canon,
      type: typeRaw === "application/atom+xml" ? "atom" : "rss",
      ...(title ? { title } : {}),
    });
  }
  return out;
}

/* ---------------------------- robots.txt 缓存与判定 ---------------------------- */

interface RobotsRule {
  allow: boolean;
  path: string;
}

interface RobotsCacheEntry {
  rules: RobotsRule[];
  denyAll: boolean;
  expiresAt: number;
}

const ROBOTS_TTL_MS = 6 * 60 * 60_000;
const ROBOTS_CACHE_MAX = 512;
const robotsCache = new Map<string, RobotsCacheEntry>();

/** 解析 robots.txt 中命中 NavHub 或通配 `*` 的规则组。 */
export function parseRobotsTxt(text: string): RobotsRule[] {
  const lines = text.split(/\r?\n/);
  let inStar = false;
  let inNavHub = false;
  const starRules: RobotsRule[] = [];
  const navHubRules: RobotsRule[] = [];

  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) {
      inStar = false;
      inNavHub = false;
      continue;
    }
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const field = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (field === "user-agent") {
      const ua = value.toLowerCase();
      if (ua === "*") inStar = true;
      else if (ua.includes("navhub")) inNavHub = true;
      else {
        inStar = false;
        inNavHub = false;
      }
      continue;
    }
    if ((field === "disallow" || field === "allow") && value) {
      const rule: RobotsRule = { allow: field === "allow", path: value };
      if (inNavHub) navHubRules.push(rule);
      else if (inStar) starRules.push(rule);
    }
  }
  return navHubRules.length > 0 ? navHubRules : starRules;
}

/** 最长前缀匹配判定路径是否允许抓取（allow 同长度优先于 disallow）。 */
export function isPathAllowedByRobots(pathname: string, rules: readonly RobotsRule[]): boolean {
  let matched: RobotsRule | null = null;
  for (const r of rules) {
    const prefix = r.path.replace(/\*.*$/, "");
    if (!prefix) continue;
    if (pathname.startsWith(prefix)) {
      if (!matched || prefix.length > matched.path.length || (prefix.length === matched.path.length && r.allow)) {
        matched = r;
      }
    }
  }
  return matched ? matched.allow : true;
}

async function checkRobotsAllowed(targetUrl: string, fetchImpl: CrawlFetchImpl): Promise<boolean> {
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return false;
  }
  const origin = parsed.origin;
  const now = Date.now();
  let entry = robotsCache.get(origin);
  if (!entry || entry.expiresAt <= now) {
    try {
      const res = await fetchImpl(`${origin}/robots.txt`, { Accept: "text/plain,*/*" });
      if (res.status >= 200 && res.status < 300) {
        entry = { rules: parseRobotsTxt(res.body), denyAll: false, expiresAt: now + ROBOTS_TTL_MS };
      } else if (res.status >= 400 && res.status < 500 && res.status !== 429) {
        // RFC 9309 §2.3.1.3：除 429 外的所有 4xx（含 CDN/OSS 对缺失 robots.txt 返回的 403）均按无限制处理
        entry = { rules: [], denyAll: false, expiresAt: now + ROBOTS_TTL_MS };
      } else {
        // 429/5xx 临时保守退避（短缓存 15 分钟）
        entry = { rules: [], denyAll: true, expiresAt: now + 15 * 60_000 };
      }
    } catch (err) {
      // SSRF 拦截必须显式上抛，不能伪装成「被 robots.txt 禁止」
      if (err instanceof SsrfBlockedError) throw err;
      // 网络拉不到 robots.txt 时保守跳过 10 分钟
      entry = { rules: [], denyAll: true, expiresAt: now + 10 * 60_000 };
    }
    if (robotsCache.size >= ROBOTS_CACHE_MAX) {
      const oldest = robotsCache.keys().next().value;
      if (oldest !== undefined) robotsCache.delete(oldest);
    }
    robotsCache.set(origin, entry);
  }
  if (entry.denyAll) return false;
  return isPathAllowedByRobots(parsed.pathname + parsed.search, entry.rules);
}

/** 仅供测试清理 robots.txt 缓存。 */
export function resetCrawlRobotsCacheForTests(): void {
  robotsCache.clear();
}

function makeDefaultCrawlFetch(ctx: AppContext): CrawlFetchImpl {
  // 仅在管理端/受控采集引擎开启透明代理基准段（198.18/15 + 2001:2::/48）放行；
  // 裸 IP/私网/环回/云元数据照常硬拦截，显式设 NAVHUB_CRAWL_ALLOW_FAKE_IP=0 可关闭。
  // 全文 RSS/Atom 与大型 Sitemap 常超过 256KB，将单次抓取上限放宽至 1.5MB（仍有硬顶防 OOM）。
  const allowBenchmarkNet = process.env.NAVHUB_CRAWL_ALLOW_FAKE_IP !== "0";
  const maxBytes = Math.max(ctx.config.fetch.maxBytes, 1_500_000);
  return async (url, headers) => {
    const res = await guardedFetch(
      url,
      { ...ctx.config.fetch, maxBytes, allowBenchmarkNet },
      {
        headers: {
          Accept: "text/html,application/xhtml+xml,application/xml,application/rss+xml,application/atom+xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
          ...headers,
        },
      },
    );
    return {
      finalUrl: res.finalUrl,
      status: res.status,
      contentType: res.contentType,
      charset: res.charset,
      body: res.body,
    };
  };
}

/** 对源站索引页瞬态 429/502/503/504 或临时网络超时自动退避重试 1 次（绝不重试 SSRF 拦截） */
async function fetchSeedWithRetry(
  fetchImpl: CrawlFetchImpl,
  url: string,
  retryDelayMs: number,
): Promise<Awaited<ReturnType<CrawlFetchImpl>>> {
  const isTransientStatus = (s: number) => s === 429 || s === 502 || s === 503 || s === 504;
  try {
    const first = await fetchImpl(url);
    if (!isTransientStatus(first.status)) return first;
    if (retryDelayMs > 0) await new Promise((r) => setTimeout(r, retryDelayMs));
    return await fetchImpl(url);
  } catch (err) {
    if (err instanceof SsrfBlockedError) throw err;
    if (retryDelayMs > 0) await new Promise((r) => setTimeout(r, retryDelayMs));
    return await fetchImpl(url);
  }
}

function detectSourceKind(contentType: string | null, body: string): CrawlSourceKind {
  const head = body.slice(0, 4096);
  if (/<(?:urlset|sitemapindex)\b/i.test(head)) return "sitemap";
  if (/<(?:rss|feed)\b/i.test(head) || (contentType ?? "").includes("rss") || (contentType ?? "").includes("atom")) {
    return "rss";
  }
  return "page";
}

/** 一键试采诊断器：返回 SSRF / robots / 字符集 / 元数据 / 发现链接样本，不写库。 */
export async function probeCrawlUrl(
  ctx: AppContext,
  rawUrl: string,
  opts: { fetchImpl?: CrawlFetchImpl; skipRobots?: boolean } = {},
): Promise<CrawlProbePreviewResult> {
  const started = Date.now();
  const canon = canonicalizeCrawlUrl(rawUrl);
  if (!canon) {
    return {
      ok: false, url: rawUrl, finalUrl: null, status: null, contentType: null, charset: null,
      durationMs: Date.now() - started, ssrfBlocked: false, robotsAllowed: false,
      detectedKind: "page", metadata: null, excerpt: "", tokenCount: 0,
      discoveredCount: 0, discoveredSample: [], discoveredFeeds: [], error: "URL 必须是有效的 http/https 地址",
    };
  }
  const fetchImpl = opts.fetchImpl ?? makeDefaultCrawlFetch(ctx);
  let robotsAllowed = true;
  try {
    if (!opts.skipRobots) {
      robotsAllowed = await checkRobotsAllowed(canon, fetchImpl);
    }
    const res = await fetchImpl(canon);
    const detectedKind = detectSourceKind(res.contentType, res.body);
    let discovered: DiscoveredLink[] = [];
    if (detectedKind === "sitemap") {
      const parsed = parseSitemapXml(res.body, 50);
      discovered = parsed.urls.length > 0 ? parsed.urls : parsed.childSitemaps.map((u) => ({ url: u }));
    } else if (detectedKind === "rss") {
      discovered = parseFeedXml(res.body, res.finalUrl, 50);
    } else {
      discovered = parseHtmlDirectoryLinks(res.body, res.finalUrl, 50);
    }
    const meta = detectedKind === "page" ? extractMetadata(res.body, res.finalUrl) : null;
    const readable = detectedKind === "page" ? extractReadableExcerpt(res.body, 600) : { excerpt: "", tokenCount: 0 };
    const discoveredFeeds = detectedKind === "page" ? discoverFeedsFromHtml(res.body, res.finalUrl) : [];
    return {
      ok: res.status >= 200 && res.status < 400,
      url: canon,
      finalUrl: res.finalUrl,
      status: res.status,
      contentType: res.contentType,
      charset: res.charset ?? "utf-8",
      durationMs: Date.now() - started,
      ssrfBlocked: false,
      robotsAllowed,
      detectedKind,
      metadata: meta
        ? {
            title: meta.title,
            description: meta.description,
            icon: meta.icon,
            canonicalUrl: meta.canonicalUrl ?? null,
            lang: meta.lang,
          }
        : null,
      excerpt: readable.excerpt,
      tokenCount: readable.tokenCount,
      discoveredCount: discovered.length,
      discoveredSample: discovered.slice(0, 10),
      discoveredFeeds,
      error: res.status >= 400 ? `源站返回 HTTP ${res.status}` : null,
    };
  } catch (err) {
    const ssrfBlocked = err instanceof SsrfBlockedError;
    return {
      ok: false,
      url: canon,
      finalUrl: null,
      status: null,
      contentType: null,
      charset: null,
      durationMs: Date.now() - started,
      ssrfBlocked,
      robotsAllowed,
      detectedKind: "page",
      metadata: null,
      excerpt: "",
      tokenCount: 0,
      discoveredCount: 0,
      discoveredSample: [],
      discoveredFeeds: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function recordCrawlTask(
  ctx: AppContext,
  input: {
    url: string;
    canonicalUrl: string;
    host: string;
    source: string;
    status: "done" | "retry" | "dead_letter";
    lastError?: string | null;
    now: number;
  },
): Promise<void> {
  const id = randomUUID();
  const nextRun = input.status === "retry" ? input.now + 30 * 60_000 : input.now;
  await ctx.repo.run(
    `INSERT INTO crawl_tasks (id, url, canonical_url, host, source, status, priority, attempts, max_attempts, next_run_at, last_error, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, 1, 6, ?, ?, ?, ?)
     ON CONFLICT(canonical_url) DO UPDATE SET
       status = excluded.status,
       attempts = crawl_tasks.attempts + 1,
       next_run_at = excluded.next_run_at,
       last_error = excluded.last_error,
       updated_at = excluded.updated_at`,
    [
      id,
      input.url,
      input.canonicalUrl,
      input.host,
      input.source,
      input.status,
      nextRun,
      input.lastError ? input.lastError.slice(0, 500) : null,
      input.now,
      input.now,
    ],
  );
}

/**
 * 执行单条采集来源：解析源列表 → robots/SSRF/礼貌限速抓取 → 元数据与摘要抽取 →
 * 去重落入 `crawl_tasks` + `site_discovery_candidates` → 可选 Shadow AI 审核。
 */
export async function runCrawlSource(
  ctx: AppContext,
  source: CrawlSourceRecord,
  opts: {
    dryRun?: boolean;
    maxUrls?: number;
    politenessDelayMs?: number;
    fetchImpl?: CrawlFetchImpl;
    shouldStop?: () => boolean;
    now?: number;
  } = {},
): Promise<CrawlSourceRunReport> {
  const started = Date.now();
  const now = opts.now ?? started;
  const dryRun = opts.dryRun === true;
  const maxUrls = Math.max(1, Math.min(100, Math.floor(opts.maxUrls ?? 30)));
  const politenessDelayMs = Math.max(0, Math.min(5000, opts.politenessDelayMs ?? (opts.fetchImpl ? 0 : 1000)));
  const fetchImpl = opts.fetchImpl ?? makeDefaultCrawlFetch(ctx);
  const report: CrawlSourceRunReport = {
    sourceId: source.id,
    sourceUrl: source.url,
    kind: source.kind,
    dryRun,
    discoveredCount: 0,
    processedCount: 0,
    upsertedCount: 0,
    duplicateCount: 0,
    robotsBlockedCount: 0,
    failedCount: 0,
    aiReviewedCount: 0,
    status: "ok",
    durationMs: 0,
    previews: [],
  };

  let discovered: DiscoveredLink[] = [];
  try {
    const sourceAllowed = await checkRobotsAllowed(source.url, fetchImpl);
    if (!sourceAllowed) {
      throw new Error("来源 URL 被目标站 robots.txt 禁止抓取");
    }
    const indexRes = await fetchSeedWithRetry(fetchImpl, source.url, opts.fetchImpl ? 0 : 600);
    if (indexRes.status < 200 || indexRes.status >= 400) {
      throw new Error(`采集源返回 HTTP ${indexRes.status}`);
    }
    const extractByKind = async (kind: CrawlSourceKind): Promise<DiscoveredLink[]> => {
      if (kind === "sitemap") {
        const parsed = parseSitemapXml(indexRes.body, maxUrls);
        const list = [...parsed.urls];
        if (list.length === 0 && parsed.childSitemaps.length > 0) {
          const seen = new Set<string>();
          for (const childUrl of parsed.childSitemaps) {
            if (opts.shouldStop?.() || list.length >= maxUrls) break;
            try {
              const childRes = await fetchImpl(childUrl);
              if (childRes.status >= 200 && childRes.status < 400) {
                const sub = parseSitemapXml(childRes.body, maxUrls - list.length);
                for (const item of sub.urls) {
                  if (!seen.has(item.url)) {
                    seen.add(item.url);
                    list.push(item);
                  }
                }
              }
            } catch {
              // 单个子 sitemap 失败不影响其余子 sitemap
            }
          }
        }
        return list;
      }
      if (kind === "rss") {
        return parseFeedXml(indexRes.body, indexRes.finalUrl, maxUrls);
      }
      return parseHtmlDirectoryLinks(indexRes.body, indexRes.finalUrl, maxUrls);
    };

    discovered = await extractByKind(source.kind);
    // 容错自动探测：管理端选错来源类型（如给 RSS 链接留了默认 sitemap）时按实际响应体兜底解析
    if (discovered.length === 0) {
      const detected = detectSourceKind(indexRes.contentType, indexRes.body);
      if (detected !== source.kind) {
        discovered = await extractByKind(detected);
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    report.status = "failed";
    report.error = msg;
    report.durationMs = Date.now() - started;
    if (!dryRun) {
      await ctx.repo.recordCrawlSourceRun(source.id, {
        status: "failed",
        error: msg,
        nextRunAt: now + source.intervalMs,
        now,
      });
    }
    return report;
  }

  report.discoveredCount = discovered.length;
  const targets = discovered.slice(0, maxUrls);
  const hostLastFetch = new Map<string, number>();

  // 准备可选 Shadow AI 审核策略与模型（仅真实写入模式加载）
  const moderationPolicy = dryRun ? null : await loadCrawlAiModerationPolicy(ctx);
  const resolvedLlm = moderationPolicy?.enabled ? await resolveLlm(ctx) : null;
  const canRunAiShadow = Boolean(moderationPolicy?.enabled && resolvedLlm && llmProviderReady(resolvedLlm.provider));
  const knownCategories = canRunAiShadow ? (await ctx.repo.listCategories()).map((c) => c.title) : [];

  for (const item of targets) {
    if (opts.shouldStop?.()) break;
    const canon = canonicalizeCrawlUrl(item.url);
    if (!canon) continue;
    const host = new URL(canon).hostname.toLowerCase();
    report.processedCount++;

    // Per-Host 礼貌限速
    const prevAt = hostLastFetch.get(host) ?? 0;
    const waitMs = politenessDelayMs - (Date.now() - prevAt);
    if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
    hostLastFetch.set(host, Date.now());

    let allowed: boolean;
    try {
      allowed = await checkRobotsAllowed(canon, fetchImpl);
    } catch (err) {
      report.failedCount++;
      const errMsg = err instanceof Error ? err.message : String(err);
      if (report.previews.length < 15) {
        report.previews.push({
          url: item.url,
          canonicalUrl: canon,
          title: item.title ?? null,
          description: item.description ?? null,
          tokenCount: 0,
          alreadyInCatalog: false,
          existingSiteId: null,
          robotsAllowed: false,
          status: "failed",
          error: errMsg,
        });
      }
      if (!dryRun) {
        await recordCrawlTask(ctx, {
          url: item.url,
          canonicalUrl: canon,
          host,
          source: `${source.kind}:${source.id}`,
          status: err instanceof SsrfBlockedError ? "dead_letter" : "retry",
          lastError: errMsg,
          now: Date.now(),
        });
      }
      continue;
    }
    if (!allowed) {
      report.robotsBlockedCount++;
      if (report.previews.length < 15) {
        report.previews.push({
          url: item.url,
          canonicalUrl: canon,
          title: item.title ?? null,
          description: item.description ?? null,
          tokenCount: 0,
          alreadyInCatalog: false,
          existingSiteId: null,
          robotsAllowed: false,
          status: "skipped_robots",
        });
      }
      continue;
    }

    try {
      const pageRes = await fetchImpl(canon);
      if (pageRes.status < 200 || pageRes.status >= 400) {
        throw new Error(`HTTP ${pageRes.status}`);
      }
      const meta = extractMetadata(pageRes.body, pageRes.finalUrl);
      const readable = extractReadableExcerpt(pageRes.body, moderationPolicy?.maxExcerptChars ?? 3000);
      const finalCanonical = canonicalizeCrawlUrl(meta.canonicalUrl ?? pageRes.finalUrl) ?? canon;
      const title = (meta.title || item.title || "").trim().slice(0, 200) || null;
      const description = (meta.description || item.description || "").trim().slice(0, 1000) || null;

      // 查重：与正式 sites 目录比对 url_key
      const urlKey = siteDedupeKey(finalCanonical);
      const existingRows = urlKey
        ? await ctx.repo.raw("SELECT id, url FROM sites WHERE url_key = ? AND deleted_at IS NULL LIMIT 1", [urlKey])
        : [];
      const existingSiteId = existingRows[0]?.id ? String(existingRows[0].id) : null;
      if (existingSiteId) report.duplicateCount++;

      if (report.previews.length < 15) {
        report.previews.push({
          url: pageRes.finalUrl,
          canonicalUrl: finalCanonical,
          title,
          description,
          tokenCount: readable.tokenCount,
          alreadyInCatalog: Boolean(existingSiteId),
          existingSiteId,
          robotsAllowed: true,
          status: "ok",
        });
      }

      if (!dryRun) {
        const evidence: Record<string, unknown> = {
          sourceId: source.id,
          sourceKind: source.kind,
          httpStatus: pageRes.status,
          charset: pageRes.charset ?? "utf-8",
          tokenCount: readable.tokenCount,
          excerpt: readable.excerpt.slice(0, 3000),
          icon: meta.icon,
          lang: meta.lang,
          ...(existingSiteId ? { exactDuplicateOf: existingSiteId } : {}),
        };

        await recordCrawlTask(ctx, {
          url: pageRes.finalUrl,
          canonicalUrl: finalCanonical,
          host,
          source: `${source.kind}:${source.id}`,
          status: "done",
          now: Date.now(),
        });

        const candidate = await upsertSiteDiscoveryCandidate(ctx.repo, {
          id: randomUUID(),
          url: pageRes.finalUrl,
          canonicalUrl: finalCanonical,
          title,
          description,
          source: `${source.kind}:${new URL(source.url).hostname}`,
          evidence,
          now: Date.now(),
        });
        report.upsertedCount++;

        // 可选 Shadow AI 审核（受 maxAiReviewsPerRun 与 LLM 额度保护）
        if (
          canRunAiShadow &&
          moderationPolicy &&
          resolvedLlm &&
          candidate.status === "pending" &&
          report.aiReviewedCount < moderationPolicy.maxAiReviewsPerRun
        ) {
          const quota = await reserveLlmQuota(ctx, null, { source: resolvedLlm.source, estimatedTokens: 1500 });
          if (!quota.ok) {
            evidence.aiModeration = { mode: "shadow", status: "quota_blocked", reviewedAt: Date.now() };
            await upsertSiteDiscoveryCandidate(ctx.repo, {
              id: candidate.id,
              url: candidate.url,
              canonicalUrl: candidate.canonicalUrl,
              title: candidate.title,
              description: candidate.description,
              source: candidate.source,
              evidence,
              now: Date.now(),
            });
            await recordCrawlAiModerationDecision(ctx.repo, {
              id: randomUUID(),
              candidateId: candidate.id,
              decisionSource: "ai",
              mode: "shadow",
              status: "quota_blocked",
              model: resolvedLlm.provider.model,
            });
          } else {
            try {
              const decision = await moderateSiteWithAi(
                resolvedLlm.provider,
                {
                  url: candidate.url,
                  title: candidate.title,
                  description: candidate.description,
                  contentExcerpt: readable.excerpt,
                  knownCategories,
                  evidence: { provenance: "crawl_source_shadow", warnings: existingSiteId ? ["duplicate_in_catalog"] : [] },
                },
                {
                  autoApproveConfidence: moderationPolicy.autoApproveConfidence,
                  rejectConfidence: moderationPolicy.rejectConfidence,
                  minQualityScore: moderationPolicy.minQualityScore,
                  maxExcerptChars: moderationPolicy.maxExcerptChars,
                  requireHttps: moderationPolicy.requireHttps,
                },
                {
                  deadlineAt: Date.now() + 30_000,
                  complete: async (_p: LlmProvider, request: {
                    messages: ChatMessage[]; temperature: number; maxTokens: number; json: true;
                    signal?: AbortSignal; deadlineAt?: number; fetchImpl?: typeof fetch;
                  }) => {
                    const res = await callLlm(ctx, resolvedLlm, {
                      scenario: "crawl_shadow_moderation",
                      identity: candidate.id,
                      messages: request.messages,
                      temperature: request.temperature,
                      maxTokens: request.maxTokens,
                      json: request.json,
                      thinking: false,
                      signal: request.signal,
                      deadlineAt: request.deadlineAt,
                      fetchImpl: request.fetchImpl,
                    });
                    return { content: res.content, model: res.model };
                  },
                },
              );
              report.aiReviewedCount++;
              evidence.aiModeration = {
                mode: "shadow",
                status: "completed",
                verdict: decision.verdict,
                confidence: decision.confidence,
                qualityScore: decision.qualityScore,
                risks: decision.risks,
                reasons: decision.reasons,
                model: decision.model,
                policyVersion: "shadow-v1",
                reviewedAt: Date.now(),
              };
              await upsertSiteDiscoveryCandidate(ctx.repo, {
                id: candidate.id,
                url: candidate.url,
                canonicalUrl: candidate.canonicalUrl,
                title: candidate.title,
                description: candidate.description,
                source: candidate.source,
                confidence: decision.confidence,
                evidence,
                now: Date.now(),
              });
              await recordCrawlAiModerationDecision(ctx.repo, {
                id: randomUUID(),
                candidateId: candidate.id,
                decisionSource: "ai",
                mode: "shadow",
                status: "completed",
                verdict: decision.verdict,
                confidence: decision.confidence,
                qualityScore: decision.qualityScore,
                risks: decision.risks,
                reasons: decision.reasons,
                model: decision.model,
                policyVersion: "shadow-v1",
              });
            } catch (aiErr) {
              evidence.aiModeration = {
                mode: "shadow",
                status: "error",
                reasons: [aiErr instanceof Error ? aiErr.message.slice(0, 200) : "AI 审核失败"],
                reviewedAt: Date.now(),
              };
              await upsertSiteDiscoveryCandidate(ctx.repo, {
                id: candidate.id,
                url: candidate.url,
                canonicalUrl: candidate.canonicalUrl,
                title: candidate.title,
                description: candidate.description,
                source: candidate.source,
                evidence,
                now: Date.now(),
              });
              await recordCrawlAiModerationDecision(ctx.repo, {
                id: randomUUID(),
                candidateId: candidate.id,
                decisionSource: "ai",
                mode: "shadow",
                status: "error",
                model: resolvedLlm.provider.model,
                reasons: [aiErr instanceof Error ? aiErr.message.slice(0, 200) : "AI 审核失败"],
              });
            } finally {
              await settleLlmQuota(ctx, quota.hold);
            }
          }
        }
      }
    } catch (err) {
      report.failedCount++;
      const errMsg = err instanceof Error ? err.message : String(err);
      if (report.previews.length < 15) {
        report.previews.push({
          url: item.url,
          canonicalUrl: canon,
          title: item.title ?? null,
          description: item.description ?? null,
          tokenCount: 0,
          alreadyInCatalog: false,
          existingSiteId: null,
          robotsAllowed: true,
          status: "failed",
          error: errMsg,
        });
      }
      if (!dryRun) {
        await recordCrawlTask(ctx, {
          url: item.url,
          canonicalUrl: canon,
          host,
          source: `${source.kind}:${source.id}`,
          status: err instanceof SsrfBlockedError ? "dead_letter" : "retry",
          lastError: errMsg,
          now: Date.now(),
        });
      }
    }
  }

  report.status =
    report.failedCount === 0
      ? "ok"
      : report.upsertedCount > 0 || (dryRun && report.previews.some((p) => p.status === "ok"))
        ? "partial"
        : "failed";
  report.durationMs = Date.now() - started;

  if (!dryRun) {
    await ctx.repo.recordCrawlSourceRun(source.id, {
      status: report.status,
      error: report.failedCount > 0 ? `${report.failedCount}/${report.processedCount} 条抓取失败` : null,
      nextRunAt: now + source.intervalMs,
      now,
    });
  }
  return report;
}

/** 校验用户提交的公网采集 URL（拒绝非 http/https、凭据、localhost/内网后缀与私网 IP 字面量） */
export function validatePublicCrawlUrl(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return "仅允许 http/https 协议的公网 URL";
    if (u.username || u.password) return "采集 URL 不允许包含用户名或密码";
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
      return "不允许采集本机或内网域名";
    }
    if (isIP(host) && isBlockedIp(host)) return "不允许采集私有、环回或保留 IP 网段";
    return null;
  } catch {
    return "采集 URL 格式无效";
  }
}

export interface UserStatelessCrawlItem {
  url: string;
  canonicalUrl: string;
  title: string;
  description: string | null;
  icon: string | null;
  excerpt: string;
  tokenCount: number;
  lang: string | null;
  publishedAt?: string | null;
  fetchedAt: number;
}

export interface UserStatelessCrawlResult {
  sourceUrl: string;
  kind: CrawlSourceKind;
  detectedKind: CrawlSourceKind;
  discoveredCount: number;
  processedCount: number;
  skippedExistingCount: number;
  filteredOutCount: number;
  robotsBlockedCount: number;
  failedCount: number;
  durationMs: number;
  items: UserStatelessCrawlItem[];
  errors: Array<{ url: string; reason: string }>;
}

function normalizeKeywordList(list: readonly string[] | undefined): string[] {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.map((s) => s.trim().toLowerCase()).filter((s) => s.length > 0))].slice(0, 16);
}

function matchesKeywordRules(
  haystack: string,
  includeKeywords: readonly string[],
  excludeKeywords: readonly string[],
): boolean {
  const lower = haystack.toLowerCase();
  if (excludeKeywords.length > 0 && excludeKeywords.some((k) => lower.includes(k))) {
    return false;
  }
  if (includeKeywords.length > 0 && !includeKeywords.some((k) => lower.includes(k))) {
    return false;
  }
  return true;
}

/**
 * 用户个人无状态采集执行器（严格零服务端落库）：
 * - 不写 `crawl_sources`、`crawl_tasks`、`site_discovery_candidates`、`sites` 等任何服务端表；
 * - 结果仅通过响应体返回给用户浏览器，由用户本机 IndexedDB/localStorage 自行保存；
 * - 支持增量跳过本机已有 URL（`skipUrls`）与关键词包含/排除过滤；
 * - 单次上限 15 条、总时长预算 45s、强制 robots.txt 与 SSRF 守卫。
 */
export async function runUserStatelessCrawl(
  ctx: AppContext,
  input: {
    url: string;
    kind: CrawlSourceKind;
    maxUrls?: number;
    includeKeywords?: string[];
    excludeKeywords?: string[];
    skipUrls?: string[];
  },
  opts: { fetchImpl?: CrawlFetchImpl; politenessDelayMs?: number; deadlineMs?: number } = {},
): Promise<UserStatelessCrawlResult> {
  const started = Date.now();
  const maxUrls = Math.max(1, Math.min(15, Math.floor(input.maxUrls ?? 10)));
  const politenessDelayMs = Math.max(0, Math.min(2000, opts.politenessDelayMs ?? (opts.fetchImpl ? 0 : 350)));
  const deadlineAt = started + Math.max(5_000, Math.min(55_000, opts.deadlineMs ?? 45_000));
  const fetchImpl = opts.fetchImpl ?? makeDefaultCrawlFetch(ctx);
  const includeKeywords = normalizeKeywordList(input.includeKeywords);
  const excludeKeywords = normalizeKeywordList(input.excludeKeywords);
  const skipSet = new Set<string>();
  for (const raw of (input.skipUrls ?? []).slice(0, 300)) {
    const c = canonicalizeCrawlUrl(raw);
    if (c) skipSet.add(c);
  }

  const result: UserStatelessCrawlResult = {
    sourceUrl: input.url,
    kind: input.kind,
    detectedKind: input.kind,
    discoveredCount: 0,
    processedCount: 0,
    skippedExistingCount: 0,
    filteredOutCount: 0,
    robotsBlockedCount: 0,
    failedCount: 0,
    durationMs: 0,
    items: [],
    errors: [],
  };

  const sourceAllowed = await checkRobotsAllowed(input.url, fetchImpl);
  if (!sourceAllowed) {
    result.robotsBlockedCount = 1;
    result.errors.push({ url: input.url, reason: "来源 URL 被目标站 robots.txt 禁止抓取" });
    result.durationMs = Date.now() - started;
    return result;
  }

  const indexRes = await fetchSeedWithRetry(fetchImpl, input.url, opts.fetchImpl ? 0 : 600);
  if (indexRes.status < 200 || indexRes.status >= 400) {
    result.failedCount = 1;
    result.errors.push({ url: input.url, reason: `来源返回 HTTP ${indexRes.status}` });
    result.durationMs = Date.now() - started;
    return result;
  }

  const detectedKind = detectSourceKind(indexRes.contentType, indexRes.body);
  result.detectedKind = detectedKind;

  // 为了支持增量跳过已有链接与关键词过滤，索引层多取一批候选（最多 60 条），直到采满 maxUrls 条新增结果
  const indexScanLimit = Math.min(60, Math.max(maxUrls * 3, 25));
  const extractLinks = async (kind: CrawlSourceKind): Promise<DiscoveredLink[]> => {
    if (kind === "sitemap") {
      const parsed = parseSitemapXml(indexRes.body, indexScanLimit);
      const list = [...parsed.urls];
      if (list.length === 0 && parsed.childSitemaps.length > 0) {
        const seen = new Set<string>();
        for (const childUrl of parsed.childSitemaps.slice(0, 2)) {
          if (Date.now() > deadlineAt || list.length >= indexScanLimit) break;
          try {
            const childRes = await fetchImpl(childUrl);
            if (childRes.status >= 200 && childRes.status < 400) {
              for (const u of parseSitemapXml(childRes.body, indexScanLimit - list.length).urls) {
                if (!seen.has(u.url)) {
                  seen.add(u.url);
                  list.push(u);
                }
              }
            }
          } catch {
            // 单个子 sitemap 失败忽略
          }
        }
      }
      return list;
    }
    if (kind === "rss") {
      return parseFeedXml(indexRes.body, indexRes.finalUrl, indexScanLimit);
    }
    return parseHtmlDirectoryLinks(indexRes.body, indexRes.finalUrl, indexScanLimit);
  };

  let discovered = await extractLinks(input.kind);
  if (discovered.length === 0 && detectedKind !== input.kind) {
    discovered = await extractLinks(detectedKind);
  }
  // 单页模式若本页无外链，直接采集该页面本身作为 1 条结果
  if (discovered.length === 0 && detectedKind === "page") {
    const meta = extractMetadata(indexRes.body, indexRes.finalUrl);
    const readable = extractReadableExcerpt(indexRes.body, 800);
    const canon = canonicalizeCrawlUrl(meta.canonicalUrl ?? indexRes.finalUrl) ?? indexRes.finalUrl;
    result.discoveredCount = 1;
    if (skipSet.has(canon)) {
      result.skippedExistingCount = 1;
      result.durationMs = Date.now() - started;
      return result;
    }
    const title = (meta.title ?? new URL(indexRes.finalUrl).hostname).slice(0, 200);
    const description = meta.description ? meta.description.slice(0, 600) : null;
    result.processedCount = 1;
    if (matchesKeywordRules(`${title} ${description ?? ""} ${readable.excerpt}`, includeKeywords, excludeKeywords)) {
      result.items.push({
        url: indexRes.finalUrl,
        canonicalUrl: canon,
        title,
        description,
        icon: meta.icon,
        excerpt: readable.excerpt,
        tokenCount: readable.tokenCount,
        lang: meta.lang,
        publishedAt: null,
        fetchedAt: Date.now(),
      });
    } else {
      result.filteredOutCount = 1;
    }
    result.durationMs = Date.now() - started;
    return result;
  }

  result.discoveredCount = discovered.length;
  const hostLastFetch = new Map<string, number>();

  for (const link of discovered) {
    if (result.items.length >= maxUrls || result.processedCount >= maxUrls) break;
    if (Date.now() > deadlineAt) {
      result.errors.push({ url: link.url, reason: "超出单次个人采集时间预算，已提前结束" });
      break;
    }
    const canon = canonicalizeCrawlUrl(link.url);
    if (!canon) continue;

    // 增量去重：本机已存在该 canonicalUrl 时零请求跳过
    if (skipSet.has(canon)) {
      result.skippedExistingCount++;
      continue;
    }
    // 预筛排除词：RSS/目录链接标题与描述已命中排除词时直接省掉抓取
    if (excludeKeywords.length > 0) {
      const preText = `${link.title ?? ""} ${link.description ?? ""} ${canon}`.toLowerCase();
      if (excludeKeywords.some((k) => preText.includes(k))) {
        result.filteredOutCount++;
        continue;
      }
    }

    const host = new URL(canon).hostname.toLowerCase();
    result.processedCount++;

    const prevAt = hostLastFetch.get(host) ?? 0;
    const waitMs = politenessDelayMs - (Date.now() - prevAt);
    if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
    hostLastFetch.set(host, Date.now());

    try {
      const allowed = await checkRobotsAllowed(canon, fetchImpl);
      if (!allowed) {
        result.robotsBlockedCount++;
        continue;
      }
      const pageRes = await fetchImpl(canon);
      if (pageRes.status < 200 || pageRes.status >= 400) {
        // RSS 已带标题/摘要且页面返回 403/反爬时降级保留 RSS 元数据
        if (input.kind === "rss" && link.title) {
          const fallbackTitle = link.title.slice(0, 200);
          const fallbackDesc = link.description ? link.description.slice(0, 600) : null;
          if (!matchesKeywordRules(`${fallbackTitle} ${fallbackDesc ?? ""}`, includeKeywords, excludeKeywords)) {
            result.filteredOutCount++;
            continue;
          }
          result.items.push({
            url: link.url,
            canonicalUrl: canon,
            title: fallbackTitle,
            description: fallbackDesc,
            icon: null,
            excerpt: fallbackDesc ?? "",
            tokenCount: fallbackDesc ? fallbackDesc.length : 0,
            lang: null,
            publishedAt: link.publishedAt ?? null,
            fetchedAt: Date.now(),
          });
          continue;
        }
        throw new Error(`HTTP ${pageRes.status}`);
      }
      const meta = extractMetadata(pageRes.body, pageRes.finalUrl);
      const readable = extractReadableExcerpt(pageRes.body, 800);
      const finalCanon = canonicalizeCrawlUrl(meta.canonicalUrl ?? pageRes.finalUrl) ?? canon;
      if (skipSet.has(finalCanon)) {
        result.skippedExistingCount++;
        continue;
      }
      const title = (meta.title || link.title || host).trim().slice(0, 200);
      const description = (meta.description || link.description || "").trim().slice(0, 600) || null;
      if (!matchesKeywordRules(`${title} ${description ?? ""} ${readable.excerpt}`, includeKeywords, excludeKeywords)) {
        result.filteredOutCount++;
        continue;
      }
      result.items.push({
        url: pageRes.finalUrl,
        canonicalUrl: finalCanon,
        title,
        description,
        icon: meta.icon,
        excerpt: readable.excerpt,
        tokenCount: readable.tokenCount,
        lang: meta.lang,
        publishedAt: link.publishedAt ?? null,
        fetchedAt: Date.now(),
      });
    } catch (err) {
      result.failedCount++;
      if (result.errors.length < 10) {
        result.errors.push({ url: link.url, reason: err instanceof Error ? err.message : String(err) });
      }
    }
  }

  result.durationMs = Date.now() - started;
  return result;
}
