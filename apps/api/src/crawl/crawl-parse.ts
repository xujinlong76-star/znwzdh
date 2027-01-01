/**
 * 采集解析层（P1-2 线A）：sitemap / RSS / Atom / 列表页的 URL 发现。
 *
 * 为什么手写提取而不是引入 XML 解析库：sitemap 与 feed 的目标字段只有
 * loc/link/title/description 几个扁平标签，提取口径可被契约测试钉死
 * （CDATA、实体、命名空间前缀、畸形输入）；引入解析库要动 lockfile 与
 * 双写 package.json，且其宽容解析在畸形 XML 上同样要靠契约测试兜底。
 * 取舍已在核对报告方案比较中登记，契约测试见 crawl-parse.test.ts。
 *
 * 安全边界：解析只做字符串提取，不执行任何外部实体/引用（无 XXE 面）；
 * 提取出的 URL 一律由调用方过 canonicalizeUrl + http(s) 校验后才入队，
 * 抓取本身走 guardedFetch（SSRF 防护不降）。
 */
import { gunzipSync } from "node:zlib";

export interface SitemapEntry {
  loc: string;
  lastmod: string | null;
}

export interface SitemapParseResult {
  /** urlset 的页面条目 */
  urls: SitemapEntry[];
  /** sitemapindex 的子 sitemap 地址 */
  sitemaps: string[];
}

export interface FeedItem {
  link: string;
  title: string | null;
  description: string | null;
}

/** gzip 魔数判定：sitemap.xml.gz 以文件体形式下发时 guardedFetch 的 body 已被有损解码，必须走字节。 */
export function isGzipBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

/**
 * 把抓取结果归一成文本：gzip 魔数 → 解压后 UTF-8 解码；否则用 body。
 * 解压失败返回 null（调用方按解析失败处置，不把乱码喂给解析器）。
 */
/** 解压后上限：压缩体虽已被调用方限 4MiB，高压缩比 gzip 仍可展开数 GB 同步打爆内存/事件循环。 */
export const MAX_CRAWL_DECOMPRESSED_BYTES = 32 * 1024 * 1024;

export function decodeCrawlBody(body: string, bodyBytes: Uint8Array): string | null {
  if (!isGzipBytes(bodyBytes)) return body;
  try {
    return gunzipSync(bodyBytes, { maxOutputLength: MAX_CRAWL_DECOMPRESSED_BYTES }).toString("utf8");
  } catch {
    return null;
  }
}

// 解码 XML 实体：命名实体与数字实体，越界码位降级为 U+FFFD（与 metadata.ts 同口径）
function decodeXmlEntities(s: string): string {
  const decodeCp = (cp: number): string => {
    if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff) return "\uFFFD";
    if (cp >= 0xd800 && cp <= 0xdfff) return "\uFFFD";
    return String.fromCodePoint(cp);
  };
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, d: string) => decodeCp(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => decodeCp(parseInt(h, 16)))
    .replace(/&amp;/g, "&");
}

/** 取标签内文：支持 CDATA 包裹与实体解码；标签可带命名空间前缀。 */
function tagText(block: string, tag: string): string | null {
  const re = new RegExp(
    `<(?:[\\w.-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w.-]+:)?${tag}\\s*>`,
    "i",
  );
  const m = block.match(re);
  if (m?.[1] === undefined) return null;
  let inner = m[1];
  const cdata = inner.match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
  if (cdata?.[1] !== undefined) inner = cdata[1];
  const text = decodeXmlEntities(inner).replace(/\s+/g, " ").trim();
  return text.length > 0 ? text : null;
}

/** 按块切分：取全部 <tag>...</tag> 块（带可选命名空间前缀）。 */
function tagBlocks(xml: string, tag: string): string[] {
  const re = new RegExp(`<(?:[\\w.-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w.-]+:)?${tag}\\s*>`, "gi");
  const out: string[] = [];
  for (const m of xml.matchAll(re)) {
    if (m[1] !== undefined) out.push(m[1]);
  }
  return out;
}

/**
 * 解析 sitemap：urlset → urls；sitemapindex → sitemaps。
 * 两者可同现（畸形站）时都返回，调用方按深度口径处置。
 * loc 缺失/为空的条目跳过；上限由调用方截断（解析层不静默丢弃计数）。
 */
