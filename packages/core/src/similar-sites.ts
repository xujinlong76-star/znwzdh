/**
 * 多信号相似站点发现与竞品洞察引擎（SimilarSites 级能力 · 纯函数可单测）。
 *
 * 相比旧版单纯「共享标签计数」或「裸向量 KNN」，本模块融合 5 维真实可验证信号：
 *   1. 标签加权重合度（IDF 特异性加权，罕见核心标签如「影视评分」远高于泛标签「工具」）；
 *   2. 语义与文本亲和度（BGE 向量余弦相似度 + 中英双语词元/二元语法文本重叠）；
 *   3. 分类树与 SKOS 横向亲缘（同细分类目 / 同父级大类 / SKOS relatedCategories）；
 *   4. 结构化分面属性对齐（付费模式 / 运行平台 / 形态架构 / 语言 / 开源属性）；
 *   5. 知识图谱关系与受众行为共现（官方认证 alternative 平替、生态关联、同收藏受众重合度）。
 *
 * 诚实度红线：
 *   - 绝不伪造外部月访问量或虚构全球排名；
 *   - 站内全库排名（siteRank）与同类目排名（categoryRank）均严格基于本库真实活跃站点与热度权重计算；
 *   - 每条推荐都附带可解释的匹配维度拆解（breakdown）与匹配理由（reasons）。
 */
import type { Category, Site, SiteRelation, SiteRelationType } from "./types.ts";

export type SimilarScopeFilter = "all" | "same-category" | "cross-category";
export type SimilarSortBy = "similarity" | "popularity" | "latency" | "tags";
export type SimilarPricingTier = "open-source" | "free" | "freemium" | "paid" | "unknown";
export type SimilarScenarioGroup =
  | "featured"
  | "ai-dev"
  | "productivity"
  | "media"
  | "cloud-biz"
  | "commerce";

export interface SimilarDecisionAttributes {
  /** 国内网络是否大概率可直接访问（基于域名归属/标签/特征 honest 推断） */
  cnDirect: boolean;
  /** 商业/开源模式 */
  pricing: SimilarPricingTier;
  /** 是否偏向免登录即开即用 */
  noLogin: boolean;
  /** 是否提供原生中文体验 */
  zhNative: boolean;
  /** 是否为站内近期热度上升较快站点（真实 trendScore 驱动） */
  isTrending: boolean;
}

export interface SimilarAppliedConstraints {
  rawQuery: string;
  baseQuery: string;
  cnDirectOnly?: boolean;
  openSourceOnly?: boolean;
  freeOnly?: boolean;
  noLoginOnly?: boolean;
  zhNativeOnly?: boolean;
  labels: string[];
}

export interface SimilarExternalPreview {
  url: string;
  host: string;
  title: string | null;
  description: string | null;
  liveFetched: boolean;
}

export interface SimilarSignalBreakdown {
  /** 标签重合度 (0..100) */
  tags: number;
  /** 语义与内容亲和度 (0..100) */
  semantic: number;
  /** 分类与专题亲缘度 (0..100) */
  category: number;
  /** 属性与定位匹配度 (0..100) */
  facets: number;
  /** 图谱与受众共现度 (0..100) */
  graph: number;
}

export interface SimilarSiteMatch {
  site: Site;
  categoryName: string | null;
  parentCategoryName: string | null;
  /** 区分主域名与子产品的展示标识（如 apple.com/apple-tv、cloud.baidu.com/product/sugar） */
  displayTarget: string;
  /** 综合相似度百分比（15..99） */
  similarityPercent: number;
  /** 站内全库热度排名（1 为最高） */
  siteRank: number;
  /** 所属细分类目内热度排名（1 为最高） */
  categoryRank: number;
  sameCategory: boolean;
  sameParentCategory: boolean;
  relationType: SiteRelationType | null;
  relationNote: string | null;
  isOpenSource: boolean;
  isHealthy: boolean;
  /** 是否与目标站同属一个品牌/主域矩阵（如 docs.github.com / 豆瓣音乐） */
  isSameBrand: boolean;
  sharedTags: string[];
  /** 该候选站独有、目标站未标注的差异特色标签 */
  uniqueTags: string[];
  sharedFacets: string[];
  /** 可解释匹配原因（最多 3 条） */
  reasons: string[];
  /** 一句话人话匹配摘要 */
  matchSummary: string;
  /** 中文语境平替决策标签（国内直连 / 免费 / 开源 / 免登录 / 原生中文 / 上升趋势） */
  decision: SimilarDecisionAttributes;
  /** 折叠合并的同品牌/同站备用域名（如 ["trae.cn"]） */
  alternateUrls?: string[];
  breakdown: SimilarSignalBreakdown;
}

export interface SimilarSiteTargetProfile {
  site: Site;
  categoryName: string | null;
  parentCategoryName: string | null;
  displayTarget: string;
  siteRank: number;
  totalActiveSites: number;
  categoryRank: number;
  categoryTotal: number;
  isOpenSource: boolean;
  decision: SimilarDecisionAttributes;
}

export interface SimilarSitesSummary {
  totalFound: number;
  sameCategoryCount: number;
  crossCategoryCount: number;
  openSourceCount: number;
  healthyCount: number;
  sameBrandCount: number;
  cnDirectCount: number;
  freeCount: number;
  noLoginCount: number;
  zhNativeCount: number;
  trendingCount: number;
  /** 结果池中具备图谱/受众信号的站点数（用于前端按覆盖率自动显隐） */
  graphCount: number;
  /** 结果池中具备结构化分面信号的站点数 */
  facetsCount: number;
  topSharedTags: Array<{ tag: string; count: number }>;
  categories: Array<{ id: string; name: string; count: number }>;
  signalMode: "hybrid-vector" | "hybrid-lexical";
}

export interface SimilarSitesReport {
  matchType: "exact-site" | "matched-site" | "topic-discovery";
  query: string;
  target: SimilarSiteTargetProfile | null;
  summary: SimilarSitesSummary;
  items: SimilarSiteMatch[];
  /** 上下游/生态搭配工具（供「同质平替 + 生态搭配」双栏视图） */
  ecosystemItems?: SimilarSiteMatch[];
  /** 自然语言约束型找平替解析结果 */
  appliedConstraints?: SimilarAppliedConstraints | null;
  /** 未收录外站实时页面语义解析预览 */
  externalPreview?: SimilarExternalPreview | null;
}

export interface IndexedSimilarCategoryInfo {
  categoryName: string | null;
  parentCategoryName: string | null;
  parentId: string | null;
  relatedCategoryIds: ReadonlySet<string>;
}

export interface IndexedSimilarSite {
  site: Site;
  host: string;
  regDomain: string;
  aliasGroupKey: string;
  displayTarget: string;
  normTitle: string;
  tokens: ReadonlySet<string>;
  tagNorms: ReadonlySet<string>;
  tagNormMap: ReadonlyMap<string, string>;
  facets: ReadonlyMap<string, ReadonlySet<string>>;
  isOpenSource: boolean;
  isHealthy: boolean;
  decision: SimilarDecisionAttributes;
  catInfo: IndexedSimilarCategoryInfo;
  siteRank: number;
  categoryRank: number;
}

export interface SimilarSitesIndex {
  activeSites: readonly Site[];
  categoryById: ReadonlyMap<string, Category>;
  rankings: {
    siteRankById: Map<string, number>;
    categoryRankById: Map<string, number>;
    categoryTotalById: Map<string, number>;
    totalActiveSites: number;
  };
  tagIdf: ReadonlyMap<string, number>;
  entries: readonly IndexedSimilarSite[];
  entryById: ReadonlyMap<string, IndexedSimilarSite>;
}

export interface ComputeSimilarSitesOptions {
  limit?: number;
  scope?: SimilarScopeFilter;
  categoryId?: string | undefined;
  openSourceOnly?: boolean;
  healthyOnly?: boolean;
  excludeSameBrand?: boolean;
  tag?: string | undefined;
  sort?: SimilarSortBy;
  /** 快照级预计算索引（传入可免去每请求全量分词/IDF/排名，把耗时压低一个数量级） */
  index?: SimilarSitesIndex;
  /** 来自向量索引的真实语义余弦相似度（0..1） */
  vectorSimilarityById?: ReadonlyMap<string, number>;
  /** 来自用户收藏/访问共现的受众重合度（0..1） */
  audienceOverlapById?: ReadonlyMap<string, number>;
  /** 目标站点的知识图谱关系边 */
  targetRelations?: readonly SiteRelation[];
}

const STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "your", "you", "are", "all",
  "http", "https", "www", "com", "org", "net", "io", "app", "dev", "cn", "ai", "co",
  "site", "web", "online", "official", "home", "index", "html", "page",
  "网站", "官网", "官方", "平台", "工具", "在线", "免费", "提供", "支持", "用户", "可以",
  "使用", "一个", "以及", "基于", "面向", "专注", "打造", "综合", "常用", "精选", "大全",
]);

const OPEN_SOURCE_TAGS = new Set([
  "开源", "open-source", "opensource", "oss", "foss", "self-hosted", "自托管", "mit", "apache", "gpl",
]);

/** 规范化 URL 主机名（去除 www. 前缀，小写） */
export function normalizeSiteHost(raw: string): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) return "";
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const u = new URL(withProto);
    return u.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return trimmed
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/^www\./, "")
      .split(/[/?#]/)[0] ?? "";
  }
}

