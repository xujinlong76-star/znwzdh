/**
 * 分面体系 (Faceted Taxonomy - Phase 2)
 *
 * 为 NavHub 提供正交、受控的多维筛选属性体系。
 * 遵循 W3C SKOS 与分面分类学原则：
 * 1. 正交性：各分面维度彼此独立（付费模式、平台、产品形态、语言支持、应用场景）；
 * 2. 受控词表：封闭候选值集合，杜绝随意输入导致分类爆炸；
 * 3. 渐进式披露：支持与主分类树 (Categories) 及领域标签 (Tags) 自由交叉叠加。
 */

/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}
export type BuiltinFacetKey = "pricing" | "platform" | "form" | "language" | "scene" | "feature" | "access";
export type FacetKey = BuiltinFacetKey | (string & {});

export interface FacetOption {
  value: string;
  label: string;
  labelEn?: string | undefined;
  description?: string | undefined;
}

export interface FacetDefinition {
  key: FacetKey;
  label: string;
  labelEn?: string | undefined;
  description?: string | undefined;
  multiselect?: boolean;
  options: FacetOption[];
}

export interface FacetOptionCount {
  value: string;
  label: string;
  labelEn?: string | undefined;
  count: number;
}

export interface FacetGroupSummary {
  key: string;
  label: string;
  labelEn?: string | undefined;
  description?: string | undefined;
  multiselect?: boolean;
  options: FacetOptionCount[];
}

/**
 * A-13 未标注桶：查询哨兵，永不落库。站点在某分面下「没有 site_facets 行」
 * 或显式标了 unknown，都归入这个桶；计数时补齐覆盖缺口，过滤时查
 * NOT EXISTS / unknown 并集。这样分面计数能对齐站点总数，而不是只报
 * 已标注子集（实测 4574/6640，2066 站无分面行时合计对不上）。
 */


export const FACET_MISSING_VALUE = "__missing";
export const FACET_MISSING_LABEL = "未标注";
export const FACET_MISSING_LABEL_EN = "Not labeled";
export const FACET_UNKNOWN_VALUE = "unknown";

/** 写入侧哨兵判断：只有 __missing 永不落库，显式 unknown 是真实标注值。 */
export function isFacetMissingSentinel(value: string): boolean {
  return value.trim().toLowerCase() === FACET_MISSING_VALUE;
}

/** 查询/计数侧未标注桶判断：哨兵与显式 unknown 同义。 */
export function isFacetMissingBucketValue(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return normalized === FACET_MISSING_VALUE || normalized === FACET_UNKNOWN_VALUE;
}

/**
 * 官方标准受控分面定义（Controlled Facet Vocabulary）
 */
