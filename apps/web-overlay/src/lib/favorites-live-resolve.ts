import { fingerprintUrl } from './import-workbench'
import { getBrowserStorage, readRaw, writeRaw } from './browser-storage'


/**
 * 收藏快照 live 回填（渲染时，不写盘）。
 *
 * 背景：LocalFavorite 存的是收藏时刻的标题/href/图标快照，条目改链/改名/
 * 换图标后旧收藏仍指向旧值（remove.bg 2026-12-01 下线改由 Pixlr 承接是首例）。
 * 本模块只做纯函数换算：给定 live 条目索引，把收藏的展示字段换成 live 值，
 * 查不到就原样返回快照；备注/标签/文件夹/时间戳/快捷链接/待读分流一律不动。
 *
 * 边界（W4 竞品与场景结论）：
 * - `custom_site_*` 自定义链接绝不回填：那是用户亲手输入的 URL，覆盖等于
 *   替用户改数据且不可逆；最多由调用方另做建议式提醒。
 * - 最近使用（历史）不回填：历史是事实记录，不改写。
 * - 条目已删（live 查不到）：原样返回快照，不静默删除、不跳首页。
 */

/** live 条目在回填里用到的最小字段。 */
export interface LiveSiteEntry {
  id: string
  title: string
  href: string
  icon?: string
  description?: string
}

/** 回填能覆盖的展示字段：LocalFavorite 满足该结构。 */
export interface FavoriteDisplayFields {
  siteId: string
  title: string
  href: string
  icon?: string
  description?: string
}

/**
 * 已下线站点的旧 href 指纹 → 新条目 id。
 * 键是 `fingerprintUrl` 的输出（协议无关、去 www/尾斜杠/追踪参数）。
 * 覆盖两类 siteId 命名空间都 join 不上的收藏：浏览器导入的 `bm-*` 收藏
 * （siteId 由旧 href 算出，与导航 id 无关），以及无 siteId 的极老条目。
 * 查表时先指纹精确匹配、再 host-only 回退（见 `resolveMovedSiteId`），
 * 故同一服务的子路径/语言页/非追踪 query 无需逐条加键。
 * 新的下线迁移发生时往这里加一行；别名表只增不改旧映射。
 */
export const MOVED_SITE_ALIASES: Readonly<Record<string, string>> = {
  // remove.bg 2026-12-01 停止服务，抠图改由 Pixlr Remove BG 承接。
  'remove.bg': 'nav-6f5f8bed5bfb',
}

/**
 * 已下线站点的旧导航 id → 新条目 id（MOVED_SITE_ALIASES 的 id 版）。
 * 用途：收藏去重/心形态判定只认 siteId 时，旧 id 与新 id 必须算同一站，
 * 否则已有旧 remove.bg 收藏的用户再 pin Pixlr 会收出两行完全相同的 Pixlr。
 * 新的下线迁移发生时往这里加一行；只增不改旧映射。
 */
export const MOVED_SITE_ID_ALIASES: Readonly<Record<string, string>> = {
  // remove.bg 2026-12-01 停止服务，旧导航 id 改由 Pixlr Remove BG 承接。
  'nav-03b44480b539': 'nav-6f5f8bed5bfb',
}

/**
 * siteId 归一：已下线站点的旧 id 映射到新条目 id，未命中原样返回。
 * 与 resolveMovedSiteId（href 指纹版）互补：一个管 id、一个管 href。
 */
export function resolveMovedSiteIdById(siteId: string): string {
  return (Object.hasOwn(MOVED_SITE_ID_ALIASES, siteId) ? MOVED_SITE_ID_ALIASES[siteId] : undefined) ?? siteId
}

/**
 * 解析层复用：旧 href → 已下线站点的新条目 id，未命中返回 undefined。
 * 匹配分两级：① 指纹精确命中（根路径指纹带一个 `/`，如 `remove.bg/`，
 * 表键统一写无斜杠形态，查表前先抹掉尾斜杠）；② host-only 回退——
 * 指纹的 host 段与表键完整相等时命中，覆盖同一服务的子路径/语言页/
 * 非追踪 query（如 `remove.bg/remove-background`、`/zh`、`?lang=zh`）。
 * 回退只认完整 host：`remove.bg.evil.com`、`notremove.bg`、子域
 * `sub.remove.bg` 均不命中。目录条目以 host 标识服务（导航站粒度，
 * 不是 URL 规范化）；同一 host 下两个不同工具须另补路径前缀别名，
 * 不得靠 host 回退区分。
 * 只返回目标 id，不改写 href；`resolveFavorite` 的渲染回填语义不动。
 */
export function resolveMovedSiteId(
  href: string,
  aliases: Readonly<Record<string, string>> = MOVED_SITE_ALIASES,
): string | undefined {
  return resolveMovedAliasKey(href, aliases)?.targetId
}

