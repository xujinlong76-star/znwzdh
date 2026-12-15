/**
 * HTML 元数据抽取。
 *
 * 不引入 cheerio 等依赖：只需要 title / og / description / icon，
 * 用轻量正则足够，且能避免把整棵 DOM 树读进内存（抓回来的页面可能很大）。
 * 顺序刻意对齐主流抓取器的优先级：og:* > twitter:* > name=description。
 */

export interface ExtractedMetadata {
  title: string | null;
  description: string | null;
  icon: string | null;
  /**
   * 图标的来源性质：
   *  - declared —— 页面自己声明的 link rel=icon / apple-touch-icon；
   *  - fallback —— 页面没声明，按站点根 /favicon.ico 猜的（不保证存在）；
   *  - null     —— HTTP 抓取没成功，连猜都猜不了。
   * 富化审核要按来源如实标注：把「猜的」当「抓到的」展示，等于替页面作证。
   */
  iconSource: "declared" | "fallback" | null;
  image: string | null;
  siteName: string | null;
  lang: string | null;
  themeColor: string | null;
  /** 页面声明的 `<link rel="canonical">`（已转绝对 URL，缺省为 null） */
  canonicalUrl?: string | null;
}

/**
 * 数字实体解码。
 *
 * 页面上的实体是**第三方输入**：`&#1114112;`、`&#x110000;` 这类越界值会让
 * `String.fromCodePoint` 直接抛 `RangeError`，而调用方 `extractMetadata` 在
 * enrich.ts 里位于 try 之外（try 只兜抓取）——一个坏实体就能把整条富化请求
 * 打成 500，投稿与 `refetch_metadata` 任务一起失败。越界与代理区一律降级成
 * U+FFFD：宁可得到一个带替换符的标题，也不能让整页抽取失败或把孤立代理项写进库
 * （PG 的 text 不接受孤立代理码位）。
 */
function decodeCodePoint(cp: number): string {
  if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff) return "\uFFFD";
  if (cp >= 0xd800 && cp <= 0xdfff) return "\uFFFD";
  return String.fromCodePoint(cp);
}

// 解码 HTML 实体：命名实体与数字实体，越界码位降级为 U+FFFD。
function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, d: string) => decodeCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => decodeCodePoint(parseInt(h, 16)));
}

// 解实体、压空白、去首尾；空串返回 null。
function clean(s: string | null | undefined): string | null {
  if (!s) return null;
  const t = decodeEntities(s).replace(/\s+/g, " ").trim();
  return t.length > 0 ? t : null;
}

/** 取 <meta> 的 content，支持 name/property 两种属性顺序及 HTML5 无引号属性 */
function metaContent(html: string, key: string): string | null {
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [
    new RegExp('<meta[^>]+(?:property|name|itemprop)=["\']?' + esc + '["\']?(?=[\\s/>])[^>]*?content=["\']([^"\']*)["\']', "i"),
    new RegExp('<meta[^>]+content=["\']([^"\']*)["\'][^>]*?(?:property|name|itemprop)=["\']?' + esc + '["\']?(?=[\\s/>])', "i"),
    new RegExp('<meta[^>]+(?:property|name|itemprop)=["\']?' + esc + '["\']?(?=[\\s/>])[^>]*?content=([^\\s"\'>]+)', "i"),
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m?.[1] !== undefined) return clean(m[1]);
  }
  return null;
}

interface JsonLdHints {
  name: string | null;
  description: string | null;
  inLanguage: string | null;
}

/** 从 `<script type="application/ld+json">` 轻量抽取名称/描述/语言作为 meta 缺省补充 */
function extractJsonLdHints(head: string): JsonLdHints {
  const hints: JsonLdHints = { name: null, description: null, inLanguage: null };
  const re = /<script[^>]+type=["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  let scanned = 0;
  while ((m = re.exec(head)) !== null && scanned < 4) {
    scanned++;
    const raw = (m[1] ?? "").trim();
    if (!raw || raw.length > 50_000) continue;
    try {
      const parsed = JSON.parse(raw) as unknown;
      const nodes: Record<string, unknown>[] = [];
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item === "object" && !Array.isArray(item)) nodes.push(item as Record<string, unknown>);
        }
      } else if (parsed && typeof parsed === "object") {
        const obj = parsed as Record<string, unknown>;
        nodes.push(obj);
        if (Array.isArray(obj["@graph"])) {
          for (const g of obj["@graph"]) {
            if (g && typeof g === "object" && !Array.isArray(g)) nodes.push(g as Record<string, unknown>);
          }
        }
      }
      for (const node of nodes) {
        if (!hints.name && typeof node.name === "string") hints.name = clean(node.name);
        if (!hints.description && typeof node.description === "string") hints.description = clean(node.description);
        if (!hints.inLanguage && typeof node.inLanguage === "string") hints.inLanguage = clean(node.inLanguage);
      }
    } catch {
      // 第三方站点 JSON-LD 常含注释/尾逗号，解析失败静默跳过
    }
  }
  return hints;
}