export const CONTROLLED_FACETS: FacetDefinition[] = [
  {
    key: "pricing",
    label: "付费模式",
    labelEn: "Pricing Model",
    description: "产品的收费形式与许可方式",
    multiselect: false,
    options: [
      { value: "free", label: "完全免费", labelEn: "100% Free", description: "无需付费，无功能截留" },
      { value: "freemium", label: "免费增值", labelEn: "Freemium", description: "基础功能免费，高级特性或配额收费" },
      { value: "paid", label: "商业付费", labelEn: "Paid / Commercial", description: "需付费购买或按月订阅" },
      { value: "open_source", label: "开源免费", labelEn: "Open Source", description: "遵循开源协议发布且完全可用" },
      // A3（DEV_BACKLOG）：拿不准的站点显式落 unknown，而不是留空——留空与
      // 「没标过」在筛选层无法区分，零结果放宽时也无从点名说明。unknown 是
      // 数据完备性标记：derivePricing（pricing.ts）保证每站必有一个值；
      // 人工核实后可在后台改为确定值，回填一律 fill-if-absent、永不覆盖。
      { value: "unknown", label: "未标注", labelEn: "Not labeled", description: "付费模式尚未核实标注" },
    ],
  },
  {
    key: "platform",
    label: "运行平台",
    labelEn: "Platform",
    description: "支持的设备终端与客户端环境",
    multiselect: true,
    options: [
      { value: "web", label: "Web 网页端", labelEn: "Web Browser", description: "浏览器在线即开即用" },
      { value: "ios", label: "iOS / iPadOS", labelEn: "iOS / iPad", description: "Apple 移动端设备" },
      { value: "android", label: "Android", labelEn: "Android", description: "安卓手机与平板应用" },
      { value: "macos", label: "macOS", labelEn: "macOS", description: "Apple 桌面客户端" },
      { value: "windows", label: "Windows", labelEn: "Windows", description: "Windows 桌面应用" },
      { value: "linux", label: "Linux", labelEn: "Linux", description: "Linux 桌面发行版" },
      { value: "extension", label: "浏览器插件", labelEn: "Browser Extension", description: "Chrome / Firefox / Edge 扩展" },
    ],
  },
  {
    key: "form",
    label: "产品形态",
    labelEn: "Delivery Form",
    description: "服务的交付与交付物形式",
    multiselect: true,
    options: [
      { value: "saas", label: "在线 SaaS", labelEn: "SaaS", description: "云端托管的即用型软件" },
      { value: "self_hosted", label: "自托管 / 私有部署", labelEn: "Self-Hosted", description: "可 Docker 或本地独立部署" },
      { value: "cli", label: "命令行工具", labelEn: "CLI Tool", description: "终端命令行与自动化脚本工具" },
      { value: "api", label: "开发者 API / SDK", labelEn: "API & SDK", description: "面向程序调用的接口与库" },
      { value: "desktop", label: "独立桌面软件", labelEn: "Desktop App", description: "Native 或 Electron 桌面端" },
      { value: "library", label: "代码库 / 框架", labelEn: "Library / Framework", description: "集成到工程中的组件或框架" },
    ],
  },
  {
    key: "language",
    label: "语言支持",
    labelEn: "Language Support",
    description: "用户界面与交互所支持的语言",
    multiselect: true,
    options: [
      { value: "zh", label: "中文友好", labelEn: "Chinese", description: "具备原生或完整中文界面与文档" },
      { value: "en", label: "英文", labelEn: "English", description: "主要界面或社区为英文" },
      { value: "multilingual", label: "多国语言", labelEn: "Multilingual", description: "支持包括中文、英文在内的多语言切换" },
    ],
  },
  {
    key: "scene",
    label: "应用场景",
    labelEn: "Application Scene",
    description: "适用的业务场景与工作流（与历史 workspaces 字段语义一致）",
    multiselect: true,
    options: [
      { value: "dev", label: "开发编程", labelEn: "Development", description: "代码编写、调试、测试与部署" },
      { value: "design", label: "设计创意", labelEn: "Design", description: "UI/UX、图形、配色与原型" },
      { value: "ai", label: "AI 与智能", labelEn: "AI & Agents", description: "大模型、生图、提示词与智能体" },
      { value: "content", label: "内容创作", labelEn: "Content", description: "写作、自媒体、笔记与排版" },
      { value: "productivity", label: "效率办公", labelEn: "Productivity", description: "协作、日程、文档与自动化" },
      { value: "ops", label: "运维与云原生", labelEn: "DevOps & Cloud", description: "容器、监控、网络与安全" },
    ],
  },
  {
    // facet 契约冻结（William 2026-12-18 拍板）：feature / access 两维。
    // 数据与 label 口径见 deliverables/product/facet-labels.md:24-26/41-42；
    // 存储层 site_facets 已存在这两键的历史行（feature.no_login / access.cn_direct / proxy_required），
    // 本处只补契约定义，migration 归一 lang→language 由存储线另行处理。
    key: "feature",
    label: "常见特性",
    labelEn: "Common Features",
    description: "站点具备的免登录、免注册等使用特性",
    multiselect: true,
    options: [
      { value: "no_login", label: "免注册", labelEn: "No Login Required", description: "无需注册账号即可直接使用核心功能" },
    ],
  },
  {
    key: "access",
    label: "网络可达",
    labelEn: "Network Access",
    description: "站点从当前网络环境的可达性与代理需求",
    multiselect: false,
    options: [
      { value: "cn_direct", label: "国内直连", labelEn: "Direct in CN", description: "国内网络可直接访问，无需代理" },
      { value: "proxy_required", label: "需代理", labelEn: "Proxy Required", description: "通常需要海外网络环境或代理才能访问" },
    ],
  },
];