/** 提取主干域名（如 movie.douban.com -> douban.com） */
export function extractRegistrableDomain(host: string): string {
  const clean = normalizeSiteHost(host);
  if (!clean) return "";
  const parts = clean.split(".").filter(Boolean);
  if (parts.length <= 2) return clean;
  const lastTwo = parts.slice(-2).join(".");
  if (/^(com|org|net|gov|edu|ac)\.(cn|uk|jp|au|hk|tw)$/i.test(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join(".");
  }
  return lastTwo;
}

const GENERIC_ROOT_PATH_RE = /^\/(?:(?:zh|en|cn|jp|ja|ko|tw|hk|zh-cn|zh-hans|zh-hant|en-us|home|index(?:\.html?)?)?\/?)?$/i;

/**
 * 区分主域名与子产品粒度的展示标识：
 *   - 根站点（如 https://chatgpt.com/）-> "chatgpt.com"
 *   - 子产品路径（如 https://www.apple.com/apple-tv/ -> "apple.com/apple-tv"，
 *     https://cloud.baidu.com/product/sugar.html -> "cloud.baidu.com/product/sugar"）
 * 避免多个子产品混成同一个父级域名。
 */
export function formatSiteDisplayTarget(rawUrl: string): string {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) return "";
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const u = new URL(withProto);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const rawPath = (u.pathname || "/").replace(/\/+$/, "");
    if (!rawPath || GENERIC_ROOT_PATH_RE.test(`${rawPath}/`)) {
      return host;
    }
    const cleanSegments = rawPath
      .split("/")
      .filter(Boolean)
      .filter((seg, idx) => !(idx === 0 && /^(zh|zh-cn|zh-hans|en|en-us|cn)$/i.test(seg)))
      .slice(0, 2)
      .map((seg) => seg.replace(/\.(html?|php|aspx?)$/i, ""));
    if (cleanSegments.length === 0) return host;
    const joined = `${host}/${cleanSegments.join("/")}`;
    return joined.length > 48 ? `${joined.slice(0, 47)}…` : joined;
  } catch {
    return normalizeSiteHost(trimmed) || trimmed;
  }
}

// 规范化 URL 目标键：主机小写去 www，路径小写、去扩展名与尾斜杠，根路径只留主机（供去重与关系匹配）
function normalizeUrlTargetKey(raw: string): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) return "";
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const u = new URL(withProto);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const path = (u.pathname || "/")
      .toLowerCase()
      .replace(/\.(html?|php|aspx?)$/i, "")
      .replace(/\/+$/, "");
    if (!path || GENERIC_ROOT_PATH_RE.test(`${path}/`)) return host;
    return `${host}${path}`;
  } catch {
    return normalizeSiteHost(trimmed);
  }
}

/** 双向同产品多域名别名组（解决 notion.so -> Notion、trae.cn -> Trae 等入口与去重问题） */
export const DOMAIN_ALIAS_GROUPS: ReadonlyArray<readonly string[]> = [
  ["notion.so", "notion.com"],
  ["trae.ai", "trae.cn"],
  ["xmind.cn", "xmind.com"],
  ["typora.io", "typoraio.cn"],
  ["vidu.cn", "vidu.com"],
  ["updream.ai", "updream.cn"],
  ["yidui.com", "yidui.net"],
  ["nmc.cn", "nmc.gov.cn"],
  ["twitter.com", "x.com"],
  ["chat.openai.com", "chatgpt.com"],
];

const DOMAIN_ALIAS_LOOKUP = new Map<string, readonly string[]>();
const DOMAIN_ALIAS_CANONICAL = new Map<string, string>();
for (const group of DOMAIN_ALIAS_GROUPS) {
  const canonical = group[0]!;
  for (const dom of group) {
    DOMAIN_ALIAS_LOOKUP.set(dom, group);
    DOMAIN_ALIAS_CANONICAL.set(dom, canonical);
  }
}

export function getAliasDomains(domain: string): string[] {
  const clean = normalizeSiteHost(domain);
  if (!clean) return [];
  const group = DOMAIN_ALIAS_LOOKUP.get(clean) ?? DOMAIN_ALIAS_LOOKUP.get(extractRegistrableDomain(clean));
  if (!group) return [];
  return group.filter((d) => d !== clean);
}

function canonicalAliasGroupKey(host: string, regDomain: string): string {
  return DOMAIN_ALIAS_CANONICAL.get(host) ?? DOMAIN_ALIAS_CANONICAL.get(regDomain) ?? regDomain;
}

function normalizeTitleKey(title: string): string {
  return (title || "").replace(/\s+/g, "").toLowerCase();
}

const KNOWN_OVERSEAS_RESTRICTED_DOMAINS = new Set([
  "chatgpt.com", "openai.com", "claude.ai", "anthropic.com", "x.ai", "grok.com",
  "google.com", "youtube.com", "twitter.com", "x.com", "facebook.com", "instagram.com",
  "reddit.com", "medium.com", "discord.com", "telegram.org", "t.me", "perplexity.ai",
  "midjourney.com", "poe.com", "vimeo.com", "twitch.tv", "wikipedia.org", "nytimes.com",
  "pinterest.com", "whatsapp.com", "line.me", "quora.com", "substack.com",
  "huggingface.co", "colab.research.google.com", "notebooklm.google.com",
]);

const KNOWN_CN_DIRECT_DOMAINS = new Set([
  "baidu.com", "aliyun.com", "alibabagroup.com", "taobao.com", "tmall.com", "1688.com",
  "qq.com", "tencent.com", "weixin.qq.com", "feishu.cn", "bytedance.com", "doubao.com",
  "volcengine.com", "zhihu.com", "bilibili.com", "douban.com", "weibo.com", "xiaohongshu.com",
  "163.com", "126.com", "jd.com", "huawei.com", "huaweicloud.com", "xiaomi.com",
  "gitee.com", "juejin.cn", "csdn.net", "cnblogs.com", "oschina.net", "segmentfault.com",
  "deepseek.com", "moonshot.cn", "zhipuai.cn", "bigmodel.cn", "minimax.chat", "hailuoai.com",
  "wps.cn", "wps.com", "dingtalk.com", "yuque.com", "shimo.im", "wolai.com", "flowus.cn",
  "trae.cn", "siliconflow.cn", "modelscope.cn", "baichuan-ai.com", "stepfun.com",
  "xfyun.cn", "iflytek.com", "youdao.com", "kdocs.cn", "processon.com", "modao.cc",
  "mastergo.com", "js.design", "pixso.cn", "gaoding.com", "chuangkit.com", "zcool.com.cn",
  "huaban.com", "meitu.com", "iqiyi.com", "youku.com", "mgtv.com", "cctv.com",
  "kaoyan.com", "icourse163.org", "xuetangx.com", "cnki.net", "wanfangdata.com.cn",
]);

/** 基于真实馆藏字段（facets / tags / 域名 / 简介 / trendScore）诚实推导中文平替决策属性 */
export function extractDecisionAttributes(site: Site): SimilarDecisionAttributes {
  const host = normalizeSiteHost(site.url);
  const regDomain = extractRegistrableDomain(host);
  const tagsLower = (site.tags ?? []).map((t) => t.trim().toLowerCase());
  const textBlob = `${site.title ?? ""} ${site.description ?? ""} ${(site.tags ?? []).join(" ")}`;
  const isOs = isSiteOpenSource(site);

  // 1. 商业与开源模式
  const pricingFacets = (site.facets?.pricing ?? []).map((v) => String(v).toLowerCase());
  let pricing: SimilarPricingTier = "unknown";
  if (isOs || pricingFacets.some((v) => v.includes("open"))) {
    pricing = "open-source";
  } else if (pricingFacets.includes("free") || /(完全免费|纯免费|永久免费|免费工具|免费使用)/.test(textBlob) || tagsLower.includes("免费")) {
    pricing = "free";
  } else if (pricingFacets.includes("freemium") || /(免费增值|免费额度|免费版|分层|按量计费)/.test(textBlob)) {
    pricing = "freemium";
  } else if (pricingFacets.includes("paid") || /(付费|订阅制|收费|按年付|企业版)/.test(textBlob)) {
    pricing = "paid";
  }

  // 2. 国内直连
  const isOverseasBlocked =
    KNOWN_OVERSEAS_RESTRICTED_DOMAINS.has(host) || KNOWN_OVERSEAS_RESTRICTED_DOMAINS.has(regDomain);
  const isCnTld = /\.(cn|com\.cn|org\.cn|net\.cn|gov\.cn|edu\.cn)$/i.test(host);
  const isKnownCn = KNOWN_CN_DIRECT_DOMAINS.has(host) || KNOWN_CN_DIRECT_DOMAINS.has(regDomain);
  const hasCnDirectCue = /(国内直连|国内可用|国产|中国大陆|国内镜像|直连)/.test(textBlob);
  const hasOverseasCue = /(需海外|需要代理|科学上网|仅限海外|国内无法直连)/.test(textBlob);
  const cnDirect =
    !isOverseasBlocked &&
    !hasOverseasCue &&
    (isCnTld || isKnownCn || hasCnDirectCue);

  // 3. 免登录
  const noLogin =
    /(免登录|无需登录|无需注册|免注册|即开即用|开箱即用|打开即用|零门槛)/.test(textBlob) ||
    tagsLower.some((t) => t === "免登录" || t === "即开即用");

  // 4. 原生中文
  const titleHasCjk = /[\u4e00-\u9fa5]/.test(site.title ?? "");
  const zhNative =
    isCnTld ||
    isKnownCn ||
    titleHasCjk ||
    /(原生中文|中文界面|中文支持|国产|简体中文)/.test(textBlob);

  // 5. 近期上升趋势（真实 trendScore 驱动）
  const isTrending = Number(site.trendScore ?? 0) >= 1.5;

  return { cnDirect, pricing, noLogin, zhNative, isTrending };
}

