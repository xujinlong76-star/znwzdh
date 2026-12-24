/**
 * NavHub 领域模型。
 *
 * 设计约束（重要）：
 * 1. NavSphere 的线上契约是 navigation.json 的三层结构（category -> subCategory -> item），
 *    本文件的 `NavSphereNavigationData` 必须与该契约**字节级兼容**，否则前端无需改动的目标就破产。
 * 2. NavHub 的内部模型（`Site` / `Category`）比该契约更丰富（拼音、向量、健康度等），
 *    因此需要一个**双向映射层**（见 toNavSphereData / fromNavSphereData）。
 */
import type { AlternativeHealthState } from "./alternative-gate.ts";

export type Id = string;

/* ------------------------------------------------------------------ *
 * NavSphere 线格式（禁止随意变更）
 * ------------------------------------------------------------------ */

export interface NavSphereVideoConfig {
  type: "bilibili" | "youtube";
  videoId?: string;
  bvid?: string;
  aid?: string;
  cid?: string;
  p?: number;
}

export interface NavSphereItem {
  id: string;
  title: string;
  titleEn?: string;
  description?: string;
  descriptionEn?: string;
  href: string;
  icon?: string;
  useDefaultIcon?: boolean;
  enabled: boolean;
  videoConfig?: NavSphereVideoConfig;
}

export interface NavSphereSubCategory {
  id: string;
  title: string;
  icon?: string;
  description?: string;
  parentId?: string;
  enabled?: boolean;
  items?: NavSphereItem[];
}

export interface NavSphereCategory {
  id: string;
  title: string;
  description?: string;
  icon?: string;
  enabled?: boolean;
  items?: NavSphereItem[];
  subCategories?: NavSphereSubCategory[];
}

export interface NavSphereNavigationData {
  navigationItems: NavSphereCategory[];
}

export interface NavSphereSiteConfig {
  siteName?: string;
  siteDescription?: string;
  logo?: string;
  favicon?: string;
  appearance?: { theme?: "light" | "dark" | "system" };
  navigation?: { linkTarget?: "_blank" | "_self" };
  seo?: Record<string, unknown>;
  [k: string]: unknown;
}

/* ------------------------------------------------------------------ *
 * NavHub 内部模型
 * ------------------------------------------------------------------ */

export type SiteStatus = "active" | "pending" | "broken" | "archived";

export interface SiteHealth {
  httpStatus?: number | null;
  ok: boolean;
  latencyMs?: number | null | undefined;
  redirectTo?: string | null;
  error?: string | null;
  lastCheckedAt?: number | null;
  /** 连续巡检失败次数：前端 dead 档判定（>=2）依赖，rowToSite 透传。 */
  consecutiveFailures?: number;
}

export interface SiteAction {
  id: string;
  label: string;
  urlTemplate: string;
  placeholder?: string | undefined;
  icon?: string | undefined;
  /** 官网子站快捷入口分组（2026-12-24 样板；无 {q} 的直达子站链接用） */
  group?: string | undefined;
  /** 子站一句话说明 */
  description?: string | undefined;
  /** 子站详细功能与常见使用说明（供详情页悬停/聚焦/点按弹窗展示，不编造评分） */
  usage?: string | undefined;
  /** 子站知名度分（越大越靠前；缺失=未评估，退化为策划序） */
  popularity?: number | undefined;
}

export type SiteRelationType =
  | "alternative"
  | "ecosystem"
  | "complementary"
  | "part_of"
  | "upstream"
  | "mirror"
  | "related";

