/**
 * A2 个人起始页·多空间（纯数据与规则层，零 React，SSR 安全）。
 *
 * 复用既有事实源，不另造第二套系统：
 *   - 字号档位：`@/lib/font-size`（standard / large / xlarge）
 *   - 强调色皮肤：`AccentColor`（@/lib/modular/home-diy-storage）
 *   - 书签解析：`parseNetscapeBookmarks` / `bookmarkId`（@/lib/bookmarks-import）
 *   - 隐私拦截：`inspectPrivacy` / `fingerprintUrl`（@/lib/import-workbench）
 *   - 同步 op 形状：`FavoriteSyncOp`（@/lib/navhub-api/favorites）
 *   - 坏数据保护：`corruptKeyFor`（@/lib/favorites-storage）
 *
 * 三条铁律：
 *   1. 四空间（工作 / 学习 / 生活 / 长辈）收藏、置顶快拨、最近访问、皮肤、字号、本国优先完全隔离；
 *   2. 访客本地优先免登录可用，键名与账号键物理隔离（`navhub.personalSpaces.v1` vs `.u.<uid>.v1`），
 *      匿名 SSR / 服务端缓存绝不读取个人空间态；
 *   3. 书签导入纯本地解析不上传原文件，隐私链接（localOnly）绝不进入同步 op，写前必生成可回滚快照。
 */
import type { FontSizeLevel } from './font-size'
import type { AccentColor } from './modular/home-diy-storage'
import { bookmarkId, parseNetscapeBookmarks } from './bookmarks-import'
import { fingerprintUrl, inspectPrivacy } from './import-workbench'
import type { FavoriteSyncOp } from './navhub-api/favorites'
import { corruptKeyFor } from './favorites-storage'

export type PersonalSpaceId = 'work' | 'study' | 'life' | 'elder'

export const PERSONAL_SPACE_IDS: readonly PersonalSpaceId[] = [
  'work',
  'study',
  'life',
  'elder',
] as const

export const PERSONAL_SPACES_GUEST_KEY = 'navhub.personalSpaces.v1'
export const PERSONAL_SPACES_VERSION = 1
export const PERSONAL_SPACE_RECENT_LIMIT = 20
export const PERSONAL_SPACE_CUSTOM_PINS_LIMIT = 60
export const PERSONAL_SPACE_SYNC_VERSION_KEY = 'navhub.personalSpaces.syncVer.v1'

export interface SpacePinPreset {
  id: string
  title: string
  href: string
  host: string
  icon: string
}

export interface SpaceSceneLink {
  label: string
  href: string
}

export interface PersonalSpacePreset {
  id: PersonalSpaceId
  label: string
  shortDesc: string
  description: string
  defaultFontSize: FontSizeLevel
  defaultAccent: AccentColor
  defaultElderMode: boolean
  defaultDomesticFirst: boolean
  defaultPins: readonly SpacePinPreset[]
  sceneLinks: readonly SpaceSceneLink[]
}

export interface SpaceCustomPin {
  id: string
  title: string
  href: string
  /** 隐私门判定为敏感/内网/含凭证的链接，恒为 true 时绝不出端 */
  localOnly: boolean
  privacyReason?: string
  addedAt: number
}

export interface SpaceRecentVisit {
  id: string
  title: string
  href: string
  icon?: string | null
  visitedAt: number
  count: number
}

export interface PersonalSpaceData {
  pinnedIds: string[]
  favoriteIds: string[]
  customPins: SpaceCustomPin[]
  recentVisits: SpaceRecentVisit[]
  fontSize: FontSizeLevel
  accent: AccentColor
  elderMode: boolean
  domesticFirst: boolean
  updatedAt: number
}

export interface PersonalSpacesState {
  version: number
  activeSpace: PersonalSpaceId
  spaces: Record<PersonalSpaceId, PersonalSpaceData>
}

