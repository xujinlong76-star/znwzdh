import { formatFreshness } from './relative-time'

/**
 * 空态文案与判定（研究 P0 #5：空态 + 首次引导）。
 *
 * 每一个空态都回答三个问题，各 1–2 句，有且只有一个主行动：
 *   - What：这里本该有什么；
 *   - Why：为什么现在是空的（不是用户的操作失误）；
 *   - Next：下一步做什么（主行动的文案就是它）。
 *
 * 提示（tip）只出现在「需要的那一刻」——也就是空态本身里面，不做
 * 遮罩式 tour、不新增引导卡片：首访引导已有 OnboardingCard 管，
 * 这里只讲当下这个空面能用的下一步。
 *
 * 热榜「种子 vs 解释」的决定：解释，不造假种子。
 *   1. 造假榜单条目违反本站的诚实口径（/brief 页头明言「不拿空榜单
 *      冒充内容」；empty-vs-failure-honesty 钉住「失败 ≠ 空」；
 *      formatHotValue 宁可返回 null 也不编造数值）；
 *   2. 中枢没有手动刷新入口，唯一刷新是 apps/api 里的 hourly
 *      hotlist_refresh 定时任务——web 层没有合法途径给缓存「种」真数据；
 *   3. 真实可用的「种子」已经存在：/hot 站内热度榜永不空白
 *      （未重算时按 visit_count 兜底），所以热榜空态的 Next 就是
 *      把用户带到 /hot，而不是在原地摆一排假条目。
 * 因此 hotlistEmptyVariant 只区分「还没抓过」与「抓过但失败且无缓存」，
 * 两种都是解释 + 一个去 /hot 的真实出口；中枢不可达（hotlist 为 null）
 * 是失败不是空，走现有的降级壳，绝不渲染空态。
 *
 * 共享说明：W2 的搜索零结果页与这里共用同一套约定——标题/解释/行动
 * 走 components/ui/empty-state，文案若要复用就从本模块取，不要各写一份。
 */

export interface EmptyStateCopy {
  /** What：这里本该有什么 */
  title: string
  /** Why：为什么现在是空的（1–2 句） */
  why: string
  /** Next：下一步做什么（主行动的文案就是它） */
  next: string
  /** 唯一主行动的文案 */
  actionLabel: string
  /** 主行动去向（站内路径）；回调型行动（如 DIY 恢复默认）留空 */
  actionHref: string
  /** 需要时刻的提示：只讲当下这一步能用的事，可空 */
  tip?: string
}

/** 收藏真空态：一个收藏都没有（不是筛出来的空，筛空另有分支） */
export const FAVORITES_EMPTY_COPY: EmptyStateCopy = {
  title: '还没有收藏任何站点',
  why: '收藏先存在本机，不用登录；在主页站点卡片上点一下星标就能攒下来。',
  next: '去主页星标第一个站点。',
  actionLabel: '去主页探索发现',
  actionHref: '/',
  tip: '已有浏览器书签？点右上角「导入书签/MD」可以一键搬过来，不用一个个重建。',
}

/** DIY 工作台真空态：看板上一个模块都没有 */
export const DIY_EMPTY_COPY: EmptyStateCopy = {
  title: '当前工作台为空',
  why: '这个看板还没有任何模块——刚开始用都是空的；布局只存在本机，改完会自动保存。',
  next: '一键恢复默认布局，马上就能用；也可以自己挑模块慢慢搭。',
  actionLabel: '恢复默认布局',
  actionHref: '',
}

/**
 * 热榜全空的成因：从没抓过 vs 抓过但失败且无缓存 vs 全过期下架。
 * 三态与「取数失败 null」互斥（线137 brief §1D）：null 是服务暂时
 * 不可用走诚实段，empty 是还没抓到，expired 是旧榜单超 48h 已下架。
 */
type HotlistEmptyVariant = 'never-fetched' | 'fetch-failed' | 'expired'

interface HotlistEmptySourceInput {
  status: 'ok' | 'stale' | 'empty' | 'expired'
  items: readonly unknown[]
}

export interface HotlistEmptyInput {
  sources: readonly HotlistEmptySourceInput[]
}

/**
 * 判定全网热榜是否处于「全空」态。
 *
 * 返回 null = 不是空态：中枢不可达（null，是失败）、或任一源已有条目。
 * 全空时再分两种成因——全是 empty（从没抓过）才是首访空白；只要有
 * 一个源不是 empty，说明抓取跑过但失败且无缓存可顶，是失败不是「没数据」。
 */