export interface SiteRelation {
  // normalizeSiteRelation 对缺失字段显式透传 undefined，类型如实带 | undefined。
  id?: string | undefined;
  sourceSiteId?: string | undefined;
  targetSiteId?: string | null | undefined;
  /** 目标站 slug（详情内链 /site/{slug} 用；读时富化，不落关系表） */
  targetSlug?: string | null | undefined;
  targetTitle: string;
  targetUrl: string;
  relationType: SiteRelationType;
  isFreeOrOpenSource?: boolean | undefined;
  note?: string | undefined;
  confidence?: number | undefined;
  createdAt?: number | undefined;
  updatedAt?: number | undefined;
  /**
   * 平替宣称分级（读时富化，不落关系表）：仅公开推荐面（relations GET /
   * 图谱 / 导航 public 投影）对保留的 alternative 边标 tier="A" +
   * claimLabel="对标平替" + healthGate（core alternative-gate 单源判定，
   * usableClaim 仅 active+fresh+巡检 ok）；非 alternative 边与 raw/写回面
   * 不带这三字段，缺省即「未做平替宣称」，消费方不得自行补标。
   */
  tier?: "A" | undefined;
  claimLabel?: string | undefined;
  healthGate?:
    | { state: AlternativeHealthState; usableClaim: boolean; lastCheckedAt: number | null }
    | undefined;
}

export interface SiteLiveMetrics {
  githubStars?: number | undefined;
  latestVersion?: string | undefined;
  openSource?: boolean | undefined;
  license?: string | undefined;
  latencyMs?: number | undefined;
}

export interface Site {
  id: Id;
  /**
   * URL 标识（/site/{slug}，全局唯一，含软删行）。
   *
   * 可空是过渡口径：存量行由启动期 migrateSiteSlugs 回填、新建即分配，
   * 回填前 /site/{id} 的 UUID 形态继续可用并由路由 301 到 slug 形态。
   * 落库后冻结：改名/改 URL 不重写（URL 是已发布资产）。
   */
  slug?: string | null;
  url: string;
  title: string;
  titleEn?: string | null;
  description?: string | null;
  descriptionEn?: string | null;
  /** 卡片悬停/速览长说明（2026-12-24 方案A）；可空，缺失退回 description */
  hoverDescription?: string | null;
  /** 详情页 meta 专用说明（120–160字）；可空，缺失退回 description 合成 */
  seoDescription?: string | null;
  iconKey?: string | null;
  /**
   * 历史图标直链字段：旧数据/导入 JSON 可能带 `icon`（完整 URL），
   * 新写入一律走 iconKey；读取侧（冷备导出等）按 icon → iconKey 顺序兜底。
   */
  icon?: string | null;
  screenshotKey?: string | null;
  categoryId: Id;
  subCategoryId?: Id | null;
  tags: string[];
  status: SiteStatus;
  enabled: boolean;
  /** 排序权重，兼作拖拽顺序 */
  sort: number;
  /** 命中的检索线索数（点击/曝光/搜索命中），用于个性化 */
  weight: number;
  featured?: boolean;
  /** 来源：manual | import | submission | ai | seed | navsphere | api | mcp */
  source?: string | null;
  /** 总点击次数（events 聚合写入） */
  visitCount?: number;
  /** 最近一次点击时间 */
  lastVisitedAt?: number | null;
  /** 热度分（recompute_rank 任务重算） */
  trendScore?: number;
  /** 外部知名度分 0–100（版本化数据文件回填；0 = 未评估/无公开证据） */
  popularityScore?: number;
  /** 知名度来源明细；null/空 = 未评估 */
  popularitySource?: string | null;
  /** editorial pin：官方入口叶内排 popularity 之前 */
  popularityPin?: boolean;
  /**
   * 软删除（回收站）戳：null/undefined=正常，非 null=已删除时刻。
   * 正常查询一律排除软删站点，只有回收站入口返回带此值的记录。
   */
  deletedAt?: number | null;
  health?: SiteHealth;
  /** 深链快速微动作（带参数直达核心能力） */
  actions?: SiteAction[] | undefined;
  /** 生态与替代品（平替雷达与技术栈关系） */
  relations?: SiteRelation[] | undefined;
  /** 实时脉搏数据（GitHub Star、版本、开源协议） */
  liveMetrics?: SiteLiveMetrics | undefined;
  /** 适用的场景工作台（dev | design | ai | content） */
  workspaces?: string[] | undefined;
  /** 分面正交属性（付费模式/平台/形态/语言/场景等） */
  facets?: Record<string, string[]> | undefined;
  createdAt: number;
  updatedAt: number;
}