/**
 * 快速查找分面定义
 */
export function getFacetDefinition(key: string): FacetDefinition | undefined {
  const norm = key.trim().toLowerCase();
  return CONTROLLED_FACETS.find((f) => f.key === norm);
}

/**
 * 获取分面项的人类可读中文标签
 */
export function getFacetOptionLabel(key: string, value: string): string {
  if (isFacetMissingBucketValue(value)) return FACET_MISSING_LABEL;
  const def = getFacetDefinition(key);
  if (!def) return value;
  const opt = def.options.find((o) => o.value === value.trim().toLowerCase());
  return opt?.label ?? value;
}

/**
 * 归一化输入分面对象：
 * - 键与值一律小写、去首尾空白
 * - 过滤空值与非法类型
 * - 去重
 */
export function normalizeFacets(
  raw: unknown,
  fallbackWorkspaces?: string[] | null,
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (raw && typeof raw === "object") {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const key = k.trim().toLowerCase();
      if (!key) continue;
      let values: string[] = [];
      if (Array.isArray(v)) {
        values = v
          .map((item) => String(item).trim().toLowerCase())
          .filter((item) => Boolean(item) && !isFacetMissingSentinel(item));
      } else if (typeof v === "string" && v.trim() && !isFacetMissingSentinel(v)) {
        values = [v.trim().toLowerCase()];
      }
      if (values.length > 0) {
        setOwnRecordValue(out, key, [...new Set(values)]);
      }
    }
  }

  // 兼容老数据：如果 scene 未显式传入，但存在 fallbackWorkspaces，则平滑注入
  if (!out.scene && Array.isArray(fallbackWorkspaces) && fallbackWorkspaces.length > 0) {
    const ws = fallbackWorkspaces
      .map((w) => String(w).trim().toLowerCase())
      .filter((w) => Boolean(w) && !isFacetMissingSentinel(w));
    if (ws.length > 0) {
      out.scene = [...new Set(ws)];
    }
  }

  return out;
}

/* ------------------------------------------------------------------ *
 * 分面条件预算（存储写入与查询过滤共用一份）
 * ------------------------------------------------------------------ */

/**
 * 同一份预算同时约束「写进 site_facets 的内容」与「查询时提交的条件」。
 * 分开定两份的后果实测过：存储允许 50 个维度、过滤只认 16 个，
 * 于是同一份条件在 /api/sites 通过、在 /api/search 却 400。
 */
export const FACET_MAX_KEYS = 20;
export const FACET_MAX_VALUES_PER_KEY = 200;
export const FACET_MAX_KEY_LENGTH = 50;
export const FACET_MAX_VALUE_LENGTH = 100;
/**
 * facets 以 JSON 字符串形态提交时的整体长度上限。
 *
 * 必须大于「合法内容的理论上限」，否则字符串形态会比对象形态更严：
 * 20 键 × 200 值 × 100 字符 ≈ 413KB，取 500KB 只拦病态大小。
 * 定这个上限的目的不是限制内容，而是在 `JSON.parse` 之前挡住超大输入
 * （解析分配发生在校验之前，见 CVE-2026-77354 的同类放大）。
 */
export const FACET_MAX_JSON_LENGTH = 500_000;

export interface FacetFilterResult {
  facets?: Record<string, string[]>;
  error?: string;
}

