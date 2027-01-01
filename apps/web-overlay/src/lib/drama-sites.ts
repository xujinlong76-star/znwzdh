/**
 * 首页短剧影院的站点收集口径（A10）。
 *
 * 分类列表里 broken（巡检确认失效）的站保留展示并标失效——那是「暂时不可用」
 * 的如实告知；但首页的海报横滑与热播榜是**推荐位**，把已确认失效的站摆上榜
 * 等于明知是坏站还推荐给用户。所以这里在收集阶段就剔除 status==='broken'，
 * 与 API 侧 rank/copilot 只推 active 的口径一致。enabled=false 一并剔除
 * （与 filterNavigationData 一致，运营者在链接巡检页隐藏的站也不该上榜）。
 */
import { isCountableSiteItem } from './site-counts'

interface DramaSiteLike {
  id?: string
  slug?: string | null
  title?: string
  href?: string
  description?: string
  enabled?: boolean
  status?: string
  tags?: string[]
}

interface DramaCategoryLike {
  id?: string
  slug?: string | null
  title?: string
  items?: DramaSiteLike[]
  subCategories?: Array<{
    id?: string
    slug?: string | null
    title?: string
    items?: DramaSiteLike[]
  }>
}

export interface DramaSite {
  id: string
  /** 规范详情 slug（中枢文档投影带 slug；基线兜底无 slug 时缺省，内链退 id） */
  slug?: string
  title: string
  href: string
  description?: string
  /**
   * 分组（2026-11-30 短剧重构 P1-1）：观众入口（audience）与片方 /
   * 创作者入口（creators）分开——创作者分发平台（爱奇艺号、优酷内容合作
   * 平台、抖音创作者中心、快手创作者服务平台）不是观众看剧的入口，
   * 不再混在观众入口区，另设“片方与创作者入口”分区。
   * 可选：collectDramaSites 恒会填；手工构造的 DramaSite 字面量可省略，
   * 缺省按 audience 计（消费方一律用 `group !== "creators"` 判定）。
   */
  group?: "audience" | "creators"
  /** 海外站才填 "海外"，国内站留空。 */
  region?: "海外"
}

/** “创作者分发与变现”子分类：这是 B 端分发组，不是观众入口。 */
const CREATOR_SUB_ID = "reg-short-drama-distribute"
const CREATOR_SUB_HINT = /创作者|分发/

/** 从子分类 id/title 与站点的 tags/描述派生分组与属地。 */
function deriveDramaSiteGroup(
  site: DramaSiteLike,
  sub: { id?: string; title?: string } | null,
): Pick<DramaSite, "group" | "region"> {
  const group =
    sub !== null &&
    (sub.id === CREATOR_SUB_ID || CREATOR_SUB_HINT.test(sub.title ?? ""))
      ? "creators"
      : "audience"
  const region =
    (site.tags ?? []).includes("海外") || (site.description ?? "").includes("海外")
      ? ("海外" as const)
      : undefined
  return region === undefined ? { group } : { group, region }
}

/**
 * 影院海报 / 分类横幅的素材形状（public/drama-media.json 一条记录；升级第 1 条）。
 * 服务端（lib/server/cinema-media.ts）与影院组件（home-drama-cinema.tsx）共用
 * 同一形状：首张海报是同源静态 URL，服务端只把 posters[0] 当 prop 传下去。
 */
export interface DramaPoster {
  key: string
  title: string
  width: number
  height: number
  /** img src：同源静态 URL 或历史 data URI。 */
  data: string
}

const DRAMA_CATEGORY_REFS = new Set([
  'duanju',
  'short-drama',
  'short-drama-free',
  'short-drama-platform',
  'reg-short-drama',
  'reg-short-drama-free',
  'reg-short-drama-platform',
])

/** 判断 slug / id 是否属于短剧专区或其子分类 */
export function isDramaCategoryRef(ref: string | null | undefined): boolean {
  const norm = (ref ?? '').trim().toLowerCase()
  return Boolean(norm && DRAMA_CATEGORY_REFS.has(norm))
}

/**
 * 短剧影院平台区的大平台站（抖音/快手/爱奇艺/腾讯视频/优酷/芒果TV/央视频）。
 * 2026-12-02 分类知名度排名入库后，这 7 站按分类裁决迁入影音娱乐的
 * 长视频/短视频叶；影院平台区仍须收满它们（平台短剧频道是影院的平台入口），
 * 故按站点 id 显式纳入，不随分类迁移缩水。
 */