export interface Category {
  id: Id;
  /** 物化路径 "a/b/c"，避免"插入时父不存在"的循环外键问题 */
  anchor: string;
  parentId: Id | null;
  title: string;
  titleEn?: string | null;
  /**
   * URL 标识（/category/{slug}，全局唯一）。
   *
   * 可空是过渡口径：历史行由启动期 migrateCategorySlugs 回填，
   * 回填失败时 /category/{id} 的 UUID 形态继续可用并由路由 301 到新形态。
   */
  slug?: string | null;
  description?: string | null;
  icon?: string | null;
  enabled: boolean;
  sort: number;
  /** 来源：navsphere（前端快照托管）| api | ai | seed；null 视为前端托管（兼容旧数据） */
  source?: string | null;
  /** SKOS:altLabel - 分类同义词/备选标签 (e.g. ["AI", "大模型", "人工智能"]) */
  altLabels?: string[];
  /** SKOS:related - 相关概念分类 ID (打破单树隔离，横向关联) */
  relatedCategories?: string[];
  createdAt: number;
  updatedAt: number;
}

export type CollectionKind = "topic" | "geo" | "roadmap";
export interface Collection {
  id: Id;
  slug: string;
  title: string;
  description?: string | null;
  kind: CollectionKind;
  icon?: string | null;
  sort: number;
  enabled: boolean;
  siteCount?: number | undefined;
  createdAt: number;
  updatedAt: number;
}
export interface CollectionItem {
  collectionId: Id;
  siteId: Id;
  sort: number;
  note?: string | null;
}
export interface CollectionSiteItem extends Site {
  collectionNote?: string | null;
  collectionSort?: number | undefined;
}

export interface TagDimension {
  id: Id;
  name: string;
  slug: string;
  group: string;
  color?: string | null;
  description?: string | null;
  count?: number;
  aliases?: string[];
}

export interface TagAlias {
  alias: string;
  tagId: Id;
  createdAt: number;
}

/* ------------------------------------------------------------------ *
 * 检索
 * ------------------------------------------------------------------ */

/**
 * 融合/重排信号。exact/fts/pinyin/semantic 是四路相关性召回；personal 是
 * **只作用于已召回站点的偏好 rerank 信号**，不是第五路召回，也不能扩展结果集合。
 *
 * personal 以较小的独立权重进入 RRF，用于限制偏好翻转相关性的能力；保留 channel
 * 名称是为了兼容既有 contributions 与权重配置，不代表它执行了独立检索。
 *
 * 类型说明：内置通道（BuiltinChannel）保留字面量自动补全；
 * `(string & {})` 允许注册表扩展的新通道不报类型错（见 channels.ts）。
 */
import type { BuiltinChannel } from "./channels.ts";

export type SearchChannel = BuiltinChannel | (string & {});

export interface SearchCandidate {
  siteId: Id;
  channel: SearchChannel;
  /** 召回通道内 / personal rerank 偏好强度排名，从 1 开始 */
  rank: number;
  /** 通道原始分（可解释性用） */
  rawScore?: number;
  /**
   * 语义相似度（0~1，仅 semantic 候选携带）。
   * rawScore 保留各存储后端的原始 distance 供可解释性；相似度闸门只认这个统一口径。
   */
  similarity?: number;
  /**
   * 标题与查询全等（exact 通道第 0 档）。融合时钉首位（A-07）只认这个
   * 标记——exact 通道第 1 名也可能只是标题包含档的同分决胜结果，
   * 那种「第一」不该压过个性化/先验信号。
   */
  exactTitle?: boolean;
}

export interface SearchHit {
  siteId: Id;
  score: number;
  /** 各路召回与 personal rerank 的贡献，用于「为什么是它」的可解释排序 */
  contributions: Partial<Record<SearchChannel, { rank: number; value: number }>>;
}

