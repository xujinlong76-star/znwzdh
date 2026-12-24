/**
 * 站点详情 slug 派生（2026-12-24 SEO slug 化，审计 Critical：
 * 详情 URL 全 UUID 占 sitemap 88.7%，无关键词信号）。
 *
 * 派生顺序（首次分配时用一次，落库后冻结——改名/改 URL 不重写，
 * 稳定性由存储层保证，见 store migrateSiteSlugs / createSite）：
 * 1. 英文名 titleEn 的 ASCII slug（Facebook → facebook）；
 * 2. 标题里的 ASCII 品牌段（ChatGPT 聊天机器人 → chatgpt；
 *    单字母碎片如「B站」的 b 不算品牌段，跳过）；
 * 3. 域名品牌段（百度 baidu.com → baidu，巧手打字通 laidazi.com →
 *    laidazi）：中文品牌的域名通常就是品牌拼音/英文名，比整名拼音
 *    全拼（qiaoshoudazitong）短且是站点自选标识；共享托管域名取
 *    子域段（mytool.github.io → mytool），不取平台段；
 * 4. 中文名拼音全拼（域名是 IP/punycode/通用段/共享托管裸域时）；
 * 5. 兜底 "site"。
 *
 * 冲突消解不在纯函数里：存储层按全表占用确定性补 -2/-3
 * （与类目 slug 同口径，见 taxonomy-rules.categorySlug）。
 */
import { pinyinTraits } from "./pinyin.ts";
import { looksLikeUuid } from "./taxonomy-rules.ts";

/** slug 长度上限（与类目 slug 同档，URL 可见段留余量） */
export const SITE_SLUG_MAX = 60;

/** 不作品牌段的通用标签（域名段与标题 ASCII 段共用） */
const GENERIC_LABELS = new Set([
  "www", "app", "apps", "m", "mobile", "api", "blog", "shop", "store",
  "cn", "en", "zh", "home", "index", "web", "site", "sites", "nav",
  "go", "link", "open", "my", "account", "login", "support", "help",
  "docs", "dev", "test", "demo", "cloud", "data", "official", "online",
  "free", "platform", "website", "homepage",
]);

/** 共享托管后缀：品牌段在后缀左侧的子域里，裸域无品牌段 */
const SHARED_HOST_SUFFIXES = [
  "github.io", "gitlab.io", "bitbucket.io", "vercel.app", "netlify.app",
  "pages.dev", "workers.dev", "herokuapp.com", "blogspot.com",
  "wordpress.com", "notion.site", "gitbook.io", "readthedocs.io",
  "surge.sh", "glitch.me", "replit.app", "streamlit.app", "hf.space",
  "tumblr.com", "medium.com", "sourceforge.net", "typepad.com",
  "firebaseapp.com", "web.app", "appspot.com", "azurewebsites.net",
];

/** 二级公共后缀：品牌段在它左侧（example.com.cn → example） */
const SECOND_LEVEL_SUFFIXES = new Set([
  "com.cn", "net.cn", "org.cn", "gov.cn", "edu.cn", "ac.cn",
  "co.uk", "org.uk", "me.uk", "com.au", "net.au", "org.au",
  "co.jp", "or.jp", "ne.jp", "com.tw", "org.tw", "com.hk", "org.hk",
  "com.sg", "co.kr", "or.kr", "com.br", "com.mx", "co.in", "com.tr",
  "co.nz", "com.ar", "com.co", "com.pe", "com.ve", "co.za",
]);

/** 去首尾 '-'（线性扫描，理由同 taxonomy-rules.trimDashes） */
function trimDashes(s: string): string {
  let start = 0;
  let end = s.length;
  while (start < end && s.charCodeAt(start) === 0x2d) start++;
  while (end > start && s.charCodeAt(end - 1) === 0x2d) end--;
  return start === 0 && end === s.length ? s : s.slice(start, end);
}

/** ASCII slug 化并截断到上限（截断后去尾 '-'） */
function asciiSlug(input: string): string {
  const collapsed = (input ?? "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-");
  return trimDashes(trimDashes(collapsed).slice(0, SITE_SLUG_MAX));
}

/** 域名品牌段；无可用段（IP/punycode/通用段/共享托管裸域）返回空串 */
function domainSlugLabel(rawUrl: string): string {
  let host = "";
  try {
    host = new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return "";
  }
  if (!host) return "";
  // IPv4 / IPv6 字面量没有品牌段
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":")) return "";
  const labels = host.split(".").filter(Boolean);
  if (labels.length < 2) return "";
  if (labels[0] === "www") labels.shift();
  if (labels.length < 2) return "";

  const joined = labels.join(".");
  for (const suffix of SHARED_HOST_SUFFIXES) {
    if (joined === suffix) return "";
    if (joined.endsWith("." + suffix)) {
      const brand = labels[labels.length - suffix.split(".").length - 1] ?? "";
      return GENERIC_LABELS.has(brand) || brand.startsWith("xn--") ? "" : asciiSlug(brand);
    }
  }
  const lastTwo = labels.slice(-2).join(".");
  const brand = SECOND_LEVEL_SUFFIXES.has(lastTwo)
    ? labels[labels.length - 3] ?? ""
    : labels[labels.length - 2] ?? "";
  if (!brand || brand.startsWith("xn--") || GENERIC_LABELS.has(brand) || /^\d+$/.test(brand)) return "";
  return asciiSlug(brand);
}

export interface SiteSlugInput {
  title?: string | null | undefined;
  titleEn?: string | null | undefined;
  url?: string | null | undefined;
}

/**
 * 派生站点 slug 基底（不含冲突后缀）。
 * 结果恒非空、恒为 [a-z0-9-]、永不长得像 UUID。
 */
export function siteSlugBase(input: SiteSlugInput): string {
  const title = (input.title ?? "").trim();
  const fromEn = asciiSlug(input.titleEn ?? "");
  const fromTitle = asciiSlug(title);
  const candidates = [
    // 英文名是显式品牌名，单字母也认（X → x）
    fromEn,
    // 标题 ASCII 段须 ≥2 且非通用词（B站 → b 跳过，App 下载 → app 跳过）
    fromTitle.length >= 2 && !GENERIC_LABELS.has(fromTitle) ? fromTitle : "",
    domainSlugLabel(input.url ?? ""),
    asciiSlug(pinyinTraits(title).full),
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    // 与旧 UUID 路由同形会让「按 id 还是按 slug 解析」出现歧义，加后缀消歧
    return looksLikeUuid(candidate) ? `${candidate}-detail`.slice(0, SITE_SLUG_MAX) : candidate;
  }
  return "site";
}

/** 显式 slug（备份恢复/人工指定）规范化；非法返回空串由调用方退回派生 */
export function normalizeSiteSlug(raw: string | null | undefined): string {
  const slug = asciiSlug((raw ?? "").trim());
  if (!slug || looksLikeUuid(slug)) return "";
  return slug;
}