/** 将站点归入首屏 6 大场景分组（不含 "featured" 总榜） */
export function classifySimilarScenario(
  site: Site,
  categoryName: string | null,
  parentCategoryName: string | null,
): Exclude<SimilarScenarioGroup, "featured"> {
  const hay = `${parentCategoryName ?? ""} ${categoryName ?? ""} ${site.title ?? ""} ${(site.tags ?? []).join(" ")}`.toLowerCase();
  if (/(电商|跨境|购物|amazon|shopify|temu|ebay|aliexpress|淘宝|京东|拼多多|选品|外贸|独立站|零售)/.test(hay)) {
    return "commerce";
  }
  if (/(影音|视频|影视|电影|剧集|音乐|播客|动漫|游戏|短剧|直播|流媒体|apple tv|netflix|youtube|bilibili|douban|娱乐)/.test(hay)) {
    return "media";
  }
  if (/(云计算|云与运维|后端云|商业智能|bi|数据分析|金融|财经|企业服务|crm|erp|saas|服务器|devops|aws|aliyun|cloud\.baidu|sugar bi)/.test(hay)) {
    return "cloud-biz";
  }
  if (/(ai|人工智能|大模型|编程|开发|前端|代码|ide|github|cursor|chatgpt|claude|开源|算法|机器学习|开发者)/.test(hay)) {
    return "ai-dev";
  }
  if (/(办公|效率|笔记|文档|协作|设计|创意|学习|科研|考研|求职|职场|notion|figma|wps|feishu|知识库|思维导图)/.test(hay)) {
    return "productivity";
  }
  return "productivity";
}

/**
 * 解析「自然语言找平替 / 约束型找平替」查询：
 *   - 带约束：「类似 Cursor 的免费国产平替」「类似 Notion 但开源免登录」「国内能用的 Claude」「比 ChatGPT 便宜的国内 AI」
 *   - 无约束平替句式：「figma 平替」「notion alternative」「similar to cursor」
 * 纯主题词（如「免费图床」「开源代码托管」）与纯域名保持返回 null。
 */
