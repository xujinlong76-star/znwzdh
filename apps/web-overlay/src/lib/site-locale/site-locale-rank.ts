// @core-mirror:parity-ignore-start
// 本文件由 scripts/sync-core-mirrors.mjs 自动生成，请勿手工编辑。
// 事实源：packages/core/src/site-locale-rank.ts
// 同步命令：node scripts/sync-core-mirrors.mjs
// 一致性守门：node scripts/sync-core-mirrors.mjs --check（CI 可加）
// @core-mirror:parity-ignore-end
/**
 * INT-09 国际化地区优先排序（纯函数，零假数据，可解释、有界重排）。
 *
 * 设计口径（William 定：本国优先 + 全球兜底，中英试点）：
 * - 信号只来自真实字段：显式 `locale`（scope/countries/languages）、
 *   无歧义国家域名（`countryFromHref`，泛用 ccTLD `.ai/.io/.co/.app/.dev` 不作证据）、
 *   实有 `facets.language` 或显式语言标签（与 `deriveLanguageFacets` 同词表）。
 * - 缺证保持 `unknown`（delta=0），绝不假填 `global`、绝不沉底误杀、绝不隐藏；
 * - 知名全球站兜底：采用有界加权（popularityDelta 与 rrfDelta），
 *   `popularityPin`（官方置顶）与搜索 `exactTitle`（全等命中）永不被地区信号越过；
 * - `/en` 英文用户优先国际站/英文/多语言站，未标注 `unknown` 中性不沉底，
 *   单一非英语本地站（如 `.cn` 或仅 `zh` 无 `en`/`multilingual`）靠后；
 * - 偏好解析复用 `resolvePreference`（手选 > Cookie > IP 建议，永不自动跳转）。
 */
import {
  isCountryCode,
  resolvePreference,
  type CountryCode,
  type LocalePreferenceInput,
  type LocalePreferenceSource,
  type SiteLocaleRecord,
} from "./site-locale.ts";
import { countryFromHref } from "./site-locale-label.ts";

/** 与 core `SearchHit` 结构兼容的最小检索命中投影（便于镜像到前端无 types.ts 依赖）。 */
export interface RegionSearchHit {
  siteId: string;
  score: number;
  contributions: Partial<Record<string, { rank: number; value: number }>>;
}

export type RegionLang = "zh" | "en";
export type RegionMode = "country" | "intl" | "none";
export type RegionMatchKind =
  | "local"
  | "global"
  | "intl"
  | "unknown"
  | "local_non_en"
  | "foreign";
export type RegionEvidence = "explicit_locale" | "cctld" | "language_facet" | "none";

export interface RegionRankInput extends LocalePreferenceInput {
  /** 显式界面语言偏好（zh / en）；未传且 pathname 命中 /en 时推断为 en。 */
  lang?: RegionLang | null;
}

export interface RegionRankContext {
  mode: RegionMode;
  country: CountryCode | null;
  lang: RegionLang | null;
  source: LocalePreferenceSource;
  /** 恒 false：偏好只影响排序与提示，永不自动跳转。 */
  shouldRedirect: false;
}

export interface RegionSiteSignal {
  url?: string | null;
  href?: string | null;
  locale?: Partial<Pick<SiteLocaleRecord, "scope" | "countries" | "languages">> | null;
  languages?: readonly string[] | null;
  facets?: { language?: readonly string[] | null } | null;
  tags?: readonly string[] | null;
  popularityScore?: number | null;
  popularityPin?: boolean | null;
  featured?: boolean | number | null;
  trendScore?: number | null;
  sort?: number | null;
}

export interface RegionClassification {
  kind: RegionMatchKind;
  /** 分层越小越优先：0 命中偏好，1 全球/中性，2 未知/次级，3 明确异国。 */
  tier: 0 | 1 | 2 | 3;
  /** 浏览/知名度排序有界加减（相对 popularity_score 实测 0–87.55、中位 30.72）。 */
  popularityDelta: number;
  /** 关键词 RRF 检索有界加减（低于 exact rank1 与 fts rank1 差值 0.0066）。 */
  rrfDelta: number;
  evidence: RegionEvidence;
  country: CountryCode | null;
  reason: string;
}