/** 个性化偏好信号（由行为事件聚合而来） */
export interface PersonalizationSignals {
  topCategories?: Id[] | undefined;
  topTags?: string[] | undefined;
  visitedSiteIds?: Id[] | undefined;
  /** 收藏过的站点清单（画像采集已久，此前从未参与排序——T17 补上消费方） */
  favoriteSiteIds?: Id[] | undefined;
}

/** 参与个性化打分所需的最小站点信息 */
export interface PersonalizableSite {
  siteId: Id;
  categoryId: Id;
  tags: string[];
}

export interface SearchQuery {
  q: string;
  limit?: number | undefined;
  /**
   * 结果偏移（分页）。0 = 第一页。
   *
   * RRF 融合是纯函数（同输入同输出），因此对融合结果做偏移切片是稳定的；
   * 底层数据在翻页间隙被修改时可能有轻微漂移——对导航检索可接受，
   * 换取的是无需维护游标语义的简单实现。
   */
  offset?: number | undefined;
  categoryId?: Id | undefined;
  /** 单个标签过滤（历史单数形态，保留向后兼容；与 tags 同时给出时两个条件都生效） */
  tag?: string | undefined;
  /**
   * 多标签过滤：**取交集**（站点必须同时具备全部标签）。
   *
   * 为什么是交集而不是并集：用户在标签页勾选第二个标签时，意图是「再收窄一层」
   * （设计与开源 → 既设计又开源），并集会越勾越多、与直觉相反。
   */
  tags?: string[] | undefined;
  /** 多维分面正交过滤（例如 { pricing: ['free'], platform: ['web', 'ios'] }） */
  facets?: Record<string, string[]> | undefined;
  statuses?: SiteStatus[] | undefined;
  /**
   * 召回通道选择。
   *
   *   "hybrid"   （默认）词法三通道 + 语义通道，RRF 融合
   *   "keyword"  只要词法通道（等价于 disableSemantic: true）
   *   "semantic" 只要语义通道；融合前剔除词法候选
   *
   * 与 disableSemantic 的关系：mode 是**新**的声明式写法，disableSemantic 是旧开关。
   * 两者同时给出时以 mode 为准（"keyword" 强制关语义，"hybrid"/"semantic" 强制开语义），
   * 否则「mode=hybrid + disableSemantic:true」这种自相矛盾的入参会随解析顺序漂移。
   */
  mode?: "hybrid" | "keyword" | "semantic" | undefined;
  /** 关闭语义通道（无模型或追求极低延迟时） */
  disableSemantic?: boolean | undefined;
  /** 关闭个性化 rerank（只重排已召回站点，不增加召回） */
  disablePersonal?: boolean | undefined;
  /** 关闭 CTR 先验 rerank（query→site 点击份额，只重排已召回站点） */
  disableCtr?: boolean | undefined;
  /**
   * 关闭自动查询纠正（前端「不是这个？搜原来的」回退用；nocorrect=1）。
   * 关闭后零结果只走 didYouMean 建议，不自动重跑纠正后的查询。
   */
  disableCorrection?: boolean | undefined;
  /** 个性化：用户近来偏好；仅对四路相关性召回结果做 rerank。 */
  personalize?: PersonalizationSignals | undefined;
  /** 排除的关键词（负向关键词，排除包含任一词的站点） */
  excludedTerms?: string[] | undefined;
}

