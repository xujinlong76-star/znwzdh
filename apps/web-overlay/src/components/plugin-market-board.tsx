'use client'

/**
 * 插件市场首页的客户端岛（hero + 筛选 + 插件卡片网格 + 弹窗）。
 *
 * 为什么拆（Batch E，2026-10-21）：插件卡片的 `/marketplace/{slug}` 内链
 * 必须进 **SSR HTML**。改版前整页是客户端组件、useEffect 取数，link-graph
 * 实测当时 64 个插件详情页 100% 孤岛。现在服务端 page 取数经 props 下发，
 * 首帧渲染即 SSR（与 tags / collections 家族同构）。
 *
 * 三种插件形态（全部为声明式 JSON，经 @navhub/core 契约校验，零任意代码执行）：
 *   - site-pack        网站包：站点 + 分类 + 标签
 *   - workspace-preset 工作台预设：Bento 看板与模块组合
 *   - theme            主题：强调色 + 设计 token
 *
 * 数据统一走 /api/hub BFF（见 lib/navhub-api.ts），中枢不可用时降级提示 + 重试。
 * 卡片与安装确认弹窗复用 components/plugins/**（与详情页同一套交互）：
 * 列表页不挂载工作台状态机，workspace-preset 确认后暂存，由 /custom 画布消费。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { HubDegradedNotice } from '@/components/hub-degraded-notice'
import { describeDegrade, type DegradeNotice } from '@/lib/degrade'
import { fetchMarketplaceCards } from '@/lib/navhub-api/plugins'
import { projectMarketplaceRankRow, type MarketplaceCard, type MarketplaceRankRow } from '@/lib/plugins/marketplace-card'
import { getIdentity } from '@/lib/identity'
import { useLatestAbortController } from '@/lib/use-abort-signal'
import { PluginCard } from '@/components/plugins/plugin-card'
import { MarketplaceLoadError } from '@/components/marketplace-load-error'
import { applyMarketplaceListLoad, mergeSilentSync, shouldSilentSyncFirstLoad, type MarketplaceFilterSet, type MarketplaceListSnapshot } from '@/lib/plugins/marketplace-load-state'
import dynamic from 'next/dynamic'

const MarketplaceInstallDialog = dynamic(
  () => import('@/components/plugins/marketplace-install-dialog').then((m) => m.MarketplaceInstallDialog),
  { ssr: false }
)
const PluginTapsModal = dynamic(
  () => import('@/components/plugins/plugin-taps-modal').then((m) => m.PluginTapsModal),
  { ssr: false }
)
const AiPluginStudioModal = dynamic(
  () => import('@/components/plugins/ai-plugin-studio-modal').then((m) => m.AiPluginStudioModal),
  { ssr: false }
)
const MarketplaceLocalPacksSection = dynamic(
  () => import('@/components/plugins/marketplace-local-packs-section').then((m) => m.MarketplaceLocalPacksSection),
  { ssr: false, loading: () => null }
)
import { stageWorkspacePreset } from '@/lib/plugins/preset-staging'
import { rankingMetric } from '@/lib/plugins/marketplace-rankings'
import {
  COUNT_SORTS,
  DEFAULT_MARKETPLACE_SORT,
  buildMarketplaceQuery,
  countSortDegenerateKind,
  marketplaceSortLabel,
  marketplaceKindLabel,
  parseMarketplaceFilters,
  type CountSortDegenerateKind,
  type MarketplaceSort,
} from '@/lib/plugins/marketplace-filters'
import {
  ArrowLeft,
  Crown,
  Flame,
  Loader2,
  PackageCheck,
  Radio,
  Search,
  Sparkles,
  Star,
  Store,
  TrendingUp,
  Upload,
  UserRound,
  X,
} from 'lucide-react'

const PAGE_SIZE = 24

// P2-8：hero 6 按钮是 shadcn Button，基底自带 focus-visible:outline-none，
// 会盖掉 globals.css 里 :focus-visible 的 2px solid 焦点框（WCAG 2.4.7，
// Tab 到这 6 个最显眼的入口时键盘用户看不见焦点）。这里显式补回与跳链 /
// 胶囊一致的 solid 2px 焦点框；经 twMerge（cn）实测，outline-solid 会把
// 基底的 outline-none 从最终 class 里合并掉，不是简单叠加。
const HERO_BUTTON_FOCUS_VISIBLE =
  'focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2'

// 排序退化注明文案：按退化键分四档，只说当前列表里该排序自己的键。
// install/star/review 各只提一键；trending 的键是四项全 0 才注明，故四项并提。
const SORT_DEGENERATE_NOTE: Record<CountSortDegenerateKind, string> = {
  install: '当前列表中安装量均为 0，安装最多排序结果与最新发布一致',
  star: '当前列表中星标均为 0，星标最多排序结果与最新发布一致',
  review: '当前列表中评价均为 0，评分排序结果与最新发布一致',
  trending: '当前列表中安装量、星标、评价与举报均为 0，飙升排序结果与最新发布一致',
}

// 专题胶囊的 q 必须在种子数据上命中 > 0（listPlugins 按名称 / 简介 / slug / 清单
// 内容子串匹配；命中数为 0 的胶囊点开即空列表，是死入口）。守卫见 apps/api/test/seed-plugins.test.ts
// 「专题胶囊」describe；改 q 前先实测命中数。2026-11-17 B 批复核：q '武器库' 实测 0 命中
// （只剩 2026-11-15 已卸载网址包「前端武器库」的名字残留），改为 '极客'（实测 13 命中）。
// 热门标签：种子目录真实存在的标签（R2A-2）。旧 7 枚是写死文案，在种子里
// 根本不存在，点开全部返回 0；现每枚都命中真实插件，点击走 q='#tag' 的真实标签查询（R2A-1）。
// 标签云与 0 结果空态共用同一份，避免两处各写一套 drift。
const HOT_TAGS = ['主题', '组合包', '深色', '工作台', '搜索', 'AI', '生活'] as const

interface PluginMarketBoardProps {
  /** 服务端取的默认视图主列表；null = 服务端没取到，挂载后由既有 effect 客户端取数 */
  initialItems: MarketplaceCard[] | null
  initialTotal: number
  /** 服务端从地址栏解析出的初始搜索词：SSR 首帧即写进搜索框，禁用 JS
   * 也能看到当前筛选；同时是非受控输入的 defaultValue，避免水合前后不一致 */
  initialQ?: string
  /** 服务端地址栏初始类型/排序/星标，SSR 首帧选中态与 URL 一致（深测 1217） */
  initialKind?: string; initialSort?: MarketplaceSort; initialStarred?: boolean
  /** URL 无效 kind 原值（深测 1223 N3）：非空时空态显示、不取全量，用户改选类型后清除 */
  initialInvalidKind?: string
  /** 无筛选时的精选与三榜（服务端预取；null = 未取） */
  initialFeatured: MarketplaceCard[] | null
  initialRankings: {
    popular: MarketplaceRankRow[]
    rating: MarketplaceRankRow[]
    fresh: MarketplaceRankRow[]
  } | null
}

/**
 * 插件市场主板：插件列表、类型与搜索筛选、星标筛选、三榜排行与加载更多。
 * 筛选只改写地址栏（replaceState），刷新后仍能还原条件；取数失败不写空兜底。
 * @param initialItems 服务端直出的首屏插件
 * @param initialTotal 插件总数
 * @param initialFeatured 精选插件
 * @param initialRankings 各榜单排行
 * @param initialQ 初始搜索词
 * @returns 插件市场整页
 */