export function parseConstrainedSimilarQuery(rawQuery: string): SimilarAppliedConstraints | null {
  const raw = (rawQuery || "").trim();
  if (!raw || raw.length < 4) return null;
  // 纯 URL / 域名不做自然语言拆解
  if (/^(https?:\/\/)?[a-z0-9.-]+\.[a-z]{2,}(\/\S*)?$/i.test(raw)) return null;

  const hasIntentCue =
    /(类似|像|平替|替代|代替|代替品|替代品|仿|对标|但|不过|而且|便宜|国内能用|国内可用|alternative|alternatives|similar\s+to)/i.test(
      raw,
    );
  if (!hasIntentCue) return null;

  let cnDirectOnly = false;
  let openSourceOnly = false;
  let freeOnly = false;
  let noLoginOnly = false;
  let zhNativeOnly = false;
  const labels: string[] = [];

  if (/(国产|国内直连|国内可用|国内能用|国内访问|国内)/.test(raw)) {
    cnDirectOnly = true;
    labels.push("国内直连");
  }
  if (/(开源|自托管|open.?source|foss)/i.test(raw)) {
    openSourceOnly = true;
    labels.push("开源");
  }
  if (/(免费|白嫖|零成本|不收费|免费版|便宜|平价|低价)/.test(raw)) {
    freeOnly = true;
    labels.push("免费");
  }
  if (/(免登录|无需登录|不用登录|无需注册|免注册|即开即用)/.test(raw)) {
    noLoginOnly = true;
    labels.push("免登录");
  }
  if (/(中文|国产|本土|汉化)/.test(raw)) {
    zhNativeOnly = true;
    labels.push("原生中文");
  }

  // 提取基准站点名（优先级：类比前置词 -> 站点名+平替后缀 -> 修饰词剥离）
  let base = "";
  const likeMatch = raw.match(/(?:类似|像|对标|similar\s+to|比)\s*([^\s，,。、的但]+(?:\s+[A-Za-z0-9+.#-]+)?)/i);
  const prefixAltMatch = raw.match(
    /^([^\s，,。、]+(?:\s+[A-Za-z0-9+.#-]+)?)\s*(?:的)?(?:平替|替代品?|代替品?|alternatives?)$/i,
  );
  if (likeMatch?.[1]) {
    base = likeMatch[1];
  } else if (prefixAltMatch?.[1]) {
    base = prefixAltMatch[1];
  } else {
    base = raw
      .replace(
        /(?:有没有|有没有像|一样的?|能用的?|可用的?|便宜的?|更便宜的?|平价的?|低价的?|的)?(?:免费|完全免费|开源|自托管|国产|国内直连|国内可用|国内能用|国内|免登录|无需登录|不用登录|原生中文|中文|更轻量|轻量|支持本地|本地|类似|像|对标|平替|替代品|替代工具|替代|代替品|代替|alternatives?|similar\s+to|网站|工具|软件|但是|但|且|和|与|比|、|，|,)/gi,
        " ",
      )
      .replace(/\s+/g, " ")
      .trim();
  }
  base = base
    .replace(/^(?:的|一个|一款|个|款)\s*/g, "")
    .replace(/(?:的|但|平替|替代品?|代替品?|一样|工具|网站|软件|AI)$/gi, "")
    .trim();
  if (!base || base.length < 2) return null;

  // 若既没有结构化约束，也不是明确的平替/类比句式（仅偶然含“但/便宜”），不误拆
  const isExplicitAltPattern =
    /(类似|像|平替|替代|代替|对标|alternative|alternatives|similar\s+to)/i.test(raw);
  if (labels.length === 0 && !isExplicitAltPattern) return null;

  return {
    rawQuery: raw,
    baseQuery: base,
    ...(cnDirectOnly ? { cnDirectOnly } : {}),
    ...(openSourceOnly ? { openSourceOnly } : {}),
    ...(freeOnly ? { freeOnly } : {}),
    ...(noLoginOnly ? { noLoginOnly } : {}),
    ...(zhNativeOnly ? { zhNativeOnly } : {}),
    labels: [...new Set(labels)],
  };
}

/** 判断用户输入是否像一个外部未收录域名/URL，若是则返回规范化后的 https URL */
export function looksLikeExternalDomainQuery(rawQuery: string): string | null {
  const q = (rawQuery || "").trim();
  if (!q || /\s/.test(q)) return null;
  const candidate = /^https?:\/\//i.test(q) ? q : `https://${q}`;
  try {
    const u = new URL(candidate);
    const host = u.hostname.toLowerCase();
    if (!host.includes(".")) return null;
    if (/^(localhost|\d+\.\d+\.\d+\.\d+)$/i.test(host)) return null;
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(host)) return null;
    const tld = host.split(".").pop() ?? "";
    if (tld.length < 2 || tld.length > 24 || !/^[a-z]+$/.test(tld)) return null;
    return u.toString();
  } catch {
    return null;
  }
}

// 解码基础 HTML 实体并压缩空白（标题/描述提取用）
function decodeBasicHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** 轻量无依赖 HTML 元数据提取（用于未收录外链的实时语义兜底） */
export function extractHtmlPageMetadata(html: string): {
  title: string | null;
  description: string | null;
  keywords: string | null;
} {
  const slice = (html || "").slice(0, 65536);
  const titleMatch = slice.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch?.[1] ? decodeBasicHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, "")).slice(0, 120) : null;

  const extractMeta = (attrPattern: RegExp): string | null => {
    const metaTags = slice.match(/<meta\b[^>]*>/gi) ?? [];
    for (const tag of metaTags) {
      if (!attrPattern.test(tag)) continue;
      const contentMatch = tag.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      const val = contentMatch?.[1] ?? contentMatch?.[2] ?? contentMatch?.[3] ?? "";
      const cleaned = decodeBasicHtmlEntities(val).slice(0, 260);
      if (cleaned) return cleaned;
    }
    return null;
  };

  const description =
    extractMeta(/\bname\s*=\s*["']?description["']?/i) ??
    extractMeta(/\bproperty\s*=\s*["']?og:description["']?/i) ??
    extractMeta(/\bname\s*=\s*["']?twitter:description["']?/i);

  const keywords = extractMeta(/\bname\s*=\s*["']?keywords["']?/i);

  return { title, description, keywords };
}

/** 中英混合词元提取（英文单词 + 中文 2-gram），用于零依赖内容亲和度计算 */
export function extractSimilarityTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  const normalized = (text || "").toLowerCase();
  if (!normalized) return tokens;

  // 英文/数字词元（长度 ≥ 2）
  const asciiMatches = normalized.match(/[a-z0-9][a-z0-9+.#-]{1,24}/g);
  if (asciiMatches) {
    for (const raw of asciiMatches) {
      const tok = raw.replace(/^[.-]+|[.-]+$/g, "");
      if (tok.length >= 2 && !STOPWORDS.has(tok)) tokens.add(tok);
    }
  }

  // 中文连续段提取 2-gram（短语 2-4 字同时保留整词）
  const cjkSegments = normalized.match(/[\u4e00-\u9fa5]{2,}/g);
  if (cjkSegments) {
    for (const seg of cjkSegments) {
      if (seg.length <= 4 && !STOPWORDS.has(seg)) tokens.add(seg);
      for (let i = 0; i < seg.length - 1; i++) {
        const bg = seg.slice(i, i + 2);
        if (!STOPWORDS.has(bg)) tokens.add(bg);
      }
    }
  }

  return tokens;
}

/** 判断站点是否具备开源特征 */
export function isSiteOpenSource(site: Site): boolean {
  if (site.liveMetrics?.openSource) return true;
  const pricing = site.facets?.pricing ?? [];
  if (pricing.some((v) => /开源|open.?source|foss/i.test(v))) return true;
  if ((site.tags ?? []).some((t) => OPEN_SOURCE_TAGS.has(t.trim().toLowerCase()))) return true;
  const host = normalizeSiteHost(site.url);
  if (host === "github.com" || host === "gitlab.com" || host === "codeberg.org") return true;
  return false;
}

/** 判断站点当前可达性是否健康 */
export function isSiteHealthy(site: Site): boolean {
  if (site.status !== "active") return false;
  if (site.health && site.health.ok === false) return false;
  return true;
}

/** 判断两个站点是否同属一个品牌/主域家族（如 github.com 与 docs.github.com、豆瓣与豆瓣音乐） */
export function isSameBrandSite(target: Site, candidate: Site): boolean {
  const targetDomain = extractRegistrableDomain(target.url);
  const candDomain = extractRegistrableDomain(candidate.url);
  if (targetDomain && candDomain && targetDomain === candDomain) {
    // 排除共享代码托管/公共平台主域（github.com/a 与 github.com/b 属于不同开源项目，不是同品牌）
    const sharedPlatforms = new Set(["github.com", "gitlab.com", "gitee.com", "github.io", "vercel.app", "netlify.app", "pages.dev", "notion.site", "huggingface.co"]);
    if (!sharedPlatforms.has(targetDomain)) return true;
    const tHost = normalizeSiteHost(target.url);
    const cHost = normalizeSiteHost(candidate.url);
    if (tHost !== cHost) return true;
  }
  // 品牌名前缀判定：取主标题核心品牌段（分隔符前），避免把「豆瓣电影」「GitHub 官方文档」排在外部竞品前面
  const targetBrand = (target.title || "").split(/[·\-—|｜(\uff08\s]/)[0]?.trim().toLowerCase() ?? "";
  const candTitle = (candidate.title || "").trim().toLowerCase();
  if (targetBrand.length >= 2 && candTitle !== targetBrand && candTitle.startsWith(targetBrand)) {
    const isAscii = /^[a-z0-9]+$/.test(targetBrand);
    if (!isAscii || targetBrand.length >= 4) {
      const nextChar = candTitle[targetBrand.length] ?? "";
      if (!isAscii || !/[a-z0-9]/.test(nextChar)) return true;
    }
  }
  return false;
}

/** 热度排序分（融合真实站外权威分 popularityScore + 站内点击/趋势/权重/精选/GitHub Star，对齐 /decision 排名口径） */
export function sitePopularityScore(site: Site): number {
  const pop = Math.max(0, Number(site.popularityScore ?? 0));
  const visits = Math.max(0, Number(site.visitCount ?? 0));
  const trend = Math.max(0, Number(site.trendScore ?? 0));
  const weight = Math.max(0, Number(site.weight ?? 0));
  const stars = Math.max(0, Number(site.liveMetrics?.githubStars ?? 0));
  const featuredBonus = site.featured ? 30 : 0;
  const sortBonus = site.sort > 0 && site.sort <= 50 ? (51 - site.sort) * 0.4 : 0;
  return (
    pop * 2.4 +
    Math.log1p(visits) * 18 +
    trend * 12 +
    Math.log1p(weight) * 8 +
    Math.log1p(stars) * 3.5 +
    featuredBonus +
    sortBonus
  );
}

/** 为全库活跃站点计算真实站内排名与同类目排名 */
export function computeSiteRankings(sites: readonly Site[]): {
  siteRankById: Map<string, number>;
  categoryRankById: Map<string, number>;
  categoryTotalById: Map<string, number>;
  totalActiveSites: number;
} {
  const active = sites.filter((s) => s.status === "active" && s.enabled !== false && !s.deletedAt);
  const scored = active
    .map((s) => ({
      id: s.id,
      categoryId: s.categoryId,
      score: sitePopularityScore(s),
      sort: s.sort ?? 9999,
      createdAt: s.createdAt ?? 0,
    }))
    .sort((a, b) => b.score - a.score || a.sort - b.sort || b.createdAt - a.createdAt);

  const siteRankById = new Map<string, number>();
  const categoryRankById = new Map<string, number>();
  const categoryTotalById = new Map<string, number>();

  for (let i = 0; i < scored.length; i++) {
    const row = scored[i]!;
    siteRankById.set(row.id, i + 1);
    const nextCatRank = (categoryTotalById.get(row.categoryId) ?? 0) + 1;
    categoryTotalById.set(row.categoryId, nextCatRank);
    categoryRankById.set(row.id, nextCatRank);
  }

  return {
    siteRankById,
    categoryRankById,
    categoryTotalById,
    totalActiveSites: active.length,
  };
}

// 建标签 IDF 表：全库出现超 4% 的泛标签降权至 0.35，避免单个泛标签主导排序
function buildTagIdfMap(sites: readonly Site[]): { idf: Map<string, number>; df: Map<string, number> } {
  const df = new Map<string, number>();
  const total = Math.max(1, sites.length);
  for (const s of sites) {
    const seen = new Set<string>();
    for (const raw of s.tags ?? []) {
      const norm = raw.trim().toLowerCase();
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      df.set(norm, (df.get(norm) ?? 0) + 1);
    }
  }
  const idf = new Map<string, number>();
  for (const [tag, count] of df.entries()) {
    // 泛属性标签（在全库出现比例 > 4%，如 #开源 / #免费 / #工具）大幅降权，避免跨领域的无关站点靠单个泛标签冲到榜首
    const rawIdf = Math.log(1 + total / (1 + count));
    const isGenericTag = total >= 50 && count / total > 0.04;
    idf.set(tag, isGenericTag ? rawIdf * 0.35 : rawIdf);
  }
  return { idf, df };
}

// 两词元集合的 Dice 相似度（0~1）；任一为空返回 0
function diceSimilarity(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let common = 0;
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  for (const tok of small) {
    if (big.has(tok)) common++;
  }
  return (2 * common) / (a.size + b.size);
}

// 拼接待分词的站点文本：标题 + 描述 + 主机词干 + 标签（中英文）
function siteTextBlob(site: Site): string {
  const hostStem = normalizeSiteHost(site.url).replace(/\.(com|org|net|io|cn|dev|app|ai|co)$/i, "");
  return [
    site.title,
    site.titleEn ?? "",
    site.description ?? "",
    site.descriptionEn ?? "",
    hostStem,
    ...(site.tags ?? []),
  ].join(" ");
}

// 分面值规范化为 key → 去重值集合
function normalizeFacetEntries(site: Site): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  if (site.facets) {
    for (const [k, vals] of Object.entries(site.facets)) {
      if (!Array.isArray(vals) || vals.length === 0) continue;
      const set = new Set(vals.map((v) => String(v).trim()).filter(Boolean));
      if (set.size > 0) out.set(k, set);
    }
  }
  return out;
}

// 原始相似分校准为 15%~99% 的展示百分比（强信号抬升，弱相关压低）
function calibrateSimilarityPercent(rawScore: number, hasStrongSignal: boolean): number {
  if (rawScore <= 0) return 0;
  // 平滑映射到 20%..99%，让强相关平替/同分类多标签重合稳定落在 75%–98%，跨类弱相关落在 30%–65%
  const boosted = hasStrongSignal
    ? 0.42 + rawScore * 0.58
    : Math.pow(Math.min(1, rawScore), 0.78) * 0.94;
  return Math.max(15, Math.min(99, Math.round(boosted * 100)));
}

// 生成最多 3 条匹配理由（认证平替/共享标签/同分类/语义相近/受众重合/定位一致）
function buildMatchReasons(params: {
  relationType: SiteRelationType | null;
  relationNote: string | null;
  sharedTags: string[];
  sameCategory: boolean;
  sameParentCategory: boolean;
  categoryName: string | null;
  parentCategoryName: string | null;
  semanticScore: number;
  hasVector: boolean;
  sharedFacets: string[];
  audienceOverlap: number;
}): string[] {
  const reasons: string[] = [];
  if (params.relationType === "alternative") {
    reasons.push(params.relationNote ? `认证平替：${params.relationNote}` : "知识图谱认证对标平替");
  } else if (params.relationType === "complementary" || params.relationType === "ecosystem") {
    reasons.push(params.relationNote ? `生态关联：${params.relationNote}` : "同技术/内容生态搭配");
  }
  if (params.sharedTags.length > 0) {
    const preview = params.sharedTags.slice(0, 3).map((t) => `#${t}`).join(" ");
    reasons.push(`共享 ${params.sharedTags.length} 个主题标签：${preview}`);
  }
  if (params.sameCategory && params.categoryName) {
    reasons.push(`同属「${params.categoryName}」细分领域`);
  } else if (params.sameParentCategory && params.parentCategoryName) {
    reasons.push(`同属「${params.parentCategoryName}」大类跨子分类推荐`);
  }
  if (params.semanticScore >= 0.45) {
    const pct = Math.round(params.semanticScore * 100);
    reasons.push(params.hasVector ? `语义向量高度相近 (${pct}%)` : `功能简介高度吻合 (${pct}%)`);
  }
  if (params.audienceOverlap >= 0.2) {
    reasons.push("收藏用户高度重合");
  }
  if (params.sharedFacets.length > 0 && reasons.length < 3) {
    reasons.push(`定位一致：${params.sharedFacets.slice(0, 2).join(" · ")}`);
  }
  return reasons.slice(0, 3);
}

// 生成一句给人看的匹配摘要（同品牌/认证平替/生态搭配/标签重叠/同分类/语义吻合）
function buildHumanMatchSummary(params: {
  relationType: SiteRelationType | null;
  relationNote: string | null;
  sharedTags: string[];
  sameCategory: boolean;
  categoryName: string | null;
  semanticScore: number;
  isSameBrand: boolean;
}): string {
  if (params.isSameBrand) {
    return "同品牌官方子产品/延伸服务";
  }
  if (params.relationType === "alternative") {
    return params.relationNote ? `官方认证平替：${params.relationNote}` : "图谱认证核心平替";
  }
  if (params.relationType === "complementary" || params.relationType === "ecosystem") {
    return params.relationNote ? `上下游生态搭配：${params.relationNote}` : "同工作流生态搭配工具";
  }
  if (params.sharedTags.length >= 2) {
    return `核心重叠：${params.sharedTags.slice(0, 2).join(" + ")}${params.sameCategory && params.categoryName ? ` · 同属${params.categoryName}` : ""}`;
  }
  if (params.sharedTags.length === 1 && params.categoryName) {
    return `共享「${params.sharedTags[0]}」定位 · 同属${params.categoryName}`;
  }
  if (params.sameCategory && params.categoryName) {
    return `同属「${params.categoryName}」垂直赛道高相关替代`;
  }
  if (params.semanticScore >= 0.45) {
    return "产品定位与核心功能语义高度吻合";
  }
  return "多维综合匹配推荐";
}

/**
 * 快照级预计算索引：在目录快照加载时一次性算好分词、IDF、分面、决策属性与站内排名，
 * 让单次相似查询耗时从 ~340–667ms 降至 ≤60ms，彻底消除事件循环阻塞。
 */
export function buildSimilarSitesIndex(
  allSites: readonly Site[],
  categories: readonly Category[],
): SimilarSitesIndex {
  const activeSites = allSites.filter(
    (s) => s.status === "active" && s.enabled !== false && !s.deletedAt,
  );
  const categoryById = new Map<string, Category>();
  for (const c of categories) categoryById.set(c.id, c);


  const catInfoCache = new Map<string, IndexedSimilarCategoryInfo>();
  const getCatInfo = (catId: string): IndexedSimilarCategoryInfo => {
    const cached = catInfoCache.get(catId);
    if (cached) return cached;
    const cat = categoryById.get(catId) ?? null;
    const parent = cat?.parentId ? categoryById.get(cat.parentId) ?? null : null;
    const info: IndexedSimilarCategoryInfo = {
      categoryName: cat?.title ?? null,
      parentCategoryName: parent?.title ?? null,
      parentId: cat?.parentId ?? null,
      relatedCategoryIds: new Set(cat?.relatedCategories ?? []),
    };
    catInfoCache.set(catId, info);
    return info;
  };

  const rankings = computeSiteRankings(activeSites);
  const { idf: tagIdf } = buildTagIdfMap(activeSites);

  const entries: IndexedSimilarSite[] = new Array(activeSites.length);
  const entryById = new Map<string, IndexedSimilarSite>();

  for (let i = 0; i < activeSites.length; i++) {
    const s = activeSites[i]!;
    const host = normalizeSiteHost(s.url);
    const regDomain = extractRegistrableDomain(host);
    const tagNormMap = new Map<string, string>();
    const tagNorms = new Set<string>();
    for (const raw of s.tags ?? []) {
      const t = raw.trim();
      if (!t) continue;
      const norm = t.toLowerCase();
      tagNorms.add(norm);
      if (!tagNormMap.has(norm)) tagNormMap.set(norm, t);
    }
    const entry: IndexedSimilarSite = {
      site: s,
      host,
      regDomain,
      aliasGroupKey: canonicalAliasGroupKey(host, regDomain),
      displayTarget: formatSiteDisplayTarget(s.url),
      normTitle: normalizeTitleKey(s.title),
      tokens: extractSimilarityTokens(siteTextBlob(s)),
      tagNorms,
      tagNormMap,
      facets: normalizeFacetEntries(s),
      isOpenSource: isSiteOpenSource(s),
      isHealthy: isSiteHealthy(s),
      decision: extractDecisionAttributes(s),
      catInfo: getCatInfo(s.categoryId),
      siteRank: rankings.siteRankById.get(s.id) ?? rankings.totalActiveSites,
      categoryRank: rankings.categoryRankById.get(s.id) ?? 1,
    };
    entries[i] = entry;
    entryById.set(s.id, entry);
  }

  return {
    activeSites,
    categoryById,
    rankings,
    tagIdf,
    entries,
    entryById,
  };
}

/**
 * 为已收录目标站点生成 SimilarSites 级多信号相似站点分析报告。
 */
export function computeSimilarSitesForTarget(
  target: Site,
  allSites: readonly Site[],
  categories: readonly Category[],
  options: ComputeSimilarSitesOptions = {},
): SimilarSitesReport {
  const limit = Math.max(1, Math.min(48, Math.trunc(options.limit ?? 24)));
  const scope = options.scope ?? "all";
  const sort = options.sort ?? "similarity";
  const categoryFilter = options.categoryId?.trim() || "";
  const tagFilter = options.tag?.trim().toLowerCase() || "";

  const idx = options.index ?? buildSimilarSitesIndex(allSites, categories);
  const { activeSites, rankings, tagIdf, entries, entryById } = idx;

  const targetEntry = entryById.get(target.id);
  const targetCatInfo: IndexedSimilarCategoryInfo = targetEntry?.catInfo ?? (() => {
    const cat = idx.categoryById.get(target.categoryId) ?? null;
    const parent = cat?.parentId ? idx.categoryById.get(cat.parentId) ?? null : null;
    return {
      categoryName: cat?.title ?? null,
      parentCategoryName: parent?.title ?? null,
      parentId: cat?.parentId ?? null,
      relatedCategoryIds: new Set(cat?.relatedCategories ?? []),
    };
  })();
  const targetTagNormMap = targetEntry?.tagNormMap ?? (() => {
    const m = new Map<string, string>();
    for (const raw of target.tags ?? []) {
      const t = raw.trim();
      if (t) m.set(t.toLowerCase(), t);
    }
    return m;
  })();
  const targetTokens = targetEntry?.tokens ?? extractSimilarityTokens(siteTextBlob(target));
  const targetFacets = targetEntry?.facets ?? normalizeFacetEntries(target);
  const targetOpenSource = targetEntry?.isOpenSource ?? isSiteOpenSource(target);
  const targetHost = targetEntry?.host ?? normalizeSiteHost(target.url);
  const targetRegDomain = targetEntry?.regDomain ?? extractRegistrableDomain(targetHost);
  const targetAliasGroup = targetEntry?.aliasGroupKey ?? canonicalAliasGroupKey(targetHost, targetRegDomain);
  const targetNormTitle = targetEntry?.normTitle ?? normalizeTitleKey(target.title);
  const targetDisplayTarget = targetEntry?.displayTarget ?? formatSiteDisplayTarget(target.url);
  const targetDecision = targetEntry?.decision ?? extractDecisionAttributes(target);

  // 汇总知识图谱关系边（双向容错：按 targetSiteId 或规范化域名匹配）
  const relationBySiteId = new Map<string, SiteRelation>();
  const relationByHost = new Map<string, SiteRelation>();
  const relations = [...(options.targetRelations ?? []), ...(target.relations ?? [])];
  for (const rel of relations) {
    if (rel.targetSiteId && !relationBySiteId.has(rel.targetSiteId)) {
      relationBySiteId.set(rel.targetSiteId, rel);
    }
    const relHost = normalizeSiteHost(rel.targetUrl);
    if (relHost && !relationByHost.has(relHost)) {
      relationByHost.set(relHost, rel);
    }
  }

  const vectorMap = options.vectorSimilarityById;
  const audienceMap = options.audienceOverlapById;
  const hasAnyVector = Boolean(vectorMap && vectorMap.size > 0);
  const activeCount = activeSites.length;

  // 同分类泛标签统计：若某标签在目标站所属分类内出现率 >35%（如写作分类里的 #ai-写作、#中文），
  // 大幅降权，杜绝仅靠 2 个大类泛标签拿到 100 分 Jaccard 劫持 Top 1。
  const targetCatTagDf = new Map<string, number>();
  let targetCatSize = 0;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    if (e.site.categoryId !== target.categoryId) continue;
    targetCatSize++;
    for (const norm of e.tagNorms) {
      targetCatTagDf.set(norm, (targetCatTagDf.get(norm) ?? 0) + 1);
    }
  }
  const effectiveTagIdf = (norm: string): number => {
    const base = tagIdf.get(norm) ?? 1;
    if (targetCatSize >= 8 && (targetCatTagDf.get(norm) ?? 0) / targetCatSize > 0.35) {
      return base * 0.32;
    }
    return base;
  };

  const allScored: Array<SimilarSiteMatch & { _normTitle: string; _aliasGroup: string; _isAliasGrouped: boolean }> = [];

  for (let i = 0; i < entries.length; i++) {
    const candEntry = entries[i]!;
    const cand = candEntry.site;
    if (cand.id === target.id) continue;

    // 过滤与目标站完全同名或属同一别名主域的自身镜像条目（如 trae.ai 与 trae.cn）
    if (candEntry.normTitle && candEntry.normTitle === targetNormTitle) continue;
    if (
      DOMAIN_ALIAS_CANONICAL.has(candEntry.regDomain) &&
      candEntry.aliasGroupKey === targetAliasGroup &&
      !candEntry.displayTarget.includes("/") &&
      !targetDisplayTarget.includes("/")
    ) {
      continue;
    }

    const candCatInfo = candEntry.catInfo;
    const sameCategory = cand.categoryId === target.categoryId;
    const sameParentCategory =
      !sameCategory &&
      Boolean(
        (targetCatInfo.parentId && targetCatInfo.parentId === candCatInfo.parentId) ||
        targetCatInfo.parentId === cand.categoryId ||
        candCatInfo.parentId === target.categoryId,
      );
    const skosRelated =
      !sameCategory &&
      (targetCatInfo.relatedCategoryIds.has(cand.categoryId) ||
        candCatInfo.relatedCategoryIds.has(target.categoryId));

    // 1. 标签 IDF 加权 Jaccard（叠加同分类泛标签降权，避免 #ai-写作/#中文 劫持榜单）
    const candTagNorms = candEntry.tagNorms;
    const sharedTagPairs: Array<{ label: string; idf: number }> = [];
    let interWeight = 0;
    let unionWeight = 0;
    for (const [norm, label] of targetTagNormMap.entries()) {
      const w = effectiveTagIdf(norm);
      unionWeight += w;
      if (candTagNorms.has(norm)) {
        interWeight += w;
        sharedTagPairs.push({ label, idf: w });
      }
    }
    for (const norm of candTagNorms) {
      if (!targetTagNormMap.has(norm)) {
        unionWeight += effectiveTagIdf(norm);
      }
    }
    sharedTagPairs.sort((a, b) => b.idf - a.idf);
    const sharedTags = sharedTagPairs.map((p) => p.label);
    const specificityScale = Math.min(1, interWeight / (activeCount >= 50 ? 5.2 : 1.4));
    const tagScore =
      unionWeight > 0 && sharedTags.length > 0
        ? Math.min(1, (interWeight / unionWeight) * specificityScale * 1.35 + Math.min(0.18, sharedTags.length * 0.04))
        : 0;

    // 2. 语义与文本亲和度（向量余弦 + 中英词元 Dice）
    const lexicalSim = diceSimilarity(targetTokens, candEntry.tokens);
    const vecSimRaw = vectorMap?.get(cand.id);
    const vecSim = typeof vecSimRaw === "number" && Number.isFinite(vecSimRaw)
      ? Math.max(0, Math.min(1, vecSimRaw))
      : null;
    const semanticScore =
      vecSim !== null
        ? Math.min(1, vecSim * 0.72 + lexicalSim * 0.28)
        : Math.min(1, lexicalSim * 1.85);

    // 3. 分类树与 SKOS 亲缘度
    const categoryScore = sameCategory
      ? 1.0
      : sameParentCategory
        ? 0.58
        : skosRelated
          ? 0.48
          : 0;

    // 4. 分面与定位对齐度
    const candFacets = candEntry.facets;
    const candOpenSource = candEntry.isOpenSource;
    const sharedFacets: string[] = [];
    let facetMatches = 0;
    let facetTotal = 0;
    for (const [fKey, tVals] of targetFacets.entries()) {
      const cVals = candFacets.get(fKey);
      if (!cVals) continue;
      facetTotal++;
      let hit = false;
      for (const v of tVals) {
        if (cVals.has(v)) {
          hit = true;
          sharedFacets.push(v);
        }
      }
      if (hit) facetMatches++;
    }
    if (targetOpenSource && candOpenSource) {
      sharedFacets.push("开源项目");
      facetMatches += 0.6;
      facetTotal += 0.6;
    }
    const facetScore = facetTotal > 0 ? Math.min(1, facetMatches / facetTotal) : 0;

    // 5. 知识图谱关系 + 受众收藏共现
    const candHost = candEntry.host;
    const rel = relationBySiteId.get(cand.id) ?? (candHost ? relationByHost.get(candHost) : undefined) ?? null;
    const relScore = rel
      ? rel.relationType === "alternative"
        ? 1.0
        : rel.relationType === "complementary" || rel.relationType === "ecosystem"
          ? 0.72
          : 0.55
      : 0;
    const audienceOverlap = Math.max(0, Math.min(1, audienceMap?.get(cand.id) ?? 0));
    const graphScore = Math.min(1, Math.max(relScore, audienceOverlap * 0.9));

    // 无任何有效信号（不同类目、仅凭泛标签或极弱文本）直接跳过，杜绝跨领域噪声污染榜首
    if (
      categoryScore === 0 &&
      graphScore === 0 &&
      tagScore < 0.25 &&
      semanticScore < 0.32
    ) {
      continue;
    }

    const isSameBrand = isSameBrandSite(target, cand);

    // P1-9 向量主导重排：向量可用时语义做主信号、分类从加分降为先验，避免粗分类把非平替顶进 Top 8
    let rawScore = hasAnyVector
      ? semanticScore * 0.44 +
        tagScore * 0.24 +
        categoryScore * 0.14 +
        graphScore * 0.12 +
        facetScore * 0.06
      : semanticScore * 0.34 +
        tagScore * 0.28 +
        categoryScore * 0.20 +
        graphScore * 0.10 +
        facetScore * 0.08;

    // 显式 alternative 认证平替强提升；同分类但零共享标签且语义弱的非平替站降权；
    // 严格按全库真实排位分位数（rankRatio）施加权威先验：前 30% 头部竞品优先领跑，后 35% 长尾小站抑制（除非强语义 >=0.78）
    const rankRatio = activeCount > 1 ? 1 - (candEntry.siteRank - 1) / (activeCount - 1) : 0.5;
    if (rel?.relationType === "alternative") {
      rawScore = Math.min(1, rawScore + 0.15);
    } else {
      if (sameCategory && sharedTags.length === 0 && semanticScore < 0.25 && graphScore === 0) {
        rawScore = Math.max(0, rawScore - 0.08);
      }
      if (activeCount >= 20) {
        if (rankRatio >= 0.7) {
          rawScore = Math.min(1, rawScore + 0.05 + ((rankRatio - 0.7) / 0.3) * 0.12);
        } else if (rankRatio < 0.35 && semanticScore < 0.78 && graphScore === 0) {
          rawScore = Math.max(0, rawScore - 0.11);
        }
      } else if (Number(cand.popularityScore ?? 0) >= 20) {
        rawScore = Math.min(1, rawScore + 0.08);
      }
    }

    const hasStrongSignal =
      rel?.relationType === "alternative" ||
      (sameCategory && (sharedTags.length >= 1 || semanticScore >= 0.35)) ||
      (vecSim !== null && vecSim >= 0.72);

    const basePercent = calibrateSimilarityPercent(rawScore, hasStrongSignal);
    // 同品牌子站/文档页做轻度降权（-10%），让外部独立竞品平替优先浮到前列
    const similarityPercent = isSameBrand ? Math.max(20, basePercent - 10) : basePercent;
    if (similarityPercent < 20) continue;

    const uniqueTags = (cand.tags ?? [])
      .map((t) => t.trim())
      .filter((t) => t && !targetTagNormMap.has(t.toLowerCase()))
      .slice(0, 5);

    const reasons = buildMatchReasons({
      relationType: rel?.relationType ?? null,
      relationNote: rel?.note ?? null,
      sharedTags,
      sameCategory,
      sameParentCategory,
      categoryName: candCatInfo.categoryName,
      parentCategoryName: candCatInfo.parentCategoryName,
      semanticScore,
      hasVector: vecSim !== null,
      sharedFacets,
      audienceOverlap,
    });
    if (isSameBrand && !reasons.some((r) => r.includes("同品牌"))) {
      reasons.unshift("同品牌生态子站/关联服务");
    }

    const matchSummary = buildHumanMatchSummary({
      relationType: rel?.relationType ?? null,
      relationNote: rel?.note ?? null,
      sharedTags,
      sameCategory,
      categoryName: candCatInfo.categoryName,
      semanticScore,
      isSameBrand,
    });

    allScored.push({
      site: cand,
      categoryName: candCatInfo.categoryName,
      parentCategoryName: candCatInfo.parentCategoryName,
      displayTarget: candEntry.displayTarget,
      similarityPercent,
      siteRank: candEntry.siteRank,
      categoryRank: candEntry.categoryRank,
      sameCategory,
      sameParentCategory,
      relationType: rel?.relationType ?? null,
      relationNote: rel?.note ?? null,
      isOpenSource: candOpenSource,
      isHealthy: candEntry.isHealthy,
      isSameBrand,
      sharedTags,
      uniqueTags,
      sharedFacets: [...new Set(sharedFacets)].slice(0, 4),
      reasons: reasons.slice(0, 3),
      matchSummary,
      decision: candEntry.decision,
      breakdown: {
        tags: Math.round(tagScore * 100),
        semantic: Math.round(semanticScore * 100),
        category: Math.round(categoryScore * 100),
        facets: Math.round(facetScore * 100),
        graph: Math.round(graphScore * 100),
      },
      _normTitle: candEntry.normTitle,
      _aliasGroup: candEntry.aliasGroupKey,
      _isAliasGrouped: DOMAIN_ALIAS_CANONICAL.has(candEntry.regDomain) && !candEntry.displayTarget.includes("/"),
    });
  }

  // 全候选按综合相似度降序后，折叠同名/同别名组多域名条目（挂入 alternateUrls）
  allScored.sort(
    (a, b) =>
      b.similarityPercent - a.similarityPercent ||
      b.sharedTags.length - a.sharedTags.length ||
      a.siteRank - b.siteRank,
  );

  const deduped: SimilarSiteMatch[] = [];
  const keptByTitle = new Map<string, SimilarSiteMatch>();
  const keptByAlias = new Map<string, SimilarSiteMatch>();

  // 实体名归一：去掉括号出品后缀与斜杠别名（如「閃剪 / 度加剪辑 (百度出品)」→ ["閃剪", "度加剪辑"]）
  const extractEntityKeys = (rawTitle: string): string[] => {
    const stripped = (rawTitle || "").replace(/[（(][^）)]*[）)]/g, "").trim();
    const parts = stripped.split(/[\/|｜·]/).map((p) => p.replace(/\s+/g, "").toLowerCase()).filter((p) => p.length >= 2);
    const full = stripped.replace(/\s+/g, "").toLowerCase();
    return Array.from(new Set(full.length >= 2 ? [full, ...parts] : parts));
  };

  for (const row of allScored) {
    const entityKeys = extractEntityKeys(row.site.title);
    const existing =
      (row._normTitle ? keptByTitle.get(row._normTitle) : undefined) ??
      entityKeys.map((k) => keptByTitle.get(k)).find(Boolean) ??
      (row._isAliasGrouped ? keptByAlias.get(row._aliasGroup) : undefined);
    if (existing) {
      if (row.displayTarget && row.displayTarget !== existing.displayTarget) {
        const alts = existing.alternateUrls ?? [];
        if (!alts.includes(row.displayTarget)) {
          existing.alternateUrls = [...alts, row.displayTarget];
        }
      }
      continue;
    }
    const { _normTitle, _aliasGroup, _isAliasGrouped, ...clean } = row;
    deduped.push(clean);
    if (_normTitle) keptByTitle.set(_normTitle, clean);
    for (const k of entityKeys) keptByTitle.set(k, clean);
    if (_isAliasGrouped) keptByAlias.set(_aliasGroup, clean);
  }

  const pool = deduped.slice(0, Math.max(limit * 2, 60));

  // 聚合摘要（供前端筛选胶囊与按覆盖率自动显隐使用）
  const tagCounts = new Map<string, number>();
  const catCounts = new Map<string, { id: string; name: string; count: number }>();
  let sameCategoryCount = 0;
  let crossCategoryCount = 0;
  let openSourceCount = 0;
  let healthyCount = 0;
  let sameBrandCount = 0;
  let cnDirectCount = 0;
  let freeCount = 0;
  let noLoginCount = 0;
  let zhNativeCount = 0;
  let trendingCount = 0;
  let graphCount = 0;
  let facetsCount = 0;

  for (const item of pool) {
    if (item.sameCategory) sameCategoryCount++;
    else crossCategoryCount++;
    if (item.isOpenSource) openSourceCount++;
    if (item.isHealthy) healthyCount++;
    if (item.isSameBrand) sameBrandCount++;
    if (item.decision.cnDirect) cnDirectCount++;
    if (item.decision.pricing === "free" || item.decision.pricing === "open-source") freeCount++;
    if (item.decision.noLogin) noLoginCount++;
    if (item.decision.zhNative) zhNativeCount++;
    if (item.decision.isTrending) trendingCount++;
    if (item.breakdown.graph > 0) graphCount++;
    if (item.breakdown.facets > 0) facetsCount++;
    for (const t of item.sharedTags) {
      tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1);
    }
    const cId = item.site.categoryId;
    const cName = item.categoryName ?? "其他分类";
    const prev = catCounts.get(cId);
    if (prev) prev.count++;
    else catCounts.set(cId, { id: cId, name: cName, count: 1 });
  }

  // 按用户所选过滤条件筛选
  const filtered = pool.filter((item) => {
    if (scope === "same-category" && !item.sameCategory) return false;
    if (scope === "cross-category" && item.sameCategory) return false;
    if (categoryFilter && item.site.categoryId !== categoryFilter) return false;
    if (options.openSourceOnly && !item.isOpenSource) return false;
    if (options.healthyOnly && !item.isHealthy) return false;
    if (options.excludeSameBrand && item.isSameBrand) return false;
    if (tagFilter && !item.sharedTags.some((t) => t.toLowerCase() === tagFilter)) return false;
    return true;
  });

  // 按用户所选维度排序
  filtered.sort((a, b) => {
    switch (sort) {
      case "popularity":
        return a.siteRank - b.siteRank || b.similarityPercent - a.similarityPercent;
      case "latency": {
        const la = a.site.health?.ok && typeof a.site.health.latencyMs === "number" ? a.site.health.latencyMs : 999_999;
        const lb = b.site.health?.ok && typeof b.site.health.latencyMs === "number" ? b.site.health.latencyMs : 999_999;
        return la - lb || b.similarityPercent - a.similarityPercent;
      }
      case "tags":
        return b.sharedTags.length - a.sharedTags.length || b.similarityPercent - a.similarityPercent;
      case "similarity":
      default:
        return b.similarityPercent - a.similarityPercent || a.siteRank - b.siteRank;
    }
  });

  const targetProfile: SimilarSiteTargetProfile = {
    site: target,
    categoryName: targetCatInfo.categoryName,
    parentCategoryName: targetCatInfo.parentCategoryName,
    displayTarget: targetDisplayTarget,
    siteRank: rankings.siteRankById.get(target.id) ?? rankings.totalActiveSites,
    totalActiveSites: rankings.totalActiveSites,
    categoryRank: rankings.categoryRankById.get(target.id) ?? 1,
    categoryTotal: rankings.categoryTotalById.get(target.categoryId) ?? 1,
    isOpenSource: targetOpenSource,
    decision: targetDecision,
  };

  // 上下游/生态搭配工具：优先图谱显式 complementary/ecosystem/upstream/part_of/related 边，其次同大类跨子分类的互补工具
  const ecosystemItems = deduped
    .filter(
      (item) =>
        item.relationType === "complementary" ||
        item.relationType === "ecosystem" ||
        item.relationType === "upstream" ||
        item.relationType === "part_of" ||
        item.relationType === "related" ||
        (!item.sameCategory && !item.isSameBrand && (item.sameParentCategory || item.breakdown.graph >= 50)),
    )
    .sort((a, b) => {
      const aExplicit = a.relationType && a.relationType !== "alternative" ? 1 : 0;
      const bExplicit = b.relationType && b.relationType !== "alternative" ? 1 : 0;
      return bExplicit - aExplicit || b.similarityPercent - a.similarityPercent || a.siteRank - b.siteRank;
    })
    .slice(0, 12);

  return {
    matchType: "exact-site",
    query: target.url,
    target: targetProfile,
    summary: {
      totalFound: pool.length,
      sameCategoryCount,
      crossCategoryCount,
      openSourceCount,
      healthyCount,
      sameBrandCount,
      cnDirectCount,
      freeCount,
      noLoginCount,
      zhNativeCount,
      trendingCount,
      graphCount,
      facetsCount,
      topSharedTags: [...tagCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([tag, count]) => ({ tag, count })),
      categories: [...catCounts.values()]
        .sort((a, b) => b.count - a.count)
        .slice(0, 10),
      signalMode: hasAnyVector ? "hybrid-vector" : "hybrid-lexical",
    },
    items: filtered.slice(0, limit),
    ecosystemItems,
  };
}

/**
 * 按用户输入（URL、域名、站点名）在馆藏中定位最匹配站点；
 * 命中时用于输出完整 SimilarSites 报告，未命中时返回 null 供上层走主题发现兜底。
 */
export function resolveSiteByLookupQuery(
  rawQuery: string,
  sites: readonly Site[],
): { site: Site; matchType: "exact-site" | "matched-site" } | null {
  const q = (rawQuery || "").trim();
  if (!q) return null;
  const active = sites.filter((s) => s.status === "active" && s.enabled !== false && !s.deletedAt);
  const lower = q.toLowerCase();
  const qHost = normalizeSiteHost(q);
  const qDomain = extractRegistrableDomain(qHost);
  const looksLikeUrl = /^[a-z0-9-]+(\.[a-z0-9-]+)+/i.test(lower.replace(/^https?:\/\//, ""));

  // 1. 精确 ID 命中
  const byId = active.find((s) => s.id === q);
  if (byId) return { site: byId, matchType: "exact-site" };

  // 1b. 精确子产品路径命中（如 apple.com/apple-tv、cloud.baidu.com/product/sugar），防止被折叠到父域名
  const qTargetKey = normalizeUrlTargetKey(q);
  if (looksLikeUrl && qTargetKey && qTargetKey.includes("/")) {
    const exactPathHits = active.filter((s) => {
      const sKey = normalizeUrlTargetKey(s.url);
      if (!sKey.includes("/")) return false;
      return sKey === qTargetKey || sKey.startsWith(`${qTargetKey}/`) || qTargetKey.startsWith(`${sKey}/`);
    });
    if (exactPathHits.length > 0) {
      exactPathHits.sort((a, b) => {
        const aExact = normalizeUrlTargetKey(a.url) === qTargetKey ? 1 : 0;
        const bExact = normalizeUrlTargetKey(b.url) === qTargetKey ? 1 : 0;
        return bExact - aExact || sitePopularityScore(b) - sitePopularityScore(a);
      });
      return { site: exactPathHits[0]!, matchType: "exact-site" };
    }
  }

  // 2. 精确规范化主机名 + 双向域名别名组命中（解决 notion.so -> Notion、trae.cn -> Trae）
  if (looksLikeUrl && qHost) {
    const aliasHosts = new Set([qHost, ...getAliasDomains(qHost)]);
    const aliasDomains = new Set([qDomain, ...getAliasDomains(qDomain)].filter(Boolean));

    const hostHits = active.filter((s) => aliasHosts.has(normalizeSiteHost(s.url)));
    const rootHostHits = hostHits.filter((s) => !normalizeUrlTargetKey(s.url).includes("/"));
    if (rootHostHits.length > 0) {
      rootHostHits.sort((a, b) => {
        const aDirect = normalizeSiteHost(a.url) === qHost ? 1 : 0;
        const bDirect = normalizeSiteHost(b.url) === qHost ? 1 : 0;
        return bDirect - aDirect || sitePopularityScore(b) - sitePopularityScore(a);
      });
      return { site: rootHostHits[0]!, matchType: "exact-site" };
    }

    // 3. 主域/别名主域根路径命中（如 douban.com -> movie.douban.com 或 notion.so -> notion.com）
    if (aliasDomains.size > 0) {
      const domainHits = active.filter((s) => aliasDomains.has(extractRegistrableDomain(s.url)));
      const rootDomainHits = domainHits.filter((s) => !normalizeUrlTargetKey(s.url).includes("/"));
      if (rootDomainHits.length > 0) {
        rootDomainHits.sort((a, b) => sitePopularityScore(b) - sitePopularityScore(a));
        return { site: rootDomainHits[0]!, matchType: "matched-site" };
      }
      // 若主机命中全是子路径产品，尝试匹配标题与主干名完全一致的根路径主产品
      const stem = qDomain.split(".")[0] ?? "";
      if (stem.length >= 3) {
        const stemRootMatch = active.find(
          (s) =>
            !normalizeUrlTargetKey(s.url).includes("/") &&
            (s.title.trim().toLowerCase() === stem || (s.titleEn ?? "").trim().toLowerCase() === stem),
        );
        if (stemRootMatch) return { site: stemRootMatch, matchType: "matched-site" };
      }
      if (hostHits.length > 0) {
        hostHits.sort((a, b) => sitePopularityScore(b) - sitePopularityScore(a));
        return { site: hostHits[0]!, matchType: "exact-site" };
      }
      if (domainHits.length > 0) {
        domainHits.sort((a, b) => sitePopularityScore(b) - sitePopularityScore(a));
        return { site: domainHits[0]!, matchType: "matched-site" };
      }
    }
  }

  // 4. 站点名精确匹配（中/英文名）
  const exactTitle = active.find(
    (s) => s.title.trim().toLowerCase() === lower || (s.titleEn ?? "").trim().toLowerCase() === lower,
  );
  if (exactTitle) return { site: exactTitle, matchType: "exact-site" };

  // 5. 标题前缀/包含或主机名前缀命中（按热度优选，例如输入 "豆瓣" / "figma" / "notion"）
  const titleHits = active.filter((s) => {
    const t = s.title.toLowerCase();
    const te = (s.titleEn ?? "").toLowerCase();
    const h = normalizeSiteHost(s.url);
    return t.includes(lower) || te.includes(lower) || (lower.length >= 3 && h.startsWith(lower));
  });
  if (titleHits.length > 0) {
    titleHits.sort((a, b) => {
      const aExactStart = a.title.toLowerCase().startsWith(lower) || (a.titleEn ?? "").toLowerCase().startsWith(lower) ? 1 : 0;
      const bExactStart = b.title.toLowerCase().startsWith(lower) || (b.titleEn ?? "").toLowerCase().startsWith(lower) ? 1 : 0;
      return bExactStart - aExactStart || sitePopularityScore(b) - sitePopularityScore(a);
    });
    return { site: titleHits[0]!, matchType: "matched-site" };
  }

  return null;
}

/**
 * 外部未收录域名或自由主题词的相似发现（SimilarSites.com 任意网址查询兜底）：
 * 把外部 URL/关键词构造为虚拟查询文档，从 4,800+ 馆藏中匹配最相似站点。
 */
export function computeTopicSimilarSites(
  rawQuery: string,
  allSites: readonly Site[],
  categories: readonly Category[],
  options: ComputeSimilarSitesOptions = {},
): SimilarSitesReport {
  const limit = Math.max(1, Math.min(48, Math.trunc(options.limit ?? 24)));
  const q = (rawQuery || "").trim();
  const idx = options.index ?? buildSimilarSitesIndex(allSites, categories);
  const { entries } = idx;
  const qTokens = extractSimilarityTokens(q.replace(/^https?:\/\//i, "").replace(/^www\./i, ""));
  const vectorMap = options.vectorSimilarityById;
  const hasAnyVector = Boolean(vectorMap && vectorMap.size > 0);
  const lower = q.toLowerCase();

  const items: SimilarSiteMatch[] = [];
  for (let i = 0; i < entries.length; i++) {
    const candEntry = entries[i]!;
    const cand = candEntry.site;
    const lexical = diceSimilarity(qTokens, candEntry.tokens);
    const vecRaw = vectorMap?.get(cand.id);
    const vecSim = typeof vecRaw === "number" && Number.isFinite(vecRaw) ? Math.max(0, Math.min(1, vecRaw)) : null;

    const matchedTags = (cand.tags ?? []).filter((t) => {
      const tl = t.toLowerCase();
      return lower.includes(tl) || tl.includes(lower) || qTokens.has(tl);
    });
    const tagScore = matchedTags.length > 0 ? Math.min(1, matchedTags.length * 0.35) : 0;
    const semanticScore = vecSim !== null ? Math.min(1, vecSim * 0.72 + lexical * 0.28) : Math.min(1, lexical * 2.1);

    const catName = candEntry.catInfo.categoryName;
    const catHit = catName && (catName.toLowerCase().includes(lower) || qTokens.has(catName.toLowerCase())) ? 0.65 : 0;

    const rawScore = tagScore * 0.35 + semanticScore * 0.5 + catHit * 0.15;
    if (rawScore < 0.08) continue;

    const similarityPercent = calibrateSimilarityPercent(rawScore, matchedTags.length > 0 || (vecSim !== null && vecSim >= 0.65));
    const reasons: string[] = [];
    if (matchedTags.length > 0) {
      reasons.push(`命中主题标签：${matchedTags.slice(0, 3).map((t) => `#${t}`).join(" ")}`);
    }
    if (semanticScore >= 0.25) {
      reasons.push(vecSim !== null ? `语义主题高度匹配 (${Math.round(semanticScore * 100)}%)` : `内容关键词相关 (${Math.round(semanticScore * 100)}%)`);
    }
    if (catName) reasons.push(`归属「${catName}」分类`);

    items.push({
      site: cand,
      categoryName: catName,
      parentCategoryName: candEntry.catInfo.parentCategoryName,
      displayTarget: candEntry.displayTarget,
      similarityPercent,
      siteRank: candEntry.siteRank,
      categoryRank: candEntry.categoryRank,
      sameCategory: false,
      sameParentCategory: false,
      relationType: null,
      relationNote: null,
      isOpenSource: candEntry.isOpenSource,
      isHealthy: candEntry.isHealthy,
      isSameBrand: false,
      sharedTags: matchedTags,
      uniqueTags: (cand.tags ?? []).filter((t) => !matchedTags.includes(t)).slice(0, 5),
      sharedFacets: [],
      reasons: reasons.slice(0, 3),
      matchSummary:
        matchedTags.length > 0
          ? `命中主题：${matchedTags.slice(0, 2).join(" + ")}${catName ? ` · ${catName}` : ""}`
          : catName
            ? `同主题匹配 · 归属「${catName}」`
            : "主题语义高相关站点",
      decision: candEntry.decision,
      breakdown: {
        tags: Math.round(tagScore * 100),
        semantic: Math.round(semanticScore * 100),
        category: Math.round(catHit * 100),
        facets: 0,
        graph: 0,
      },
    });
  }

  items.sort((a, b) => b.similarityPercent - a.similarityPercent || a.siteRank - b.siteRank);
  // 主题发现同样做同名折叠去重
  const dedupedTopic: SimilarSiteMatch[] = [];
  const seenTopicTitle = new Map<string, SimilarSiteMatch>();
  for (const item of items) {
    const nt = normalizeTitleKey(item.site.title);
    const existing = nt ? seenTopicTitle.get(nt) : undefined;
    if (existing) {
      if (item.displayTarget && item.displayTarget !== existing.displayTarget) {
        const alts = existing.alternateUrls ?? [];
        if (!alts.includes(item.displayTarget)) existing.alternateUrls = [...alts, item.displayTarget];
      }
      continue;
    }
    dedupedTopic.push(item);
    if (nt) seenTopicTitle.set(nt, item);
  }
  const pool = dedupedTopic.slice(0, Math.max(limit * 2, 60));

  const catCounts = new Map<string, { id: string; name: string; count: number }>();
  const tagCounts = new Map<string, number>();
  let openSourceCount = 0;
  let healthyCount = 0;
  let cnDirectCount = 0;
  let freeCount = 0;
  let noLoginCount = 0;
  let zhNativeCount = 0;
  let trendingCount = 0;
  for (const item of pool) {
    if (item.isOpenSource) openSourceCount++;
    if (item.isHealthy) healthyCount++;
    if (item.decision.cnDirect) cnDirectCount++;
    if (item.decision.pricing === "free" || item.decision.pricing === "open-source") freeCount++;
    if (item.decision.noLogin) noLoginCount++;
    if (item.decision.zhNative) zhNativeCount++;
    if (item.decision.isTrending) trendingCount++;
    for (const t of item.sharedTags) tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1);
    const prev = catCounts.get(item.site.categoryId);
    if (prev) prev.count++;
    else catCounts.set(item.site.categoryId, { id: item.site.categoryId, name: item.categoryName ?? "其他分类", count: 1 });
  }

  const categoryFilter = options.categoryId?.trim() || "";
  const filtered = pool.filter((item) => {
    if (categoryFilter && item.site.categoryId !== categoryFilter) return false;
    if (options.openSourceOnly && !item.isOpenSource) return false;
    if (options.healthyOnly && !item.isHealthy) return false;
    return true;
  });

  return {
    matchType: "topic-discovery",
    query: q,
    target: null,
    summary: {
      totalFound: pool.length,
      sameCategoryCount: 0,
      crossCategoryCount: pool.length,
      openSourceCount,
      healthyCount,
      // 主题发现没有目标站点，无从谈同品牌（同品牌计数只在有 target 的相似路径里有意义）
      sameBrandCount: 0,
      cnDirectCount,
      freeCount,
      noLoginCount,
      zhNativeCount,
      trendingCount,
      graphCount: 0,
      facetsCount: 0,
      topSharedTags: [...tagCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([tag, count]) => ({ tag, count })),
      categories: [...catCounts.values()].sort((a, b) => b.count - a.count).slice(0, 10),
      signalMode: hasAnyVector ? "hybrid-vector" : "hybrid-lexical",
    },
    items: filtered.slice(0, limit),
    ecosystemItems: [],
  };
}
