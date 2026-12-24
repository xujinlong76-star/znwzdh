/**
 * 今日简报源列本国优先排序（272 派单包定版 A：CSS order 小岛）。
 *
 * 语义源（双处同义、改一处须同步另一处并跑守卫）：
 * - 档位：api 侧 245 C 单 `sortHotlistSourcesByRegion`
 *   （apps/api/src/hotlist/sources.ts）——本国>全球>unknown>他国，
 *   同档保注册序，只排序不隐藏；本文件是其 web 源列实例，另把
 *   region 缺席/非法 scope 归 unknown 档（245 未合并/旧 api 降级）。
 * - 偏好链：packages/core INT-06 `resolvePreference` 的子集
 *   （手选>Cookie>GLOBAL）。overlay 不直接 import @navhub/core
 *   （生产镜像口径见 lib/health-state.ts），故薄封装复刻子集，
 *   守卫 brief-region-ui.test.ts 逐例锁等价。本包不触发 IP 定位
 *   （INT-05 未定版）、不用浏览器语言推断国家（国家与语言双独立）。
 *
 * 存储键：源码此前无国家偏好键（INT-06 纯函数无 app 消费方），
 * 以下二键为本单定义，INT-07 选择器落地时必须复用、不得另造：
 * 手选存 localStorage、已存偏好存 Cookie（选择器写侧同批写二者）。
 * 无选择器 UI 前普通用户无处设置，源列恒 GLOBAL 原序（272 §2.3
 * 可见性门：接线完成、可见性待 INT-07，不冒充已可见）。
 */

export type BriefRegionScope = 'local' | 'regional' | 'global' | 'unknown'

/** 热榜源地区登记事实（245 /api/hotlist 每源下发；旧 api 缺席为 undefined） */
export interface BriefSourceRegion {
  scope: BriefRegionScope
  /** ISO 3166-1 alpha-2 市场码；global/unknown 为空数组，不展开 */
  countries: readonly string[]
}

/** 已存国家偏好 Cookie 名（跟随 nav_view_mode 命名惯例） */
export const BRIEF_COUNTRY_COOKIE = 'nav_country'
/** 手选国家偏好 localStorage 键 */
export const BRIEF_COUNTRY_MANUAL_KEY = 'navhub:country-manual:v1'
/** 偏好变更事件（INT-07 选择器同页通知 island 重排；跨页靠 storage 事件） */
export const BRIEF_COUNTRY_CHANGED_EVENT = 'navhub:country-changed'

const COUNTRY_CODE_RE = /^[A-Z]{2}$/
const SCOPES: readonly string[] = ['local', 'regional', 'global', 'unknown']

export function isBriefCountryCode(value: unknown): value is string {
  return typeof value === 'string' && COUNTRY_CODE_RE.test(value)
}

export type BriefCountryPreferenceSource = 'manual' | 'cookie' | 'global' | 'none'

export interface BriefCountryPreference {
  /** 国家码；GLOBAL/无偏好/非法一律 null（零重排） */
  country: string | null
  source: BriefCountryPreferenceSource
}

/**
 * INT-06 偏好链子集：手选 > Cookie > GLOBAL。
 * 与 core resolvePreference 同口径：GLOBAL 明确选全球压过其后一切；
 * 非法值视为未设置、继续向下找；全无回 none 且不请求定位
 * （core 的 needsGeoLookup 在本包恒忽略）。
 */
export function resolveBriefCountryPreference(input: {
  manual?: string | null
  cookie?: string | null
}): BriefCountryPreference {
  const pick = (v: string | null | undefined) =>
    v === 'GLOBAL' ? 'GLOBAL' : isBriefCountryCode(v) ? v : null
  const manual = pick(input.manual)
  if (manual === 'GLOBAL') return { country: null, source: 'global' }
  if (manual) return { country: manual, source: 'manual' }
  const cookie = pick(input.cookie)
  if (cookie === 'GLOBAL') return { country: null, source: 'global' }
  if (cookie) return { country: cookie, source: 'cookie' }
  return { country: null, source: 'none' }
}

/** 从 document.cookie 串读已存偏好原值；缺席/损坏回 null（静默 GLOBAL） */
export function parseBriefCountryCookie(cookieHeader: string): string | null {
  const prefix = `${BRIEF_COUNTRY_COOKIE}=`
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim()
    if (trimmed.startsWith(prefix)) {
      const raw = trimmed.slice(prefix.length)
      try {
        return decodeURIComponent(raw)
      } catch {
        return raw
      }
    }
  }
  return null
}

/**
 * 档位（数值越小越优先，与 245 api 排序函数同语义）：
 * 0 本国命中（local/regional 且 countries 含国家码）；1 global；
 * 2 unknown/缺席/非法 scope（不假填 global、不沉底）；3 其他国家专属。
 * country 须为合法国家码（调用方先经偏好链校验）。
 */
export function briefRegionTier(
  region: BriefSourceRegion | undefined,
  country: string,
): 0 | 1 | 2 | 3 {
  if (!region || !SCOPES.includes(region.scope)) return 2
  if (
    (region.scope === 'local' || region.scope === 'regional') &&
    region.countries.includes(country)
  ) {
    return 0
  }
  if (region.scope === 'global') return 1
  if (region.scope === 'unknown') return 2
  return 3
}

/**
 * 每列 CSS order 值（tier*100+原序 index，同档保原序）。
 * 返回 null = 不设任何 order、SSR 原序即终序：无合法国家码
 * （GLOBAL/空/非法）、或视觉序与原序本就一致（region 全缺席、
 * 已是本国优先序）——零重排零闪动零 CLS。
 */
export function briefRegionOrders(
  regions: ReadonlyArray<BriefSourceRegion | undefined>,
  country: string | null,
): number[] | null {
  if (!isBriefCountryCode(country)) return null
  const orders = regions.map((region, index) => briefRegionTier(region, country) * 100 + index)
  const visual = regions.map((_, i) => i).sort((a, b) => orders[a]! - orders[b]!)
  if (visual.every((v, i) => v === i)) return null
  return orders
}

/**
 * SSR 列属性：合法登记才输出 data-region-*，非法/缺席输出空对象
 * （island 按 unknown 档处理）。国家码逐个清洗，非法码不进 DOM。
 */
export function briefRegionDatasetAttrs(
  region: BriefSourceRegion | undefined,
): Record<string, string> {
  if (!region || !SCOPES.includes(region.scope)) return {}
  const countries = (region.countries ?? []).filter(isBriefCountryCode)
  return {
    'data-region-scope': region.scope,
    'data-region-countries': countries.join(','),
  }
}

/** island 侧从 data-region-* 还原登记；缺席/非法 scope 回 undefined（unknown 档） */
export function parseBriefRegionDataset(
  scope: string | undefined,
  countriesCsv: string | undefined,
): BriefSourceRegion | undefined {
  if (!scope || !SCOPES.includes(scope)) return undefined
  const countries = (countriesCsv ?? '').split(',').filter(isBriefCountryCode)
  return { scope: scope as BriefRegionScope, countries }
}
