/**
 * 资产与图标安全代理服务 (Asset & Icon Safe Proxy)
 *
 * 核心设计目标：
 *  1. 彻底解决全网近 5,000 个站点的 Favicon 外链 403 防盗链 (CORP/NotSameOrigin)、死链与证书过期问题；
 *  2. 严格防御 SSRF：基于 IP 解析与内网私有网段黑名单，禁止探测云元数据与本地私网；
 *  3. 两级缓存：内存 LRU + 磁盘文件持久缓存，配合 HTTP 304 协商缓存与 7 天强缓存；
 *  4. 确定性动态 SVG 兜底：远端完全不可达或超时时，动态生成高质感矢量品牌徽标，消除浏览器控制台网络报错。
 */

import type { FastifyPluginAsync } from "fastify";
import { createHash, randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { existsSync, mkdirSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
// ssrf 能力从主入口导出（packages/ai/src/index.ts 有 export * from "./ssrf.ts"）
import { isBlockedIp, safeFetch } from "@navhub/ai";
import type { AppContext } from "../context.ts";
import { sendError } from "../error-envelope.ts";

interface CachedIcon {
  buffer: Buffer;
  contentType: string;
  etag: string;
  updatedAt: number;
}

const MEMORY_CACHE = new Map<string, CachedIcon>();
const MAX_MEMORY_ITEMS = 1500;
const MAX_CONCURRENT_UPSTREAM_FETCHES = 8;
const MAX_WAIT_QUEUE = 32;
const SLOT_WAIT_TIMEOUT_MS = 2500;
let activeUpstreamFetches = 0;
const slotWaiters: Array<(acquired: boolean) => void> = [];

type FetchIconOutcome =
  | { kind: "ok"; buffer: Buffer; contentType: string; etag: string }
  | { kind: "miss"; buffer: Buffer; etag: string }
  | { kind: "shed" };

const IN_FLIGHT_FETCHES = new Map<string, Promise<FetchIconOutcome>>();

function acquireUpstreamSlot(): Promise<boolean> {
  if (activeUpstreamFetches < MAX_CONCURRENT_UPSTREAM_FETCHES) {
    activeUpstreamFetches += 1;
    return Promise.resolve(true);
  }
  if (slotWaiters.length >= MAX_WAIT_QUEUE) {
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolveSlot) => {
    let settled = false;
    const onGrant = (acquired: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveSlot(acquired);
    };
    const timer = setTimeout(() => {
      const idx = slotWaiters.indexOf(onGrant);
      if (idx >= 0) slotWaiters.splice(idx, 1);
      onGrant(false);
    }, SLOT_WAIT_TIMEOUT_MS);
    slotWaiters.push(onGrant);
  });
}

function releaseUpstreamSlot(): void {
  const next = slotWaiters.shift();
  if (next) {
    // 槽位直接移交给下一个排队请求，activeUpstreamFetches 保持不变
    next(true);
    return;
  }
  activeUpstreamFetches = Math.max(0, activeUpstreamFetches - 1);
}
const CACHE_DIR =
  existsSync(join(process.cwd(), "package.json")) && existsSync(join(process.cwd(), "..", "..", "package.json"))
    ? resolve(process.cwd(), "..", "..", ".cache", "icons")
    : resolve(process.cwd(), ".cache", "icons");

/**
 * 内存缓存的唯一写入口。
 *
 * 图标有三条进入内存的路径：磁盘命中回升、成功抓取、SVG 兜底。上限原先只写在
 * 成功抓取那一条上，于是每个抓不到图标的主机都从兜底路径留下一条永久条目
 * ——常驻字节数按「访问过的主机数」增长，上限形同虚设。
 */
function rememberIcon(hostHash: string, entry: CachedIcon): void {
  // 已有条目先删再写：刷新 LRU 位置，且不因「更新已有键」误 evict 最旧条目
  MEMORY_CACHE.delete(hostHash);
  if (MEMORY_CACHE.size >= MAX_MEMORY_ITEMS) {
    const oldest = MEMORY_CACHE.keys().next().value;
    if (oldest) MEMORY_CACHE.delete(oldest);
  }
  MEMORY_CACHE.set(hostHash, entry);
}

/**
 * 缓存新鲜期：此前 updatedAt 只写不读，内存/磁盘缓存永不过期——一次探测
 * 失败生成的字母 SVG 兜底会永久驻留，真实图标换了也永远是旧图。
 * 真实图标与 Cache-Control 的 7 天同口径；兜底 SVG 只给 1 小时。
 */
export const ICON_CACHE_TTL_MS = 7 * 24 * 3600 * 1000;
export const ICON_FALLBACK_TTL_MS = 3600 * 1000;

export function iconCacheTtlMs(contentType: string): number {
  return contentType === "image/svg+xml" ? ICON_FALLBACK_TTL_MS : ICON_CACHE_TTL_MS;
}

/**
 * 条目是否仍新鲜；updatedAt 缺失/非法（历史磁盘 meta）一律按过期处理，
 * 未来时刻同样判过期——时钟回拨或伪造 meta 不得让条目「永鲜」。
 */
export function isFreshIconCache(
  entry: { contentType: string; updatedAt?: unknown },
  now: number = Date.now(),
): boolean {
  return (
    typeof entry.updatedAt === "number" &&
    Number.isFinite(entry.updatedAt) &&
    entry.updatedAt <= now &&
    now - entry.updatedAt < iconCacheTtlMs(entry.contentType)
  );
}

/**
 * 原子落盘临时后缀：pid + 时刻 + 随机熵。此前只有 pid+毫秒，
 * 同进程同毫秒并发写同一图标会撞同一临时文件互相截断。
 */
export function iconCacheTmpSuffix(): string {
  return `.tmp-${process.pid}-${Date.now()}-${randomBytes(6).toString("hex")}`;
}

// 确保本地磁盘缓存目录存在
try {
  mkdirSync(CACHE_DIR, { recursive: true });
} catch {
  // 显式降级（非静默）：目录创建失败只影响磁盘缓存，可忽略：内存缓存与远端抓取仍可用
}

const PRESET_GRADIENTS = [
  { from: "#6366f1", to: "#a855f7" },
  { from: "#3b82f6", to: "#06b6d4" },
  { from: "#10b981", to: "#14b8a6" },
  { from: "#f59e0b", to: "#ef4444" },
  { from: "#ec4899", to: "#8b5cf6" },
  { from: "#06b6d4", to: "#3b82f6" },
  { from: "#84cc16", to: "#10b981" },
  { from: "#f43f5e", to: "#fb923c" },
  { from: "#8b5cf6", to: "#ec4899" },
  { from: "#0ea5e9", to: "#6366f1" },
] as const;

// FNV-1a 哈希：给兜底图标选渐变色
function fnv1aHash(str: string): number {
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

// 位图 MIME 白名单：拒绝 svg+xml（外部不可信存储型 XSS 载体）与非常规类型
const SAFE_ICON_TYPES = /^(image\/(png|jpeg|webp|gif|x-icon|vnd\.microsoft\.icon|avif))(;|$)/;
const ICON_CSP_HEADER = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

/**
 * R60：magic bytes 判定实际图片格式（与 U1 的 bitmapFormat 同款口径，
 * 见 apps/web-overlay/src/lib/site-assets.ts 的 detectImageFormat）。
 * 只验上游 Content-Type 响应头不够：上游可声明 image/png 却返回脚本/HTML
 * 字节；落盘前必须与声明类型逐字节对上，不一致就丢弃、走 SVG 兜底。
 */
type IconBitmapFormat = "png" | "jpeg" | "webp" | "gif" | "x-icon" | "avif";

function detectIconFormat(buf: Buffer): IconBitmapFormat | undefined {
  if (buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "webp";
  if (buf.length >= 6 && (buf.toString("ascii", 0, 6) === "GIF87a" || buf.toString("ascii", 0, 6) === "GIF89a")) return "gif";
  if (
    buf.length >= 12 &&
    buf.toString("ascii", 4, 8) === "ftyp" &&
    (buf.toString("ascii", 8, 12) === "avif" || buf.toString("ascii", 8, 12) === "avis")
  ) {
    return "avif";
  }
  if (buf.length >= 4 && buf[0] === 0 && buf[1] === 0 && buf[2] === 1 && buf[3] === 0) return "x-icon";
  return undefined;
}

/** 声明 MIME（已 strip 参数）→ 期望的 magic bytes 格式；未知类型直接判不一致。 */
function iconFormatForMime(mime: string): IconBitmapFormat | undefined {
  switch (mime) {
    case "image/png":
      return "png";
    case "image/jpeg":
      return "jpeg";
    case "image/webp":
      return "webp";
    case "image/gif":
      return "gif";
    case "image/x-icon":
    case "image/vnd.microsoft.icon":
      return "x-icon";
    case "image/avif":
      return "avif";
    default:
      return undefined;
  }
}

/** magic bytes 是否与声明类型一致（R60 落盘/回显前的唯一准入判定）。 */
function iconBytesMatchDeclaredType(buf: Buffer, declaredMime: string): boolean {
  const expected = iconFormatForMime(declaredMime);
  if (!expected) return false;
  return detectIconFormat(buf) === expected;
}

/**
 * 解析位图最大边长（像素），用于区分 16×16 低清 /favicon.ico 与高清候选。
 * 无法确定时返回 null（不误判为低清）。
 */
export function iconMaxDimension(buf: Buffer, declaredMime: string): number | null {
  const fmt = iconFormatForMime(declaredMime);
  if (fmt === "png" && buf.length >= 24) {
    return Math.max(buf.readUInt32BE(16), buf.readUInt32BE(20));
  }
  if (fmt === "x-icon" && buf.length >= 6) {
    const count = buf.readUInt16LE(4);
    if (count === 0) return null;
    let maxDim = 0;
    for (let i = 0; i < count && 6 + i * 16 + 2 <= buf.length; i++) {
      const w = buf[6 + i * 16] === 0 ? 256 : (buf[6 + i * 16] ?? 0);
      const h = buf[6 + i * 16 + 1] === 0 ? 256 : (buf[6 + i * 16 + 1] ?? 0);
      if (w > maxDim) maxDim = w;
      if (h > maxDim) maxDim = h;
    }
    return maxDim > 0 ? maxDim : null;
  }
  return null;
}

// 转义 XML 特殊字符（兜底 SVG 用）
function escapeXmlChar(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

// 生成兜底图标 SVG：按种子哈希选渐变，首字母大写
function generateFallbackSvg(monogram: string, seed: string): string {
  const hash = fnv1aHash(seed || "navhub");
  const palette = PRESET_GRADIENTS[hash % PRESET_GRADIENTS.length]!;
  const char = escapeXmlChar((monogram || "N").slice(0, 1).toUpperCase());

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
  <defs>
    <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${palette.from}" />
      <stop offset="100%" stop-color="${palette.to}" />
    </linearGradient>
  </defs>
  <rect width="64" height="64" rx="14" fill="url(#g)" />
  <text x="32" y="42" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif" font-size="28" font-weight="bold" fill="#ffffff" text-anchor="middle" dominant-baseline="alphabetic">${char}</text>
</svg>`;
}

/**
 * 解析首页声明的图标（link rel=icon/apple-touch-icon）。
 * 107 个字母兜底站多为声明图标不在根 /favicon.ico；只取位图候选
 * （svg 仍被 SAFE_ICON_TYPES 拒绝，不进队列），apple-touch-icon 优先。
 */
export function parseDeclaredIconUrls(html: string, baseUrl: string): string[] {
  const found: { url: string; rank: number }[] = [];
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    // 兼容 HTML5 双引号、单引号与无引号属性（百度网盘等站实测无引号 link）
    const relMatch = /\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/i.exec(tag);
    const rel = (relMatch?.[1] ?? relMatch?.[2] ?? relMatch?.[3] ?? "").toLowerCase();
    if (!/(^|\s)(shortcut\s+)?icon(\s|$)|apple-touch-icon/.test(rel)) continue;
    const hrefMatch = /\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>"']+))/i.exec(tag);
    const href = hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3];
    if (!href || /\.svg(\?|$)/i.test(href)) continue;
    try {
      const url = new URL(href, baseUrl);
      if (url.protocol !== "https:" && url.protocol !== "http:") continue;
      found.push({ url: url.toString(), rank: rel.includes("apple-touch") ? 0 : 1 });
    } catch { /* 非法 href 跳过 */ }
  }
  return [...new Map(found.sort((a, b) => a.rank - b.rank).map((f) => [f.url, f.url])).values()].slice(0, 4);
}

// 注册资产路由：GET /api/assets/icon（图标代理与兜底 SVG，位图 MIME 白名单）
export const assetRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app) => {
  app.get(
    "/api/assets/icon",
    {
      config: {
        scope: "public",
        rateLimit: { max: 300, timeWindow: "1 minute" },
      },
    },
    async (req, reply) => {
      const query = (req.query || {}) as { url?: string; domain?: string; title?: string };
      const rawTarget = (query.url || query.domain || "").trim();

      if (!rawTarget) {
        return reply.send(sendError(reply, 400, undefined, "必须提供 url 或 domain 参数"));
      }

      let parsedUrl: URL;
      try {
        parsedUrl = new URL(rawTarget.startsWith("http") ? rawTarget : `https://${rawTarget}`);
      } catch {
        return reply.send(sendError(reply, 400, undefined, "目标地址格式无效"));
      }

      const requestHost = parsedUrl.hostname.toLowerCase();
      const hostname = requestHost.replace(/^www\./, "");
      const hasWwwVariant = requestHost.startsWith("www.") && requestHost !== hostname;
      const hostHash = createHash("md5").update(hostname).digest("hex").slice(0, 16);
      const titleFallback = (query.title || hostname).trim();
      const monogram = titleFallback.replace(/^[\p{P}\p{S}\s]+/u, "")[0] || hostname[0] || "N";

      // 1. 检查客户端 If-None-Match 协商缓存
      const clientEtag = req.headers["if-none-match"];
      let memoryCached = MEMORY_CACHE.get(hostHash);
      if (memoryCached && !isFreshIconCache(memoryCached)) {
        MEMORY_CACHE.delete(hostHash);
        memoryCached = undefined;
      }
      if (memoryCached && clientEtag && clientEtag === memoryCached.etag) {
        return reply
          .code(304)
          .header("Cache-Control", `public, max-age=${Math.floor(iconCacheTtlMs(memoryCached.contentType) / 1000)}, stale-while-revalidate=86400`)
          .header("ETag", memoryCached.etag)
          .send();
      }

      // 2. 检查内存缓存命中
      if (memoryCached) {
        return reply
          .header("Content-Type", memoryCached.contentType)
          .header("Cache-Control", "public, max-age=604800, stale-while-revalidate=86400")
          .header("Content-Security-Policy", ICON_CSP_HEADER)
          .header("X-Content-Type-Options", "nosniff")
          .header("ETag", memoryCached.etag)
          .send(memoryCached.buffer);
      }

      // 3. 检查磁盘文件缓存（异步读取：本路由是被高频拉取的公开端点，
      //    同步 fs 会阻塞事件循环；miss 时导航到下一段逻辑）
      const diskMetaPath = join(CACHE_DIR, `${hostHash}.json`);
      const diskDataPath = join(CACHE_DIR, `${hostHash}.bin`);
      try {
        const [metaRaw, buf] = await Promise.all([
          readFile(diskMetaPath, "utf-8"),
          readFile(diskDataPath),
        ]);
        const meta = JSON.parse(metaRaw) as { contentType: string; etag: string; updatedAt?: number };
        if (!isFreshIconCache({ contentType: meta.contentType ?? "", updatedAt: meta.updatedAt })) {
          throw new Error("Cached icon expired");
        }
        // 校验磁盘缓存 MIME 白名单，防止历史遗留的外部 image/svg+xml 缓存被同源回显
        const normalizedMetaType = ((meta.contentType || "").split(";")[0] ?? "").trim().toLowerCase();
        if (!SAFE_ICON_TYPES.test(normalizedMetaType)) {
          throw new Error("Unsafe cached icon content-type");
        }
        // R60：历史缓存也可能是在 magic 校验上线前落盘的——回显前同样验字节，
        // 不一致就当缓存未命中（走重新抓取 / SVG 兜底），不直接回显。
        if (!iconBytesMatchDeclaredType(buf, normalizedMetaType)) {
          throw new Error("Cached icon bytes do not match declared content-type");
        }
        rememberIcon(hostHash, {
          buffer: buf,
          contentType: normalizedMetaType,
          etag: meta.etag,
          // 保留磁盘条目的原始时刻：回升进内存不能把新鲜期重新续满 7 天
          updatedAt: meta.updatedAt as number,
        });
        if (clientEtag && clientEtag === meta.etag) {
          return reply
            .code(304)
            .header("Cache-Control", "public, max-age=604800, stale-while-revalidate=86400")
            .header("ETag", meta.etag)
            .send();
        }
        return reply
          .header("Content-Type", normalizedMetaType)
          .header("Cache-Control", "public, max-age=604800, stale-while-revalidate=86400")
          .header("Content-Security-Policy", ICON_CSP_HEADER)
          .header("X-Content-Type-Options", "nosniff")
          .header("ETag", meta.etag)
          .send(buf);
      } catch {
        // 磁盘缺失、损坏或类型不合规，继续向下抓取
      }

      // 4. SSRF 安全防线：进行 DNS 解析与内网 IP 过滤
      try {
        const addresses = await lookup(hostname, { all: true });
        for (const addr of addresses) {
          if (isBlockedIp(addr.address)) {
            // 命中国家级内网/私网保留地址，禁止服务端出站请求
            const fallbackSvg = generateFallbackSvg(monogram, hostname);
            return reply
              .header("Content-Type", "image/svg+xml")
              .header("Cache-Control", "public, max-age=86400")
              .header("Content-Security-Policy", ICON_CSP_HEADER)
              .header("X-Content-Type-Options", "nosniff")
              .send(fallbackSvg);
          }
        }
      } catch {
        // DNS 解析失败，直接返回精美 SVG 兜底
        const fallbackSvg = generateFallbackSvg(monogram, hostname);
        return reply
          .header("Content-Type", "image/svg+xml")
          .header("Cache-Control", "public, max-age=86400")
          .header("Content-Security-Policy", ICON_CSP_HEADER)
          .header("X-Content-Type-Options", "nosniff")
          .send(fallbackSvg);
      }

      // 5. 同域 singleflight + 有界并发等待队列（修复 >8 并发突发即丢字母 SVG 并缓存 1 小时根因）
      let inFlight = IN_FLIGHT_FETCHES.get(hostHash);
      if (!inFlight) {
        inFlight = (async (): Promise<FetchIconOutcome> => {
          const acquired = await acquireUpstreamSlot();
          if (!acquired) {
            // 队列满或等候超时：绝不把临时削峰写进 MEMORY_CACHE 污染 1 小时
            return { kind: "shed" };
          }
          const queue: string[] = [
            `https://${hostname}/favicon.ico`,
            `https://${hostname}/apple-touch-icon.png`,
            `https://${hostname}/favicon.png`,
            `http://${hostname}/favicon.ico`,
          ];
          const MAX_REDIRECT_HOPS = 3;
          let iconBuffer: Buffer | null = null;
          let contentType = "image/x-icon";
          let lowResCandidate: { buffer: Buffer; contentType: string } | null = null;
          let wwwFallbackTried = false;

          try {
            const probeHeaders = {
              "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
              Accept: "image/png,image/jpeg,image/webp,image/gif,image/x-icon,image/vnd.microsoft.icon,image/avif",
            };
            for (let phase = 0; phase < 3 && !iconBuffer; phase++) {
              while (queue.length > 0 && !iconBuffer) {
                const pUrl = queue.shift()!;
                try {
                  const result = await safeFetch(pUrl, {
                    timeoutMs: 3500,
                    maxRedirects: MAX_REDIRECT_HOPS,
                    maxBytes: 512 * 1024,
                    headers: probeHeaders,
                  });
                  if (result.status === 200) {
                    const ct = ((result.headers.get("content-type") || "").split(";")[0] ?? "").trim().toLowerCase();
                    if (SAFE_ICON_TYPES.test(ct)) {
                      const fetched = Buffer.from(result.body);
                      if (iconBytesMatchDeclaredType(fetched, ct)) {
                        const maxDim = iconMaxDimension(fetched, ct);
                        // 16x16 低清 /favicon.ico 暂存为兜底，继续探高清 /apple-touch-icon.png（17173 形态）
                        if (
                          !lowResCandidate &&
                          (ct === "image/x-icon" || ct === "image/vnd.microsoft.icon") &&
                          maxDim !== null &&
                          maxDim <= 16
                        ) {
                          lowResCandidate = { buffer: fetched, contentType: ct };
                          continue;
                        }
                        iconBuffer = fetched;
                        contentType = ct;
                        break;
                      }
                    }
                  }
                } catch {
                  // 单个候选失败只废该候选，继续试队列下一个
                }
              }
              if (iconBuffer) break;
              // 阶段二：根路径全灭（或仅有 16px 低清 ico）时抓首页声明图标再试
              if (phase === 0) {
                try {
                  const home = await safeFetch(`https://${hostname}/`, {
                    timeoutMs: 3500,
                    maxRedirects: MAX_REDIRECT_HOPS,
                    maxBytes: 256 * 1024,
                    truncateOnLimit: true,
                    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/122.0.0.0 Safari/537.36", Accept: "text/html", "Accept-Encoding": "gzip, deflate, br" },
                  });
                  if (home.status === 200) {
                    queue.push(...parseDeclaredIconUrls(Buffer.from(home.body).toString("utf-8"), home.finalUrl || `https://${hostname}/`));
                  }
                } catch { /* 首页不可达继续后续回退 */ }
              }
              // 阶段三：若请求显式带 www. 且 apex 全灭（且无低清 ico），补探 www. 主机（不改变缓存键 hostHash）
              if (phase === 1 && !lowResCandidate && hasWwwVariant && !wwwFallbackTried) {
                wwwFallbackTried = true;
                queue.push(
                  `https://${requestHost}/favicon.ico`,
                  `https://${requestHost}/apple-touch-icon.png`,
                  `https://${requestHost}/favicon.png`,
                );
                try {
                  const wwwHome = await safeFetch(`https://${requestHost}/`, {
                    timeoutMs: 3500,
                    maxRedirects: MAX_REDIRECT_HOPS,
                    maxBytes: 256 * 1024,
                    truncateOnLimit: true,
                    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/122.0.0.0 Safari/537.36", Accept: "text/html", "Accept-Encoding": "gzip, deflate, br" },
                  });
                  if (wwwHome.status === 200) {
                    queue.push(...parseDeclaredIconUrls(Buffer.from(wwwHome.body).toString("utf-8"), wwwHome.finalUrl || `https://${requestHost}/`));
                  }
                } catch { /* www 首页亦不可达则落兜底 */ }
              }
              if (phase >= 1 && queue.length === 0) break;
            }
          } finally {
            releaseUpstreamSlot();
          }

          if (!iconBuffer && lowResCandidate) {
            iconBuffer = lowResCandidate.buffer;
            contentType = lowResCandidate.contentType;
          }

          if (iconBuffer) {
            const etag = `W/"${createHash("md5").update(iconBuffer).digest("hex")}"`;
            rememberIcon(hostHash, { buffer: iconBuffer, contentType, etag, updatedAt: Date.now() });
            try {
              const tmpSuffix = iconCacheTmpSuffix();
              await writeFile(diskDataPath + tmpSuffix, iconBuffer);
              await rename(diskDataPath + tmpSuffix, diskDataPath);
              await writeFile(
                diskMetaPath + tmpSuffix,
                JSON.stringify({ contentType, etag, updatedAt: Date.now() }),
              );
              await rename(diskMetaPath + tmpSuffix, diskMetaPath);
            } catch {
              // 显式降级：缓存落盘失败不影响本次响应
            }
            return { kind: "ok", buffer: iconBuffer, contentType, etag };
          }

          const fallbackSvg = generateFallbackSvg(monogram, hostname);
          const svgBuf = Buffer.from(fallbackSvg, "utf-8");
          const etag = `W/"svg_${hostHash}"`;
          rememberIcon(hostHash, { buffer: svgBuf, contentType: "image/svg+xml", etag, updatedAt: Date.now() });
          return { kind: "miss", buffer: svgBuf, etag };
        })().finally(() => {
          IN_FLIGHT_FETCHES.delete(hostHash);
        });
        IN_FLIGHT_FETCHES.set(hostHash, inFlight);
      }

      const outcome = await inFlight;
      if (outcome.kind === "ok") {
        return reply
          .header("Content-Type", outcome.contentType)
          .header("Cache-Control", "public, max-age=604800, stale-while-revalidate=86400")
          .header("Content-Security-Policy", ICON_CSP_HEADER)
          .header("X-Content-Type-Options", "nosniff")
          .header("ETag", outcome.etag)
          .send(outcome.buffer);
      }
      if (outcome.kind === "shed") {
        const fallbackSvg = generateFallbackSvg(monogram, hostname);
        return reply
          .header("Content-Type", "image/svg+xml")
          .header("Cache-Control", "public, max-age=60")
          .header("Content-Security-Policy", ICON_CSP_HEADER)
          .header("X-Content-Type-Options", "nosniff")
          .send(fallbackSvg);
      }
      return reply
        .header("Content-Type", "image/svg+xml")
        .header("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400")
        .header("Content-Security-Policy", ICON_CSP_HEADER)
        .header("X-Content-Type-Options", "nosniff")
        .header("ETag", outcome.etag)
        .send(outcome.buffer);
    }
  );
};