export interface FacetFilterOptions {
  /**
   * 管理台治理入口专用：保留动态扩展轴与非受控值（只过预算、不做白名单）。
   * 唯一合法调用方是 `GET /api/sites` 在调用方具备管理特权时（见
   * apps/api routes/sites.ts 与 shared.ts canSeeUnpublishedSites 同一判据）：
   * 管理台分面页要按库里实际存在的动态轴/自定值取样例站点治理标注，
   * 丢弃会让样例列表静默变成未过滤全量。公开检索（/api/search、MCP
   * search_sites）与只读令牌绝不传此选项。
   */
  allowUncontrolled?: boolean;
}

/**
 * 查询侧受控词表白名单（分面爬取防御小步 5，2026-12-24）：由
 * CONTROLLED_FACETS 单一源派生，不另抄一份值表；额外只认与 web 小步 3
 * （search-page.ts SEARCH_FACET_WHITELIST）同口径的历史项：
 * scene 历史自由值 watch-drama、各轴未标注桶 __missing/unknown（A-13）。
 */
const FACET_QUERY_WHITELIST: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  CONTROLLED_FACETS.map((def) => [
    def.key,
    new Set([
      ...def.options.map((o) => o.value),
      FACET_MISSING_VALUE,
      FACET_UNKNOWN_VALUE,
      ...(def.key === "scene" ? ["watch-drama"] : []),
    ]),
  ]),
);

/** 历史轴名/值映射（与 web 小步 3 同口径，有实证才加）：lang 迁移前旧轴名、
 * scene efficiency 是历史 workspaces 词表值（normalizeSceneValues 同映射）。 */
const FACET_QUERY_KEY_ALIASES: Readonly<Record<string, string>> = { lang: "language" };
const FACET_QUERY_VALUE_ALIASES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  scene: { efficiency: "productivity" },
};

/**
 * 归一化并校验 `facets` 条件（HTTP query/body 与 MCP 工具共用这一份实现）。
 *
 * 为什么必须统一在契约层：
 *  - 存储侧的 `filterSiteIdsByFacets` 按「键数」发查询、按「每键值数」拼 IN；
 *    没有预算时一条查询串就能放大成上千个绑定参数（同类攻击见 OpenAPI deepObject
 *    稀疏索引导致内存放大的 CVE-2026-77354）。
 *  - 语义必须显式：以前「键存在但取值全为空串」被静默折叠成「没传过滤」，
 *    客户端以为在筛选、实际拿到未过滤的全量；非法 JSON 同样被吞掉。
 *    这两种都回 error，由调用方转 400 / 工具错误，不能回错数据。
 *
 * 接受三种形态并归一化：
 *  - `{ pricing: ["free", "freemium"] }`（body / MCP）
 *  - `{ pricing: "free,freemium" }`（query string 常见写法，逗号分隔）
 *  - `'{"pricing":["free"]}'`（整段 JSON 字符串；Fastify 默认 query parser
 *    不解析 `facets[pricing]` 这种方括号嵌套，JSON 串是可移植的写法）
 *
 * 预算校验之后再过受控词表白名单（小步 5）：未知轴/未知值/串轴值丢弃、
 * 丢空的轴整轴去掉，全丢弃折叠为 `{}`（不过滤），捏造条件不再进
 * `filterSiteIdsByFacets` 触发检索查询。预算必须先于白名单——超预算的
 * 捏造输入仍回 error，不能因为「反正会被丢弃」就放行放大输入。
 * 历史映射 lang→language、scene efficiency→productivity 与 web 小步 3
 * 同口径；`allowUncontrolled` 仅供管理台治理入口（见 FacetFilterOptions）。
 */