export interface SearchResult {
  hits: SearchHit[];
  /** 实际参与的召回/重排信号；personal 仅表示已召回结果被个性化 rerank。 */
  channelsUsed: SearchChannel[];
  semanticAvailable: boolean;
  tookMs: number;
  /** 本次分页的偏移（默认 0） */
  offset?: number | undefined;
  /**
   * 召回池里是否还有未展示的结果——据此渲染「加载更多」。
   *
   * 注意语义：这是「本次召回池内还有余量」，**不是**全库匹配总数
   * （每通道各召回 50 条，池子有上限）。叫 total 会误导，故用布尔。
   */
  hasMore?: boolean;
  /**
   * 召回触顶截断（D1#2）：true 表示结果可能不止已展示的这些，
   * 前端应说「仅展示前若干条相关结果」，不得宣称已到最后一页。
   */
  truncated?: boolean;
  /**
   * 零结果时的兜底放宽级别（有结果时为 undefined）。
   *
   *   "filter"  原查询带类目/标签过滤且过滤后为空 → 放宽过滤重试
   *   "fuzzy"   过滤放宽仍为空 → 拼音改包含匹配、英文按词拆分 OR 重试
   *
   * 前端据此提示「已放宽筛选」而不是假装这就是精确结果——
   * 降级要诚实，但不能什么都不给。
   */
  fallback?: "filter" | "fuzzy";
  /**
   * fallback="filter" 时被丢弃的分面条件（键=分面键，值=被放宽掉的取值）。
   *
   * A3 诚实化：旧行为是静默放宽——用户筛「免费」归零后偷偷给全量结果，
   * 看到收费站还以为筛选生效。有了这个字段，前端能点名说明「你选的付费
   * 条件（完全免费）下暂无已标注的站点，下面是放宽后的结果，可能含收费
   * 站点」，而不是一句含糊的「已放宽筛选」。仅在确实丢弃了分面时出现。
   */
  relaxedFacets?: Record<string, string[]>;
  /**
   * Query Planner 决策（v2 新增）。
   *   "early-exit"  exact 强命中，语义通道被剪枝（省一次 embedding 推理）
   *   缺席        全通道正常跑（或 fuzzy 兜底）
   */
  planner?: "early-exit";
  /**
   * 各通道耗时明细（供调参 / OTel / Prometheus 透出）。
   *
   * 各通道**自身**墙钟毫秒；fts/pinyin/semantic 并行执行，区间可重叠，
   * 三者之和允许大于 tookMs（端到端时间以 tookMs 为准）。
   */
  channelTimings?: {
    exactMs: number;
    ftsMs: number;
    pinyinMs: number;
    semanticMs: number;
    skippedSemantic: boolean;
    /** 被相似度闸门剔除的向量命中数（闸门关闭时恒为 0） */
    semanticFiltered: number;
  };
  /** 自动从查询中提取到的分面修饰符意图 */
  inferredFacets?: Record<string, string[]>;
  /** 自动识别的标签修饰符 (#tag 或 tag:tag) */
  inferredTag?: string;
  /** 自动识别的类目修饰符 (@category 或 cat:category) */
  inferredCategory?: string;
  /** 识别到的负向关键词 (-keyword) */
  excludedTerms?: string[] | undefined;
  /** 零结果时的编辑距离拼写纠错建议 ("您是不是想搜...") */
  didYouMean?: string;
  /**
   * 自动查询纠正（零结果 / 纯语义时才可能出现）。
   * 服务端已用 corrected 重跑过一次检索并返回纠正后的 hits；original 是用户原词。
   * 有 correction 时前端不再渲染 didYouMean（两者二选一），并给「搜原来的」回退。
   */
  correction?: {
    original: string;
    corrected: string;
    reason: "alias" | "pinyin-typo" | "spelling" | "chinese-typo";
  };
  /** 触发同义词/标签别名/SKOS 扩展词 */
  queryExpansion?: string[];
}

/* ------------------------------------------------------------------ *
 * AI 富化
 * ------------------------------------------------------------------ */

export interface EnrichmentInput {
  url: string;
  title?: string;
  description?: string;
  categoryHint?: string;
}

export interface EnrichmentResult {
  title: string;
  description: string;
  categoryId?: Id | null;
  suggestedCategoryName?: string | null;
  tags: string[];
  keywords: string[];
  lang?: string | null;
  /** 富化来源：llm | heuristic | none —— 用户可据此判断可信度 */
  provenance: "llm" | "heuristic" | "none";
  imageUrl?: string | null;
  iconUrl?: string | null;
}


/* ------------------------------------------------------------------ *
 * URL 规范化指纹清洗器 (URL Canonicalization & Tracking Stripper)
 * ------------------------------------------------------------------ */