export function PluginMarketBoard({
  initialItems,
  initialTotal,
  initialFeatured,
  initialRankings,
  initialQ = '',
  initialKind = '',
  initialSort = DEFAULT_MARKETPLACE_SORT,
  initialStarred = false,
  initialInvalidKind = '',
}: PluginMarketBoardProps) {
  const router = useRouter()
  const identity = useMemo(() => getIdentity(), [])
  // 列表三态（loading / error / empty）共用一份快照：取数失败时不写空兜底
  // （见 applyMarketplaceListLoad），首屏失败改立 loadFailed，由失败态接管列表区。
  const [list, setList] = useState<MarketplaceListSnapshot<MarketplaceCard>>({
    items: initialItems ?? [],
    total: initialTotal,
    loadFailed: false,
  })
  // 服务端给了数据就不进骨架屏（SSR 直出卡片）；没给才 loading
  const [loading, setLoading] = useState(initialItems === null)
  const [loadingMore, setLoadingMore] = useState(false)
  // 本地可见数：SSR 全量直出保 SEO 内链，手机端先露 24 张、点加载更多再展开
  // （2026-12-12 实测 77 个一页全出无分页）。筛选变化时在 load 入口重置。
  const [visibleCount, setVisibleCount] = useState(24)
  const [notice, setNotice] = useState<DegradeNotice | null>(null)
  const [kind, setKind] = useState(initialKind)
  const [invalidKind, setInvalidKind] = useState(initialInvalidKind)
  const [sort, setSort] = useState<MarketplaceSort>(initialSort)
  // 星标筛选（F-2）：只看调用方已星标的插件，走 /api/plugins?starred=true，
  // 与地址栏 ?starred=1 双向同步；无身份时服务端返回空页，不退回全量。
  const [starredOnly, setStarredOnly] = useState(initialStarred)
  const [qInput, setQInput] = useState(initialQ)
  // 搜索框是非受控输入（defaultValue + ref）：受控输入在水合时会把水合前
  // 用户已敲进框里的文字按 state（''）抹掉，回车也因处理器尚未挂载而丢失，
  // 导致「输入了、回车了，地址栏却没有 ?q=」。非受控输入的水合不碰 DOM 值，
  // 程序化改值（清空/标签/专题/地址栏同步）统一走 setSearchInput 写回 DOM。
  const searchInputRef = useRef<HTMLInputElement>(null)
  const setSearchInput = useCallback((value: string) => {
    setQInput(value)
    if (searchInputRef.current) searchInputRef.current.value = value
  }, [])
  // 两份查询串：qInput 跟着输入法即时走，q 是 150ms 防抖后的生效值。
  // 声明顺序很关键——activeTopicId 会立刻读 q，把 q 放到后面就是 TDZ
  // （ReferenceError: Cannot access 'q' before initialization，整页被 error boundary 接走）。
  const [q, setQ] = useState(initialQ)

  useEffect(() => {
    const timer = setTimeout(() => {
      setQ(qInput.trim())
    }, 150)
    return () => clearTimeout(timer)
  }, [qInput])

  const activeTopicId = useMemo(
    () => (starredOnly ? '' : resolveActiveTopicId(kind, q, sort)),
    [kind, q, sort, starredOnly],
  )

  const [filtersReady, setFiltersReady] = useState(false)
  const [reloadToken, setReloadToken] = useState(0)

  // 星标/安装补丁世代守卫：patchItem 只在卡片切换成功后触发，比任何在途
  // load() 的快照都新；旧快照落地时须把已补丁条目写回新值，否则旧 starred
  // 经卡片 prop 同步 effect 把刚切换的状态翻回去（与详情页 loadDetail
  // 同款竞态）。只覆盖“补丁晚于快照发出”的条目：补丁早于快照发出的，
  // 快照本身已含服务端新值，不覆盖、不挡跨端改动。
  // 每条补丁附带 patchSeq 按 slug 记世代；合并只写回 starred/starCount/
  // installed/installedVersion/installCount 五个补丁字段，其余字段留快照新值。
  const patchedItemsRef = useRef(new Map<string, { item: MarketplaceCard; seq: number }>())
  const patchSeqRef = useRef(0)
  const overlayPatched = useCallback((items: MarketplaceCard[], patchSeqAtIssue: number): MarketplaceCard[] => {
    if (patchSeqAtIssue === patchSeqRef.current) return items
    const patched = patchedItemsRef.current
    if (patched.size === 0) return items
    let changed = false
    const next = items.map((p) => {
      const entry = patched.get(p.slug)
      if (!entry || entry.seq <= patchSeqAtIssue) return p
      changed = true
      const u = entry.item
      return { ...p, starred: u.starred, starCount: u.starCount, installed: u.installed, installedVersion: u.installedVersion, installCount: u.installCount }
    })
    return changed ? next : items
  }, [])
  const [installSelection, setInstallSelection] = useState<{ card: MarketplaceCard; mode: 'install' | 'uninstall' | 'upgrade' } | null>(null)
  const handleOpenInstallModal = useCallback(
    (card: MarketplaceCard, mode: 'install' | 'uninstall' | 'upgrade' = 'install') => setInstallSelection({ card, mode }),
    [],
  )
  const [tapsModalOpen, setTapsModalOpen] = useState(false)
  const [studioOpen, setStudioOpen] = useState(false)
  const [featured, setFeatured] = useState<MarketplaceCard[]>(initialFeatured ?? [])
  const [rankings, setRankings] = useState<{
    popular: MarketplaceRankRow[]
    rating: MarketplaceRankRow[]
    fresh: MarketplaceRankRow[]
  }>(initialRankings ?? { popular: [], rating: [], fresh: [] })

  // 0 结果空态的相关插件（K18）：有筛选且 0 命中时取 3 个热门插件作下一步；
  // 取数失败静默为空，不挡主空态。
  const [related, setRelated] = useState<MarketplaceCard[]>([])

  // 首帧筛选快照（地址栏解析值）：首载静默同步只在筛选未变时成立，
  // 用户抢在首载 effect 前改了筛选就必须走替换加载（见
  // shouldSilentSyncFirstLoad）。popstate 不更新快照——后退/前进是
  // 新的筛选意图，同样不该被静默合并吞掉。
  const initialFiltersRef = useRef<MarketplaceFilterSet | null>(null)
  // 最新筛选（每次渲染刷新）：在途静默同步落地时凭此识别筛选是否已变，
  // 变了就丢弃静默结果——否则它会把总数改回未筛选口径（列表已是筛选
  // 结果、计数却说「共 4 个」）。
  const latestFiltersRef = useRef<MarketplaceFilterSet>({ kind, q, sort, starred: starredOnly })
  latestFiltersRef.current = { kind, q, sort, starred: starredOnly }

  // 统一搜索会深链到 /marketplace?q=...，首次进入必须先从地址栏恢复筛选；
  // 监听 popstate 让浏览器前进/后退也能回到同一组条件。
  useEffect(() => {
    // 把地址栏筛选条件同步到 state；首次挂载认领水合前用户已敲进搜索框的文字
    const syncFromUrl = (adoptDomValue: boolean) => {
      const parsed = parseMarketplaceFilters(window.location.search)
      if (adoptDomValue && initialFiltersRef.current === null) {
        initialFiltersRef.current = {
          kind: parsed.kind,
          q: parsed.q,
          sort: parsed.sort,
          starred: parsed.starred,
        }
      }
      // 先读 DOM 再覆盖：水合前用户敲的字还留在框里，setSearchInput 会按
      // 地址栏把它覆盖掉，读晚了就再也拿不回来（实测：读在覆盖后恒为 ''）。
      const domValue = adoptDomValue ? (searchInputRef.current?.value.trim() ?? '') : ''
      setKind(parsed.kind)
      setInvalidKind(parsed.invalidKind ?? '')
      setQ(parsed.q)
      setSearchInput(parsed.q)
      setSort(parsed.sort)
      setStarredOnly(parsed.starred)
      // 水合前用户已敲进框里的文字不会进 state（处理器尚未挂载），但非受控
      // 输入的 DOM 值还留着：首次挂载认领它（用户最新意图优先于地址栏），
      // 否则水合一完成文字就被地址栏同步抹掉。popstate 不认领——后退/前进
      // 必须回到地址栏那组条件，框里残留的旧文字不能反客为主。
      if (domValue && domValue !== parsed.q) {
        setSearchInput(domValue)
        setQ(domValue)
      }
    }
    syncFromUrl(true)
    setFiltersReady(true)
    // 浏览器前进/后退时按地址栏重新同步筛选，不认领输入框残留的旧文字
    const onPopState = () => syncFromUrl(false)
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [setSearchInput])

  // 筛选变化只改写地址栏（replaceState），避免每次输入都触发一次服务端导航；
  // 刷新/复制链接后仍能还原条件。默认排序不落参数，保持 /marketplace 干净。
  useEffect(() => {
    if (!filtersReady) return
    const next =
      window.location.pathname +
      buildMarketplaceQuery({ kind, invalidKind, q, sort, starred: starredOnly }) +
      window.location.hash
    const current = window.location.pathname + window.location.search + window.location.hash
    if (next !== current) {
      window.history.replaceState(window.history.state, '', next)
    }
  }, [filtersReady, kind, invalidKind, q, sort, starredOnly])

  // 新一轮 load 先掐断上一轮在途请求，旧结果不许覆盖新一轮列表
  const nextLoadController = useLatestAbortController()

  const load = useCallback(
    async (offset: number, append: boolean, silent = false) => {
      // 无效 kind：空态由页面提示承接，绝不取全量冒充筛选结果（深测 1223 N3）
      if (invalidKind) { setList({ items: [], total: 0, loadFailed: false }); setLoading(false); return }
      const ctrl = nextLoadController()
      // 记下发出时的补丁世代：resolve 时若有卡片补丁晚于此次发出，旧快照不得覆盖已补丁条目（见 overlayPatched）
      const patchSeqAtIssue = patchSeqRef.current
      if (!silent) {
        if (append) setLoadingMore(true)
        else setLoading(true)
        if (!append) { setNotice(null); setVisibleCount(24) }
      }
      let failed = false
      // 取数降级时记失败并提示；静默同步不弹提示
      const onDegraded = (error: unknown) => {
        failed = true
        if (!silent) setNotice(describeDegrade(error, '插件市场'))
      }
      const res = await fetchMarketplaceCards(
        {
          kind: kind || undefined,
          q: q || undefined,
          sort,
          starred: starredOnly || undefined,
          // 静默同步要覆盖 SSR 已种的全量（默认 77 项），只取 24 项会让
          // 25 项之后的已装/星标态永远补不上；上限 100 是 /api/plugins
          // 的服务端硬限制，超了会被静默截断，合并仍只写回取回的部分。
          limit: silent ? Math.max(PAGE_SIZE, initialItems?.length ?? 0) : PAGE_SIZE,
          offset,
        }, onDegraded, ctrl.signal)
      if (ctrl.signal.aborted) return // 已被新一轮 load 取消：整段丢弃，loading 态归新一轮管
      // 追加页失败时 res 是降级兜底（items 空、total 0），不能拿它覆盖现有状态：
      // 一次瞬间故障会把「共 N 个」改成 0、加载更多按钮随之消失，后面的页再也到不了，
      // 而列表里明明还留着前面那些插件。失败就保持原样，让用户重试。
      // 静默同步失败同理：不能用空兜底把 SSR 首帧抹掉。
      // 首屏失败同理：不写空兜底，改立 loadFailed，由失败态接管列表区（P1-2）。
      // 静默成功走合并（silentMerge）而非替换：SSR 已种全量，替换会把列表
      // 闪成一页（83→30 张卡），且与水合抢跑会抛 React #418。
      setList((prev) => {
        // 静默同步在途时筛选已变：这份结果是旧筛选口径，丢弃（筛选
        // 变化自己会触发替换加载），否则总数会被改回未筛选口径。
        if (
          silent &&
          !shouldSilentSyncFirstLoad(
            { kind, q, sort, starred: starredOnly },
            latestFiltersRef.current,
          )
        ) {
          return prev
        }
        const next = applyMarketplaceListLoad(prev, res, { failed, append, silent, silentMerge: mergeSilentSync })
        const items = overlayPatched(next.items, patchSeqAtIssue)
        return items === next.items ? next : { ...next, items }
      })
      if (!silent) { if (append) setLoadingMore(false); else setLoading(false) }
    },
    [kind, invalidKind, q, sort, starredOnly, overlayPatched, initialItems, nextLoadController],
  )

  // 首帧用服务端数据，但 SSR 拿不到浏览器的匿名身份：挂载后静默重取一次
  // （带身份），只补已装/星标态，不动 loading、不闪骨架——否则刷新后装过
  // 的插件又显示「安装」。无服务端数据时走正常加载（骨架 + 失败提示）。
  // 筛选/排序/搜索变化会改 load 身份触发重取，reloadToken 同理。
  const skipFirstLoad = useRef(initialItems !== null)

  useEffect(() => {
    if (!filtersReady) return
    if (skipFirstLoad.current) {
      skipFirstLoad.current = false
      // 静默同步只补身份态，前提是 SSR 种子与当前筛选一致；用户抢在
      // 首载前改了筛选（移动端冷启动点选类型实测），合并语义会把
      // 筛选结果吞掉、列表停在未筛选种子上，必须改走替换加载。
      const silent = shouldSilentSyncFirstLoad(initialFiltersRef.current, {
        kind,
        q,
        sort,
        starred: starredOnly,
      })
      void load(0, false, silent)
      return
    }
    void load(0, false)
  }, [load, filtersReady, reloadToken])

  const reload = useCallback(() => setReloadToken((n) => n + 1), [])

  const resetFilters = useCallback(() => {
    setInvalidKind('')
    setKind('')
    setQ('')
    setSearchInput('')
    setSort(DEFAULT_MARKETPLACE_SORT)
    setStarredOnly(false)
  }, [setSearchInput])

  const clearSearch = useCallback(() => {
    setQ('')
    setSearchInput('')
  }, [setSearchInput])

  const patchItem = useCallback((updated: MarketplaceCard) => {
    // 记下补丁并递增世代：在途 load() 的旧快照落地时凭此识别、不得覆盖。
    patchSeqRef.current += 1
    patchedItemsRef.current.set(updated.slug, { item: updated, seq: patchSeqRef.current })
    setList((prev) => ({
      ...prev,
      items: prev.items.map((p) => (p.slug === updated.slug ? { ...p, ...updated } : p)),
    }))
    setFeatured((prev) => prev.map((p) => (p.slug === updated.slug ? { ...p, ...updated } : p)))
    setRelated((prev) => prev.map((p) => (p.slug === updated.slug ? { ...p, ...updated } : p)))
  }, [])

  const hasFilter = Boolean(q || kind || starredOnly)
  // 空态含非默认排序（深测 1217）；hasFilter 不扩，它还管榜单显隐与退化注明
  const hasFilterOrSort = hasFilter || sort !== DEFAULT_MARKETPLACE_SORT

  // 计数型排序退化判定：只说当前列表里该排序自己的键——:3001 实测安装 2 次、星标 2 次、
  // 只有评价为 0，旧文案「安装量、星标与评价均为 0」在筛选视图里是假话；
  // 「当前列表」而非「当前插件」，避免把子集结论读成全 catalog 口径
  // （筛选视图出现、清空后消失、全量列表从不出现，皆因各列表的键值本就不同）。
  // 市场本身为空（0 插件、无筛选）时计数型排序同样无从分化——默认 trending
  // 实际等同最新发布，也要注明，不让 0 插件环境的排序含义悬空（P3-9）。
  // 有筛选的 0 命中不注明：那是筛选无匹配，不是市场为空，排序口径与此无关。
  const sortDegenerateKind = useMemo(() => {
    const kind = countSortDegenerateKind(sort, list.items)
    if (kind) return kind
    if (list.items.length === 0 && list.total === 0 && !hasFilter && COUNT_SORTS.includes(sort)) {
      // 空市场无已加载项可判定：按排序自己的键注明。
      if (sort === 'popular') return 'install'
      if (sort === 'stars') return 'star'
      if (sort === 'rating') return 'review'
      return 'trending'
    }
    return null
  }, [sort, list.items, list.total, hasFilter])

  // 精选与三榜只在“无筛选”时加载：避免与主列表抢请求，也避免筛选后仍显示无关推荐
  // 首帧同样要静默同步一次（SSR 数据没有身份，精选卡片的已装态同理会丢）；
  // 等地址栏筛选解析完（filtersReady）再取，避免带错筛选条件白跑一趟。
  useEffect(() => {
    if (!filtersReady || hasFilter) return
    const ctrl = new AbortController()
    const patchSeqAtIssue = patchSeqRef.current
    void Promise.all([
      fetchMarketplaceCards({ featured: true, sort: 'featured', limit: 6 }, undefined, ctrl.signal),
      fetchMarketplaceCards({ sort: 'popular', limit: 5 }, undefined, ctrl.signal),
      fetchMarketplaceCards({ sort: 'rating', limit: 5 }, undefined, ctrl.signal),
      fetchMarketplaceCards({ sort: 'new', limit: 5 }, undefined, ctrl.signal),
    ]).then(([f, popular, rating, fresh]) => {
      if (ctrl.signal.aborted) return
      // 精选卡片同样走 patchItem：切换后落地的旧快照不得覆盖已补丁条目。
      setFeatured(overlayPatched(f.items, patchSeqAtIssue))
      setRankings({ popular: popular.items.map(projectMarketplaceRankRow), rating: rating.items.map(projectMarketplaceRankRow), fresh: fresh.items.map(projectMarketplaceRankRow) })
    })
    return () => {
      ctrl.abort()
    }
  }, [filtersReady, hasFilter, reloadToken, overlayPatched])

  // K18：0 结果空态的相关插件。只在「有筛选、已取完、0 命中、非星标视图」时取，
  // 星标空态（「你还没有星标任何插件」）不需要「相关插件」这条路。
  useEffect(() => {
    if (!filtersReady || loading || list.loadFailed || list.items.length > 0 || !hasFilter || starredOnly) {
      setRelated([])
      return
    }
    const ctrl = new AbortController()
    const patchSeqAtIssue = patchSeqRef.current
    void fetchMarketplaceCards({ sort: 'popular', limit: 3 }, undefined, ctrl.signal)
      .then((res) => {
        // 相关卡片同样走 patchItem：切换后落地的旧快照不得覆盖已补丁条目。
        if (!ctrl.signal.aborted) setRelated(overlayPatched(res.items.slice(0, 3), patchSeqAtIssue))
      })
      .catch(() => {
        // 建议位取数失败静默为空，不挡主空态
      })
    return () => {
      ctrl.abort()
    }
  }, [filtersReady, loading, list.items.length, list.loadFailed, hasFilter, starredOnly, overlayPatched])

  // 榜单标题去括号后缀：括号前至少 4 字才截断，否则保留原名
  function cleanLeaderboardTitle(name: string): string {
    const match = name.match(/^([^\(（]+)[\(（]/)
    if (match && match[1].trim().length >= 4) {
      return match[1].trim()
    }
    return name
  }

  const rankingGroups = [
    {
      key: 'popular' as const,
      title: '安装榜',
      icon: TrendingUp,
      metric: (p: MarketplaceRankRow) => rankingMetric('popular', p),
    },
    {
      key: 'rating' as const,
      title: '口碑榜',
      icon: Star,
      metric: (p: MarketplaceRankRow) => rankingMetric('rating', p),
    },
    {
      key: 'fresh' as const,
      title: '新作榜',
      icon: Sparkles,
      metric: (p: MarketplaceRankRow) => rankingMetric('fresh', p),
    },
  ]

  // 点专题胶囊：切到对应筛选并退出星标筛选，「全部插件」回到默认排序
  const handleTopicClick = (topic: typeof TOPIC_COLLECTIONS[number]) => {
    setInvalidKind('')
    // 专题是通用视图：切专题即退出星标筛选
    setStarredOnly(false)
    if (topic.id === 'all') {
      setKind('')
      setQ('')
      setSearchInput('')
      // P2-14：「全部插件」承诺无筛选，应回真正的默认视图（trending，
      // DEFAULT_MARKETPLACE_SORT）；旧代码切到 popular 后 URL 带 ?sort=popular，
      // 且胶囊再也回不到默认视图。默认排序不落参数，地址栏保持干净。
      setSort(DEFAULT_MARKETPLACE_SORT)
    } else if (topic.id === 'trending') {
      setKind('')
      setQ('')
      setSearchInput('')
      setSort('trending')
    } else {
      if ('kind' in topic && topic.kind) setKind(topic.kind)
      else setKind('')
      if ('q' in topic && topic.q) {
        setQ(topic.q)
        setSearchInput(topic.q)
      } else {
        setQ('')
        setSearchInput('')
      }
      setSort('sort' in topic && typeof topic.sort === 'string' ? (topic.sort as MarketplaceSort) : DEFAULT_MARKETPLACE_SORT)
    }
  }

  return (
    <>
      {/* 外层 Container/div/Breadcrumbs/Footer 由服务端壳提供（page.tsx）；
          本岛只产出内容流（hero/筛选/网格/弹窗），保持 space-y 兄弟节奏 */}
        {/* 顶部展板 */}
        {/* P2-15：移动端 hero 折叠/精简。390×844 实测 hero 底部 y=610，搜索框被挤到
            y=695（首屏外）。6 按钮在移动端改横滑一行（3 行 → 1 行）、胶囊改横滑
            一行（约 3 行 → 1 行）、内边距收紧，约省 130px，搜索框回到首屏内；
            ≥sm 恢复原 3 列网格与换行胶囊，桌面布局不动。 */}
        <div className="relative overflow-hidden rounded-2xl border border-border/70 glass-surface market-hero p-3 sm:p-7 shadow-xs">
          {/* 装饰层：纯视觉，不拦截交互 */}
          <div aria-hidden className="pointer-events-none absolute -right-16 -top-24 h-64 w-64 rounded-full bg-primary/10 blur-3xl" />
          <div aria-hidden className="pointer-events-none absolute -left-24 top-24 h-48 w-48 rounded-full bg-sky-400/10 blur-3xl" />
          <Store aria-hidden className="pointer-events-none absolute right-5 top-5 hidden h-16 w-16 text-border/70 sm:block" strokeWidth={1} />
          <div className="flex items-center gap-2 mb-3">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors px-2.5 py-1 rounded-md bg-background/60 hover:bg-background border border-border/60"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>返回首页</span>
            </Link>
            <span className="text-border">/</span>
            <span className="text-xs text-primary font-medium flex items-center gap-1">
              <Store className="w-3.5 h-3.5" />
              插件市场
            </span>
          </div>
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">
            <div className="min-w-0 flex-1 max-w-3xl">
              <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-foreground">
                插件市场
              </h1>
              <p className="text-xs sm:text-sm text-muted-foreground mt-1.5 leading-relaxed">
                与社区互换收藏的网址包、工作台布局、主题与搜索引擎包。全部插件都是可读可审计的声明式 JSON，
                不含任何可执行代码；安装前可先看清单预览。
              </p>
            </div>
            <div
              role="group"
              aria-label="市场操作"
              className="flex gap-2 overflow-x-auto pb-1 shrink-0 sm:grid sm:grid-cols-3 sm:overflow-visible sm:pb-0 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden max-sm:[mask-image:linear-gradient(to_right,black_90%,transparent_100%)] pr-4 sm:pr-0"
            >
              <Button asChild size="sm" variant="outline" className={`h-8 gap-1.5 text-xs justify-center shrink-0 ${HERO_BUTTON_FOCUS_VISIBLE}`}>
                <Link href="/marketplace/installed">
                  <PackageCheck className="w-3.5 h-3.5 text-primary" />
                  <span>已安装管家</span>
                </Link>
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setTapsModalOpen(true)}
                title="扩展订阅源管理（类似 Homebrew Taps 第三方源）"
                aria-label="订阅源（Taps 订阅源）"
                className={`h-8 gap-1.5 text-xs justify-center shrink-0 border-indigo-500/30 text-indigo-700 dark:text-indigo-400 hover:bg-indigo-500/10 ${HERO_BUTTON_FOCUS_VISIBLE}`}
              >
                <Radio className="w-3.5 h-3.5" />
                <span>Taps 订阅源</span>
              </Button>
              <Button asChild size="sm" variant="outline" className={`h-8 gap-1.5 text-xs justify-center shrink-0 ${HERO_BUTTON_FOCUS_VISIBLE}`}>
                <Link href="/marketplace/import">
                  <Upload className="w-3.5 h-3.5" />
                  <span>导入插件文件</span>
                </Link>
              </Button>
              <Button asChild size="sm" variant="outline" className={`h-8 gap-1.5 text-xs justify-center shrink-0 ${HERO_BUTTON_FOCUS_VISIBLE}`}>
                <Link href="/marketplace/mine">
                  <UserRound className="w-3.5 h-3.5" />
                  <span>作者中心</span>
                </Link>
              </Button>
              <Button
                size="sm"
                onClick={() => setStudioOpen(true)}
                className={`h-8 gap-1.5 text-xs justify-center shrink-0 bg-gradient-to-r from-primary to-violet-600 hover:from-primary/90 hover:to-violet-700 text-primary-foreground font-medium shadow-xs ${HERO_BUTTON_FOCUS_VISIBLE}`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>✨ AI 生成插件</span>
              </Button>
              <Button asChild size="sm" variant="outline" className={`h-8 gap-1.5 text-xs justify-center shrink-0 border-primary/40 hover:bg-primary/5 text-primary font-medium ${HERO_BUTTON_FOCUS_VISIBLE}`}>
                <Link href="/marketplace/publish">
                  <span>发布插件</span>
                </Link>
              </Button>
            </div>
          </div>

          {/* 精选专题集胶囊：移动端横滑一行（P2-15 的一部分），≥sm 恢复换行 */}
          <div className="mt-5 pt-4 border-t border-border/50 flex flex-nowrap overflow-x-auto items-center gap-1.5 sm:flex-wrap sm:gap-2 sm:overflow-visible [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden max-sm:[mask-image:linear-gradient(to_right,black_90%,transparent_100%)] pr-4 sm:pr-0">
            <span className="text-xs text-muted-foreground flex items-center gap-1 mr-1 shrink-0">
              <Flame className="w-3 h-3 text-amber-500" />
              精选专题：
            </span>
            {TOPIC_COLLECTIONS.map((topic) => {
              const isTopicActive = activeTopicId === topic.id
              return (
                <button
                  key={topic.id}
                  type="button"
                  aria-pressed={isTopicActive}
                  onClick={() => handleTopicClick(topic)}
                  className={`px-2.5 py-1 rounded-full text-xs transition-all shrink-0 cursor-pointer ${
                    isTopicActive
                      ? 'bg-primary text-primary-foreground border border-primary font-semibold shadow-xs ring-2 ring-primary/20'
                      : 'bg-background/70 hover:bg-background text-muted-foreground hover:text-foreground border border-border/60 hover:border-border hover:-translate-y-px'
                  }`}
                >
                  {topic.id === 'trending' && sort === 'trending' && sortDegenerateKind === 'trending' ? '🕒 最新发布（暂无飙升数据）' : topic.title}
                </button>
              )
            })}
          </div>
        </div>

        {/* 筛选栏 */}
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border/60 bg-card/40 p-2 backdrop-blur-xs">
          <select
            aria-label="按类型筛选"
            className="h-9 sm:h-8 py-1.5 leading-normal rounded-md border border-border-strong bg-background px-2 text-base sm:text-sm"
            value={kind}
            onChange={(e) => { setInvalidKind(''); setKind(e.target.value) }}
          >
            <option value="">全部类型</option>
            {/* P2-13 曾因种子为 0 隐藏 site-pack；2026-12-12 手机端实测线上
                已有大量网站包却无此筛选项，加回（空列表有既有空态承接）。 */}
            <option value="site-pack">网站包</option>
            <option value="workspace-preset">工作台预设</option>
            <option value="theme">主题</option>
            <option value="search-pack">搜索引擎包</option>
            <option value="bundle">组合包</option>
          </select>
          <select
            aria-label="排序方式"
            className="h-9 sm:h-8 py-1.5 leading-normal rounded-md border border-border-strong bg-background px-2 text-base sm:text-sm"
            value={sort}
            onChange={(e) => setSort(e.target.value as MarketplaceSort)}
          >
            <option value="trending">{marketplaceSortLabel('trending', sort === 'trending' ? sortDegenerateKind : null)}</option>
            <option value="new">{marketplaceSortLabel('new', sort === 'new' ? sortDegenerateKind : null)}</option>
            <option value="popular">{marketplaceSortLabel('popular', sort === 'popular' ? sortDegenerateKind : null)}</option>
            <option value="stars">{marketplaceSortLabel('stars', sort === 'stars' ? sortDegenerateKind : null)}</option>
            <option value="rating">{marketplaceSortLabel('rating', sort === 'rating' ? sortDegenerateKind : null)}</option>
            <option value="updated">{marketplaceSortLabel('updated', sort === 'updated' ? sortDegenerateKind : null)}</option>
          </select>
          <button
            type="button"
            aria-pressed={starredOnly}
            aria-label="只看已星标插件"
            title="只看已星标插件"
            onClick={() => setStarredOnly((v) => !v)}
            className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-md border px-2.5 text-xs font-medium transition-all ${
              starredOnly
                ? 'border-amber-500/50 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                : 'border-border-strong bg-background text-muted-foreground hover:text-foreground'
            }`}
          >
            <Star className="w-3.5 h-3.5" />
            已星标
          </button>
          {/* 搜索框包一层原生 form：水合前回车也能原生提交到 /marketplace?q=…
              （与 /search 的 form 同款渐进增强），水合后 React 接管走客户端
              筛选。display:contents 让 form 不产生盒子，布局与原来一致。
              隐藏域把当前 kind/sort/starred 一并带上，原生提交不丢筛选。 */}
          <form
            action="/marketplace"
            method="get"
            className="contents"
            onSubmit={(e) => {
              e.preventDefault()
              setQ((searchInputRef.current?.value ?? qInput).trim())
            }}
          >
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <input
                type="text"
                name="q"
                aria-label="搜索插件"
                ref={searchInputRef}
                defaultValue={initialQ}
                onChange={(e) => setQInput(e.target.value)}
                // 去掉显式「搜索」按钮后，回车必须能立刻提交：直接跳过 150ms 防抖，
                // 与键盘/读屏用户按下「搜索」的语义等价（enterKeyHint 已声明 search）。
                // 读 DOM 实时值而不是 state：水合前敲的字还没进 state，读 state 会是空串。
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    setQ((searchInputRef.current?.value ?? qInput).trim())
                  }
                }}
                // 市场搜索框是插件搜索，不是首页搜索面板：!gh 这类 bang 在这里不执行，
                // 旧占位「!前缀」是虚假宣传。搜索范围是名称 / 描述 / 包内站点与引擎名 / #标签。
                placeholder="搜索名称、描述、包内站点、#标签…"
                enterKeyHint="search"
                className="h-8 w-full rounded-md border border-border-strong bg-background pl-8 pr-7 text-base sm:text-sm transition-colors focus:border-primary"
              />
              {qInput && (
                <button
                  type="button"
                  aria-label="清除输入"
                  onClick={() => {
                    setSearchInput('')
                    setQ('')
                  }}
                  className="absolute right-1 top-1/2 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            {/* 隐藏字段只随原生表单提交带参，不可感知：按 search-results.tsx 同款做法标 aria-hidden，免 field-names 守卫误报 */}
            {kind ? <input type="hidden" name="kind" value={kind} readOnly aria-hidden="true" /> : null}
            {sort !== DEFAULT_MARKETPLACE_SORT ? (
              <input type="hidden" name="sort" value={sort} readOnly aria-hidden="true" />
            ) : null}
            {starredOnly ? <input type="hidden" name="starred" value="1" readOnly aria-hidden="true" /> : null}
          </form>
          {list.total > 0 && !list.loadFailed && (
            <span className="text-xs text-muted-foreground ml-auto" role="status" aria-live="polite">
              {loading ? '搜索中…' : `共 ${list.total} 个插件`}
            </span>
          )}
        </div>

        {/* 排序退化注明：只说当前列表里该排序自己的键（见 sortDegenerateKind 注释）。 */}
        {!loading && !list.loadFailed && sortDegenerateKind && (
          <p className="rounded-md border border-amber-500/50 bg-amber-500/15 px-2.5 py-1.5 text-xs font-medium text-amber-700 dark:text-amber-300" data-testid="sort-degenerate-note" role="status">
            {SORT_DEGENERATE_NOTE[sortDegenerateKind]}
          </p>
        )}

        {/* 热门标签筛选云 (Tag Facets) */}
        <div className="flex flex-wrap items-center gap-1.5 text-xs -mt-2">
          <span className="text-[11px] text-muted-foreground flex items-center gap-1 mr-1">
            <Sparkles className="w-3 h-3 text-primary" />
            热门标签:
          </span>
          {/* 热门标签：与空态推荐词共用 HOT_TAGS（种子真实标签，见模块顶注释）。 */}
          {HOT_TAGS.map((tag) => {
            const isSelected = q === `#${tag}`
            return (
              <button
                key={tag}
                type="button"
                onClick={() => {
                  if (isSelected) {
                    setQ('')
                    setSearchInput('')
                  } else {
                    setQ(`#${tag}`)
                    setSearchInput(`#${tag}`)
                  }
                }}
                className={`min-h-6 px-2.5 py-1 rounded-md text-[11px] transition-all ${
                  isSelected
                    ? 'bg-primary/20 text-primary font-semibold border border-primary/40'
                    : 'bg-muted/50 hover:bg-muted text-muted-foreground hover:text-foreground border border-border/40'
                }`}
              >
                #{tag}
              </button>
            )
          })}
        </div>

        {/* 当前筛选条件：与地址栏同步，便于一键清除和分享 */}
        {(q || kind || starredOnly) && (
          <div className="flex flex-wrap items-center gap-2 text-xs -mt-2">
            <span className="text-muted-foreground">当前筛选：</span>
            {starredOnly && (
              <button
                type="button"
                onClick={() => setStarredOnly(false)}
                className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20 transition-colors"
                aria-label="移除星标筛选"
              >
                只看已星标
                <X className="w-3 h-3" />
              </button>
            )}
            {q && (
              <button
                type="button"
                onClick={clearSearch}
                className="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-primary/5 px-2.5 py-1 text-primary hover:bg-primary/10 transition-colors"
                aria-label={`移除搜索条件 ${q}`}
              >
                搜索“{q}”
                <X className="w-3 h-3" />
              </button>
            )}
            {kind && (
              <button
                type="button"
                onClick={() => setKind('')}
                className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-background/70 px-2.5 py-1 text-muted-foreground hover:text-foreground hover:bg-background transition-colors"
                aria-label={`移除类型筛选 ${marketplaceKindLabel(kind)}`}
              >
                类型：{marketplaceKindLabel(kind)}
                <X className="w-3 h-3" />
              </button>
            )}
            <button
              type="button"
              onClick={resetFilters}
              className="text-muted-foreground hover:text-foreground underline underline-offset-2"
            >
              清空全部
            </button>
          </div>
        )}

        {notice && !list.loadFailed && <HubDegradedNotice notice={notice} onRetry={reload} subject="插件市场" />}

        {/* Phase 3 模块 D：用户在 DIY 工坊保存的本地声明式布局插件包（按需懒加载） */}
        {!hasFilter && <MarketplaceLocalPacksSection />}

        {!hasFilter && featured.length > 0 && (
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-sm font-semibold flex items-center gap-1.5">
                <Crown className="w-4 h-4 text-amber-500" />
                编辑精选
              </h2>
              <span className="text-[11px] text-muted-foreground">人工挑选的社区代表作</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {featured.slice(0, 6).map((p) => (
                <PluginCard
                  key={`featured-${p.id}`}
                  plugin={p}
                  identity={identity}
                  onStatusChange={patchItem}
                  onOpenInstallModal={handleOpenInstallModal}
                />
              ))}
            </div>
          </section>
        )}

        {!hasFilter && (rankings.popular.length > 0 || rankings.rating.length > 0 || rankings.fresh.length > 0) && (
          <section className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {rankingGroups.map((group) => {
              const rows = rankings[group.key]
              const Icon = group.icon
              return (
                <div key={group.key} className="rounded-xl border border-border/70 bg-card/60 p-4 space-y-2.5 transition-colors hover:border-border hover:bg-card">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                    <Icon className="w-3.5 h-3.5 text-primary" />
                    {group.title}
                  </div>
                  {rows.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground py-2">暂无数据</p>
                  ) : (
                    <ol className="space-y-1.5">
                      {rows.map((p, index) => (
                        <li key={`${group.key}-${p.id}`}>
                          <Link
                            href={`/marketplace/${encodeURIComponent(p.slug)}`}
                            title={p.name}
                            className="flex items-center gap-2 rounded-md px-1.5 py-1 -mx-1.5 hover:bg-muted/60 transition-colors"
                          >
                            <span className={`w-4 text-[11px] tabular-nums font-bold ${index === 0 ? 'text-amber-500' : index === 1 ? 'text-slate-400' : index === 2 ? 'text-orange-600/80' : 'text-muted-foreground'}`}>{index + 1}</span>
                            <span className="text-xs font-medium truncate flex-1">{cleanLeaderboardTitle(p.name)}</span>
                            <span className="text-[10px] text-muted-foreground shrink-0">{group.metric(p)}</span>
                          </Link>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              )
            })}
          </section>
        )}

        {/* 列表 */}
        {loading && list.items.length === 0 ? (
          <div aria-live="polite" aria-label="正在加载插件市场" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 min-[1536px]:grid-cols-4! gap-4">
            {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
              <div key={i} className="rounded-2xl border border-border/70 bg-card/50 p-5 animate-pulse space-y-3">
                <div className="flex items-center gap-2">
                  <div className="h-7 w-7 rounded-lg bg-muted" />
                  <div className="h-3.5 w-16 rounded bg-muted" />
                  <div className="h-3.5 w-10 rounded bg-muted" />
                </div>
                <div className="h-4 w-2/3 rounded bg-muted" />
                <div className="space-y-1.5">
                  <div className="h-3 w-full rounded bg-muted" />
                  <div className="h-3 w-4/5 rounded bg-muted" />
                </div>
                <div className="flex items-center justify-between pt-3 border-t border-border/50">
                  <div className="h-6 w-14 rounded bg-muted" />
                  <div className="h-6 w-16 rounded bg-muted" />
                </div>
              </div>
            ))}
          </div>
        ) : list.loadFailed ? (
          <MarketplaceLoadError title="插件市场加载失败" notice={notice} onRetry={reload} />
        ) : list.items.length === 0 ? (
          <>
            <div className="px-6 py-14 text-center border border-dashed border-border/70 rounded-2xl space-y-3">
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl border border-border/60 bg-muted/50 shadow-xs">
                <Store className="w-7 h-7 text-muted-foreground" />
              </div>
              <p className="text-sm text-muted-foreground">
                {starredOnly && list.items.length === 0
                  ? '你还没有星标任何插件'
                  : hasFilterOrSort
                    ? '没有匹配的插件，换个筛选条件试试'
                    : '市场还空着——发布第一个插件，分享你的网址收藏或工作台布局'}
              </p>
              {/* K18：0 结果时给下一步——范围说明 + 推荐词 + 一键清除（只在有筛选、
                  非星标视图时出现；星标空态与市场全空态不需要这组入口）。 */}
              {hasFilter && !starredOnly && (
                <>
                  <p className="text-xs text-muted-foreground">
                    搜索范围：插件名称、描述、包内站点与引擎名、标签（#开头）。
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-1.5 text-xs">
                    <span className="text-[11px] text-muted-foreground">换个词试试：</span>
                    {HOT_TAGS.map((tag) => {
                      const isSelected = q === `#${tag}`
                      return (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => {
                            if (isSelected) {
                              setQ('')
                              setSearchInput('')
                            } else {
                              setQ(`#${tag}`)
                              setSearchInput(`#${tag}`)
                            }
                          }}
                          className={`min-h-6 px-2.5 py-1 rounded-md text-[11px] transition-all ${
                            isSelected
                              ? 'bg-primary/20 text-primary font-semibold border border-primary/40'
                              : 'bg-muted/50 hover:bg-muted text-muted-foreground hover:text-foreground border border-border/40'
                          }`}
                        >
                          #{tag}
                        </button>
                      )
                    })}
                  </div>
                </>
              )}
              <div className="flex items-center justify-center gap-2">
                {hasFilterOrSort && !starredOnly && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="gap-1.5"
                    onClick={resetFilters}
                    data-testid="empty-clear-filters"
                  >
                    清除搜索与筛选
                  </Button>
                )}
                <Button asChild size="sm" variant="outline" className="gap-1.5">
                  <Link href="/marketplace/import">
                    <Upload className="w-3.5 h-3.5" />
                    导入文件
                  </Link>
                </Button>
                <Button asChild size="sm" className="gap-1.5">
                  <Link href="/marketplace/publish">发布插件</Link>
                </Button>
              </div>
            </div>
            {related.length > 0 && (
              <section className="space-y-3" data-testid="empty-related">
                <h2 className="text-sm font-semibold">相关插件</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {related.map((p) => (
                    <PluginCard
                      key={`related-${p.id}`}
                      plugin={p}
                      identity={identity}
                      onStatusChange={patchItem}
                      onOpenInstallModal={handleOpenInstallModal}
                    />
                  ))}
                </div>
              </section>
            )}
          </>
        ) : (
          <div aria-busy={loading} className={`grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 min-[1536px]:grid-cols-4! gap-4 ${loading ? 'opacity-60' : ''}`}>
            {(() => {
              const featuredIds =
                !hasFilter && featured.length > 0
                  ? new Set(featured.slice(0, 6).map((f) => f.id))
                  : null
              const gridItems = featuredIds
                ? list.items.filter((p) => !featuredIds.has(p.id))
                : list.items
              const shown = gridItems.length > 0 ? gridItems : list.items
              return shown.map((p, idx) => (
                <div key={p.id} className={idx >= visibleCount ? 'hidden' : undefined}>
                  <PluginCard
                    plugin={p}
                    identity={identity}
                    onStatusChange={patchItem}
                    onOpenInstallModal={handleOpenInstallModal}
                  />
                </div>
              ))
            })()}
          </div>
        )}

        {/* 重取中（搜索/排序）隐藏加载更多：旧列表半透明保留时点它会与重取
            竞态，展开被重取重置吞掉；按钮可见即列表已落定。 */}
        {!loading && !list.loadFailed && (visibleCount < list.items.length || list.items.length < list.total) && (
          <div className="text-center">
            <Button
              variant="outline"
              disabled={loadingMore}
              onClick={() => {
                // 先展开本地已加载的，本地耗尽再走服务端追加取数
                if (visibleCount < list.items.length) setVisibleCount((v) => v + 24)
                else { setVisibleCount((v) => v + 24); void load(list.items.length, true) }
              }}
              className="gap-1.5"
            >
              {loadingMore && <Loader2 className="w-4 h-4 animate-spin" />}
              加载更多（{Math.min(visibleCount, list.items.length)}/{list.total}）
            </Button>
          </div>
        )}

        {/* 安装确认弹窗：卡片快捷安装统一走这里（预演范围 + 客户端消费 payload） */}
        {installSelection && (
          <MarketplaceInstallDialog
            key={`${installSelection.card.slug}:${installSelection.mode}:${identity ?? ''}`}
            card={installSelection.card}
            mode={installSelection.mode}
            identity={identity}
            onOpenChange={(next) => { if (!next) setInstallSelection(null) }}
            onSuccess={reload}
            onApplyPreset={(preset, mode) => {
              // 列表页不挂载工作台状态机：暂存并由 /custom 画布消费（携带用户选择的模式）
              stageWorkspacePreset(installSelection.card.slug, installSelection.card.name, preset, mode)
            }}
          />
        )}

        {/* 远程插件市场 Taps 订阅中心 */}
        <PluginTapsModal
          open={tapsModalOpen}
          onOpenChange={setTapsModalOpen}
          onSynced={reload}
        />

        {/* AI 智能插件工坊 */}
        <AiPluginStudioModal
          open={studioOpen}
          onOpenChange={setStudioOpen}
          onPublished={reload}
        />
    </>
  )
}// 热门标签：种子目录真实存在的标签（R2A-2）。旧 7 枚是写死文案，在种子里
// 根本不存在，点开全部返回 0；现每枚都命中真实插件，点击走 q='#tag' 的真实标签查询（R2A-1）。
// 标签云与 0 结果空态共用同一份，避免两处各写一套 drift。
const HOT_TAGS = ['主题', '组合包', '深色', '工作台', '搜索', 'AI', '生活'] as const

