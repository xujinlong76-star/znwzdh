/**
 * 相似站点引擎的纯函数底座（2026-12-14 巨石拆分自 similar-sites.ts）：
 * 类型契约、主机/域名规范化、决策属性、约束查询解析、HTML 元数据、
 * 词元与健康/开源/同品牌判定、热度与全库排名。行为与拆分前逐字一致，
 * similar-sites.ts 再导出全部公开名，调用方无感。
 */
import type { Site, SiteRelation, SiteRelationType } from "./types.ts";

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

export interface ComputeSimilarSitesOptions {
  limit?: number;
  scope?: SimilarScopeFilter;
  categoryId?: string | undefined;
  openSourceOnly?: boolean;
  healthyOnly?: boolean;
  excludeSameBrand?: boolean;
  tag?: string | undefined;
  sort?: SimilarSortBy;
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
export function normalizeUrlTargetKey(raw: string): string {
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

  // 1. 商业与开源模式（显式受控 facets 优先，unknown 不以弱词覆写）
  const pricingFacets = (site.facets?.pricing ?? []).map((v) => String(v).trim().toLowerCase()).filter(Boolean);
  let pricing: SimilarPricingTier = "unknown";
  if (isOs || pricingFacets.some((v) => v.includes("open"))) {
    pricing = "open-source";
  } else if (pricingFacets.length > 0) {
    if (pricingFacets.includes("free")) pricing = "free";
    else if (pricingFacets.includes("freemium")) pricing = "freemium";
    else if (pricingFacets.includes("paid")) pricing = "paid";
  } else if (/(免费增值|freemium|免费试用|免费额度|免费层|免费版|部分免费|会员解锁|付费解锁)/i.test(textBlob)) {
    pricing = "freemium";
  } else if (/(完全免费|纯免费|永久免费|免费工具|免费使用|免费下载|免费开放)/.test(textBlob)) {
    pricing = "free";
  } else if (/(订阅制|付费订阅|付费购买|仅付费|付费制)/.test(textBlob)) {
    pricing = "paid";
  }

  // 2. 国内直连（显式 facets.access 优先；绝不以单点探针延迟 <=900ms 推断国内直连）
  const accessFacets = (site.facets?.access ?? []).map((v) => String(v).trim().toLowerCase());
  const isOverseasBlocked =
    KNOWN_OVERSEAS_RESTRICTED_DOMAINS.has(host) || KNOWN_OVERSEAS_RESTRICTED_DOMAINS.has(regDomain);
  const isCnTld = /\.(cn|com\.cn|org\.cn|net\.cn|gov\.cn|edu\.cn)$/i.test(host);
  const isKnownCn = KNOWN_CN_DIRECT_DOMAINS.has(host) || KNOWN_CN_DIRECT_DOMAINS.has(regDomain);
  const hasCnDirectCue = /(国内直连|国内可用|国产|中国大陆|国内镜像)/.test(textBlob);
  const hasOverseasCue = /(需海外|需要代理|科学上网|仅限海外|国内无法直连)/.test(textBlob);
  const cnDirect = accessFacets.includes("proxy_required")
    ? false
    : accessFacets.includes("cn_direct")
      ? true
      : !isOverseasBlocked && !hasOverseasCue && (isCnTld || isKnownCn || hasCnDirectCue);

  // 3. 免登录（显式 facets.feature=no_login 优先；剔除「开箱即用/零门槛」等营销词）
  const featureFacets = (site.facets?.feature ?? []).map((v) => String(v).trim().toLowerCase());
  const noLogin =
    featureFacets.includes("no_login") ||
    /(免登录|无需登录|无需注册|免注册|即开即用)/.test(textBlob) ||
    tagsLower.some((t) => t === "免登录" || t === "即开即用");

  // 4. 原生中文（显式 facets.language 优先，en 站点不因中文译名误判）
  const langFacets = (site.facets?.language ?? []).map((v) => String(v).trim().toLowerCase()).filter(Boolean);
  const titleHasCjk = /[\u4e00-\u9fa5]/.test(site.title ?? "");
  const zhNative = langFacets.length > 0
    ? langFacets.includes("zh") || langFacets.includes("multilingual")
    : isCnTld || isKnownCn || titleHasCjk || /(原生中文|中文界面|中文支持|国产|简体中文)/.test(textBlob);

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
 * 解析「自然语言约束型找平替」查询：
 * 如「类似 Cursor 的免费国产平替」「类似 Notion 但开源免登录」「Figma 免费中文替代」。
 * 仅在同时识别到「替代/类比意图」与「至少 1 个结构化约束」时返回，不误伤普通关键词与域名搜索。
 */
export function parseConstrainedSimilarQuery(rawQuery: string): SimilarAppliedConstraints | null {
  const raw = (rawQuery || "").trim();
  if (!raw || raw.length < 4) return null;
  // 纯 URL / 域名不做自然语言拆解
  if (/^(https?:\/\/)?[a-z0-9.-]+\.[a-z]{2,}(\/\S*)?$/i.test(raw)) return null;

  const hasIntentCue = /(类似|像|平替|替代|代替|代替品|替代品|仿|对标|但|不过|而且)/.test(raw);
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
  if (/(免费|白嫖|零成本|不收费|免费版)/.test(raw)) {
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

  if (labels.length === 0) return null;

  // 提取基准站点名
  let base = raw;
  const likeMatch = raw.match(/(?:类似|像|对标)\s*([^\s，,。、的但]+(?:\s+[A-Za-z0-9+.#-]+)?)/i);
  if (likeMatch?.[1]) {
    base = likeMatch[1];
  } else {
    base = raw
      .replace(/(?:的)?(?:免费|完全免费|开源|自托管|国产|国内直连|国内可用|国内|免登录|无需登录|不用登录|原生中文|中文|更轻量|轻量|支持本地|本地|类似|像|对标|平替|替代品|替代工具|替代|网站|工具|软件|但是|但|且|和|与|、|，|,)/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
  }
  base = base.replace(/(?:的|但|平替|替代品|替代|工具|网站)$/g, "").trim();
  if (!base || base.length < 2) return null;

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

/** 中英混合词元提取（英文单词 + 中文 2-gram），用于零依赖内容亲和度计算 */
export function extractSimilarityTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  const normalized = (text || "").toLowerCase();
  if (!normalized) return tokens;

  // 英文/数字词元（长度 ≥ 2）：手动扫描代替正则，避免长串 '-' 的多项式回溯
  let cur = "";
  const flush = () => {
    // 手动扫描修剪首尾 '.'/'-'：正则 /^[.-]+|[.-]+$/g 被 CodeQL 判
    // polynomial-redos（library input），扫描版线性且无回溯。
    let lo = 0;
    let hi = cur.length;
    while (lo < hi && (cur[lo] === "." || cur[lo] === "-")) lo++;
    while (hi > lo && (cur[hi - 1] === "." || cur[hi - 1] === "-")) hi--;
    const tok = cur.slice(lo, hi).slice(0, 25);
    if (tok.length >= 2 && !STOPWORDS.has(tok)) tokens.add(tok);
    cur = "";
  };
  for (const ch of normalized) {
    if (/[a-z0-9+.#-]/.test(ch)) {
      if (cur.length < 64) cur += ch;
    } else if (cur) flush();
  }
  if (cur) flush();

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

/** 判断站点当前可达性是否健康（仅认已巡检且 ok=true 且非反爬/死链码，未巡检不冒充健康） */
export function isSiteHealthy(site: Site): boolean {
  if (site.status !== "active") return false;
  const h = site.health;
  if (!h || typeof h.lastCheckedAt !== "number" || !Number.isFinite(h.lastCheckedAt) || h.lastCheckedAt <= 0) return false;
  if (h.ok !== true) return false;
  const code = h.httpStatus;
  if (typeof code === "number" && (code === 401 || code === 403 || code === 429 || code === 404 || code === 410 || code === 451 || (code >= 500 && code <= 599))) return false;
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

/** 热度排序分（仅使用真实馆藏指标：点击数 + 趋势分 + 权重 + 精选 + GitHub Star） */
export function sitePopularityScore(site: Site): number {
  const visits = Math.max(0, Number(site.visitCount ?? 0));
  const trend = Math.max(0, Number(site.trendScore ?? 0));
  const weight = Math.max(0, Number(site.weight ?? 0));
  const stars = Math.max(0, Number(site.liveMetrics?.githubStars ?? 0));
  const featuredBonus = site.featured ? 30 : 0;
  const sortBonus = site.sort > 0 && site.sort <= 50 ? (51 - site.sort) * 0.4 : 0;
  return (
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