const TRACKING_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "utm_id",
  "spm",
  "fbclid",
  "gclid",
  "msclkid",
  "mc_cid",
  "mc_eid",
  "_hsenc",
  "_hsmi",
  "ref_src",
  "from_source",
]);

/**
 * 规范化 URL：剥离营销追踪参数、统一小写域名、移除默认端口与冗余尾部斜杠。
 * 用于站点入库精确去重与指纹比对。
 */
export function canonicalizeUrl(rawUrl: string): string {
  const trimmed = (rawUrl ?? "").trim();
  if (!trimmed) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return trimmed;
    }
    parsed.hostname = parsed.hostname.toLowerCase();
    if (
      (parsed.protocol === "http:" && parsed.port === "80") ||
      (parsed.protocol === "https:" && parsed.port === "443")
    ) {
      parsed.port = "";
    }
    // 剥离追踪参数并按字母序排列剩余参数
    const cleanParams = new URLSearchParams();
    const entries = [...parsed.searchParams.entries()].filter(
      ([k]) => !TRACKING_PARAMS.has(k.toLowerCase()) && !k.toLowerCase().startsWith("utm_")
    );
    entries.sort(([a], [b]) => a.localeCompare(b));
    for (const [k, v] of entries) {
      cleanParams.append(k, v);
    }
    const searchStr = cleanParams.toString();
    parsed.search = searchStr ? `?${searchStr}` : "";

    // 路径尾部斜杠归一化：非根路径去掉末尾多余 '/'，根路径 '/' 且无查询串/锚点时去掉末尾 '/'
    if (parsed.pathname.length > 1 && parsed.pathname.endsWith("/")) {
      parsed.pathname = parsed.pathname.replace(/\/+$/, "");
    }
    let out = parsed.toString();
    if (parsed.pathname === "/" && !parsed.search && !parsed.hash && out.endsWith("/")) {
      out = out.slice(0, -1);
    }
    return out;
  } catch {
    return trimmed;
  }
}

/* ------------------------------------------------------------------ *
 * 站点去重键 (Site Dedupe Key)
 * ------------------------------------------------------------------ */

const SITE_DEDUPE_DEFAULT_DOCS = new Set([
  "index.html",
  "index.htm",
  "index.php",
  "index.jsp",
  "index.asp",
  "index.aspx",
  "index.shtml",
  "default.html",
  "default.htm",
  "default.asp",
  "default.aspx",
]);

/**
 * 站点去重键：同一站点变体 URL 归一成同一个键，供入库守卫与存量合并共用。
 *
 * 与 `canonicalizeUrl` 的区别是**刻意更宽**：scheme 不敏感（http/https 同键）、
 * 剥 `www.` 前缀、剥默认文档（/index.html 等）。canonicalizeUrl 保留
 * scheme/www 是为了「精确去重与指纹比对」不误伤；去重键回答的是另一个问题
 * ——「这两条是不是同一个站点」。
 *
 * 归一化口径：
 *   - 仅 http/https；非 http(s)、带凭证（username/password）、无法解析 → ""（不参与去重）；
 *   - 主机小写，剥一层 `www.`（其它子域不剥：docs/m 子域是不同站）；
 *   - 默认端口（80/443）剥离，非默认端口保留；
 *   - 路径折叠重复斜杠、去尾斜杠、剥末段默认文档；路径大小写保留（服务器可能敏感）；
 *   - 查询串剥跟踪参数（与 canonicalizeUrl 同表 + utm_* 前缀），剩余按名排序；
 *   - 锚点不计。
 *
 * 键形：`host[:port][/path][?query]`（无 scheme）。语言路径（/zh-cn 等）与根路径
 * **不同键**——语言变体靠 store 层的标题规则合并，不靠键误杀。
 */