/**
 * 旧 href 命中的别名表键（与 resolveMovedSiteId 同款两级匹配）：
 * 指纹精确命中返回指纹本身，host-only 回退返回 host。
 * findMovedFavorites 用它当关闭持久化的别名键——新迁移别名出现时
 * 键不同，横幅重新出现；只返回目标 id，不改写 href。
 */
export function resolveMovedAliasKey(
  href: string,
  aliases: Readonly<Record<string, string>> = MOVED_SITE_ALIASES,
): { targetId: string; aliasKey: string } | undefined {
  const fingerprint = fingerprintUrl(href ?? '').replace(/\/+$/, '')
  if (!fingerprint) return undefined
  // 原型链守卫：单标签 host 可为 constructor/__proto__，裸查会命中 Object.prototype 返回非字符串
  const exact = Object.hasOwn(aliases, fingerprint) ? aliases[fingerprint] : undefined
  if (exact) return { targetId: exact, aliasKey: fingerprint }
  // host-only 回退：指纹形如 host[port]path[?query]，取 `/`/`?` 前一段
  // 再剥非默认端口，剩下的才是完整 host；按完整 host 相等匹配。
  const host = fingerprint.split(/[/?]/, 1)[0]?.replace(/:\d+$/, '') ?? ''
  const byHost = host && Object.hasOwn(aliases, host) ? aliases[host] : undefined
  return byHost ? { targetId: byHost, aliasKey: host } : undefined
}

// 未知值是否为普通对象（非 null、非数组）
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// 把未知值归一化为一条 live 站点条目：未启用或缺 id/title/href 的返回 null
function asSiteEntry(value: unknown): LiveSiteEntry | null {
  if (!isRecord(value)) return null
  if (value.enabled === false) return null
  const id = value.id
  const title = value.title
  const href = value.href
  if (typeof id !== 'string' || id === '') return null
  if (typeof title !== 'string' || title === '') return null
  if (typeof href !== 'string' || href === '') return null
  const entry: LiveSiteEntry = { id, title, href }
  if (typeof value.icon === 'string' && value.icon !== '') entry.icon = value.icon
  if (typeof value.description === 'string' && value.description !== '') entry.description = value.description
  return entry
}

/**
 * 把 `/api/home/navigation` 的返回体展平成站点列表。
 * 容忍三种形状：平铺站点数组 / `{ items }` / `{ navigationItems: [一级类目] }`
 * （一级类目下是 `subCategories[].items`，也兼容类目直挂 `items`）。
 * 跳过 `enabled === false` 与缺 id/title/href 的条目；同 id 只保留第一条。
 */
export function flattenNavigationItems(data: unknown): LiveSiteEntry[] {
  const out: LiveSiteEntry[] = []
  const seen = new Set<string>()
  // 把站点条目去重后推入结果列表（空值或已见过的 id 跳过）
  const push = (entry: LiveSiteEntry | null) => {
    if (!entry || seen.has(entry.id)) return
    seen.add(entry.id)
    out.push(entry)
  }
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item)
      return
    }
    if (!isRecord(value)) return
    const site = asSiteEntry(value)
    if (site) {
      push(site)
      return
    }
    // 类目节点：先子分类、再直挂站点，两路都走。
    if (Array.isArray(value.subCategories)) walk(value.subCategories)
    if (Array.isArray(value.items)) walk(value.items)
    if (Array.isArray(value.navigationItems)) walk(value.navigationItems)
  }
  walk(data)
  return out
}

// 按站点 id 建 live 索引：id 到条目的 Map，供收藏解析时快速查找
export function buildLiveIndex(entries: readonly LiveSiteEntry[]): Map<string, LiveSiteEntry> {
  return new Map(entries.map((entry) => [entry.id, entry]))
}

/**
 * 解析一条收藏：live 命中则覆盖展示字段，否则原样返回同一对象。
 *
 * 匹配顺序：① siteId 直查 live 索引；② 旧 href 指纹查别名表 → 新 siteId 再查索引。
 * 自定义链接（`custom_site_*`）直接跳过，不参与任何匹配。
 */
export function resolveFavorite<T extends FavoriteDisplayFields>(
  favorite: T,
  index: Map<string, LiveSiteEntry> | null,
  aliases: Readonly<Record<string, string>> = MOVED_SITE_ALIASES,
): T {
  if (!index || !favorite || typeof favorite.siteId !== 'string') return favorite
  if (favorite.siteId.startsWith('custom_site_')) return favorite
  let live = index.get(favorite.siteId)
  if (!live) {
    // 旧 href 查别名表：指纹精确命中 → host-only 回退（见 resolveMovedSiteId），
    // 根路径与子路径/语言页/非追踪 query 共用同一入口，不再各写一份查表逻辑。
    const targetId = resolveMovedSiteId(favorite.href, aliases)
    if (targetId) live = index.get(targetId)
  }
  if (!live) return favorite
  const nextIcon = live.icon ?? favorite.icon
  const nextDescription = live.description ?? favorite.description
  if (
    live.title === favorite.title &&
    live.href === favorite.href &&
    nextIcon === favorite.icon &&
    nextDescription === favorite.description
  ) {
    return favorite
  }
  return {
    ...favorite,
    title: live.title,
    href: live.href,
    icon: nextIcon,
    description: nextDescription,
  }
}

