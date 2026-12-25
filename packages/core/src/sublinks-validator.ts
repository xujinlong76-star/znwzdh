/**
 * 子站入库校验器（线 5575 接线实施；规格 5528 §3，备稿 5536 纯函数移植）。
 *
 * 纯函数：零依赖、零网络、零 DB 写、不读 fs。接线层负责读盘生成
 * iconManifest/iconSha256 实值、官方域清单与隔离册/转换日志，再把结果喂进来。
 * 检查项 C-01–C-28（P0=C-01–C-17 任一 fail 整批不上卡只进 draft；
 * P1=C-18–C-28 fail 对应条目不上卡/不进 Top）+ ISO 隔离册双向对平 +
 * L1 转换日志完整性 + 条数对平 C-25。INCONCLUSIVE 按 fail，不冒充已验。
 * exit: 0=全过 1=有 fail（含 INCONCLUSIVE） 2=输入格式错。
 *
 * 诚实边界（5536 备稿标注不变）：C-16 查 subjectEvidence 存在性（真伪须
 * 人工/电脑侧证据）；C-20 查本地路径+manifest 成员+sha 登记（文件真值由
 * 接线层注入）；C-21 查 schemaAligned 证据位；C-24 只验 crossRef 引用
 * 完整性；C-28 查 a11y 登记（真焦点陷阱须浏览器测）；usage 形态句与填充
 * 检测为启发式，真实批次入库前须校准误报率。校验器全绿 ≠ 可入库：
 * platform-store 族与 2827/3549/3679/3684 整批仍 INCONCLUSIVE 禁入库。
 */

export const SUBLINK_ENTRY_TYPES = ["site", "in-app", "channel", "city", "member"] as const;
export const SUBLINK_CHANNEL_KINDS = [
  "wechat-mini",
  "wechat-official",
  "alipay-mini",
  "app-ios",
  "app-android",
  "app-download",
] as const;
export const SUBLINK_GROUPS = [
  "常用",
  "办公与创作",
  "AI与研究",
  "生活出行与消费",
  "娱乐媒体与社区",
  "账号支付与设备",
  "开发与云",
  "商家广告与站长",
  "公司与帮助",
] as const;
export const SUBLINK_ICON_SOURCES = ["official-favicon", "official-logo", "host-official"] as const;
export const SUBLINK_ACCESS = ["free", "login", "paid-member", "merchant"] as const;
export const SUBLINK_RELATION = ["owned", "affiliate", "partner"] as const;
export const SUBLINK_STATUS = ["live", "unverified", "dead", "draft", "archived"] as const;

/** 转换后条目（2352 字段）。未知/超枚举值以 string 承接，由校验器判红，不靠类型挡。 */
export interface SublinkEntry {
  id?: string;
  parentSiteId?: string;
  label?: string;
  entryType?: string;
  channelKind?: string | null;
  group?: string;
  rank?: number;
  description?: string;
  usage?: string;
  url?: string | null;
  hostLabel?: string;
  hostUrl?: string;
  searchKeyword?: string;
  qrCode?: string;
  miniProgramCode?: string;
  urlTemplate?: string;
  cityScope?: string;
  icon?: string;
  iconSource?: string;
  iconSha256?: string;
  access?: string;
  relation?: string;
  status?: string;
  verifiedAt?: string;
  sourceUrl?: string;
  subjectEvidence?: string;
  /** hidden=draft/不上卡，隔离对平基准。 */
  display?: "top" | "card" | "hidden" | string;
  isParentHome?: boolean;
  topException?: string;
  crossRef?: string | null;
  inJsonLd?: boolean;
  popularity?: unknown;
  a11y?: { accessibleName?: string; tabIndex?: number };
  [key: string]: unknown;
}

export interface SublinkIsolationRow {
  batch?: string;
  entryId?: string;
  isoCode?: string;
  evidenceRef?: string;
  unblockCondition?: string;
  owner?: string;
}

