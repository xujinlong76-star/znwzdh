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
  // cp===0 同样降级：NUL 会被 PG text 拒收，写库整条失败（与孤立代理项同理）。
  if (!Number.isInteger(cp) || cp <= 0 || cp > 0x10ffff) return "\uFFFD";
  if (cp >= 0xd800 && cp <= 0xdfff) return "\uFFFD";
  return String.fromCodePoint(cp);
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  nbsp: " ",
};

// 解码 HTML 实体：命名实体与数字实体，越界码位降级为 U+FFFD。
// 必须单遍扫描：链式 replace 会把 `&amp;lt;` 先解成 `&lt;` 再解成 `<`，
// 把页面里本应是字面文本的实体还原成真标记字符存入库（双重解码）。
// 一趟正则 alternation + 回调分发，解码产物不再回扫，只解一层。
function decodeEntities(s: string): string {
  return s.replace(
    /&(amp|lt|gt|quot|nbsp);|&#(\d+);|&#x([0-9a-f]+);/gi,
    (whole, name: string | undefined, dec: string | undefined, hex: string | undefined) => {
      if (name !== undefined) return NAMED_ENTITIES[name.toLowerCase()] ?? whole;
      if (dec !== undefined) return decodeCodePoint(Number(dec));
      return decodeCodePoint(parseInt(hex as string, 16));
    },
  );
}

// 解实体、压空白、去首尾；空串返回 null。
function clean(s: string | null | undefined): string | null {
  if (!s) return null;
  const t = decodeEntities(s).replace(/\s+/g, " ").trim();
  return t.length > 0 ? t : null;
}

/** 取 <meta> 的 content，支持 name/property 两种属性顺序 */
function metaContent(html: string, key: string): string | null {
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [
    new RegExp('<meta[^>]+(?:property|name|itemprop)=["\']' + esc + '["\'][^>]*?content=["\']([^"\']*)', "i"),
    new RegExp('<meta[^>]+content=["\']([^"\']*)["\'][^>]*?(?:property|name|itemprop)=["\']' + esc + '["\']', "i"),
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m?.[1] !== undefined) return clean(m[1]);
  }
  return null;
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

  const title =
    metaContent(head, "og:title") ??
    metaContent(head, "twitter:title") ??
    firstMatch(head, /<title[^>]*>([\s\S]*?)<\/title>/i);

  const description =
    metaContent(head, "og:description") ??
    metaContent(head, "twitter:description") ??
    metaContent(head, "description");

  // favicon 优先级：显式 link rel=icon > apple-touch-icon > og:image > /favicon.ico
  // rel 值两侧用 {0,64} 有界量词（A2-1）：旧写法是嵌套量词，无闭合引号的
  // "icon" 重复输入（200KB head 内）会触发灾难性回溯，public prefill 入口可达；
  // 有界后回溯上限恒定，真实 rel 值（icon/shortcut icon 等）远短于 64 字符。
  const iconCandidate =
    firstMatch(head, /<link[^>]+rel=["\'][^"\']{0,64}icon[^"\']{0,64}["\'][^>]*?href=["\']([^"\']+)/i) ??
    firstMatch(head, /<link[^>]+href=["\']([^"\']+)["\'][^>]*?rel=["\'][^"\']{0,64}icon[^"\']{0,64}["\']/i) ??
    firstMatch(head, /<link[^>]+rel=["\'"]apple-touch-icon["\'"][^>]*?href=["\']([^"\']+)/i);

  const image = metaContent(head, "og:image") ?? metaContent(head, "twitter:image");

  const declaredIcon = absolutize(iconCandidate, pageUrl);
  const fallbackIcon = declaredIcon ? null : absolutize("/favicon.ico", pageUrl);

  return {
    title,
    description,
    icon: declaredIcon ?? fallbackIcon,
    iconSource: declaredIcon ? "declared" : fallbackIcon ? "fallback" : null,
    image: absolutize(image, pageUrl),
    siteName: metaContent(head, "og:site_name"),
    lang: firstMatch(head, /<html[^>]+lang=["\']([^"\']+)/i),
    themeColor: metaContent(head, "theme-color"),
  };
}