const DRAMA_PLATFORM_SITE_IDS = new Set([
  'nav-e85ffe7e04f6', // 抖音
  'nav-536bfabaa406', // 快手
  'nav-675c7a57840e', // 爱奇艺
  'nav-8652182b18e7', // 腾讯视频
  'nav-9d3e930967bf', // 优酷
  'nav-193880f6c388', // 芒果TV
  'nav-2a75026be228', // 央视频
])

/** 从 /api/home/navigation 的返回里找短剧分类（支持独立一级或合并到影音与游戏下的短剧子分类）并摊平其站点（去重、剔除已失效/已停用）。 */
export function collectDramaSites(navigationItems: unknown): DramaSite[] {
  const cats = Array.isArray(navigationItems) ? (navigationItems as DramaCategoryLike[]) : []
  const flat: DramaSite[] = []
  const seen = new Set<string>()
  // 把一批追剧站点去重后展平：缺 id/title/href、已停用或已损坏的跳过
  const push = (items: DramaSiteLike[] | undefined, sub: { id?: string; title?: string } | null = null) => {
    for (const it of items || []) {
      if (!it?.id || !it.title || !it.href) continue
      if (it.enabled === false || it.status === 'broken') continue
      if (seen.has(it.id)) continue
      seen.add(it.id)
      flat.push({ id: it.id, ...(typeof it.slug === 'string' && it.slug.trim() ? { slug: it.slug.trim() } : {}), title: it.title, href: it.href, description: it.description, ...deriveDramaSiteGroup(it, sub) })
    }
  }
  const drama = cats.find(
    (c) => c?.id === 'duanju' || c?.id === 'reg-short-drama' || c?.slug === 'short-drama' || c?.title === '短剧',
  )
  if (drama) {
    push(drama.items)
    for (const sub of drama.subCategories || []) push(sub.items, sub)
  }
  // 平台大站按 id 显式纳入（见 DRAMA_PLATFORM_SITE_IDS），与短剧分类内站点去重合并：
  // 2026-12-02 分类裁决后 7 站已迁出短剧类目，必须在找到短剧根时同样合并，
  // 否则平台区会随分类迁移缩水（曾实测 23 → 16）。
  for (const cat of cats) {
    push((cat.items || []).filter((it) => it?.id && DRAMA_PLATFORM_SITE_IDS.has(it.id)))
    for (const sub of cat.subCategories || []) {
      push((sub.items || []).filter((it) => it?.id && DRAMA_PLATFORM_SITE_IDS.has(it.id)))
    }
  }
  if (drama) return flat
  for (const cat of cats) {
    for (const sub of cat.subCategories || []) {
      if (isDramaCategoryRef(sub?.id) || isDramaCategoryRef(sub?.slug) || (sub?.title && sub.title.includes('短剧'))) {
        push(sub.items, sub)
      }
    }
  }
  return flat
}

/**
 * 数某分类下分类页可见的站点数（首页横幅文案用，与分类页口径对齐）。
 *
 * 计数单一源（2026-12-18）：与全站展示计数同为 active 口径，
 * broken/pending/disabled 不计；递归数所有带 href 的
 * 节点（items/subCategories 任意嵌套）。找不到分类返回 null，调用方不显示
 * 数字——绝不拿写死数字或 0 顶替，数字漂移就该没有数字而不是错数字。
 */
export function countCategorySites(
  navigationItems: unknown,
  categoryId: string,
  categoryTitle?: string,
): number | null {
  const cats = Array.isArray(navigationItems) ? (navigationItems as DramaCategoryLike[]) : []
  const cat = cats.find(
    (c) => c?.id === categoryId || (categoryTitle !== undefined && c?.title === categoryTitle),
  )
  if (!cat) return null
  let n = 0
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const child of node) walk(child)
      return
    }
    if (!node || typeof node !== 'object') return
    const item = node as DramaSiteLike & { items?: unknown; subCategories?: unknown }
    if (typeof item.href === 'string' && item.href.length > 0) {
      if (isCountableSiteItem(item)) n += 1
      return
    }
    walk(item.items)
    walk(item.subCategories)
  }
  walk(cat.items)
  walk(cat.subCategories)
  return n
}