export interface SpaceImportSnapshot {
  id: string
  spaceId: PersonalSpaceId
  createdAt: number
  label: string
  previousCustomPins: SpaceCustomPin[]
  previousPinnedIds: string[]
}

export interface SpaceBookmarkImportResult {
  state: PersonalSpacesState
  snapshot: SpaceImportSnapshot | null
  addedCount: number
  skippedDuplicateCount: number
  privacyLockedCount: number
  publicCount: number
  truncated: boolean
}

export const PERSONAL_SPACE_PRESETS: Record<PersonalSpaceId, PersonalSpacePreset> = {
  work: {
    id: 'work',
    label: '工作',
    shortDesc: '办公与研发',
    description: '聚焦 PPT、写作、代码与协作工具，快捷直达高频办公入口。',
    defaultFontSize: 'standard',
    defaultAccent: 'default',
    defaultElderMode: false,
    defaultDomesticFirst: true,
    defaultPins: [
      { id: 'nav-1a3d3fffa479', title: 'Kimi PPT助手', href: '/site/nav-1a3d3fffa479', host: 'kimi.com', icon: '/brand-icons/kimi-2.png' },
      { id: 'nav-e8c1d7818ad0', title: 'Gamma', href: '/site/nav-e8c1d7818ad0', host: 'gamma.app', icon: '/brand-icons/gamma.png' },
      { id: 'nav-13c7322f7903', title: '橙篇', href: '/site/nav-13c7322f7903', host: 'cp.baidu.com', icon: '/brand-icons/cp-baidu.png' },
      { id: 'nav-bbcdb118d8b3', title: 'DeepSeek Harness', href: '/site/nav-bbcdb118d8b3', host: 'github.com', icon: '/brand-icons/deepseek-ai-deepseek-harness.png' },
      { id: 'nav-6b7a84a89e85', title: 'GitHub', href: '/site/nav-6b7a84a89e85', host: 'github.com', icon: '/brand-icons/github.svg' },
      { id: 'nav-38e1c9b57d54', title: '即时设计', href: '/site/nav-38e1c9b57d54', host: 'js.design', icon: '/brand-icons/js.png' },
    ],
    sceneLinks: [
      { label: '做 PPT', href: '/scenes/make-ppt' },
      { label: '写代码', href: '/scenes/write-code' },
      { label: '会议纪要', href: '/scenes/meeting-notes' },
      { label: '做表格', href: '/scenes/data-sheets' },
    ],
  },
  study: {
    id: 'study',
    label: '学习',
    shortDesc: '学术与课程',
    description: '查文献、读论文、双语翻译与系统学习，中英文学术资源均衡直达。',
    defaultFontSize: 'standard',
    defaultAccent: 'violet',
    defaultElderMode: false,
    defaultDomesticFirst: false,
    defaultPins: [
      { id: 'nav-8cc857bd66f6', title: 'Google Scholar', href: '/site/nav-8cc857bd66f6', host: 'scholar.google.com', icon: '/brand-icons/scholar-google.png' },
      { id: 'nav-3328def7415c', title: '中国知网', href: '/site/nav-3328def7415c', host: 'cnki.net', icon: '/brand-icons/out-w3-cnki-net.png' },
      { id: 'nav-bd7aa388347c', title: 'arXiv', href: '/site/nav-bd7aa388347c', host: 'arxiv.org', icon: '/brand-icons/out-w3-arxiv-org.svg' },
      { id: 'nav-41565f2dcced', title: '小绿鲸', href: '/site/nav-41565f2dcced', host: 'xljsci.com', icon: '/brand-icons/xljsci.png' },
      { id: 'nav-304c54b2f987', title: 'DeepL', href: '/site/nav-304c54b2f987', host: 'deepl.com', icon: '/brand-icons/deepl.png' },
      { id: 'nav-851b8e2cbc38', title: '哔哩哔哩', href: '/site/nav-851b8e2cbc38', host: 'bilibili.com', icon: '/brand-icons/out-w3-bilibili-com.png' },
    ],
    sceneLinks: [
      { label: '写论文', href: '/scenes/write-paper' },
      { label: '学英语', href: '/scenes/learn-english' },
      { label: '备考冲刺', href: '/scenes/exam-prep' },
      { label: '思维导图', href: '/scenes/mind-map' },
    ],
  },
  life: {
    id: 'life',
    label: '生活',
    shortDesc: '日常与影音',
    description: '快递天气、购票出行、看剧与修图工具一站切换，贴合日常高频需求。',
    defaultFontSize: 'standard',
    defaultAccent: 'emerald',
    defaultElderMode: false,
    defaultDomesticFirst: true,
    defaultPins: [
      { id: 'nav-fd71b93480c0', title: '顺丰速运', href: '/site/nav-fd71b93480c0', host: 'sf-express.com', icon: '/brand-icons/sf-express.png' },
      { id: 'nav-585fa0c618e7', title: '墨迹天气', href: '/site/nav-585fa0c618e7', host: 'moji.com', icon: '/brand-icons/moji.png' },
      { id: 'nav-d9f255845165', title: '铁路 12306', href: '/site/nav-d9f255845165', host: '12306.cn', icon: '/brand-icons/out-w1-12306-cn.png' },
      { id: 'nav-557388e01d50', title: '红果短剧', href: '/site/nav-557388e01d50', host: 'hongguoduanju.com', icon: '/brand-icons/hongguo.jpg' },
      { id: 'nav-8652182b18e7', title: '腾讯视频', href: '/site/nav-8652182b18e7', host: 'v.qq.com', icon: '/brand-icons/v-qq-com.png' },
      { id: 'nav-1a13a4784907', title: 'Photoroom', href: '/site/nav-1a13a4784907', host: 'photoroom.com', icon: '/brand-icons/photoroom.png' },
    ],
    sceneLinks: [
      { label: '追短剧', href: '/scenes/watch-drama' },
      { label: '出行规划', href: '/scenes/travel-plan' },
      { label: '网购对比', href: '/scenes/online-shopping' },
      { label: '修图抠图', href: '/scenes/photo-retouch' },
    ],
  },
  elder: {
    id: 'elder',
    label: '长辈',
    shortDesc: '大字高对比',
    description: '默认 20px 特大字、高对比清晰边界与 ≥44px 大按钮，直达官方政务与生活服务。',
    defaultFontSize: 'xlarge',
    defaultAccent: 'amber',
    defaultElderMode: true,
    defaultDomesticFirst: true,
    defaultPins: [
      { id: 'nav-d50d05676f74', title: '国家政务服务平台', href: '/site/nav-d50d05676f74', host: 'gjzwfw.www.gov.cn', icon: '/brand-icons/gjzwfw-gov.png' },
      { id: 'nav-e37f051563b4', title: '12333 人社服务', href: '/site/nav-e37f051563b4', host: '12333.gov.cn', icon: '/brand-icons/12333.jpg' },
      { id: 'nav-afd6d4d87e3a', title: '国家医保局', href: '/site/nav-afd6d4d87e3a', host: 'nhsa.gov.cn', icon: '/brand-icons/nhsa.jpg' },
      { id: 'nav-9091518d1b44', title: '中国政府网', href: '/site/nav-9091518d1b44', host: 'gov.cn', icon: '/brand-icons/gov-emblem-cn.png' },
      { id: 'nav-d9f255845165', title: '铁路 12306', href: '/site/nav-d9f255845165', host: '12306.cn', icon: '/brand-icons/out-w1-12306-cn.png' },
      { id: 'nav-585fa0c618e7', title: '墨迹天气', href: '/site/nav-585fa0c618e7', host: 'moji.com', icon: '/brand-icons/moji.png' },
    ],
    sceneLinks: [
      { label: '出行规划', href: '/scenes/travel-plan' },
      { label: '文档翻译', href: '/scenes/translate-doc' },
    ],
  },
}