export function hotlistEmptyVariant(
  hotlist: HotlistEmptyInput | null,
): HotlistEmptyVariant | null {
  if (!hotlist) return null
  if (hotlist.sources.length === 0) return 'never-fetched'
  if (hotlist.sources.some((s) => s.items.length > 0)) return null
  if (hotlist.sources.every((s) => s.status === 'empty')) return 'never-fetched'
  // 有过期源且无 stale：全过期下架（混 empty 是个别源从未抓到，不改判）
  if (
    hotlist.sources.some((s) => s.status === 'expired') &&
    !hotlist.sources.some((s) => s.status === 'stale')
  ) {
    return 'expired'
  }
  return 'fetch-failed'
}

/** 热榜全空态的 What/Why/Next 文案（两种成因各一套，失败不说成「没数据」） */
export function hotlistAllEmptyCopy(variant: HotlistEmptyVariant): EmptyStateCopy {
  if (variant === 'expired') {
    return {
      title: '全网热榜旧缓存已过期',
      why: '各平台榜单超过 48 小时没有刷新成功，旧条目已下架不再展示，避免误读成今日热榜——不是本站没有热榜。',
      next: '先看站内热度榜，稍后再回来看看。',
      actionLabel: '先看站内热度榜',
      actionHref: '/hot',
    }
  }
  if (variant === 'fetch-failed') {
    return {
      title: '全网热榜这次没能取回数据',
      why: '各平台抓取都失败了，而且之前没有成功的缓存可以顶上，所以这里是空的——不是本站没有热榜。',
      next: '先看站内热度榜，稍后再回来看看。',
      actionLabel: '先看站内热度榜',
      actionHref: '/hot',
    }
  }
  return {
    title: '全网热榜还在等第一次抓取',
    why: '热榜每小时从各平台抓一次；到现在还没成功抓到过一次，第一轮抓取还没完成，所以这里暂时是空的——不是坏了，也不是你操作错了。',
    next: '站内热度榜一直有内容，先去那里看看；过一会儿再回来，全网热榜就有了。',
    actionLabel: '先看站内热度榜',
    actionHref: '/hot',
  }
}

/** 单个热榜源的空体：为什么空 + 去源站看实时热搜的出口 */
export function hotlistSourceEmptyCopy(source: {
  status: 'ok' | 'stale' | 'empty' | 'expired'
  name: string
}): { why: string; actionLabel: string } {
  return {
    why:
      source.status === 'expired'
        ? '旧榜单已过期不再展示，避免误读成今日热榜。'
        : source.status === 'empty'
        ? '首次抓取按小时跑，跑完这里就有内容了。'
        : source.status === 'stale'
          // 路由口径（apps/api/src/routes/hotlist.ts）：stale 要求 items.length > 0，
          // 即 stale 源永远有条目、永远走不到这个空分支；本分支只是防御性兜底，
          // 文案必须与口径一致——stale 有旧缓存可显示，绝不能写成「没有旧缓存」。
          ? '这次没抓到，下面是旧缓存。'
          : '这个源暂时没有条目。',
    actionLabel: `去${source.name}看实时热搜`,
  }
}

/**
 * 全空态「六源状态」列表里的每源状态词（只在全空态下用：此时每源都无条目）。
 * empty = 从没抓到过；stale = 上次抓取失败且无缓存可顶（路由口径下 stale
 * 本应有条目，全空态里出现即防御分支）；ok 按路由要求 items.length > 0、
 * 在全空态下不可达，兜底同样显示「暂无数据」（本行本就无条目可出）。
 */
export function hotlistSourceStatusLabel(status: 'ok' | 'stale' | 'empty' | 'expired'): string {
  if (status === 'expired') return '已过期'
  if (status === 'stale') return '抓取失败'
  return '暂无数据'
}