/** 实测 popularity_score 分布（6,701 站：min 0 / p50 30.72 / p90 50.33 / max 87.55）。 */
export const REGION_POPULARITY_DELTAS = Object.freeze({
  local: 6,
  global: 3,
  intl: 6,
  intlWithCountry: 4,
  unknown: 0,
  foreign: -4,
  localNonEn: -4,
});

/** RRF 融合分数有界调整（exact rank1=0.0230, fts rank1=0.0164）。 */
export const REGION_RRF_DELTAS = Object.freeze({
  local: 0.0025,
  global: 0.0012,
  intl: 0.0025,
  intlWithCountry: 0.0015,
  unknown: 0,
  foreign: -0.0015,
  localNonEn: -0.0015,
});

/** 英文为主要通用语言的市场（仅用于 /en 模式下区分「非英语本地站」，绝不反推未标站为英文）。 */
export const ENGLISH_PRIMARY_COUNTRIES: ReadonlySet<string> = new Set([
  "US", "GB", "AU", "CA", "NZ", "IE", "SG",
]);

const ZH_EXPLICIT_TAGS = new Set([
  "中文", "中文版", "中文界面", "汉化", "国产", "中文友好", "支持中文",
]);
const EN_EXPLICIT_TAGS = new Set(["英文", "英文版", "英文界面", "english"]);
const ML_EXPLICIT_TAGS = new Set([
  "多语言", "多国语言", "多语种", "国际化", "i18n", "multilingual",
]);

/** 从 Cookie header 安全读取 `nav_region`（仅认合法 ISO-2 或 `GLOBAL`）。 */
export function parseNavRegionCookie(cookieHeader: string | null | undefined): CountryCode | "GLOBAL" | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    if (key !== "nav_region") continue;
    let raw = part.slice(eq + 1).trim();
    try {
      raw = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (raw === "GLOBAL") return "GLOBAL";
    return isCountryCode(raw) ? raw : null;
  }
  return null;
}

/** 解析地区排序上下文：复用 INT-06 resolvePreference，永不跳转。 */
export function resolveRegionRankContext(input: RegionRankInput = {}): RegionRankContext {
  const pref = resolvePreference(input);
  const pathIsEn =
    typeof input.pathname === "string" &&
    (input.pathname === "/en" || input.pathname.startsWith("/en/"));
  const lang: RegionLang | null =
    input.lang === "en" || input.lang === "zh"
      ? input.lang
      : pathIsEn
        ? "en"
        : null;
  const mode: RegionMode = lang === "en" ? "intl" : pref.country ? "country" : "none";
  return {
    mode,
    country: pref.country,
    lang,
    source: pref.source,
    shouldRedirect: false,
  };
}

function collectExplicitLanguages(signal: RegionSiteSignal): {
  hasZh: boolean;
  hasEn: boolean;
  hasMultilingual: boolean;
  source: RegionEvidence;
} {
  let hasZh = false;
  let hasEn = false;
  let hasMultilingual = false;
  let source: RegionEvidence = "none";

  const scanBcp47 = (list: readonly string[] | null | undefined, ev: RegionEvidence) => {
    if (!list) return;
    for (const raw of list) {
      const v = raw.trim().toLowerCase();
      if (!v) continue;
      if (v === "multilingual") {
        hasMultilingual = true;
        if (source === "none") source = ev;
      } else if (v === "en" || v.startsWith("en-")) {
        hasEn = true;
        if (source === "none") source = ev;
      } else if (v === "zh" || v.startsWith("zh-")) {
        hasZh = true;
        if (source === "none") source = ev;
      }
    }
  };

  scanBcp47(signal.locale?.languages, "explicit_locale");
  scanBcp47(signal.languages, "explicit_locale");
  scanBcp47(signal.facets?.language, "language_facet");

  if (!hasZh && !hasEn && !hasMultilingual && signal.tags && signal.tags.length > 0) {
    for (const raw of signal.tags) {
      const t = raw.trim().toLowerCase();
      if (!t) continue;
      if (ML_EXPLICIT_TAGS.has(t)) {
        hasMultilingual = true;
        source = "language_facet";
      } else if (EN_EXPLICIT_TAGS.has(t)) {
        hasEn = true;
        source = "language_facet";
      } else if (ZH_EXPLICIT_TAGS.has(t)) {
        hasZh = true;
        source = "language_facet";
      }
    }
  }
  return { hasZh, hasEn, hasMultilingual, source };
}