function isPersonalSpaceId(v: unknown): v is PersonalSpaceId {
  return v === 'work' || v === 'study' || v === 'life' || v === 'elder'
}

function isFontSizeLevel(v: unknown): v is FontSizeLevel {
  return v === 'standard' || v === 'large' || v === 'xlarge'
}

function isAccentColor(v: unknown): v is AccentColor {
  return v === 'default' || v === 'violet' || v === 'emerald' || v === 'amber' || v === 'rose'
}

function isSafePinHref(href: string): boolean {
  if (href.startsWith('/site/') || href.startsWith('/scenes/')) return true
  return /^https?:\/\//i.test(href)
}

function createDefaultSpaceData(id: PersonalSpaceId): PersonalSpaceData {
  const preset = PERSONAL_SPACE_PRESETS[id]
  return {
    pinnedIds: preset.defaultPins.map((p) => p.id),
    favoriteIds: [],
    customPins: [],
    recentVisits: [],
    fontSize: preset.defaultFontSize,
    accent: preset.defaultAccent,
    elderMode: preset.defaultElderMode,
    domesticFirst: preset.defaultDomesticFirst,
    updatedAt: 0,
  }
}

export function createDefaultPersonalSpacesState(): PersonalSpacesState {
  return {
    version: PERSONAL_SPACES_VERSION,
    activeSpace: 'work',
    spaces: {
      work: createDefaultSpaceData('work'),
      study: createDefaultSpaceData('study'),
      life: createDefaultSpaceData('life'),
      elder: createDefaultSpaceData('elder'),
    },
  }
}