interface PluginMarketBoardProps {
  /** 服务端取的默认视图主列表；null = 服务端没取到，挂载后由既有 effect 客户端取数 */
  initialItems: MarketplaceCard[] | null
  initialTotal: number
  /** 服务端从地址栏解析出的初始搜索词：SSR 首帧即写进搜索框，禁用 JS
   * 也能看到当前筛选；同时是非受控输入的 defaultValue，避免水合前后不一致 */
  initialQ?: string
  /** 服务端地址栏初始类型/排序/星标，SSR 首帧选中态与 URL 一致（深测 1217） */
  initialKind?: string; initialSort?: MarketplaceSort; initialStarred?: boolean
  /** URL 无效 kind 原值（深测 1223 N3）：非空时空态显示、不取全量，用户改选类型后清除 */
  initialInvalidKind?: string
  /** 无筛选时的精选与三榜（服务端预取；null = 未取） */
  initialFeatured: MarketplaceCard[] | null
  initialRankings: {
    popular: MarketplaceRankRow[]
    rating: MarketplaceRankRow[]
    fresh: MarketplaceRankRow[]
  } | null
}

/**
 * 插件市场主板：插件列表、类型与搜索筛选、星标筛选、三榜排行与加载更多。
 * 筛选只改写地址栏（replaceState），刷新后仍能还原条件；取数失败不写空兜底。
 * @param initialItems 服务端直出的首屏插件
 * @param initialTotal 插件总数
 * @param initialFeatured 精选插件
 * @param initialRankings 各榜单排行
 * @param initialQ 初始搜索词
 * @returns 插件市场整页
 */