function detectSiteCountries(signal: RegionSiteSignal): {
  countries: string[];
  evidence: RegionEvidence;
  scope: SiteLocaleRecord["scope"];
} {
  const scope = signal.locale?.scope ?? "unknown";
  const explicit = (signal.locale?.countries ?? []).filter(isCountryCode);
  if (explicit.length > 0) {
    return { countries: explicit, evidence: "explicit_locale", scope };
  }
  const url = signal.url ?? signal.href ?? "";
  const cc = url ? countryFromHref(url) : null;
  if (cc) {
    return { countries: [cc], evidence: "cctld", scope: scope === "unknown" ? "regional" : scope };
  }
  return { countries: [], evidence: scope === "global" ? "explicit_locale" : "none", scope };
}

/** 按真实信号分类站点相对目标地区上下文的相关性（可解释，零假数据）。 */
export function classifySiteRegion(
  signal: RegionSiteSignal,
  ctx: RegionRankContext,
): RegionClassification {
  if (ctx.mode === "none") {
    return {
      kind: "unknown",
      tier: 2,
      popularityDelta: 0,
      rrfDelta: 0,
      evidence: "none",
      country: null,
      reason: "未启用地区优先（保持默认排序）",
    };
  }

  const { countries, evidence: countryEv, scope } = detectSiteCountries(signal);
  const langInfo = collectExplicitLanguages(signal);
  const primaryCountry = countries[0] ?? null;

  if (ctx.mode === "intl") {
    if (ctx.country && countries.includes(ctx.country)) {
      return {
        kind: "local",
        tier: 0,
        popularityDelta: REGION_POPULARITY_DELTAS.local,
        rrfDelta: REGION_RRF_DELTAS.local,
        evidence: countryEv,
        country: ctx.country,
        reason: `命中偏好国家 ${ctx.country}`,
      };
    }
    if (scope === "global" || langInfo.hasEn || langInfo.hasMultilingual) {
      const ev = scope === "global" ? "explicit_locale" : langInfo.source;
      return {
        kind: "intl",
        tier: ctx.country ? 1 : 0,
        popularityDelta: ctx.country
          ? REGION_POPULARITY_DELTAS.intlWithCountry
          : REGION_POPULARITY_DELTAS.intl,
        rrfDelta: ctx.country ? REGION_RRF_DELTAS.intlWithCountry : REGION_RRF_DELTAS.intl,
        evidence: ev,
        country: primaryCountry,
        reason: scope === "global" ? "全球站点" : langInfo.hasMultilingual ? "多语言支持" : "英文界面",
      };
    }
    const isNonEnCountry =
      primaryCountry !== null &&
      countries.every((c) => !ENGLISH_PRIMARY_COUNTRIES.has(c)) &&
      (!ctx.country || !countries.includes(ctx.country));
    if (isNonEnCountry || (langInfo.hasZh && !langInfo.hasEn && !langInfo.hasMultilingual)) {
      return {
        kind: "local_non_en",
        tier: ctx.country ? 3 : 2,
        popularityDelta: REGION_POPULARITY_DELTAS.localNonEn,
        rrfDelta: REGION_RRF_DELTAS.localNonEn,
        evidence: isNonEnCountry ? countryEv : langInfo.source,
        country: primaryCountry,
        reason: isNonEnCountry ? `非英语区域域名 (${primaryCountry})` : "仅中文界面（无英文/多语言证据）",
      };
    }
    return {
      kind: "unknown",
      tier: ctx.country ? 2 : 1,
      popularityDelta: REGION_POPULARITY_DELTAS.unknown,
      rrfDelta: REGION_RRF_DELTAS.unknown,
      evidence: "none",
      country: null,
      reason: "暂无地区/语言证据（中性不沉底）",
    };
  }

  // ctx.mode === "country"
  const target = ctx.country!;
  if (countries.includes(target)) {
    return {
      kind: "local",
      tier: 0,
      popularityDelta: REGION_POPULARITY_DELTAS.local,
      rrfDelta: REGION_RRF_DELTAS.local,
      evidence: countryEv,
      country: target,
      reason: countryEv === "cctld" ? `本国国家域名 (${target})` : `明确服务市场 (${target})`,
    };
  }
  if (scope === "global" || langInfo.hasMultilingual) {
    return {
      kind: "global",
      tier: 1,
      popularityDelta: REGION_POPULARITY_DELTAS.global,
      rrfDelta: REGION_RRF_DELTAS.global,
      evidence: scope === "global" ? "explicit_locale" : langInfo.source,
      country: primaryCountry,
      reason: scope === "global" ? "全球站点兜底" : "多语言支持兜底",
    };
  }
  if (countries.length > 0) {
    return {
      kind: "foreign",
      tier: 3,
      popularityDelta: REGION_POPULARITY_DELTAS.foreign,
      rrfDelta: REGION_RRF_DELTAS.foreign,
      evidence: countryEv,
      country: primaryCountry,
      reason: `异国国家域名/市场 (${primaryCountry})`,
    };
  }
  return {
    kind: "unknown",
    tier: 2,
    popularityDelta: REGION_POPULARITY_DELTAS.unknown,
    rrfDelta: REGION_RRF_DELTAS.unknown,
    evidence: "none",
    country: null,
    reason: "暂无地区证据（中性不沉底）",
  };
}