/** 物理隔离存储键：访客恒走本地键，登录账号按 sanitized userId 隔离，匿名 id 绝不误当账号。 */
export function resolvePersonalSpaceStorageKey(userId: string | null | undefined): string {
  const trimmed = (userId ?? '').trim()
  if (!trimmed || trimmed.startsWith('anon-')) return PERSONAL_SPACES_GUEST_KEY
  const safeUid = trimmed.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64)
  if (!safeUid) return PERSONAL_SPACES_GUEST_KEY
  return `navhub.personalSpaces.u.${safeUid}.v1`
}

export function personalSpacesCorruptBackupKey(storageKey: string, now: number | string): string {
  return corruptKeyFor(storageKey, now)
}

function sanitizeStringArray(input: unknown, max: number): string[] {
  if (!Array.isArray(input)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of input) {
    if (typeof item !== 'string') continue
    const s = item.trim()
    if (!s || seen.has(s)) continue
    seen.add(s)
    out.push(s)
    if (out.length >= max) break
  }
  return out
}

function sanitizeCustomPins(input: unknown): SpaceCustomPin[] {
  if (!Array.isArray(input)) return []
  const seen = new Set<string>()
  const out: SpaceCustomPin[] = []
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Partial<SpaceCustomPin>
    if (typeof item.id !== 'string' || typeof item.title !== 'string' || typeof item.href !== 'string') continue
    if (!isSafePinHref(item.href)) continue
    const fp = fingerprintUrl(item.href) || item.href
    if (seen.has(fp)) continue
    seen.add(fp)
    const privacy = item.href.startsWith('/') ? { blocked: false, reason: '' } : inspectPrivacy(item.href)
    out.push({
      id: item.id,
      title: item.title.slice(0, 120),
      href: item.href,
      localOnly: item.localOnly === true || privacy.blocked,
      ...(privacy.blocked || item.privacyReason
        ? { privacyReason: item.privacyReason || privacy.reason }
        : {}),
      addedAt: typeof item.addedAt === 'number' && Number.isFinite(item.addedAt) ? item.addedAt : 0,
    })
    if (out.length >= PERSONAL_SPACE_CUSTOM_PINS_LIMIT) break
  }
  return out
}