export function parseSitemap(xml: string): SitemapParseResult {
  const urls: SitemapEntry[] = [];
  for (const block of tagBlocks(xml, "url")) {
    const loc = tagText(block, "loc");
    if (!loc) continue;
    urls.push({ loc, lastmod: tagText(block, "lastmod") });
  }
  const sitemaps: string[] = [];
  for (const block of tagBlocks(xml, "sitemap")) {
    const loc = tagText(block, "loc");
    if (loc) sitemaps.push(loc);
  }
  return { urls, sitemaps };
}

/**
 * 解析 RSS 2.0 / Atom：条目 link + title + description/summary。
 * Atom 的 link 是 href 属性（rel=alternate 优先，无 rel 亦可）。
 */
export function parseFeed(xml: string): FeedItem[] {
  const items: FeedItem[] = [];
  // RSS: <item>
  for (const block of tagBlocks(xml, "item")) {
    const link = tagText(block, "link");
    if (!link) continue;
    items.push({
      link,
      title: tagText(block, "title"),
      description: tagText(block, "description"),
    });
  }
  if (items.length > 0) return items;
  // Atom: <entry>
  for (const block of tagBlocks(xml, "entry")) {
    const link = atomEntryLink(block);
    if (!link) continue;
    items.push({
      link,
      title: tagText(block, "title"),
      description: tagText(block, "summary") ?? tagText(block, "content"),
    });
  }
  return items;
}

function atomEntryLink(entryBlock: string): string | null {
  const linkTags = entryBlock.match(/<(?:[\w.-]+:)?link\b[^>]*>/gi) ?? [];
  let fallback: string | null = null;
  for (const tag of linkTags) {
    const href = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
    if (!href) continue;
    const rel = tag.match(/\brel\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase();
    const decoded = decodeXmlEntities(href).trim();
    if (rel === "alternate" || rel === undefined) return decoded;
    fallback ??= decoded;
  }
  return fallback;
}

/**
 * 从列表页提取同 host 的候选链接（绝对化、去锚点、去重）。
 * 跨 host 链接不收：列表页源的语义是「本站目录」，跨站外链走站点
 * 关系面而不是采集面，避免一页外链把队列带偏。
 */
export function extractPageLinks(html: string, pageUrl: string): string[] {
  let base: URL;
  try {
    base = new URL(pageUrl);
  } catch {
    return [];
  }
  const out: string[] = [];
  const seen = new Set<string>();
  const re = /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  for (const m of html.matchAll(re)) {
    const raw = (m[1] ?? m[2] ?? m[3] ?? "").trim();
    if (!raw || raw.startsWith("#")) continue;
    if (/^(javascript|mailto|tel|data|blob):/i.test(raw)) continue;
    let abs: URL;
    try {
      abs = new URL(decodeXmlEntities(raw), base);
    } catch {
      continue;
    }
    if (abs.protocol !== "http:" && abs.protocol !== "https:") continue;
    if (abs.host !== base.host) continue;
    abs.hash = "";
    const text = abs.toString();
    if (seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}

/**
 * 正文信息量计数（候选 evidence.tokenCount 契约）：
 * 去脚本/样式/标签后，CJK 字符逐字计、拉丁词按词计。
 * 评分口径（scoreCrawlCandidate）：>=300 充分、>=80 达标——
 * 本计数只需单调反映信息量，不追求分词精确。
 */
export function countTextTokens(html: string): number {
  const text = html
    .replace(/<script\b[\s\S]*?<\/script\b[^>]*>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style\b[^>]*>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  const decoded = decodeXmlEntities(text);
  let count = 0;
  for (const ch of decoded) {
    const cp = ch.codePointAt(0) ?? 0;
    // CJK 统一表意 + 扩展 A + 假名 + 谚文音节：逐字计
    if (
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0x3400 && cp <= 0x4dbf) ||
      (cp >= 0x3040 && cp <= 0x30ff) ||
      (cp >= 0xac00 && cp <= 0xd7af)
    ) {
      count += 1;
    }
  }
  const words = decoded.match(/[A-Za-z0-9]+(?:['-][A-Za-z0-9]+)*/g);
  count += words?.length ?? 0;
  return count;
}

/** 粗判正文是否 HTML（决定是否走元数据抽取/候选产出；非 HTML 不产候选）。 */
export function looksLikeHtml(body: string, contentType: string | null): boolean {
  if (contentType && /text\/html|application\/xhtml/i.test(contentType)) return true;
  const head = body.slice(0, 4096).toLowerCase();
  return head.includes("<html") || head.includes("<!doctype html") || head.includes("<title");
}