export function PluginMarketBoard({
  initialItems,
  initialTotal,
  initialFeatured,
  initialRankings,
  initialQ = '',
  initialKind = '',
  initialSort = DEFAULT_MARKETPLACE_SORT,
  initialStarred = false,
  initialInvalidKind = '',
}: PluginMarketBoardProps) {
  const router = useRouter()
  const identity = useMemo(() => getIdentity(), [])
  // 列表三态（loading / error / empty）共用一份快照：取数失败时不写空兜底
  // （见 applyMarketplaceListLoad），首屏失败改立 loadFailed，由失败态接管列表区。
  const [list, setList] = useState<MarketplaceListSnapshot<MarketplaceCard>>({
    items: initialItems ?? [],
    total: initialTotal,
    loadFailed: false,
  })
  // 服务端给了数据就不进骨架屏（SSR 直出卡片）；没给才 loading
  const [loading, setLoading] = useState(initialItems === null)
  const [loadingMore, setLoadingMore] = useState(false)
  // 本地可见数：SSR 全量直出保 SEO 内链，手机端先露 24 张、点加载更多再展开
  // （2026-12-12 实测 77 个一页全出无分页）。筛选变化时在 load 入口重置。
  const [visibleCount, setVisibleCount] = useState(24)
  const [notice, setNotice] = useState<DegradeNotice | null>(null)
  const [kind, setKind] = useState(initialKind)
  const [invalidKind, setInvalidKind] = useState(initialInvalidKind)
  const [sort, setSort] = useState<MarketplaceSort>(initialSort)
  // 星标筛选（F-2）：只看调用方已星标的插件，走 /api/plugins?starred=true，
  // 与地址栏 ?starred=1 双向同步；无身份时服务端返回空页，不退回全量。
  const [starredOnly, setStarredOnly] = useState(initialStarred)
  const [qInput, setQInput] = useState(initialQ)
  // 搜索框是非受控输入（defaultValue + ref）：受控输入在水合时会把水合前
  // 用户已敲进框里的文字按 state（''）抹掉，回车也因处理器尚未挂载而丢失，
  // 导致「输入了、回车了，地址栏却没有 ?q=」。非受控输入的水合不碰 DOM 值，
  // 程序化改值（清空/标签/专题/地址栏同步）统一走 setSearchInput 写回 DOM。
  const searchInputRef = useRef<HTMLInputElement>(null)
  const setSearchInput = useCallback((value: string) => {
    setQInput(value)
    if (searchInputRef.current) searchInputRef.current.value = value
  }, [])
  // 两份查询串：qInput 跟着输入法即时走，q 是 150ms 防抖后的生效值。
  // 声明顺序很关键——activeTopicId 会立刻读 q，把 q 放到后面就是 TDZ
  // （ReferenceError: Cannot access 'q' before initialization，整页被 error boundary 接走）。
  const [q, setQ] = useState(initialQ)

  useEffect(() => {
    const timer = setTimeout(() => {
      setQ(qInput.trim())
    }, 150)
    return () => clearTimeout(timer)
  }, [qInput])

  const activeTopicId = useMemo(
    () => (starredOnly ? '' : resolveActiveTopicId(kind, q, sort)),
    [kind, q, sort, starredOnly],
  )

  const [filtersReady, setFiltersReady] = useState(false)
  const [reloadToken, setReloadToken] = useState(0)

  // 星标/安装补丁世代守卫：patchItem 只在卡片切换成功后触发，比任何在途
  // load() 的快照都新；旧快照落地时须把已补丁条目写回新值，否则旧 starred
  // 经卡片 prop 同步 effect 把刚切换的状态翻回去（与详情页 loadDetail
  // 同款竞态）。只覆盖“补丁晚于快照发出”的条目：补丁早于快照发出的，
  // 快照本身已含服务端新值，不覆盖、不挡跨端改动。
  // 每条补丁附带 patchSeq 按 slug 记世代；合并只写回 starred/starCount/
  // installed/installedVersion/installCount 五个补丁字段，其余字段留快照新值。
  const patchedItemsRef = useRef(new Map<string, { item: MarketplaceCard; seq: number }>())
  const patchSeqRef = useRef(0)
  const overlayPatched = useCallback((items: MarketplaceCard[], patchSeqAtIssue: number): MarketplaceCard[] => {
    if (patchSeqAtIssue === patchSeqRef.current) return items
    const patched = patchedItemsRef.current
    if (patched.size === 0) return items
    let changed = false
    const next = items.map((p) => {
      const entry = patched.get(p.slug)
      if (!entry || entry.seq <= patchSeqAtIssue) return p
      changed = true
      const u = entry.item
      return { ...p, starred: u.starred, starCount: u.starCount, installed: u.installed, installedVersion: u.installedVersion, installCount: u.installCount }
    })
    return changed ? next : items
  }, [])
  const [installSelection, setInstallSelection] = useState<{ card: MarketplaceCard; mode: 'install' | 'uninstall' | 'upgrade' } | null>(null)
  const handleOpenInstallModal = useCallback(
    (card: MarketplaceCard, mode: 'install' | 'uninstall' | 'upgrade' = 'install') => setInstallSelection({ card, mode }),
    [],
  )
  const [tapsModalOpen, setTapsModalOpen] = useState(false)
  const [studioOpen, setStudioOpen] = useState(false)
  const [featured, setFeatured] = useState<MarketplaceCard[]>(initialFeatured ?? [])
  const [rankings, setRankings] = useState<{
    popular: MarketplaceRankRow[]
    rating: MarketplaceRankRow[]
    fresh: MarketplaceRankRow[]
  }>(initialRankings ?? { popular: [], rating: [], fresh: [] })

  // 0 结果空态的相关插件（K18）：有筛选且 0 命中时取 3 个热门插件作下一步；
  // 取数失败静默为空，不挡主空态。
  const [related, setRelated] = useState<MarketplaceCard[]>([])

  // 首帧筛选快照（地址栏解析值）：首载静默同步只在筛选未变时成立，
  // 用户抢在首载 effect 前改了筛选就必须走替换加载（见
  // shouldSilentSyncFirstLoad）。popstate 不更新快照——后退/前进是
  // 新的筛选意图，同样不该被静默合并吞掉。
  const initialFiltersRef = useRef<MarketplaceFilterSet | null>(null)
  // 最新筛选（每次渲染刷新）：在途静默同步落地时凭此识别筛选是否已变，
  // 变了就丢弃静默结果——否则它会把总数改回未筛选口径（列表已是筛选
  // 结果、计数却说「共 4 个」）。
  const latestFiltersRef = useRef<MarketplaceFilterSet>({ kind, q, sort, starred: starredOnly })
  latestFiltersRef.current = { kind, q, sort, starred: starredOnly }

  // 统一搜索会深链到 /marketplace?q=...，首次进入必须先从地址栏恢复筛选；
  // 监听 popstate 让浏览器前进/后退也能回到同一组条件。
  useEffect(() => {
    // 把地址栏筛选条件同步到 state；首次挂载认领水合前用户已敲进搜索框的文字
    const syncFromUrl = (adoptDomValue: boolean) => {
      const parsed = parseMarketplaceFilters(window.location.search)
      if (adoptDomValue && initialFiltersRef.current === null) {
        initialFiltersRef.current = {
          kind: parsed.kind,
          q: parsed.q,
          sort: parsed.sort,
          starred: parsed.starred,
        }
      }
      // 先读 DOM 再覆盖：水合前用户敲的字还留在框里，setSearchInput 会按
      // 地址栏把它覆盖掉，读晚了就再也拿不回来（实测：读在覆盖后恒为 ''）。
      const domValue = adoptDomValue ? (searchInputRef.current?.value.trim() ?? '') : ''
      setKind(parsed.kind)
      setInvalidKind(parsed.invalidKind ?? '')
      setQ(parsed.q)
      setSearchInput(parsed.q)
      setSort(parsed.sort)
      setStarredOnly(parsed.starred)
      // 水合前用户已敲进框里的文字不会进 state（处理器尚未挂载），但非受控
      // 输入的 DOM 值还留着：首次挂载认领它（用户最新意图优先于地址栏），
      // 否则水合一完成文字就被地址栏同步抹掉。popstate 不认领——后退/前进
      // 必须回到地址栏那组条件，框里残留的旧文字不能反客为主。
      if (domValue && domValue !== parsed.q) {
        setSearchInput(domValue)
        setQ(domValue)
      }
    }
    syncFromUrl(true)
    setFiltersReady(true)
    // 浏览器前进/后退时按地址栏重新同步筛选，不认领输入框残留的旧文字
    const onPopState = () => syncFromUrl(false)
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [setSearchInput])

  // 筛选变化只改写地址栏（replaceState），避免每次输入都触发一次服务端导航；
  // 刷新/复制链接后仍能还原条件。默认排序不落参数，保持 /marketplace 干净。
  useEffect(() => {
    if (!filtersReady) return
    const next =
      window.location.pathname +
      buildMarketplaceQuery({ kind, invalidKind, q, sort, starred: starredOnly }) +
      window.location.hash
    const current = window.location.pathname + window.location.search + window.location.hash
    if (next !== current) {
      window.history.replaceState(window.history.state, '', next)
    }
  }, [filtersReady, kind, invalidKind, q, sort, starredOnly])

  // 新一轮 load 先掐断上一轮在途请求，旧结果不许覆盖新一轮列表
  const nextLoadController = useLatestAbortController()

  const load = useCallback(
    async (offset: number, append: boolean, silent = false) => {
      // 无效 kind：空态由页面提示承接，绝不取全量冒充筛选结果（深测 1223 N3）
      if (invalidKind) { setList({ items: [], total: 0, loadFailed: false }); setLoading(false); return }
      const ctrl = nextLoadController()
      // 记下发出时的补丁世代：resolve 时若有卡片补丁晚于此次发出，旧快照不得覆盖已补丁条目（见 overlayPatched）
      const patchSeqAtIssue = patchSeqRef.current
      if (!silent) {
        if (append) setLoadingMore(true)
        else setLoading(true)
        if (!append) { setNotice(null); setVisibleCount(24) }
      }
      let failed = false
      // 取数降级时记失败并提示；静默同步不弹提示
      const onDegraded = (error: unknown) => {
        failed = true
        if (!silent) setNotice(describeDegrade(error, '插件市场'))
      }
      const res = await fetchMarketplaceCards(
        {
          kind: kind || undefined,
          q: q || undefined,
          sort,
          starred: starredOnly || undefined,
          // 静默同步要覆盖 SSR 已种的全量（默认 77 项），只取 24 项会让
          // 25 项之后的已装/星标态永远补不上；上限 100 是 /api/plugins
          // 的服务端硬限制，超了会被静默截断，合并仍只写回取回的部分。
          limit: silent ? Math.max(PAGE_SIZE, initialItems?.length ?? 0) : PAGE_SIZE,
          offset,
        }, onDegraded, ctrl.signal)
      if (ctrl.signal.aborted) return // 已被新一轮 load 取消：整段丢弃，loading 态归新一轮管
      // 追加页失败时 res 是降级兜底（items 空、total 0），不能拿它覆盖现有状态：
      // 一次瞬间故障会把「共 N 个」改成 0、加载更多按钮随之消失，后面的页再也到不了，
      // 而列表里明明还留着前面那些插件。失败就保持原样，让用户重试。
      // 静默同步失败同理：不能用空兜底把 SSR 首帧抹掉。
      // 首屏失败同理：不写空兜底，改立 loadFailed，由失败态接管列表区（P1-2）。
      // 静默成功走合并（silentMerge）而非替换：SSR 已种全量，替换会把列表
      // 闪成一页（83→30 张卡），且与水合抢跑会抛 React #418。
      setList((prev) => {
        // 静默同步在途时筛选已变：这份结果是旧筛选口径，丢弃（筛选
        // 变化自己会触发替换加载），否则总数会被改回未筛选口径。
        if (
          silent &&
          !shouldSilentSyncFirstLoad(
            { kind, q, sort, starred: starredOnly },
            latestFiltersRef.current,
          )
        ) {
          return prev
        }
        const next = applyMarketplaceListLoad(prev, res, { failed, append, silent, silentMerge: mergeSilentSync })
        const items = overlayPatched(next.items, patchSeqAtIssue)
        return items === next.items ? next : { ...next, items }
      })
      if (!silent) { if (append) setLoadingMore(false); else setLoading(false) }
    },
    [kind, invalidKind, q, sort, starredOnly, overlayPatched, initialItems, nextLoadController],
  )

  // 首帧用服务端数据，但 SSR 拿不到浏览器的匿名身份：挂载后静默重取一次
  // （带身份），只补已装/星标态，不动 loading、不闪骨架——否则刷新后装过
  // 的插件又显示「安装」。无服务端数据时走正常加载（骨架 + 失败提示）。
  // 筛选/排序/搜索变化会改 load 身份触发重取，reloadToken 同理。
  const skipFirstLoad = useRef(initialItems !== null)

  useEffect(() => {
    if (!filtersReady) return
    if (skipFirstLoad.current) {
      skipFirstLoad.current = false
      // 静默同步只补身份态，前提是 SSR 种子与当前筛选一致；用户抢在
      // 首载前改了筛选（移动端冷启动点选类型实测），合并语义会把
      // 筛选结果吞掉、列表停在未筛选种子上，必须改走替换加载。
      const silent = shouldSilentSyncFirstLoad(initialFiltersRef.current, {
        kind,
        q,
        sort,
        starred: starredOnly,
      })
      void load(0, false, silent)
      return
    }
    void load(0, false)
  }, [load, filtersReady, reloadToken])

  const reload = useCallback(() => setReloadToken((n) => n + 1), [])

  const resetFilters = useCallback(() => {
    setInvalidKind('')
    setKind('')
    setQ('')
    setSearchInput('')
    setSort(DEFAULT_MARKETPLACE_SORT)
    setStarredOnly(false)
  }, [setSearchInput])

  const clearSearch = useCallback(() => {
    setQ('')
    setSearchInput('')
  }, [setSearchInput])

  const patchItem = useCallback((updated: MarketplaceCard) => {
    // 记下补丁并递增世代：在途 load() 的旧快照落地时凭此识别、不得覆盖。
    patchSeqRef.current += 1
    patchedItemsRef.current.set(updated.slug, { item: updated, seq: patchSeqRef.current })
    setList((prev) => ({
      ...prev,
      items: prev.items.map((p) => (p.slug === updated.slug ? { ...p, ...updated } : p)),
    }))
    setFeatured((prev) => prev.map((p) => (p.slug === updated.slug ? { ...p, ...updated } : p)))
    setRelated((prev) => prev.map((p) => (p.slug === updated.slug ? { ...p, ...updated } : p)))
  }, [])

  const hasFilter = Boolean(q || kind || starredOnly)
  // 空态含非默认排序（深测 1217）；hasFilter 不扩，它还管榜单显隐与退化注明
  const hasFilterOrSort = hasFilter || sort !== DEFAULT_MARKETPLACE_SORT

  // 计数型排序退化判定：只说当前列表里该排序自己的键——:3001 实测安装 2 次、星标 2 次、
  // 只有评价为 0，旧文案「安装量、星标与评价均为 0」在筛选视图里是假话；
  // 「当前列表」而非「当前插件」，避免把子集结论读成全 catalog 口径
  // （筛选视图出现、清空后消失、全量列表从不出现，皆因各列表的键值本就不同）。
  // 市场本身为空（0 插件、无筛选）时计数型排序同样无从分化——默认 trending
  // 实际等同最新发布，也要注明，不让 0 插件环境的排序含义悬空（P3-9）。
  // 有筛选的 0 命中不注明：那是筛选无匹配，不是市场为空，排序口径与此无关。
  const sortDegenerateKind = useMemo(() => {
    const kind = countSortDegenerateKind(sort, list.items)
    if (kind) return kind
    if (list.items.length === 0 && list.total === 0 && !hasFilter && COUNT_SORTS.includes(sort)) {
      // 空市场无已加载项可判定：按排序自己的键注明。
      if (sort === 'popular') return 'install'
      if (sort === 'stars') return 'star'
      if (sort === 'rating') return 'review'
      return 'trending'
    }
    return null
  }, [sort, list.items, list.total, hasFilter])

  // 精选与三榜只在“无筛选”时加载：避免与主列表抢请求，也避免筛选后仍显示无关推荐
  // 首帧同样要静默同步一次（SSR 数据没有身份，精选卡片的已装态同理会丢）；
  // 等地址栏筛选解析完（filtersReady）再取，避免带错筛选条件白跑一趟。
  useEffect(() => {
    if (!filtersReady || hasFilter) return
    const ctrl = new AbortController()
    const patchSeqAtIssue = patchSeqRef.current
    void Promise.all([
      fetchMarketplaceCards({ featured: true, sort: 'featured', limit: 6 }, undefined, ctrl.signal),
      fetchMarketplaceCards({ sort: 'popular', limit: 5 }, undefined, ctrl.signal),
      fetchMarketplaceCards({ sort: 'rating', limit: 5 }, undefined, ctrl.signal),
      fetchMarketplaceCards({ sort: 'new', limit: 5 }, undefined, ctrl.signal),
    ]).then(([f, popular, rating, fresh]) => {
      if (ctrl.signal.aborted) return
      // 精选卡片同样走 patchItem：切换后落地的旧快照不得覆盖已补丁条目。
      setFeatured(overlayPatched(f.items, patchSeqAtIssue))
      setRankings({ popular: popular.items.map(projectMarketplaceRankRow), rating: rating.items.map(projectMarketplaceRankRow), fresh: fresh.items.map(projectMarketplaceRankRow) })
    })
    return () => {
      ctrl.abort()
    }
  }, [filtersReady, hasFilter, reloadToken, overlayPatched])

  // K18：0 结果空态的相关插件。只在「有筛选、已取完、0 命中、非星标视图」时取，
  // 星标空态（「你还没有星标任何插件」）不需要「相关插件」这条路。
  useEffect(() => {
    if (!filtersReady || loading || list.loadFailed || list.items.length > 0 || !hasFilter || starredOnly) {
      setRelated([])
      return
    }
    const ctrl = new AbortController()
    const patchSeqAtIssue = patchSeqRef.current
    void fetchMarketplaceCards({ sort: 'popular', limit: 3 }, undefined, ctrl.signal)
      .then((res) => {
        // 相关卡片同样走 patchItem：切换后落地的旧快照不得覆盖已补丁条目。
        if (!ctrl.signal.aborted) setRelated(overlayPatched(res.items.slice(0, 3), patchSeqAtIssue))
      })
      .catch(() => {
        // 建议位取数失败静默为空，不挡主空态
      })
    return () => {
      ctrl.abort()
    }
  }, [filtersReady, loading, list.items.length, list.loadFailed, hasFilter, starredOnly, overlayPatched])

  // 榜单标题去括号后缀：括号前至少 4 字才截断，否则保留原名
  function cleanLeaderboardTitle(name: string): string {
    const match = name.match(/^([^\(（]+)[\(（]/)
    if (match && match[1].trim().length >= 4) {
      return match[1].trim()
    }
    return name
  }

  const rankingGroups = [
    {
      key: 'popular' as const,
      title: '安装榜',
      icon: TrendingUp,
      metric: (p: MarketplaceRankRow) => rankingMetric('popular', p),
    },
    {
      key: 'rating' as const,
      title: '口碑榜',
      icon: Star,
      metric: (p: MarketplaceRankRow) => rankingMetric('rating', p),
    },
    {
      key: 'fresh' as const,
      title: '新作榜',
      icon: Sparkles,
      metric: (p: MarketplaceRankRow) => rankingMetric('fresh', p),
    },
  ]

  // 点专题胶囊：切到对应筛选并退出星标筛选，「全部插件」回到默认排序
  const handleTopicClick = (topic: typeof TOPIC_COLLECTIONS[number]) => {
    setInvalidKind('')
    // 专题是通用视图：切专题即退出星标筛选
    setStarredOnly(false)
    if (topic.id === 'all') {
      setKind('')
      setQ('')
      setSearchInput('')
      // P2-14：「全部插件」承诺无筛选，应回真正的默认视图（trending，
      // DEFAULT_MARKETPLACE_SORT）；旧代码切到 popular 后 URL 带 ?sort=popular，
      // 且胶囊再也回不到默认视图。默认排序不落参数，地址栏保持干净。
      setSort(DEFAULT_MARKETPLACE_SORT)
    } else if (topic.id === 'trending') {
      setKind('')
      setQ('')
      setSearchInput('')
      setSort('trending')
    } else {
      if ('kind' in topic && topic.kind) setKind(topic.kind)
      else setKind('')
      if ('q' in topic && topic.q) {
        setQ(topic.q)
        setSearchInput(topic.q)
      } else {
        setQ('')
        setSearchInput('')
      }
      setSort('sort' in topic && typeof topic.sort === 'string' ? (topic.sort as MarketplaceSort) : DEFAULT_MARKETPLACE_SORT)
    }
  }

  return (
    <>
      {/* 外层 Container/div/Breadcrumbs/Footer 由服务端壳提供（page.tsx）；
          本岛只产出内容流（hero/筛选/网格/弹窗），保持 space-y 兄弟节奏 */}
        {/* 顶部展板 */}
        {/* P2-15：移动端 hero 折叠/精简。390×844 实测 hero 底部 y=610，搜索框被挤到
            y=695（首屏外）。6 按钮在移动端改横滑一行（3 行 → 1 行）、胶囊改横滑
            一行（约 3 行 → 1 行）、内边距收紧，约省 130px，搜索框回到首屏内；
            ≥sm 恢复原 3 列网格与换行胶囊，桌面布局不动。 */}
        <div className="relative overflow-hidden rounded-2xl border border-border/70 glass-surface market-hero p-3 sm:p-7 shadow-xs">
          {/* 装饰层：纯视觉，不拦截交互 */}
          <div aria-hidden className="pointer-events-none absolute -right-16 -top-24 h-64 w-64 rounded-full bg-primary/10 blur-3xl" />
          <div aria-hidden className="pointer-events-none absolute -left-24 top-24 h-48 w-48 rounded-full bg-sky-400/10 blur-3xl" />
          <Store aria-hidden className="pointer-events-none absolute right-5 top-5 hidden h-16 w-16 text-border/70 sm:block" strokeWidth={1} />
          <div className="flex items-center gap-2 mb-3">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors px-2.5 py-1 rounded-md bg-background/60 hover:bg-background border border-border/60"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>返回首页</span>
            </Link>
            <span className="text-border">/</span>
            <span className="text-xs text-primary font-medium flex items-center gap-1">
              <Store className="w-3.5 h-3.5" />
              插件市场
            </span>
          </div>
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">
            <div className="min-w-0 flex-1 max-w-3xl">
              <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-foreground">
                插件市场
              </h1>
              <p className="text-xs sm:text-sm text-muted-foreground mt-1.5 leading-relaxed">
                与社区互换收藏的网址包、工作台布局、主题与搜索引擎包。全部插件都是可读可审计的声明式 JSON，
                不含任何可执行代码；安装前可先看清单预览。
              </p>
            </div>
            <div
              role="group"
              aria-label="市场操作"
              className="flex gap-2 overflow-x-auto pb-1 shrink-0 sm:grid sm:grid-cols-3 sm:overflow-visible sm:pb-0 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden max-sm:[mask-image:linear-gradient(to_right,black_90%,transparent_100%)] pr-4 sm:pr-0"
            >
              <Button asChild size="sm" variant="outline" className={`h-8 gap-1.5 text-xs justify-center shrink-0 ${HERO_BUTTON_FOCUS_VISIBLE}`}>
                <Link href="/marketplace/installed">
                  <PackageCheck className="w-3.5 h-3.5 text-primary" />
                  <span>已安装管家</span>
                </Link>
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setTapsModalOpen(true)}
                title="扩展订阅源管理（类似 Homebrew Taps 第三方源）"
                aria-label="订阅源（Taps 订阅源）"
                className={`h-8 gap-1.5 text-xs justify-center shrink-0 border-indigo-500/30 text-indigo-700 dark:text-indigo-400 hover:bg-indigo-500/10 ${HERO_BUTTON_FOCUS_VISIBLE}`}
              >
                <Radio className="w-3.5 h-3.5" />
                <span>Taps 订阅源</span>
              </Button>
              <Button asChild size="sm" variant="outline" className={`h-8 gap-1.5 text-xs justify-center shrink-0 ${HERO_BUTTON_FOCUS_VISIBLE}`}>
                <Link href="/marketplace/import">
                  <Upload className="w-3.5 h-3.5" />
                  <span>导入插件文件</span>
                </Link>
              </Button>
              <Button asChild size="sm" variant="outline" className={`h-8 gap-1.5 text-xs justify-center shrink-0 ${HERO_BUTTON_FOCUS_VISIBLE}`}>
                <Link href="/marketplace/mine">
                  <UserRound className="w-3.5 h-3.5" />
                  <span>作者中心</span>
                </Link>
              </Button>
              <Button
                size="sm"
                onClick={() => setStudioOpen(true)}
                className={`h-8 gap-1.5 text-xs justify-center shrink-0 bg-gradient-to-r from-primary to-violet-600 hover:from-primary/90 hover:to-violet-700 text-primary-foreground font-medium shadow-xs ${HERO_BUTTON_FOCUS_VISIBLE}`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>✨ AI 生成插件</span>
              </Button>
              <Button asChild size="sm" variant="outline" className={`h-8 gap-1.5 text-xs justify-center shrink-0 border-primary/40 hover:bg-primary/5 text-primary font-medium ${HERO_BUTTON_FOCUS_VISIBLE}`}>
                <Link href="/marketplace/publish">
                  <span>发布插件</span>
                </Link>
              </Button>
            </div>
          </div>

          {/* 精选专题集胶囊：移动端横滑一行（P2-15 的一部分），≥sm 恢复换行 */}
          <div className="mt-5 pt-4 border-t border-border/50 flex flex-nowrap overflow-x-auto items-center gap-1.5 sm:flex-wrap sm:gap-2 sm:overflow-visible [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden max-sm:[mask-image:linear-gradient(to_right,black_90%,transparent_100%)] pr-4 sm:pr-0">
            <span className="text-xs text-muted-foreground flex items-center gap-1 mr-1 shrink-0">
              <Flame className="w-3 h-3 text-amber-500" />
              精选专题：
            </span>
            {TOPIC_COLLECTIONS.map((topic) => {
              const isTopicActive = activeTopicId === topic.id
              return (
                <button
                  key={topic.id}
                  type="button"
                  aria-pressed={isTopicActive}
                  onClick={() => handleTopicClick(topic)}
                  className={`px-2.5 py-1 rounded-full text-xs transition-all shrink-0 cursor-pointer ${
                    isTopicActive
                      ? 'bg-primary text-primary-foreground border border-primary font-semibold shadow-xs ring-2 ring-primary/20'
                      : 'bg-background/70 hover:bg-background text-muted-foreground hover:text-foreground border border-border/60 hover:border-border hover:-translate-y-px'
                  }`}
                >
                  {topic.id === 'trending' && sort === 'trending' && sortDegenerateKind === 'trending' ? '🕒 最新发布（暂无飙升数据）' : topic.title}
                </button>
              )
            })}
          </div>
        </div>

        {/* 筛选栏 */}
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border/60 bg-card/40 p-2 backdrop-blur-xs">
          <select
            aria-label="按类型筛选"
            className="h-9 sm:h-8 py-1.5 leading-normal rounded-md border border-border-strong bg-background px-2 text-base sm:text-sm"
            value={kind}
            onChange={(e) => { setInvalidKind(''); setKind(e.target.value) }}
          >
            <option value="">全部类型</option>
            {/* P2-13 曾因种子为 0 隐藏 site-pack；2026-12-12 手机端实测线上
                已有大量网站包却无此筛选项，加回（空列表有既有空态承接）。 */}
            <option value="site-pack">网站包</option>
            <option value="workspace-preset">工作台预设</option>
            <option value="theme">主题</option>
            <option value="search-pack">搜索引擎包</option>
            <option value="bundle">组合包</option>
          </select>
          <select
            aria-label="排序方式"
            className="h-9 sm:h-8 py-1.5 leading-normal rounded-md border border-border-strong bg-background px-2 text-base sm:text-sm"
            value={sort}
            onChange={(e) => setSort(e.target.value as MarketplaceSort)}
          >
            <option value="trending">{marketplaceSortLabel('trending', sort === 'trending' ? sortDegenerateKind : null)}</option>
            <option value="new">{marketplaceSortLabel('new', sort === 'new' ? sortDegenerateKind : null)}</option>
            <option value="popular">{marketplaceSortLabel('popular', sort === 'popular' ? sortDegenerateKind : null)}</option>
            <option value="stars">{marketplaceSortLabel('stars', sort === 'stars' ? sortDegenerateKind : null)}</option>
            <option value="rating">{marketplaceSortLabel('rating', sort === 'rating' ? sortDegenerateKind : null)}</option>
            <option value="updated">{marketplaceSortLabel('updated', sort === 'updated' ? sortDegenerateKind : null)}</option>
          </select>
          <button
            type="button"
            aria-pressed={starredOnly}
            aria-label="只看已星标插件"
            title="只看已星标插件"
            onClick={() => setStarredOnly((v) => !v)}
            className={`inline-flex h-8 shrink-0 items-center gap-1 rounded-md border px-2.5 text-xs font-medium transition-all ${
              starredOnly
                ? 'border-amber-500/50 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                : 'border-border-strong bg-background text-muted-foreground hover:text-foreground'
            }`}
          >
            <Star className="w-3.5 h-3.5" />
            已星标
          </button>
          {/* 搜索框包一层原生 form：水合前回车也能原生提交到 /marketplace?q=…
              （与 /search 的 form 同款渐进增强），水合后 React 接管走客户端
              筛选。display:contents 让 form 不产生盒子，布局与原来一致。
              隐藏域把当前 kind/sort/starred 一并带上，原生提交不丢筛选。 */}
          <form
            action="/marketplace"
            method="get"
            className="contents"
            onSubmit={(e) => {
              e.preventDefault()
              setQ((searchInputRef.current?.value ?? qInput).trim())
            }}
          >
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <input
                type="text"
                name="q"
                aria-label="搜索插件"
                ref={searchInputRef}
                defaultValue={initialQ}
                onChange={(e) => setQInput(e.target.value)}
                // 去掉显式「搜索」按钮后，回车必须能立刻提交：直接跳过 150ms 防抖，
                // 与键盘/读屏用户按下「搜索」的语义等价（enterKeyHint 已声明 search）。
                // 读 DOM 实时值而不是 state：水合前敲的字还没进 state，读 state 会是空串。
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    setQ((searchInputRef.current?.value ?? qInput).trim())
                  }
                }}
                // 市场搜索框是插件搜索，不是首页搜索面板：!gh 这类 bang 在这里不执行，
                // 旧占位「!前缀」是虚假宣传。搜索范围是名称 / 描述 / 包内站点与引擎名 / #标签。
                placeholder="搜索名称、描述、包内站点、#标签…"
                enterKeyHint="search"
                className="h-8 w-full rounded-md border border-border-strong bg-background pl-8 pr-7 text-base sm:text-sm transition-colors focus:border-primary"
              />
              {qInput && (
                <button
                  type="button"
                  aria-label="清除输入"
                  onClick={() => {
                    setSearchInput('')
                    setQ('')
                  }}
                  className="absolute right-1 top-1/2 inline-flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            {/* 隐藏字段只随原生表单提交带参，不可感知：按 search-results.tsx 同款做法标 aria-hidden，免 field-names 守卫误报 */}
            {kind ? <input type="hidden" name="kind" value={kind} readOnly aria-hidden="true" /> : null}
            {sort !== DEFAULT_MARKETPLACE_SORT ? (
              <input type="hidden" name="sort" value={sort} readOnly aria-hidden="true" />
            ) : null}
            {starredOnly ? <input type="hidden" name="starred" value="1" readOnly aria-hidden="true" /> : null}
          </form>
          {list.total > 0 && !list.loadFailed && (
            <span className="text-xs text-muted-foreground ml-auto" role="status" aria-live="polite">
              {loading ? '搜索中…' : `共 ${list.total} 个插件`}
            </span>
          )}
        </div>

        {/* 排序退化注明：只说当前列表里该排序自己的键（见 sortDegenerateKind 注释）。 */}
        {!loading && !list.loadFailed && sortDegenerateKind && (
          <p className="rounded-md border border-amber-500/50 bg-amber-500/15 px-2.5 py-1.5 text-xs font-medium text-amber-700 dark:text-amber-300" data-testid="sort-degenerate-note" role="status">
            {SORT_DEGENERATE_NOTE[sortDegenerateKind]}
          </p>
        )}

        {/* 热门标签筛选云 (Tag Facets) */}
        <div className="flex flex-wrap items-center gap-1.5 text-xs -mt-2">
          <span className="text-[11px] text-muted-foreground flex items-center gap-1 mr-1">
            <Sparkles className="w-3 h-3 text-primary" />
            热门标签:
          </span>
          {/* 热门标签：与空态推荐词共用 HOT_TAGS（种子真实标签，见模块顶注释）。 */}
          {HOT_TAGS.map((tag) => {
            const isSelected = q === `#${tag}`
            return (
              <button
                key={tag}
                type="button"
                onClick={() => {
                  if (isSelected) {
                    setQ('')
                    setSearchInput('')
                  } else {
                    setQ(`#${tag}`)
                    setSearchInput(`#${tag}`)
                  }
                }}
                className={`min-h-6 px-2.5 py-1 rounded-md text-[11px] transition-all ${
                  isSelected
                    ? 'bg-primary/20 text-primary font-semibold border border-primary/40'
                    : 'bg-muted/50 hover:bg-muted text-muted-foreground hover:text-foreground border border-border/40'
                }`}
              >
                #{tag}
              </button>
            )
          })}
        </div>

        {/* 当前筛选条件：与地址栏同步，便于一键清除和分享 */}
        {(q || kind || starredOnly) && (
          <div className="flex flex-wrap items-center gap-2 text-xs -mt-2">
            <span className="text-muted-foreground">当前筛选：</span>
            {starredOnly && (
              <button
                type="button"
                onClick={() => setStarredOnly(false)}
                className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20 transition-colors"
                aria-label="移除星标筛选"
              >
                只看已星标
                <X className="w-3 h-3" />
              </button>
            )}
            {q && (
              <button
                type="button"
                onClick={clearSearch}
                className="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-primary/5 px-2.5 py-1 text-primary hover:bg-primary/10 transition-colors"
                aria-label={`移除搜索条件 ${q}`}
              >
                搜索“{q}”
                <X className="w-3 h-3" />
              </button>
            )}
            {kind && (
              <button
                type="button"
                onClick={() => setKind('')}
                className="inline-flex items-center gap-1 rounded-full border border-border/60 bg-background/70 px-2.5 py-1 text-muted-foreground hover:text-foreground hover:bg-background transition-colors"
                aria-label={`移除类型筛选 ${marketplaceKindLabel(kind)}`}
              >
                类型：{marketplaceKindLabel(kind)}
                <X className="w-3 h-3" />
              </button>
            )}
            <button
              type="button"
              onClick={resetFilters}
              className="text-muted-foreground hover:text-foreground underline underline-offset-2"
            >
              清空全部
            </button>
          </div>
        )}

        {notice && !list.loadFailed && <HubDegradedNotice notice={notice} onRetry={reload} subject="插件市场" />}

        {/* Phase 3 模块 D：用户在 DIY 工坊保存的本地声明式布局插件包（按需懒加载） */}
        {!hasFilter && <MarketplaceLocalPacksSection />}

        {!hasFilter && featured.length > 0 && (
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-sm font-semibold flex items-center gap-1.5">
                <Crown className="w-4 h-4 text-amber-500" />
                编辑精选
              </h2>
              <span className="text-[11px] text-muted-foreground">人工挑选的社区代表作</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {featured.slice(0, 6).map((p) => (
                <PluginCard
                  key={`featured-${p.id}`}
                  plugin={p}
                  identity={identity}
                  onStatusChange={patchItem}
                  onOpenInstallModal={handleOpenInstallModal}
                />
              ))}
            </div>
          </section>
        )}

        {!hasFilter && (rankings.popular.length > 0 || rankings.rating.length > 0 || rankings.fresh.length > 0) && (
          <section className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {rankingGroups.map((group) => {
              const rows = rankings[group.key]
              const Icon = group.icon
              return (
                <div key={group.key} className="rounded-xl border border-border/70 bg-card/60 p-4 space-y-2.5 transition-colors hover:border-border hover:bg-card">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                    <Icon className="w-3.5 h-3.5 text-primary" />
                    {group.title}
                  </div>
                  {rows.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground py-2">暂无数据</p>
                  ) : (
                    <ol className="space-y-1.5">
                      {rows.map((p, index) => (
                        <li key={`${group.key}-${p.id}`}>
                          <Link
                            href={`/marketplace/${encodeURIComponent(p.slug)}`}
                            title={p.name}
                            className="flex items-center gap-2 rounded-md px-1.5 py-1 -mx-1.5 hover:bg-muted/60 transition-colors"
                          >
                            <span className={`w-4 text-[11px] tabular-nums font-bold ${index === 0 ? 'text-amber-500' : index === 1 ? 'text-slate-400' : index === 2 ? 'text-orange-600/80' : 'text-muted-foreground'}`}>{index + 1}</span>
                            <span className="text-xs font-medium truncate flex-1">{cleanLeaderboardTitle(p.name)}</span>
                            <span className="text-[10px] text-muted-foreground shrink-0">{group.metric(p)}</span>
                          </Link>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              )
            })}
          </section>
        )}

        {/* 列表 */}
        {loading && list.items.length === 0 ? (
          <div aria-live="polite" aria-label="正在加载插件市场" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 min-[1536px]:grid-cols-4! gap-4">
            {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
              <div key={i} className="rounded-2xl border border-border/70 bg-card/50 p-5 animate-pulse space-y-3">
                <div className="flex items-center gap-2">
                  <div className="h-7 w-7 rounded-lg bg-muted" />
                  <div className="h-3.5 w-16 rounded bg-muted" />
                  <div className="h-3.5 w-10 rounded bg-muted" />
                </div>
                <div className="h-4 w-2/3 rounded bg-muted" />
                <div className="space-y-1.5">
                  <div className="h-3 w-full rounded bg-muted" />
                  <div className="h-3 w-4/5 rounded bg-muted" />
                </div>
                <div className="flex items-center justify-between pt-3 border-t border-border/50">
                  <div className="h-6 w-14 rounded bg-muted" />
                  <div className="h-6 w-16 rounded bg-muted" />
                </div>
              </div>
            ))}
          </div>
        ) : list.loadFailed ? (
          <MarketplaceLoadError title="插件市场加载失败" notice={notice} onRetry={reload} />
        ) : list.items.length === 0 ? (
          <>
            <div className="px-6 py-14 text-center border border-dashed border-border/70 rounded-2xl space-y-3">
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl border border-border/60 bg-muted/50 shadow-xs">
                <Store className="w-7 h-7 text-muted-foreground" />
              </div>
              <p className="text-sm text-muted-foreground">
                {starredOnly && list.items.length === 0
                  ? '你还没有星标任何插件'
                  : hasFilterOrSort
                    ? '没有匹配的插件，换个筛选条件试试'
                    : '市场还空着——发布第一个插件，分享你的网址收藏或工作台布局'}
              </p>
              {/* K18：0 结果时给下一步——范围说明 + 推荐词 + 一键清除（只在有筛选、
                  非星标视图时出现；星标空态与市场全空态不需要这组入口）。 */}
              {hasFilter && !starredOnly && (
                <>
                  <p className="text-xs text-muted-foreground">
                    搜索范围：插件名称、描述、包内站点与引擎名、标签（#开头）。
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-1.5 text-xs">
                    <span className="text-[11px] text-muted-foreground">换个词试试：</span>
                    {HOT_TAGS.map((tag) => {
                      const isSelected = q === `#${tag}`
                      return (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => {
                            if (isSelected) {
                              setQ('')
                              setSearchInput('')
                            } else {
                              setQ(`#${tag}`)
                              setSearchInput(`#${tag}`)
                            }
                          }}
                          className={`min-h-6 px-2.5 py-1 rounded-md text-[11px] transition-all ${
                            isSelected
                              ? 'bg-primary/20 text-primary font-semibold border border-primary/40'
                              : 'bg-muted/50 hover:bg-muted text-muted-foreground hover:text-foreground border border-border/40'
                          }`}
                        >
                          #{tag}
                        </button>
                      )
                    })}
                  </div>
                </>
              )}
              <div className="flex items-center justify-center gap-2">
                {hasFilterOrSort && !starredOnly && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="gap-1.5"
                    onClick={resetFilters}
                    data-testid="empty-clear-filters"
                  >
                    清除搜索与筛选
                  </Button>
                )}
                <Button asChild size="sm" variant="outline" className="gap-1.5">
                  <Link href="/marketplace/import">
                    <Upload className="w-3.5 h-3.5" />
                    导入文件
                  </Link>
                </Button>
                <Button asChild size="sm" className="gap-1.5">
                  <Link href="/marketplace/publish">发布插件</Link>
                </Button>
              </div>
            </div>
            {related.length > 0 && (
              <section className="space-y-3" data-testid="empty-related">
                <h2 className="text-sm font-semibold">相关插件</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {related.map((p) => (
                    <PluginCard
                      key={`related-${p.id}`}
                      plugin={p}
                      identity={identity}
                      onStatusChange={patchItem}
                      onOpenInstallModal={handleOpenInstallModal}
                    />
                  ))}
                </div>
              </section>
            )}
          </>
        ) : (
          <div aria-busy={loading} className={`grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 min-[1536px]:grid-cols-4! gap-4 ${loading ? 'opacity-60' : ''}`}>
            {(() => {
              const featuredIds =
                !hasFilter && featured.length > 0
                  ? new Set(featured.slice(0, 6).map((f) => f.id))
                  : null
              const gridItems = featuredIds
                ? list.items.filter((p) => !featuredIds.has(p.id))
                : list.items
              const shown = gridItems.length > 0 ? gridItems : list.items
              return shown.map((p, idx) => (
                <div key={p.id} className={idx >= visibleCount ? 'hidden' : undefined}>
                  <PluginCard
                    plugin={p}
                    identity={identity}
                    onStatusChange={patchItem}
                    onOpenInstallModal={handleOpenInstallModal}
                  />
                </div>
              ))
            })()}
          </div>
        )}

        {/* 重取中（搜索/排序）隐藏加载更多：旧列表半透明保留时点它会与重取
            竞态，展开被重取重置吞掉；按钮可见即列表已落定。 */}
        {!loading && !list.loadFailed && (visibleCount < list.items.length || list.items.length < list.total) && (
          <div className="text-center">
            <Button
              variant="outline"
              disabled={loadingMore}
              onClick={() => {
                // 先展开本地已加载的，本地耗尽再走服务端追加取数
                if (visibleCount < list.items.length) setVisibleCount((v) => v + 24)
                else { setVisibleCount((v) => v + 24); void load(list.items.length, true) }
              }}
              className="gap-1.5"
            >
              {loadingMore && <Loader2 className="w-4 h-4 animate-spin" />}
              加载更多（{Math.min(visibleCount, list.items.length)}/{list.total}）
            </Button>
          </div>
        )}

        {/* 安装确认弹窗：卡片快捷安装统一走这里（预演范围 + 客户端消费 payload） */}
        {installSelection && (
          <MarketplaceInstallDialog
            key={`${installSelection.card.slug}:${installSelection.mode}:${identity ?? ''}`}
            card={installSelection.card}
            mode={installSelection.mode}
            identity={identity}
            onOpenChange={(next) => { if (!next) setInstallSelection(null) }}
            onSuccess={reload}
            onApplyPreset={(preset, mode) => {
              // 列表页不挂载工作台状态机：暂存并由 /custom 画布消费（携带用户选择的模式）
              stageWorkspacePreset(installSelection.card.slug, installSelection.card.name, preset, mode)
            }}
          />
        )}

        {/* 远程插件市场 Taps 订阅中心 */}
        <PluginTapsModal
          open={tapsModalOpen}
          onOpenChange={setTapsModalOpen}
          onSynced={reload}
        />

        {/* AI 智能插件工坊 */}
        <AiPluginStudioModal
          open={studioOpen}
          onOpenChange={setStudioOpen}
          onPublished={reload}
        />
    </>
  )
}