function sanitizeRecentVisits(input: unknown): SpaceRecentVisit[] {
  if (!Array.isArray(input)) return []
  const out: SpaceRecentVisit[] = []
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') continue
    const v = raw as Partial<SpaceRecentVisit>
    if (typeof v.id !== 'string' || typeof v.title !== 'string' || typeof v.href !== 'string') continue
    if (!isSafePinHref(v.href)) continue
    out.push({
      id: v.id,
      title: v.title.slice(0, 120),
      href: v.href,
      icon: typeof v.icon === 'string' ? v.icon : null,
      visitedAt: typeof v.visitedAt === 'number' && Number.isFinite(v.visitedAt) ? v.visitedAt : 0,
      count: typeof v.count === 'number' && Number.isFinite(v.count) && v.count > 0 ? Math.floor(v.count) : 1,
    })
    if (out.length >= PERSONAL_SPACE_RECENT_LIMIT) break
  }
  return out.sort((a, b) => b.visitedAt - a.visitedAt)
}

/** 诚实解析：有原始数据但损坏时返回 corrupt=true，禁止静默覆盖用户数据。 */
export function parsePersonalSpacesState(
  raw: string | null | undefined,
): { state: PersonalSpacesState; corrupt: boolean } {
  const defaults = createDefaultPersonalSpacesState()
  if (raw === null || raw === undefined || raw === '') {
    return { state: defaults, corrupt: false }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { state: defaults, corrupt: true }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { state: defaults, corrupt: true }
  }
  const obj = parsed as Partial<PersonalSpacesState>
  const rawSpaces = obj.spaces && typeof obj.spaces === 'object' ? obj.spaces : null
  if (!rawSpaces) return { state: defaults, corrupt: true }

  const spaces = {} as Record<PersonalSpaceId, PersonalSpaceData>
  for (const id of PERSONAL_SPACE_IDS) {
    const preset = PERSONAL_SPACE_PRESETS[id]
    const rawSpace = (rawSpaces as Record<string, unknown>)[id]
    if (!rawSpace || typeof rawSpace !== 'object') {
      spaces[id] = createDefaultSpaceData(id)
      continue
    }
    const sp = rawSpace as Partial<PersonalSpaceData>
    spaces[id] = {
      pinnedIds: Array.isArray(sp.pinnedIds)
        ? sanitizeStringArray(sp.pinnedIds, 80)
        : preset.defaultPins.map((p) => p.id),
      favoriteIds: sanitizeStringArray(sp.favoriteIds, 200),
      customPins: sanitizeCustomPins(sp.customPins),
      recentVisits: sanitizeRecentVisits(sp.recentVisits),
      fontSize: isFontSizeLevel(sp.fontSize) ? sp.fontSize : preset.defaultFontSize,
      accent: isAccentColor(sp.accent) ? sp.accent : preset.defaultAccent,
      elderMode: typeof sp.elderMode === 'boolean' ? sp.elderMode : preset.defaultElderMode,
      domesticFirst: typeof sp.domesticFirst === 'boolean' ? sp.domesticFirst : preset.defaultDomesticFirst,
      updatedAt: typeof sp.updatedAt === 'number' && Number.isFinite(sp.updatedAt) ? sp.updatedAt : 0,
    }
  }

  return {
    state: {
      version: PERSONAL_SPACES_VERSION,
      activeSpace: isPersonalSpaceId(obj.activeSpace) ? obj.activeSpace : 'work',
      spaces,
    },
    corrupt: false,
  }
}

export function setActiveSpace(
  state: PersonalSpacesState,
  spaceId: PersonalSpaceId,
): PersonalSpacesState {
  if (!isPersonalSpaceId(spaceId)) return state
  return { ...state, activeSpace: spaceId }
}