export function siteDedupeKey(rawUrl: string): string {
  const raw = String(rawUrl ?? "").trim();
  if (!raw) return "";
  try {
    const withScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
    const parsed = new URL(withScheme);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    if (parsed.username || parsed.password) return "";
    let host = parsed.hostname.toLowerCase();
    if (host.startsWith("www.")) host = host.slice(4);
    if (!host) return "";
    let port = parsed.port;
    if (port === "80" || port === "443") port = "";
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments.length > 0 && SITE_DEDUPE_DEFAULT_DOCS.has(segments[segments.length - 1]!.toLowerCase())) {
      segments.pop();
    }
    const path = segments.length > 0 ? "/" + segments.join("/") : "";
    const params = [...parsed.searchParams.entries()]
      .filter(([k]) => !TRACKING_PARAMS.has(k.toLowerCase()) && !k.toLowerCase().startsWith("utm_"))
      .sort(([a], [b]) => a.localeCompare(b));
    const query = params.length > 0 ? "?" + new URLSearchParams(params).toString() : "";
    return `${host}${port ? ":" + port : ""}${path}${query}`;
  } catch {
    return "";
  }
}

/* ------------------------------------------------------------------ *
 * 多租户团队空间与 RBAC 权限规范 (Workspaces & RBAC)
 * ------------------------------------------------------------------ */

export type WorkspaceType = "personal" | "team";
export type WorkspaceRole = "owner" | "maintainer" | "member" | "viewer";