export interface SublinksValidatorInput {
  /** 验活时效基准日（确定性，必填），如 "2026-12-26"。 */
  now: string;
  entries: SublinkEntry[];
  isolation?: SublinkIsolationRow[];
  officialDomains: Record<string, string[]>;
  /** 已落盘图标清单（纯函数不读 fs，由接线层注入）。 */
  iconManifest?: string[];
  /** 2352↔2354 枚举对齐证据（C-21），缺失=INCONCLUSIVE 按 fail。 */
  schemaAligned?: boolean;
  meta?: {
    sourceCount?: number;
    conversionLog?: Array<{ entryId?: string; from?: string; to?: string }>;
  };
}

export interface SublinkFail {
  code: string;
  severity: "P0" | "P1";
  entryId: string | null;
  isoCode?: string;
  message: string;
}

export interface SublinksValidatorResult {
  exit: 0 | 1 | 2;
  batchVerdict: string;
  summary: {
    entries: number;
    hidden: number;
    isolation: number;
    fails: number;
    p0: number;
    p1: number;
  };
  fails: SublinkFail[];
}

const TOP_FIELDS = ["top12", "isTop", "topCandidate", "topRank", "displayTier", "placement", "price"];
const PLACEHOLDER = /pending|PENDING|TODO/i;
const TRACKING = /[?&](utm_|spm|from=|ref=|aff|pid=)/i;
const PRICE = /¥|￥|\d+(\.\d+)?\s*元|\d+(\.\d+)?\s*折|价格|折扣|评分|用户量|好评率/;
const CHECKPOINT = /待核|核查|待核实|不上卡展示/;
const FORM_SENTENCE: Record<string, RegExp> = {
  "in-app": /内|宿主|App|应用中|频道里/,
  channel: /搜索|小程序|公众号|App|应用商店/,
  city: /城市|分站|站点/,
  member: /会员/,
};
const len = (s: unknown): number => (typeof s === "string" ? [...s].length : -1);
const isHttps = (s: unknown): s is string => typeof s === "string" && /^https:\/\/[^/\s]+/.test(s);
const hostOf = (s: string): string | null => {
  try {
    return new URL(s).hostname.toLowerCase();
  } catch {
    return null;
  }
};
const inDomains = (host: string | null, domains: string[] | undefined): boolean =>
  !!host && Array.isArray(domains) && domains.some((d) => host === d || host.endsWith("." + d));
const repeatedFiller = (s: unknown): boolean => {
  if (typeof s !== "string") return false;
  if ((s.match(/以官方页面为准/g) || []).length >= 2) return true;
  if ((s.match(/待核实/g) || []).length >= 2) return true;
  const parts = s
    .split(/[，。；、]/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 4);
  return new Set(parts).size !== parts.length;
};
const includes = (list: readonly string[], v: unknown): boolean =>
  typeof v === "string" && list.includes(v);