export function toggleSpaceFavorite(
  state: PersonalSpacesState,
  spaceId: PersonalSpaceId,
  siteId: string,
  now = Date.now(),
): PersonalSpacesState {
  const sp = state.spaces[spaceId]
  const exists = sp.favoriteIds.includes(siteId)
  const favoriteIds = exists ? sp.favoriteIds.filter((id) => id !== siteId) : [siteId, ...sp.favoriteIds]
  return {
    ...state,
    spaces: {
      ...state.spaces,
      [spaceId]: { ...sp, favoriteIds, updatedAt: now },
    },
  }
}

export function toggleSpacePin(
  state: PersonalSpacesState,
  spaceId: PersonalSpaceId,
  siteId: string,
  now = Date.now(),
): PersonalSpacesState {
  const sp = state.spaces[spaceId]
  const exists = sp.pinnedIds.includes(siteId)
  const pinnedIds = exists ? sp.pinnedIds.filter((id) => id !== siteId) : [siteId, ...sp.pinnedIds]
  return {
    ...state,
    spaces: {
      ...state.spaces,
      [spaceId]: { ...sp, pinnedIds, updatedAt: now },
    },
  }
}

export function recordSpaceVisit(
  state: PersonalSpacesState,
  spaceId: PersonalSpaceId,
  entry: { id: string; title: string; href: string; icon?: string | null },
  now = Date.now(),
): PersonalSpacesState {
  const sp = state.spaces[spaceId]
  const prev = sp.recentVisits.find((v) => v.id === entry.id)
  const nextItem: SpaceRecentVisit = {
    id: entry.id,
    title: entry.title.slice(0, 120),
    href: entry.href,
    icon: entry.icon ?? prev?.icon ?? null,
    visitedAt: now,
    count: (prev?.count ?? 0) + 1,
  }
  const rest = sp.recentVisits.filter((v) => v.id !== entry.id)
  const recentVisits = [nextItem, ...rest].slice(0, PERSONAL_SPACE_RECENT_LIMIT)
  return {
    ...state,
    spaces: {
      ...state.spaces,
      [spaceId]: { ...sp, recentVisits, updatedAt: now },
    },
  }
}

export function updateSpacePreferences(
  state: PersonalSpacesState,
  spaceId: PersonalSpaceId,
  patch: Partial<Pick<PersonalSpaceData, 'fontSize' | 'accent' | 'elderMode' | 'domesticFirst'>>,
  now = Date.now(),
): PersonalSpacesState {
  const sp = state.spaces[spaceId]
  return {
    ...state,
    spaces: {
      ...state.spaces,
      [spaceId]: {
        ...sp,
        ...(patch.fontSize && isFontSizeLevel(patch.fontSize) ? { fontSize: patch.fontSize } : {}),
        ...(patch.accent && isAccentColor(patch.accent) ? { accent: patch.accent } : {}),
        ...(typeof patch.elderMode === 'boolean' ? { elderMode: patch.elderMode } : {}),
        ...(typeof patch.domesticFirst === 'boolean' ? { domesticFirst: patch.domesticFirst } : {}),
        updatedAt: now,
      },
    },
  }
}

/** 一键清除单个空间：只清目标空间数据与偏好回默认，绝不误伤其他空间。 */
export function clearSpaceData(
  state: PersonalSpacesState,
  spaceId: PersonalSpaceId,
  now = Date.now(),
): PersonalSpacesState {
  return {
    ...state,
    spaces: {
      ...state.spaces,
      [spaceId]: { ...createDefaultSpaceData(spaceId), updatedAt: now },
    },
  }
}