/**
 * 批量解析：索引为空时返回原数组；没有任何一条变化时也返回原数组引用，
 * 避免下游 useMemo 因引用变化无谓重算。
 */
export function resolveFavorites<T extends FavoriteDisplayFields>(
  favorites: readonly T[],
  index: Map<string, LiveSiteEntry> | null,
  aliases: Readonly<Record<string, string>> = MOVED_SITE_ALIASES,
): readonly T[] {
  if (!index || favorites.length === 0) return favorites
  let changed = false
  const out = favorites.map((favorite) => {
    const resolved = resolveFavorite(favorite, index, aliases)
    if (resolved !== favorite) changed = true
    return resolved
  })
  return changed ? out : favorites
}

/** 一条已迁移收藏：原始行 + 目标 live id + 关闭持久化用的别名键。 */
interface MovedFavorite<T extends FavoriteDisplayFields> {
  favorite: T
  targetId: string
  aliasKey: string
}

/**
 * 收藏页已迁移弱提示的触发判定（S1）。
 *
 * 输入是当前可见视图的原始行（回填前快照），返回其中已迁移的行：
 * - `custom_site_*` 自定义链接排除；
 * - id 归一（`resolveMovedSiteIdById`）或 href 归一（别名表）命中其一；
 * - 目标 id 必须在 live 索引中存在——索引未就绪（null）时返回空，
 *   避免索引没到就说“已为你更新”；
 * - 回填后 title/href 确实不同（快照已是新值时用户看不到变化，不提示）。
 * 只判定、不改写任何行；文案与关闭持久化由调用方负责。
 */
export function findMovedFavorites<T extends FavoriteDisplayFields>(
  favorites: readonly T[],
  index: Map<string, LiveSiteEntry> | null,
  aliases: Readonly<Record<string, string>> = MOVED_SITE_ALIASES,
): MovedFavorite<T>[] {
  if (!index || favorites.length === 0) return []
  const out: MovedFavorite<T>[] = []
  for (const favorite of favorites) {
    if (!favorite || typeof favorite.siteId !== 'string') continue
    if (favorite.siteId.startsWith('custom_site_')) continue
    let targetId: string | undefined
    let aliasKey: string | undefined
    const byId = resolveMovedSiteIdById(favorite.siteId)
    if (byId !== favorite.siteId) {
      targetId = byId
      aliasKey = `id:${favorite.siteId}`
    } else {
      const byHref = resolveMovedAliasKey(favorite.href, aliases)
      if (byHref) {
        targetId = byHref.targetId
        aliasKey = `href:${byHref.aliasKey}`
      }
    }
    if (!targetId || !aliasKey) continue
    if (!index.has(targetId)) continue
    const resolved = resolveFavorite(favorite, index, aliases)
    if (resolved.title === favorite.title && resolved.href === favorite.href) continue
    out.push({ favorite, targetId, aliasKey })
  }
  return out
}

/**
 * S1 横幅关闭持久化键：值是已关闭的迁移别名键 JSON 数组。
 * 按别名键存——新迁移别名出现时键不同，横幅重新出现。
 */
export const MOVED_NOTICE_DISMISSED_KEY = 'navhub.favorites.moved-notice.dismissed.v1'

// 取本机存储（localStorage）：取不到或异常时返回 null
function movedNoticeStorage(): Storage | null {
  try {
    const storage = getBrowserStorage()
    return storage ?? null
  } catch {
    return null
  }
}

// 读已关闭的「站点已搬迁」提示别名集合：解析失败或结构不对返回空集合
export function readDismissedMovedNoticeAliases(): Set<string> {
  try {
    const raw = readRaw(MOVED_NOTICE_DISMISSED_KEY)
    if (!raw) return new Set()
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return new Set()
    return new Set(parsed.filter((value): value is string => typeof value === 'string'))
  } catch {
    return new Set()
  }
}

// 把一批搬迁提示别名记为已关闭（写 localStorage）：写失败只影响本次会话的横幅复现
export function dismissMovedNoticeAliases(aliasKeys: readonly string[]): void {
  try {
    const storage = movedNoticeStorage()
    if (!storage) return
    const next = readDismissedMovedNoticeAliases()
    for (const key of aliasKeys) next.add(key)
    writeRaw(MOVED_NOTICE_DISMISSED_KEY, JSON.stringify([...next]), storage)
  } catch {
    // 关不掉只影响本次会话的横幅复现，不影响收藏本身
  }
}
