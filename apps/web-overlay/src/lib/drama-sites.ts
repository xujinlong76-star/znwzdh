/**
 * 首页短剧影院的站点收集口径（A10）。
 *
 * 分类列表里 broken（巡检确认失效）的站保留展示并标失效——那是「暂时不可用」
 * 的如实告知；但首页的海报横滑与热播榜是**推荐位**，把已确认失效的站摆上榜
 * 等于明知是坏站还推荐给用户。所以这里在收集阶段就剔除 status==='broken'，
 * 与 API 侧 rank/copilot 只推 active 的口径一致。enabled=false 一并剔除
 * （与 filterNavigationData 一致，运营者在链接巡检页隐藏的站也不该上榜）。
 */

export interface DramaSiteLike {
  id?: string
  title?: string
  href?: string
  description?: string
  enabled?: boolean
  status?: string
}

export interface DramaCategoryLike {
  id?: string
  slug?: string | null
  title?: string
  items?: DramaSiteLike[]
  subCategories?: Array<{
    id?: string
    slug?: string | null
    title?: string
    items?: DramaSiteLike[]
    subCategories?: Array<{ items?: DramaSiteLike[] }>
  }>
}

export interface DramaSite {
  id: string
  title: string
  href: string
  description?: string
}

/**
 * 影院海报 / 分类横幅的素材形状（public/drama-media.json 一条记录；升级第 1 条）。
 * 服务端（lib/server/cinema-media.ts）与影院组件（home-drama-cinema.tsx）共用
 * 同一形状：首张海报是 data URI，服务端只把 posters[0] 当 prop 传下去。
 */
export interface DramaPoster {
  key: string
  title: string
  width: number
  height: number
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
 * 回访钩子 v1 的短剧判定集（与推荐位口径分开，见下方注释）。
 *
 * 只取免费 + 平台两个子类（`reg-short-drama-free` / `reg-short-drama-platform`，
 * 含 `short-drama-free` / `short-drama-platform` 别名），创作者分发子类
 * （`reg-short-drama-distribute`，爱奇艺号 / 优酷内容合作平台 / 抖音创作者中心 /
 * 快手创作者服务平台）不进集合：那是给创作者投稿用的入口，不是给观众看剧的站。
 * 无 id/slug 可分类的旧子分类按归属短剧专区计入（与 collectDramaSites 一致）。
 *
 * 与 collectDramaSites 的两点口径差异都是有意的：
 *  - 不剔除 `status === 'broken'`：判定集只决定「这条最近记录是不是短剧」，
 *    若随巡检结果剔除，角标会随巡检翻站闪烁；
 *  - 只剔除 `enabled === false`：运营者隐藏的站不该再以短剧身份出现。
 * 顶层 items 为空是常态（真实数据 18 站全在两个子类里），仍一并计入以防
 * 未来分类直挂站点；去重、只认 id。
 */
const DRAMA_HOOK_SUBCATEGORY_REFS = new Set([
  'short-drama-free',
  'short-drama-platform',
  'reg-short-drama-free',
  'reg-short-drama-platform',
])

export function buildDramaSiteIdSet(navigationItems: unknown): ReadonlySet<string> {
  const cats = Array.isArray(navigationItems) ? (navigationItems as DramaCategoryLike[]) : []
  const drama = cats.find(
    (c) => c?.id === 'duanju' || c?.id === 'reg-short-drama' || c?.slug === 'short-drama' || c?.title === '短剧',
  )
  if (!drama) return new Set<string>()
  const ids = new Set<string>()
  const push = (items: DramaSiteLike[] | undefined) => {
    for (const it of items || []) {
      if (!it?.id) continue
      if (it.enabled === false) continue
      ids.add(it.id)
    }
  }
  push(drama.items)
  for (const sub of drama.subCategories || []) {
    const ref = (sub?.id ?? sub?.slug ?? '').trim().toLowerCase()
    if (ref && !DRAMA_HOOK_SUBCATEGORY_REFS.has(ref)) continue
    push(sub.items)
    for (const nested of sub.subCategories || []) push(nested.items)
  }
  return ids
}

/**
 * 最近访问里的一条记录是不是短剧站。`in-site:*`（站内考试回访等）永不算短剧；
 * 空集 / 非法输入全为 false。判定只认 id，不认标题与 URL（抖音 / 快手 /
 * 爱奇艺是平台站，标题不含「短剧」；关键词会误伤站名含「剧」的非短剧站）。
 */
export function isDramaVisit(
  visit: { id?: string | null } | null | undefined,
  dramaSiteIds: ReadonlySet<string> | null | undefined,
): boolean {
  const id = visit?.id
  if (!id || !dramaSiteIds || dramaSiteIds.size === 0) return false
  if (id.startsWith('in-site:')) return false
  return dramaSiteIds.has(id)
}

/** 从 /api/home/navigation 的返回里找短剧分类并摊平其站点（去重、剔除已失效/已停用）。 */
export function collectDramaSites(navigationItems: unknown): DramaSite[] {
  const cats = Array.isArray(navigationItems) ? (navigationItems as DramaCategoryLike[]) : []
  const drama = cats.find(
    (c) => c?.id === 'duanju' || c?.id === 'reg-short-drama' || c?.slug === 'short-drama' || c?.title === '短剧',
  )
  if (!drama) return []
  const flat: DramaSite[] = []
  const seen = new Set<string>()
  const push = (items: DramaSiteLike[] | undefined) => {
    for (const it of items || []) {
      if (!it?.id || !it.title || !it.href) continue
      if (it.enabled === false || it.status === 'broken') continue
      if (seen.has(it.id)) continue
      seen.add(it.id)
      flat.push({ id: it.id, title: it.title, href: it.href, description: it.description })
    }
  }
  push(drama.items)
  for (const sub of drama.subCategories || []) push(sub.items)
  return flat
}

/**
 * 数某分类下分类页可见的站点数（首页横幅文案用，与分类页口径对齐）。
 *
 * 分类页经 filterNavigationData 只滤掉 enabled=false 的站，broken 的站仍保留
 * 并标失效，所以这里只剔除 enabled=false、不剔 broken；递归数所有带 href 的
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
      if (item.enabled !== false) n += 1
      return
    }
    walk(item.items)
    walk(item.subCategories)
  }
  walk(cat.items)
  walk(cat.subCategories)
  return n
}