export interface Workspace {
  id: string;
  name: string;
  slug: string;
  description?: string | undefined;
  type: WorkspaceType;
  role: WorkspaceRole;
  icon?: string;
  memberCount: number;
  isDefault?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface WorkspaceMember {
  userId: string;
  username: string;
  role: WorkspaceRole;
  joinedAt: number;
  avatar?: string;
  email?: string | undefined;
}

export type WorkspaceAction =
  | "edit_sites"
  | "manage_categories"
  | "manage_members"
  | "configure_ai"
  | "view_audit"
  | "delete_workspace";

/**
 * 工作区权限判定：view_audit 与 manage_members 限 owner/maintainer；
 * edit_sites 与 manage_categories 含 member；configure_ai 与 delete_workspace 仅 owner。
 * @param role 成员角色
 * @param action 目标操作
 * @returns 是否允许
 */
export function checkWorkspacePermission(
  role: WorkspaceRole,
  action: WorkspaceAction,
): boolean {
  switch (action) {
    case "view_audit":
      return role === "owner" || role === "maintainer";
    case "edit_sites":
    case "manage_categories":
      return role === "owner" || role === "maintainer" || role === "member";
    case "manage_members":
      return role === "owner" || role === "maintainer";
    case "configure_ai":
    case "delete_workspace":
      return role === "owner";
    default:
      return false;
  }
}

/* ------------------------------------------------------------------ *
 * AI 模型效能与 Token 遥测大盘类型 (AI Observability & Telemetry)
 * ------------------------------------------------------------------ */

export interface AiScenarioStat {
  scenario: string;
  name: string;
  count: number;
  tokens: number;
  avgLatencyMs: number;
}

export interface AiHourlyTrendPoint {
  time: string;
  calls: number;
  tokens: number;
  latencyMs: number | null; // 空小时无样本记 null
}

export interface AiInvocationLog {
  id: string;
  timestamp: number;
  scenario: string;
  model: string;
  source: string;
  latencyMs: number;
  tokens: number;
  promptTokens?: number;
  completionTokens?: number;
  status: "success" | "error";
  error?: string;
}

export interface AiObservabilityMetrics {
  window: string;
  totalCalls: number;
  successCalls: number;
  errorCalls: number;
  successRate: number | null; // 0 - 100；零调用记 null
  avgLatencyMs: number | null;
  p95LatencyMs: number | null;
  totalTokens: number;
  promptTokens: number;
  completionTokens: number;
  estimatedCostRmb: number | null; // based on configured model pricing；无定价/无数据记 null
  activeModel: string | null;
  byScenario: AiScenarioStat[];
  hourlyTrend: AiHourlyTrendPoint[];
  recentLogs: AiInvocationLog[];
}

/* ------------------------------------------------------------------ *
 * 站点自治巡检与无感自愈 (Autonomous Health Audit & Self-Healing)
 * ------------------------------------------------------------------ */

export interface SiteHealthAuditIssue {
  siteId: string;
  url: string;
  title: string;
  status: "broken" | "pending" | "archived" | "active";
  statusCode?: number;
  cause: string;
  severity: "critical" | "warning" | "temporary";
  description: string;
  diagnosedAt: number;
  waybackRecoveryUrl?: string;
  suggestedReplacements?: Array<{
    id: string;
    title: string;
    url: string;
    reason: string;
    matchScore: number;
    /** 探活档位（verified/dead/suspicious 等）；缺省=未探活 */
    grade?: string;
    probeReason?: string;
  }>;
  recommendedAction: "wayback_fallback" | "redirect_to_alternative" | "archive_and_notify";
  autoResolvable: boolean;
  /** P1-2 线C：落库提案的 id/kind（无提案时缺省，issue 为「待生成」占位） */
  proposalId?: string;
  proposalKind?: "wayback" | "replacement" | "archive";
  /** 提案证据摘要：快照时间戳 / 平替探活档位 / 存档建议链接（通配 URL 永不入证据） */
  proposalEvidence?: {
    snapshotTimestamp?: string;
    snapshotStatus?: string;
    probeGrade?: string;
    probeReason?: string;
    saveUrl?: string;
    consecutiveFailures?: number;
  };
}

export interface SiteHealthAuditSummary {
  scannedAt: number;
  totalSites: number;
  activeCount: number;
  brokenCount: number;
  healthScore: number | null; // 0 - 100；空站无基数记 null
  issues: SiteHealthAuditIssue[];
  /**
   * 待处理问题总数（提案 + 无提案 broken 占位）。issues 本身有返回上限，
   * 超过时 issuesTruncated=true——截断必须显式可见，不能让运营以为
   * 「列表里看到的就是全部」。
   */
  issuesTotal?: number;
  issuesTruncated?: boolean;
}

/* ------------------------------------------------------------------ *
 * Stage 3: 知识星图与语义去重 (Knowledge Mesh & Deduplication)
 * ------------------------------------------------------------------ */

export interface SiteKnowledgeNode {
  id: string;
  name: string;
  type: "site" | "category" | "tag";
  url?: string;
  categoryId?: string;
  val: number; // 节点权重
  color?: string;
}

export interface SiteKnowledgeEdge {
  source: string;
  target: string;
  relation: "belongs_to" | "has_tag" | "similar_to" | "integrates_with";
  weight: number;
}

export interface SiteKnowledgeMesh {
  nodes: SiteKnowledgeNode[];
  edges: SiteKnowledgeEdge[];
  stats: {
    totalNodes: number;
    totalEdges: number;
    categoryCount: number;
    siteCount: number;
  };
}

export interface SiteDuplicatePair {
  idA: string;
  titleA: string;
  urlA: string;
  categoryA: string;
  idB: string;
  titleB: string;
  urlB: string;
  categoryB: string;
  similarity: number; // 0.0 ~ 1.0
  recommendation: "merge" | "keep_both" | "archive_b";
  reason: string;
}

export interface SiteDuplicateReport {
  scannedCount: number;
  duplicatePairs: SiteDuplicatePair[];
  potentialSavings: number;
  /**
   * 配对数达到上限后被截断（同域名站点很多时配对数是平方级）。
   * 为 true 时 duplicatePairs 不是全集，前端不能把它的长度当作"冗余总数"。
   */
  truncated?: boolean;
}

/* ------------------------------------------------------------------ *
 * Stage 4: 离线文档快照与 SingleFile 归档 (Offline Archive Reader)
 * ------------------------------------------------------------------ */

export interface SiteOfflineArchive {
  siteId: string;
  title: string;
  url: string;
  capturedAt: number;
  excerpt: string;
  readTimeMinutes: number;
  htmlContent: string;
  byteSize: number;
  tags: string[];
}