export function validateSublinks(input: SublinksValidatorInput): SublinksValidatorResult {
  const fails: SublinkFail[] = [];
  const add = (code: string, entryId: string | null | undefined, message: string, isoCode?: string): void => {
    fails.push({
      code,
      severity: /^C-0|^C-1[0-7]$/.test(code) ? "P0" : "P1",
      entryId: entryId ?? null,
      ...(isoCode ? { isoCode } : {}),
      message,
    });
  };
  if (!input || typeof input !== "object" || !Array.isArray(input.entries) || !input.now || !input.officialDomains) {
    return {
      exit: 2,
      batchVerdict: "输入格式错",
      summary: { entries: 0, hidden: 0, isolation: 0, fails: 1, p0: 1, p1: 0 },
      fails: [{ code: "INPUT", severity: "P0", entryId: null, message: "输入须含 now/entries[]/officialDomains" }],
    };
  }
  const entries = input.entries;
  const isolation = Array.isArray(input.isolation) ? input.isolation : [];
  const iconManifest = new Set(input.iconManifest || []);
  const byParent = new Map<string, SublinkEntry[]>();
  for (const e of entries) {
    const id = e.id ?? e.label ?? "(无id)";
    const parentKey = e.parentSiteId ?? "";
    if (!byParent.has(parentKey)) byParent.set(parentKey, []);
    byParent.get(parentKey)?.push(e);
    const domains = e.parentSiteId ? input.officialDomains[e.parentSiteId] : undefined;
    // C-01 entryType 五值
    if (!includes(SUBLINK_ENTRY_TYPES, e.entryType)) add("C-01", id, `entryType=${e.entryType} 非五值`);
    // C-02 channelKind 六值 / 其余禁填
    if (e.entryType === "channel" && !includes(SUBLINK_CHANNEL_KINDS, e.channelKind))
      add("C-02", id, `channelKind=${e.channelKind ?? "(空)"} 超六值/缺失，禁冒充映射`, "ISO-CHANNELKIND");
    if (e.entryType !== "channel" && e.channelKind) add("C-02", id, "非 channel 禁填 channelKind");
    // C-03 group 九类（单组≤20 在父站级查）
    if (!includes(SUBLINK_GROUPS, e.group)) add("C-03", id, `group=${e.group} 非九类，未登记异值整批退回`);
    // C-04 字数 + 填充凑字
    if (len(e.label) < 1 || len(e.label) > 12) add("C-04", id, `label 字数=${len(e.label)} 须 1–12`);
    if (len(e.description) < 1 || len(e.description) > 18)
      add("C-04", id, `description 字数=${len(e.description)} 须 1–18`);
    if (len(e.usage) < 25 || len(e.usage) > 60) add("C-04", id, `usage 字数=${len(e.usage)} 须 25–45（硬上限60）`);
    if (repeatedFiller(e.usage)) add("C-04", id, "usage 重复填充凑字，须重写", "ISO-REWRITE");
    // C-05 形态句 + 禁词
    const formSentence = e.entryType ? FORM_SENTENCE[e.entryType] : undefined;
    if (formSentence && !formSentence.test(e.usage || "")) add("C-05", id, `${e.entryType} usage 缺形态句`);
    if (PRICE.test(`${e.label || ""}${e.description || ""}${e.usage || ""}`))
      add("C-05", id, "文案含价格/评分/用户量等禁词");
    // C-06 top 系/price 不存
    for (const f of TOP_FIELDS) if (e[f] !== undefined && e[f] !== null) add("C-06", id, `禁存字段 ${f} 非空，Top 须派生`);
    if (e.popularity !== undefined && e.popularity !== null) add("C-15", id, "popularity 一期禁填");
    // C-07 url 纪律
    const urlBad = (u: string): boolean => !isHttps(u) || PLACEHOLDER.test(u) || u.includes("{q}") || TRACKING.test(u);
    if (e.entryType === "site" || e.entryType === "member") {
      if (!e.url) add("C-07", id, `${e.entryType} url=null 不得上卡`, "ISO-PLACEHOLDER");
      else if (urlBad(e.url)) add("C-07", id, "url 非 https/占位/含跟踪参", "ISO-PLACEHOLDER");
      else if (!inDomains(hostOf(e.url), domains)) add("C-07", id, `url host=${hostOf(e.url)} 不在父站官方域清单`);
      else if (new URL(e.url).pathname === "/" && e.isParentHome !== true)
        add("C-07", id, "url=母站首页疑冒充直达（真首页条目须 isParentHome=true 并签核）");
    }
    if ((e.entryType === "in-app" || e.entryType === "channel" || e.entryType === "city") && e.url)
      add("C-07", id, `${e.entryType} url 必须为 null（channel 应用商店例外须 topException 式登记 appStoreUrl）`);
    // C-08 in-app 宿主
    if (e.entryType === "in-app") {
      if (!e.hostLabel || !isHttps(e.hostUrl) || PLACEHOLDER.test(e.hostUrl || ""))
        add("C-08", id, "in-app hostLabel/hostUrl 缺失/占位/文字说明", "ISO-PLACEHOLDER");
      else if (!inDomains(hostOf(e.hostUrl), domains)) add("C-08", id, "hostUrl 非父站官方域（异主体）");
    }
    // C-09 channel 搜索词/码
    if (e.entryType === "channel") {
      if (!e.searchKeyword) add("C-09", id, "channel searchKeyword 必填");
      if (e.qrCode || e.miniProgramCode) add("C-09", id, "禁伪造/拼接码与第三方码图，只留搜索词");
    }
    // C-10 city 模板
    if (e.entryType === "city" && (!(e.urlTemplate || "").includes("{city}") || !e.cityScope))
      add("C-10", id, "city 须 urlTemplate 含 {city} + cityScope，经销网点不得标 city");
    // C-11 member 纪律（Top≤2 父站级查）
    if (e.entryType === "member" && e.access !== "paid-member") add("C-11", id, "member access 须 paid-member");
    // C-13 parentSiteId 真实绑定
    if (!e.parentSiteId || PLACEHOLDER.test(e.parentSiteId) || !domains)
      add("C-13", id, `parentSiteId=${e.parentSiteId} 占位/未在官方域清单登记（父站键须先核证据域名）`, "ISO-PLACEHOLDER");
    // C-14 access/relation
    if (!includes(SUBLINK_ACCESS, e.access) || !includes(SUBLINK_RELATION, e.relation))
      add("C-14", id, "access/relation 缺失或超值域");
    if ((e.relation === "affiliate" || e.relation === "partner") && e.display !== "hidden")
      add("C-14", id, "affiliate/partner 点选前不上卡", "ISO-DECISION");
    if (e.access === "merchant" && e.display === "top") add("C-14", id, "merchant 不进 Top");
    // C-16 主体实证 / C-17 核查位
    if (!e.subjectEvidence) add("C-16", id, "父站主体/归属无证据，整批不入库不建页", "ISO-SUBJECT");
    if (CHECKPOINT.test(`${e.label || ""}${e.description || ""}`) || /待核/.test(e.label || ""))
      add("C-17", id, "label/description 为核查动作语，核查位冒充子站", "ISO-CHECKPOINT");
    // C-18 status 真实性
    if (!includes(SUBLINK_STATUS, e.status))
      add("C-18", id, `status=${e.status} 非三值+流转态，verified* 禁直迁 live`, "ISO-UNVERIFIED");
    if (e.status === "live" && (!e.verifiedAt || !e.sourceUrl)) add("C-18", id, "live 须验活三件套证据 verifiedAt+sourceUrl");
    // C-20/C-21 图标
    if (e.display !== "hidden") {
      if (!/^\/brand-icons\//.test(e.icon || "") || PLACEHOLDER.test(e.icon || "") || !iconManifest.has(e.icon || ""))
        add("C-20", id, "icon 非本地已落盘路径/占位/字母兜底/热链，无核实图标不上卡", "ISO-ICON");
      if (!/^[0-9a-f]{64}$/.test(e.iconSha256 || "")) add("C-20", id, "iconSha256 未登记", "ISO-ICON");
      if (!includes(SUBLINK_ICON_SOURCES, e.iconSource)) add("C-20", id, `iconSource=${e.iconSource} 非三值`, "ISO-ICON");
    }
    if (e.iconSource === "host-official" && input.schemaAligned !== true)
      add("C-21", id, "host-official 与 2354 枚举未对齐证据缺失（INCONCLUSIVE 按 fail）", "ISO-SCHEMA");
    // C-22 dead / C-26 时效 / C-27 JSON-LD / C-28 a11y
    if (e.status === "dead" && e.display !== "hidden") add("C-22", id, "dead 点选前不上卡、不进 Top", "ISO-DECISION");
    if (e.verifiedAt) {
      const days = (Date.parse(input.now) - Date.parse(e.verifiedAt)) / 86400000;
      if (!(days >= 0 && days <= 90)) add("C-26", id, `verifiedAt 距今 ${Math.round(days)} 天，须 ≤90`, "ISO-UNVERIFIED");
    }
    if (e.inJsonLd && e.entryType !== "site" && e.entryType !== "member" && e.entryType !== "city")
      add("C-27", id, "in-app/channel 不进 JSON-LD");
    if (e.display !== "hidden" && (!e.a11y?.accessibleName || (e.display === "card" && e.a11y?.tabIndex === undefined)))
      add("C-28", id, "上卡须 a11y.accessibleName（角标进可访问名）+ tabIndex 登记");
    // C-19 Top 资格
    if (e.display === "top") {
      if (e.status !== "live") add("C-19", id, "unverified/dead/draft 不进 Top", "ISO-UNVERIFIED");
      if (e.entryType === "channel" && !e.topException) add("C-19", id, "channel 默认不进 Top（例外须登记）");
      if (!includes(SUBLINK_ENTRY_TYPES, e.entryType)) add("C-19", id, "entryType 非法不得进 Top");
    }
    if (e.status !== "live" && e.display === "card" && e.status !== "unverified") add("C-19", id, `${e.status} 不上卡`);
  }
  // 父站级：C-03 单组≤20、C-11 member Top≤2、C-12 rank 连续唯一、C-23 同功能/同URL去重、C-09 同功能 channel 重复
  for (const [parent, list] of byParent) {
    const groupCount: Record<string, number> = {};
    const ranks = list.map((e) => e.rank ?? Number.NaN).sort((a, b) => a - b);
    for (const e of list) {
      const g = e.group ?? "";
      groupCount[g] = (groupCount[g] ?? 0) + 1;
    }
    for (const [g, n] of Object.entries(groupCount)) if (n > 20) add("C-03", parent, `group ${g} 共 ${n} 条 >20`);
    const memberTop = list.filter((e) => e.display === "top" && e.entryType === "member").length;
    if (memberTop > 2) add("C-11", parent, `Top 中 member=${memberTop} >2`);
    if (ranks.some((r, i) => r !== i + 1)) add("C-12", parent, `rank 须 1..${list.length} 连续唯一，实得 ${ranks.join(",")}`);
    const seenLabel = new Set<string>();
    const seenUrl = new Set<string>();
    for (const e of list) {
      const norm = (e.label || "").replace(/\s/g, "");
      if (seenLabel.has(norm)) add("C-23", e.id ?? norm, "同父站 label 归一化重复");
      seenLabel.add(norm);
      if (e.url && seenUrl.has(e.url)) add("C-23", e.id ?? norm, "同 URL 多卡须补深链或合并");
      if (e.url) seenUrl.add(e.url);
    }
    const channelLabels = new Set(list.filter((e) => e.entryType === "channel").map((e) => e.label));
    for (const e of list)
      if ((e.entryType === "site" || e.entryType === "in-app") && channelLabels.has(e.label))
        add("C-09", e.id ?? e.label, "同功能已有 site/in-app，channel 版不重复上卡");
  }
  // C-24 跨生态单源：crossRef 指向不存在条目 = INCONCLUSIVE fail（双维护须人工裁，脚本只验引用完整性）
  const ids = new Set(entries.map((e) => e.id));
  for (const e of entries) if (e.crossRef && !ids.has(e.crossRef)) add("C-24", e.id, `crossRef=${e.crossRef} 指向不存在条目`);
  // ISO 双向对平：隔离册集合 == hidden 集合
  const isoIds = new Set(isolation.map((r) => r.entryId));
  const hiddenIds = new Set(entries.filter((e) => e.display === "hidden").map((e) => e.id));
  for (const id of hiddenIds) if (!isoIds.has(id)) add("ISO", id, "hidden/draft 条目未登隔离册（防偷跑）");
  for (const id of isoIds) if (!hiddenIds.has(id)) add("ISO", id, "隔离册条目不在 hidden 集合（已解除未出册或漏数据）");
  for (const r of isolation)
    if (!r.isoCode || !r.evidenceRef || !r.unblockCondition || !r.owner)
      add("ISO", r.entryId, "隔离册行须含 isoCode/evidenceRef/unblockCondition/owner");
  // 转换日志完整性 + 条数对平（C-25）
  const meta = input.meta || {};
  if (meta.sourceCount === undefined) add("C-25", null, "meta.sourceCount 缺失，条数对平 INCONCLUSIVE 按 fail");
  else if (meta.sourceCount !== entries.length)
    add("C-25", null, `清单条数 ${meta.sourceCount} ≠ 条目 ${entries.length}（隔离条目亦在 entries 内以 hidden 计）`);
  const logged = new Set((meta.conversionLog || []).map((r) => r.entryId));
  for (const e of entries) if (!logged.has(e.id)) add("LOG", e.id, "L1 转换日志缺该条源→目标记录");
  const p0 = fails.filter((f) => f.severity === "P0").length;
  return {
    exit: fails.length ? 1 : 0,
    batchVerdict: p0
      ? "P0 fail：整批不上卡只进 draft"
      : fails.length
        ? "P1 fail：对应条目不上卡/不进 Top"
        : "全过（仍须验活/图标/点选门齐备才可入库）",
    summary: { entries: entries.length, hidden: hiddenIds.size, isolation: isoIds.size, fails: fails.length, p0, p1: fails.length - p0 },
    fails,
  };
}