/**
 * 从 HTML 剥离脚本/样式/导航后抽取干净正文摘要与词元估算数（供采集质量评分与 AI 影子审核）。
 */
export function extractReadableExcerpt(
  html: string,
  maxChars = 2000,
): { excerpt: string; tokenCount: number } {
  const limit = Math.max(1, Math.min(12_000, Math.floor(maxChars)));
  const stripped = html
    .slice(0, 300_000)
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
    .replace(/<(?:nav|footer|aside)[\s\S]*?<\/(?:nav|footer|aside)>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ");
  const text = decodeEntities(stripped).replace(/\s+/g, " ").trim();
  if (!text) return { excerpt: "", tokenCount: 0 };
  // 词元估算：汉字按字计、拉丁/数字连续串按词计，避免中文页面按空格切词永远偏低
  const cjkCount = (text.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const latinWords = (text.match(/[a-zA-Z0-9]+/g) ?? []).length;
  const tokenCount = cjkCount + latinWords;
  return {
    excerpt: text.slice(0, limit),
    tokenCount,
  };
}

// 取正则第一个捕获组，解实体并清理后返回；无匹配返回 null。
function firstMatch(html: string, re: RegExp): string | null {
  const m = html.match(re);
  return m?.[1] !== undefined ? clean(m[1]) : null;
}

/** icon/image 候选 URL 的长度上限：超长一律丢弃，避免把整段 data: 载荷写进库 */
const MAX_ASSET_URL_LENGTH = 4096;

/**
 * 相对路径 -> 绝对 URL；只放行 http/https，其余（data:/javascript:/blob:/file: 等）
 * 与解析失败、超长候选一律返回 null（A2-6）。此前解析失败返回原值，等于把页面
 * 声明的任意 scheme 原样存下，展示层再拼进 href/src 时就是注入面。
 */
export function absolutize(candidate: string | null, base: string): string | null {
  if (!candidate || candidate.length > MAX_ASSET_URL_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(candidate, base);
  } catch {
    try { url = new URL(candidate); } catch { return null; }
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const out = url.toString();
  return out.length <= MAX_ASSET_URL_LENGTH ? out : null;
}

/**
 * 从 HTML 抽取元数据：标题、描述、图标、图片、站点名、语言、主题色。
 * @param html 页面 HTML（只读前 200KB 的 head 部分）
 * @param pageUrl 页面地址，用于把相对路径转绝对 URL
 * @returns 抽到的元数据；图标附来源标注（页面声明 / 根路径猜测）
 */
export function extractMetadata(html: string, pageUrl: string): ExtractedMetadata {
  const head = html.slice(0, 200_000);
  const jsonLd = extractJsonLdHints(head);

  const title =
    metaContent(head, "og:title") ??
    metaContent(head, "twitter:title") ??
    firstMatch(head, /<title[^>]*>([\s\S]*?)<\/title>/i) ??
    jsonLd.name;

  const description =
    metaContent(head, "og:description") ??
    metaContent(head, "twitter:description") ??
    metaContent(head, "description") ??
    jsonLd.description;

  // favicon 优先级：显式 link rel=icon > apple-touch-icon > og:image > /favicon.ico
  // rel 值两侧用 {0,64} 有界量词（A2-1）：旧写法是嵌套量词，无闭合引号的
  // "icon" 重复输入（200KB head 内）会触发灾难性回溯，public prefill 入口可达；
  // 有界后回溯上限恒定，真实 rel 值（icon/shortcut icon 等）远短于 64 字符。
  const iconCandidate =
    firstMatch(head, /<link[^>]+rel=["\'][^"\']{0,64}icon[^"\']{0,64}["\'][^>]*?href=["\']([^"\']+)/i) ??
    firstMatch(head, /<link[^>]+href=["\']([^"\']+)["\'][^>]*?rel=["\'][^"\']{0,64}icon[^"\']{0,64}["\']/i) ??
    firstMatch(head, /<link[^>]+rel=["\'"]apple-touch-icon["\'"][^>]*?href=["\']([^"\']+)/i);

  const canonicalCandidate =
    firstMatch(head, /<link[^>]+rel=["']?canonical["']?[^>]*?href=["']([^"']+)["']/i) ??
    firstMatch(head, /<link[^>]+href=["']([^"']+)["'][^>]*?rel=["']?canonical["']?/i);

  const image = metaContent(head, "og:image") ?? metaContent(head, "twitter:image");

  const declaredIcon = absolutize(iconCandidate, pageUrl);
  const fallbackIcon = declaredIcon ? null : absolutize("/favicon.ico", pageUrl);

  return {
    title,
    description,
    icon: declaredIcon ?? fallbackIcon,
    iconSource: declaredIcon ? "declared" : fallbackIcon ? "fallback" : null,
    image: absolutize(image, pageUrl),
    siteName: metaContent(head, "og:site_name") ?? jsonLd.name,
    lang: firstMatch(head, /<html[^>]+lang=["\']?([^"\'\s>]+)/i) ?? jsonLd.inLanguage,
    themeColor: metaContent(head, "theme-color"),
    canonicalUrl: absolutize(canonicalCandidate, pageUrl),
  };
}