/**
 * 首页分类区空态的判定（SPEC-首访信任 §4「文案红律」/ AC-3.1a）。
 *
 * 三种状态必须可区分，禁止用一句「暂无匹配站点」概括一切：
 *   - `'none'`       不渲染空态：有分类，**或**正处于降级态（降级时数据没来，
 *                    不是用户隐藏也不是真空库——只能由降级条解释，空态文案
 *                    不得作为唯一解释。降级 + 空分类同时发生 ⇒ 只保留降级条）。
 *   - `'hidden-all'` 用户把分类全隐藏了 → 「当前所有分类已被隐藏」+ 恢复钮。
 *   - `'empty-all'`  没隐藏但工作台下无匹配 → 「…或工作台下暂无匹配站点」+ 查看全部。
 *
 * 为什么抽成纯函数：`vitest.config.ts:75` 是 `environment: "node"`、无 jsdom
 * （SPEC §6.5①），`NavigationContent` 是一整个客户端页渲染不了。判定本身是
 * 无副作用的三元映射，抽出来就能在 node 里逐格断言真值表。
 *
 * 注意（如实记录）：本函数目前**尚未被** `navigation-content.tsx` 调用——那里
 * 仍是等价的内联条件 `{!degradedCatalog && sortedCategories.length === 0 && (…)}`
 * 加 `allCategoriesHidden` 三目。接线属于改生产源码，不在测试职责内。因此本函数
 * 与源码内联实现的一致性由 `test/first-visit-trust.test.ts` 的源码守卫同步钉住：
 * 两者一起漂移才会红，只改一边就会红——这是本文件在此处的唯一意义。
 */
type HomeCategoryEmptyKind = 'none' | 'hidden-all' | 'empty-all'

interface HomeCategoryEmptyInput {
  /** 服务端导航目录降级（loadNavigationCatalog().degraded） */
  degradedCatalog: boolean
  /** 当前工作台下可见分类数（sortedCategories.length） */
  sortedCategoriesLength: number
  /** 用户的隐藏掩码是否已吃掉全部分类（allCategoriesHidden） */
  allCategoriesHidden: boolean
}

/**
 * 判定首页分类空态类型：降级或有分类时不展示空态；全隐藏返回 hidden-all，否则 empty-all。
 * @param input 空态判定输入（是否降级、分类数、是否全隐藏）
 * @returns 空态类型
 */
export function homeCategoryEmptyKind(input: HomeCategoryEmptyInput): HomeCategoryEmptyKind {
  const { degradedCatalog, sortedCategoriesLength, allCategoriesHidden } = input
  // 降级优先：降级时「分类为空」不代表真空，必须交给降级条解释
  if (degradedCatalog) return 'none'
  if (sortedCategoriesLength > 0) return 'none'
  return allCategoriesHidden ? 'hidden-all' : 'empty-all'
}

/** 空态主文案（与 navigation-content.tsx 内联文案逐字一致，见上面的说明） */
export function homeCategoryEmptyCopy(kind: HomeCategoryEmptyKind): string | null {
  if (kind === 'hidden-all') return '当前所有分类已被隐藏'
  if (kind === 'empty-all') return '当前所有分类已被隐藏或工作台下暂无匹配站点'
  return null
}

/**
 * 全 stale 页级过期横幅文案（W4 第一步）：整榜在显示旧缓存时，写明最近一次
 * 成功抓取的相对时间（generatedAt 经 formatFreshness 算出，与各列副行同口径），
 * 不谎称实时。generatedAt 为 null 时不编造时间，明说时间未知。
 */
export function hotlistAllStaleBannerCopy(
  generatedAt: number | null,
  now: number = Date.now(),
): string {
  const fresh = formatFreshness(generatedAt, now)
  const when = fresh === null ? '上次成功抓取时间未知' : `最近一次成功抓取是 ${fresh}`
  return `全网热榜正在显示旧缓存：${when}，此后刷新已停滞或抓取失败。下面的榜单是旧内容，请以各源官方榜单或站内热度榜为准。`
}

/**
 * 502 诚实段文案（线137 brief §1D）：简报本体在、热榜取数失败
 * （hotlist=null）时明示，不再整段静默消失。与全空 empty、全过期
 * expired 三态互斥：这是「服务暂时不可用」，不是没有热榜、也不是
 * 旧缓存过期。失败不长缓存由 loadHotlistCached 抛错不进缓存保证。
 */
export function hotlistFetchFailedCopy(): EmptyStateCopy {
  return {
    title: '全网热榜这次没能取回',
    why: '这次没能取回（服务暂时不可用），不是本站没有热榜。',
    next: '稍后再来看看，先去站内热度榜。',
    actionLabel: '先看站内热度榜',
    actionHref: '/hot',
  }
}