export function clampFacetFilter(input: unknown, options?: FacetFilterOptions): FacetFilterResult {
  if (input === undefined || input === null) return {};
  let source: unknown = input;
  if (typeof source === "string") {
    const trimmed = source.trim();
    if (!trimmed) return {};
    if (trimmed.length > FACET_MAX_JSON_LENGTH) {
      return { error: `facets 长度超过上限 (${FACET_MAX_JSON_LENGTH} 字符)` };
    }
    try {
      source = JSON.parse(trimmed);
    } catch {
      return { error: "facets 必须是合法的 JSON 对象" };
    }
  }
  if (Array.isArray(source) || typeof source !== "object" || source === null) {
    return { error: "facets 必须是 { 键: 值或值数组 } 形态的对象" };
  }
  const entries = Object.entries(source as Record<string, unknown>);
  if (entries.length > FACET_MAX_KEYS) {
    return { error: `facets 最多 ${FACET_MAX_KEYS} 个键，收到 ${entries.length} 个` };
  }
  const facets: Record<string, string[]> = {};
  for (const [rawKey, rawValue] of entries) {
    const key = rawKey.trim();
    if (!key) continue;
    if (key.length > FACET_MAX_KEY_LENGTH) {
      return { error: `facet 键名过长（最多 ${FACET_MAX_KEY_LENGTH} 字符）：${key.slice(0, 12)}…` };
    }
    const rawValues = Array.isArray(rawValue)
      ? rawValue
      : typeof rawValue === "string"
        ? rawValue.split(",")
        : [rawValue];
    const values: string[] = [];
    for (const v of rawValues) {
      // 只接受纯量：`String(null)`/`String({})` 会拼出 'null'、'[object Object]'
      // 一起绑进 SQL。静默丢弃同样糟——客户端以为条件生效，其实已经消失。
      if (typeof v !== "string" && typeof v !== "number") {
        return { error: `facets.${key} 的值必须是字符串或数字` };
      }
      const normalized = String(v).trim().toLowerCase();
      if (!normalized) continue;
      if (normalized.length > FACET_MAX_VALUE_LENGTH) {
        return { error: `facets.${key} 的取值过长（最多 ${FACET_MAX_VALUE_LENGTH} 字符）` };
      }
      values.push(normalized);
    }
    if (values.length === 0) {
      return { error: `facets.${key} 没有有效取值（空字符串不算过滤条件）` };
    }
    if (values.length > FACET_MAX_VALUES_PER_KEY) {
      return { error: `facets.${key} 最多 ${FACET_MAX_VALUES_PER_KEY} 个值，收到 ${values.length} 个` };
    }
    const normalizedKey = key.toLowerCase();
    if (options?.allowUncontrolled) {
      setOwnRecordValue(facets, normalizedKey, [...new Set(values)]);
      continue;
    }
    const axis = Object.hasOwn(FACET_QUERY_KEY_ALIASES, normalizedKey)
      ? (FACET_QUERY_KEY_ALIASES[normalizedKey] ?? normalizedKey)
      : normalizedKey;
    const allowed = FACET_QUERY_WHITELIST.get(axis);
    if (!allowed) continue;
    const valueAliases = FACET_QUERY_VALUE_ALIASES[axis];
    const kept = values
      .map((v) => (valueAliases && Object.hasOwn(valueAliases, v) ? (valueAliases[v] ?? v) : v))
      .filter((v) => allowed.has(v));
    if (kept.length === 0) continue;
    // 同轴多次出现（大小写变体、lang 与 language 并存）合并去重，
    // 轴内语义是 OR，覆盖写会静默丢掉先到的合法值。
    const existing = facets[axis] ?? [];
    setOwnRecordValue(facets, axis, [...new Set([...existing, ...kept])]);
  }
  return { facets };
}

/* ------------------------------------------------------------------ */
/* 分面推导（A15）：language / form / scene 的强信号规则                 */
/* 纪律与 pricing 同源：只认无歧义信号，宁缺毋滥；推导不出就留空        */
/* （前台走 __missing「未标注」桶），绝不按弱信号猜。                    */
/* ------------------------------------------------------------------ */

export interface FacetSignalInput {
  url: string;
  title?: string | undefined;
  tags?: string[] | undefined;
  /** 站内编辑文案（feature/no_login 推导消费；language/form 不消费）。 */
  description?: string | undefined;
  hoverDescription?: string | undefined;
}

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