/** 访客→账号无损合并：收藏/置顶/自定义书签（按 URL 指纹去重）/最近访问全部保留不丢失。 */
export function mergeGuestSpacesIntoAccount(
  guest: PersonalSpacesState,
  account: PersonalSpacesState,
): PersonalSpacesState {
  const spaces = {} as Record<PersonalSpaceId, PersonalSpaceData>
  for (const id of PERSONAL_SPACE_IDS) {
    const g = guest.spaces[id]
    const a = account.spaces[id]

    const mergedPins = [...new Set([...a.pinnedIds, ...g.pinnedIds])].slice(0, 80)
    const mergedFavs = [...new Set([...a.favoriteIds, ...g.favoriteIds])].slice(0, 200)

    const seenFp = new Set<string>()
    const mergedCustomPins: SpaceCustomPin[] = []
    for (const pin of [...a.customPins, ...g.customPins]) {
      const fp = fingerprintUrl(pin.href) || pin.href
      if (seenFp.has(fp)) continue
      seenFp.add(fp)
      mergedCustomPins.push(pin)
      if (mergedCustomPins.length >= PERSONAL_SPACE_CUSTOM_PINS_LIMIT) break
    }

    const visitMap = new Map<string, SpaceRecentVisit>()
    for (const v of [...a.recentVisits, ...g.recentVisits]) {
      const existing = visitMap.get(v.id)
      if (!existing || v.visitedAt > existing.visitedAt) {
        visitMap.set(v.id, {
          ...v,
          count: Math.max(v.count, existing?.count ?? 0),
        })
      }
    }
    const mergedRecents = [...visitMap.values()]
      .sort((x, y) => y.visitedAt - x.visitedAt)
      .slice(0, PERSONAL_SPACE_RECENT_LIMIT)

    const preferGuestPrefs = g.updatedAt > a.updatedAt
    spaces[id] = {
      pinnedIds: mergedPins,
      favoriteIds: mergedFavs,
      customPins: mergedCustomPins,
      recentVisits: mergedRecents,
      fontSize: preferGuestPrefs ? g.fontSize : a.fontSize,
      accent: preferGuestPrefs ? g.accent : a.accent,
      elderMode: preferGuestPrefs ? g.elderMode : a.elderMode,
      domesticFirst: preferGuestPrefs ? g.domesticFirst : a.domesticFirst,
      updatedAt: Math.max(a.updatedAt, g.updatedAt),
    }
  }

  return {
    version: PERSONAL_SPACES_VERSION,
    activeSpace: guest.spaces[guest.activeSpace].updatedAt >= account.spaces[account.activeSpace].updatedAt
      ? guest.activeSpace
      : account.activeSpace,
    spaces,
  }
}

/**
 * 书签导入三铁律：
 *   1. 纯本地解析（复用 parseNetscapeBookmarks，不上传原始文件）；
 *   2. 隐私门拦截（复用 inspectPrivacy，命中即标 localOnly=true，同步时严禁出端）；
 *   3. 写前生成回滚快照（SpaceImportSnapshot），支持一键还原到导入前精确状态。
 */