/**
 * 浏览/列表稳定重排（首页、分类页、空查询 browse 共用）：
 * - mode=none 时原序返回（零重排、零开销）；
 * - popularityPin 永远第一；
 * - 其余按 popularityScore + 有界 popularityDelta 降序，其次 featured / trendScore / sort / 原下标。
 */
export function rankSitesByRegion<T>(
  items: readonly T[],
  ctx: RegionRankContext,
  getSignal: (item: T) => RegionSiteSignal,
): T[] {
  if (ctx.mode === "none" || items.length <= 1) return [...items];
  const decorated = items.map((item, idx) => {
    const sig = getSignal(item);
    const cls = classifySiteRegion(sig, ctx);
    const pin = sig.popularityPin ? 1 : 0;
    const pop = Number.isFinite(sig.popularityScore) ? Number(sig.popularityScore) : 0;
    const featured = Number(sig.featured ? 1 : 0);
    const trend = Number.isFinite(sig.trendScore) ? Number(sig.trendScore) : 0;
    const sort = Number.isFinite(sig.sort) ? Number(sig.sort) : Number.MAX_SAFE_INTEGER;
    return { item, idx, pin, effectivePop: pop + cls.popularityDelta, featured, trend, sort };
  });
  decorated.sort(
    (a, b) =>
      b.pin - a.pin ||
      b.effectivePop - a.effectivePop ||
      b.featured - a.featured ||
      b.trend - a.trend ||
      a.sort - b.sort ||
      a.idx - b.idx,
  );
  return decorated.map((d) => d.item);
}

/**
 * 关键词检索结果有界重排（RRF 融合后执行）：
 * - 不新增、不删除任何命中；
 * - `exactTitleIds` 钉首位，不被地区信号越过；
 * - 非 `unknown` 命中写入可解释的 `contributions.region`（value=rrfDelta）；
 * - mode=none 时原样返回。
 */
export function rerankSearchHitsByRegion<T extends RegionSearchHit>(
  hits: readonly T[],
  metaById: ReadonlyMap<string, RegionSiteSignal>,
  ctx: RegionRankContext,
  exactTitleIds?: ReadonlySet<string>,
): { hits: T[]; applied: boolean } {
  if (ctx.mode === "none" || hits.length === 0) return { hits: [...hits], applied: false };
  let applied = false;
  const decorated = hits.map((hit, idx) => {
    const sig = metaById.get(hit.siteId) ?? {};
    const cls = classifySiteRegion(sig, ctx);
    const isExactTop = exactTitleIds?.has(hit.siteId) ? 1 : 0;
    const nextScore = isExactTop ? hit.score : hit.score + cls.rrfDelta;
    if (cls.rrfDelta !== 0) applied = true;
    const nextHit: T =
      cls.rrfDelta !== 0
        ? {
            ...hit,
            score: nextScore,
            contributions: {
              ...hit.contributions,
              region: { rank: idx + 1, value: cls.rrfDelta },
            },
          }
        : hit;
    return { hit: nextHit, idx, isExactTop, nextScore };
  });
  if (!applied) return { hits: [...hits], applied: false };
  decorated.sort(
    (a, b) =>
      b.isExactTop - a.isExactTop ||
      b.nextScore - a.nextScore ||
      a.idx - b.idx,
  );
  return { hits: decorated.map((d) => d.hit), applied: true };
}