function tagSet(tags: string[] | undefined): Set<string> {
  return new Set((tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean));
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/**
 * 语言支持推导（强信号）：
 * - zh：站名本身是中文（站点以中文名示人）、.cn 域名、或标签明示中文/汉化/国产；
 * - en：标签明示英文/English；
 * - multilingual：标签明示多语言/多国语言/国际化/i18n。
 * 描述文本不作信号（站内简介由编辑统一用中文撰写，与站点界面语言无关）。
 */
export function deriveLanguageFacets(input: FacetSignalInput): string[] {
  const tags = tagSet(input.tags);
  const out: string[] = [];
  const title = input.title ?? "";
  const host = hostnameOf(input.url);
  const zhSignals = ["中文", "中文版", "中文界面", "汉化", "国产", "中文友好", "支持中文"];
  if (CJK_RE.test(title) || host.endsWith(".cn") || zhSignals.some((s) => tags.has(s))) {
    out.push("zh");
  }
  if (["英文", "英文版", "英文界面", "english"].some((s) => tags.has(s))) {
    out.push("en");
  }
  if (["多语言", "多国语言", "多语种", "国际化", "i18n", "multilingual"].some((s) => tags.has(s))) {
    out.push("multilingual");
  }
  return out;
}

/**
 * 产品形态推导（强信号，只认标签明示）：
 * CLI/命令行 → cli；API/SDK → api；自托管/私有部署 → self_hosted；
 * 桌面应用/桌面软件 → desktop；框架/组件库/代码库 → library；SaaS → saas。
 * 「开源」「在线」这类弱信号不作数（开源不等于代码库形态）。
 */
export function deriveFormFacets(input: FacetSignalInput): string[] {
  const tags = tagSet(input.tags);
  const out: string[] = [];
  const has = (...names: string[]) => names.some((n) => tags.has(n.toLowerCase()));
  if (has("cli", "命令行", "命令行工具", "终端工具")) out.push("cli");
  if (has("api", "sdk", "开发者api", "开放api", "api接口")) out.push("api");
  if (has("自托管", "私有部署", "自建部署", "docker部署", "可自建", "self-hosted", "self_hosted")) out.push("self_hosted");
  if (has("桌面应用", "桌面软件", "桌面客户端", "desktop")) out.push("desktop");
  if (has("框架", "组件库", "代码库", "函数库", "library", "framework")) out.push("library");
  if (has("saas", "在线saas")) out.push("saas");
  return out;
}

/**
 * 常见特性推导（feature/no_login 免注册，5394/5396 校准）：
 * 此前 feature 轴无任何自动标注来源，筛选恒空（仅靠管理员手标/历史行）。
 * 只认无歧义强信号，宁缺毋滥（5394 免费档启发式误标的教训，不为凑覆盖放宽）：
 * - 正信号：编辑文案（description/hoverDescription）明示免注册/免登录等，
 *   或标签精确词 {免注册,免登录,无需注册,无需登录}。「免费注册/注册免费」
 *   词序不同天然不命中。
 * - 否决一（限定语绑定）：「首次/多次/限时/试用/部分功能/部分内容」与
 *   免注册表述同句绑定——部分免登录（如 Adobe Express「首次免登录」）
 *   不等于「直接使用核心功能」。限定词表须窄：裸「部分」（MDN「部分提供
 *   中文」）不入表，避免误杀。
 * - 否决二（浏览限定+交易门槛）：「浏览无需登录，下单需注册」型电商——
 *   浏览不是电商核心功能（交易才是），不标。
 * - 不设 blanket 否决：文案另处「发帖互动需登录/编辑建议注册」是子功能
 *   门槛，核心功能免注册仍成立（百度搜索/维基百科）。
 * 免费/open_source/类目/域名一律不作推断证据。
 */
const NO_LOGIN_POSITIVE_RE =
  /免注册|免登录|无需注册|无需登录|无须注册|无须登录|不用注册|不用登录|不注册也能|不登录也能|no sign-up required|no account needed|no account required|no login required/i;
const NO_LOGIN_QUALIFIER_VETO_RE =
  /(首次|多次|限时|试用|部分功能|部分内容)[^。；;]{0,16}(免注册|免登录|无需注册|无需登录|无须注册|无须登录|不用注册|不用登录)|(免注册|免登录|无需注册|无需登录|无须注册|无须登录|不用注册|不用登录)[^。；;]{0,16}(首次|多次|可能需|限时|试用)/;
const NO_LOGIN_BROWSE_TRADE_VETO_RE =
  /浏览[^。；;]{0,20}(免登录|无需登录|免注册|无需注册)[^。；;]{0,30}(下单|参团|购买|支付)[^。；;]{0,16}(需|需要)(注册|登录)/;

export function deriveFeatureFacets(input: FacetSignalInput): string[] {
  const text = [input.description ?? "", input.hoverDescription ?? ""].join("。");
  const tags = tagSet(input.tags);
  const hit =
    NO_LOGIN_POSITIVE_RE.test(text) ||
    ["免注册", "免登录", "无需注册", "无需登录"].some((t) => tags.has(t));
  if (!hit) return [];
  if (NO_LOGIN_QUALIFIER_VETO_RE.test(text) || NO_LOGIN_BROWSE_TRADE_VETO_RE.test(text)) return [];
  return ["no_login"];
}

/**
 * 应用场景推导：按站点所属一级类目 slug 映射。
 * 类目是编辑定版的归属事实，场景语义（适用的工作流）与之同源；
 * 无对应场景的一级类目（学习/资讯/职业/影音/生活/金融/短剧）不硬凑，留空。
 */
export const SCENE_BY_ROOT_CATEGORY_SLUG: Readonly<Record<string, string>> = {
  "ai-tools": "ai",
  "backend-cloud": "ops",
  "developer-resources": "dev",
  "frontend-development": "dev",
  "design-and-creative": "design",
  "content-creation": "content",
  "office-productivity": "productivity",
};

export function deriveSceneFacet(rootCategorySlug: string | null | undefined): string[] {
  if (!rootCategorySlug) return [];
  const scene = Object.hasOwn(SCENE_BY_ROOT_CATEGORY_SLUG, rootCategorySlug)
    ? SCENE_BY_ROOT_CATEGORY_SLUG[rootCategorySlug]
    : undefined;
  return scene ? [scene] : [];
}

/** scene 受控值集（与 CONTROLLED_FACETS scene options 同口径）。 */
export const SCENE_FACET_VALUES: ReadonlySet<string> = new Set([
  "dev",
  "design",
  "ai",
  "content",
  "productivity",
  "ops",
]);

/**
 * 历史 workspaces 值 → scene 受控值归一：workspaces 词表用 efficiency，
 * scene 词表用 productivity；未知值丢弃（原始枚举不直出、不落库）。
 */
export function normalizeSceneValues(values: readonly string[] | null | undefined): string[] {
  const out: string[] = [];
  for (const raw of values ?? []) {
    const v = raw.trim().toLowerCase();
    const mapped = v === "efficiency" ? "productivity" : v;
    if (SCENE_FACET_VALUES.has(mapped) && !out.includes(mapped)) out.push(mapped);
  }
  return out;
}

/**
 * 旧兜底签名：getEnhancedSiteData 曾对一切未知站返回
 * workspaces=["dev","efficiency"]，经快照写回落进 site_facets.scene /
 * metadata.workspaces，致详情「应用场景」全标开发编程（2026-12-23 深扫）。
 * 策划表无任何条目恰为该二元组，故精确命中即旧兜底污染，可安全清除/重导；
 * 单个 ["dev"]（GitHub 策划）与三元组（Claude 等）不命中，不误伤。
 */
export function isLegacySceneFallback(values: readonly string[] | null | undefined): boolean {
  if (!values) return false;
  const set = new Set(values.map((v) => v.trim().toLowerCase()).filter(Boolean));
  return set.size === 2 && set.has("dev") && set.has("efficiency");
}