export function importBookmarksIntoSpace(
  state: PersonalSpacesState,
  spaceId: PersonalSpaceId,
  html: string,
  now = Date.now(),
): SpaceBookmarkImportResult {
  const sp = state.spaces[spaceId]
  const parsed = parseNetscapeBookmarks(html, PERSONAL_SPACE_CUSTOM_PINS_LIMIT)
  if (parsed.items.length === 0) {
    return {
      state,
      snapshot: null,
      addedCount: 0,
      skippedDuplicateCount: 0,
      privacyLockedCount: 0,
      publicCount: 0,
      truncated: parsed.truncated,
    }
  }

  const snapshot: SpaceImportSnapshot = {
    id: `space-import-${spaceId}-${now}`,
    spaceId,
    createdAt: now,
    label: `「${PERSONAL_SPACE_PRESETS[spaceId].label}」空间书签导入前回滚点`,
    previousCustomPins: [...sp.customPins],
    previousPinnedIds: [...sp.pinnedIds],
  }

  const existingFp = new Set(sp.customPins.map((p) => fingerprintUrl(p.href) || p.href))
  const nextCustomPins = [...sp.customPins]
  const nextPinnedIds = [...sp.pinnedIds]
  let addedCount = 0
  let skippedDuplicateCount = 0
  let privacyLockedCount = 0
  let publicCount = 0

  for (const item of parsed.items) {
    if (!/^https?:\/\//i.test(item.href)) continue
    const fp = fingerprintUrl(item.href) || item.href
    if (existingFp.has(fp)) {
      skippedDuplicateCount++
      continue
    }
    if (nextCustomPins.length >= PERSONAL_SPACE_CUSTOM_PINS_LIMIT) break
    existingFp.add(fp)
    const privacy = inspectPrivacy(item.href)
    const id = `space-${bookmarkId(item.href)}`
    nextCustomPins.push({
      id,
      title: item.title.slice(0, 120),
      href: item.href,
      localOnly: privacy.blocked,
      ...(privacy.blocked ? { privacyReason: privacy.reason } : {}),
      addedAt: now,
    })
    if (!nextPinnedIds.includes(id)) nextPinnedIds.push(id)
    addedCount++
    if (privacy.blocked) privacyLockedCount++
    else publicCount++
  }

  return {
    state: {
      ...state,
      spaces: {
        ...state.spaces,
        [spaceId]: {
          ...sp,
          customPins: nextCustomPins,
          pinnedIds: nextPinnedIds,
          updatedAt: now,
        },
      },
    },
    snapshot,
    addedCount,
    skippedDuplicateCount,
    privacyLockedCount,
    publicCount,
    truncated: parsed.truncated,
  }
}

export function rollbackLastSpaceImport(
  state: PersonalSpacesState,
  snapshot: SpaceImportSnapshot,
  now = Date.now(),
): PersonalSpacesState {
  const sp = state.spaces[snapshot.spaceId]
  return {
    ...state,
    spaces: {
      ...state.spaces,
      [snapshot.spaceId]: {
        ...sp,
        customPins: [...snapshot.previousCustomPins],
        pinnedIds: [...snapshot.previousPinnedIds],
        updatedAt: now,
      },
    },
  }
}

/** 构造安全的收藏同步 ops（复用 POST /api/me/favorites/sync）：隐私链接严格排除、绝不出端。 */
export function buildSpaceSyncOps(
  state: PersonalSpacesState,
  spaceId: PersonalSpaceId,
  now = Date.now(),
): FavoriteSyncOp[] {
  const sp = state.spaces[spaceId]
  const ops: FavoriteSyncOp[] = []
  const seen = new Set<string>()
  const noteTag = `space:${spaceId}`

  for (const siteId of sp.favoriteIds) {
    if (!siteId || seen.has(siteId)) continue
    // 若对应 customPin 被标为隐私拦截，严禁进入出端 op
    const custom = sp.customPins.find((p) => p.id === siteId)
    if (custom && (custom.localOnly || inspectPrivacy(custom.href).blocked)) continue
    seen.add(siteId)
    ops.push({ op: 'add', siteId, note: noteTag, at: sp.updatedAt || now })
  }
  return ops
}

/** 本国优先排序（审核补真，2026-12-26）：.cn 域与预设中的国内站主机判为本国。 */
const DOMESTIC_SPACE_HOSTS = new Set([
  'kimi.com', 'cp.baidu.com', 'cnki.net', 'xljsci.com', 'bilibili.com',
  'sf-express.com', 'moji.com', 'hongguoduanju.com', 'v.qq.com', 'js.design',
])

export function isDomesticSpaceHost(host: string): boolean {
  const h = host.trim().toLowerCase()
  if (!h) return false
  return h.endsWith('.cn') || DOMESTIC_SPACE_HOSTS.has(h) || [...DOMESTIC_SPACE_HOSTS].some((d) => h.endsWith(`.${d}`))
}

/** domesticFirst=true 时本国站稳定排前；false 时保持原序（全球均衡）。 */
export function orderSpacePins<T extends { host: string }>(pins: readonly T[], domesticFirst: boolean): T[] {
  if (!domesticFirst) return [...pins]
  return [...pins].sort((a, b) => Number(isDomesticSpaceHost(b.host)) - Number(isDomesticSpaceHost(a.host)))
}
