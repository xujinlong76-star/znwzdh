import type { NavigationData } from '@/types/navigation'
import type { SiteConfig } from '@/types/site'
import type { CinemaInitialData } from '@/components/home-drama-cinema'
import type { HubPluginItem } from '@/lib/navhub-api/plugins'
import type { CanonicalCardDisplayMode } from '@/lib/modular/card-display-modes'
import type { HomeCategoryIndex } from '@/lib/modular/category-index'
import type { WorkspaceId } from '@/lib/workspaces'

export interface FoldedCategoryHighlight {
  description?: string
  topSites: Array<{ id: string; title: string }>
}
import {
  countCategorySites,
  estimateTruncatedSectionHeight,
  type CountableCategory,
} from '@/lib/modular/category-counts'
export interface DirectoryLink {
  id: string
  /** URL 标识（slug；历史行没 slug 时是 id） */
  slug: string
  title: string
  count: number
}

export interface NavigationContentProps {

  /**
   * 首页初始导航数据：flight 分片后只含前 initialCategoryLimit 个分类
   * 的全量数据（其余分类见 categoryIndex，按需取数）。
   * initialCategoryLimit<=0 时服务端下发全量，与旧行为一致。
   */
  navigationData: NavigationData
  /**
   * 全部分类的轻量索引（id/标题/站点数/子分类结构，不含站点记录）。
   * 用于渲染未下发分类的占位块与侧栏、以及按需取数时的 id 清单。
   * 缺省时（旧调用方）退回 navigationData 全量，无分片。
   */
  categoryIndex?: HomeCategoryIndex
  siteData: SiteConfig
  /** 服务端生成的达标分类入口（首页目录带）；中枢失败时为空数组 */
  directoryLinks?: DirectoryLink[]
  /**
   * 每组首屏渲染的卡片数（超出部分点「展开全部」客户端揭示）。
   * 由服务端按 NAVHUB_HOME_CARDS_PER_GROUP 注入；<=0 表示不限制。
   */
  cardsPerGroup?: number
  /**
   * 首页首屏渲染的分类数上限（超出部分在客户端挂载后即时渲染）。
   * 由服务端按 NAVHUB_HOME_INITIAL_SSR_CATEGORIES 注入；<=0 表示不限制。
   */
  initialCategoryLimit?: number
  /**
   * 服务端从 `nav_view_mode` Cookie 解析出的初始网址展示模式（Zero-CLS SSR 渲染）。
   */
  initialCardDisplayMode?: CanonicalCardDisplayMode
  /** 服务端工作区视角（/workspace/[id] 或 ?workspace= 重写时直出对应置顶分类） */
  initialWorkspace?: WorkspaceId
  /** 未首屏全量下发的折叠分类导语与 Top 6 代表站点链接（SSR 直出给爬虫与首屏快速定位） */
  foldedCategoryHighlights?: Record<string, FoldedCategoryHighlight>
  /**
   * 影院区首屏初始数据（page.tsx 传给短剧微胶囊 + 迷你剧场小窗）
   */
  cinemaInitial?: CinemaInitialData
  /** 插件精选微胶囊与小窗数据 */
  pluginItems?: Pick<HubPluginItem, "id" | "slug" | "name" | "kind">[] | null
  /* todayBadge（考试数据源）随 #619 删除；pluginSpotlight 槽位与方案 C「去插件精选」冲突不引入，DIY 内 PluginSpotlightContent 保留。 */
  /**
   * 新增，可选：服务端导航目录处于降级态（loadNavigationCatalog().degraded）。
   * 缺省 false = 不渲染降级条。SPEC §3.1 / AC-3.1a、AC-3.1b。
   */
  degradedCatalog?: boolean
  /** 新增，可选：降级条「重试」回调。缺省 = window.location.reload() */
  onRetryCatalog?: () => void
}
/**
 * 首屏立即挂载的分类数（2026-11-08 深度扫描 P0-1）。
 *
 * 其余分类交给 LazyMountSection 视口触发——水合后一次性挂载全部分类会把
 * 首页撑到 42,803 个 DOM 节点（Lighthouse 阈值 3,000）。
 * 注意这只影响「客户端第二次渲染」：服务端 HTML 的卡片链接数量由
 * app/page.tsx 的 HOME_INITIAL_SSR_CATEGORIES 决定，与本常量无关。
 */
export const EAGER_CATEGORY_COUNT = 3

/**
 * 子分类拖拽的落点换算（指针/键盘通用）：子分组没有自己的 droppable，
 * 落点事件的目标是父级 section；按指针 y 在同级分组里定位。
 * - 指针在某分组框内 → 该分组 + 半区（上半插前，下半插后）；
 * - 指针在间隙/分组外 → 纵向最近的分组，半区按指针相对该分组中心算。
 * 键盘拖拽的虚拟指针也在 operation.position.current 里（从手柄中心起，
 * 方向键每次移 10px / Shift+方向键 50px），同样走这条路。
 * 返回 null = 同级里没有任何已挂载的分组元素（父级折叠/未渲染）。
 */
export function resolveSubDropTarget(
  siblingIds: readonly string[],
  pointerY: number,
): { targetId: string; after: boolean } | null {
  if (typeof document === 'undefined') return null
  let best: { id: string; rect: DOMRect; distance: number } | null = null
  for (const id of siblingIds) {
    const el = document.getElementById(id)
    if (!el) continue
    const rect = el.getBoundingClientRect()
    if (rect.height <= 0) continue
    const distance =
      pointerY < rect.top ? rect.top - pointerY : pointerY > rect.bottom ? pointerY - rect.bottom : 0
    if (!best || distance < best.distance) best = { id, rect, distance }
  }
  if (!best) return null
  return { targetId: best.id, after: pointerY >= best.rect.top + best.rect.height / 2 }
}

/**
 * flight 分片：索引占位分类的加载态（Bento 块级 / 聚焦态共用，2026-12-01 返工）。
 *
 * 占位只有 totalCount + 结构、无站点记录：真实分区在取数完成后才挂载；
 * 取数中显示加载态，失败给重试入口。数字与高度读 totalCount，与真实
 * 分区一致（见 lib/modular/category-counts.ts）。
 */
export function CategoryLoadingFallback({
  category,
  isLoading,
  loadFailed,
  cardsPerGroup,
  onRetry,
}: {
  category: CountableCategory & { id: string; title: string }
  isLoading: boolean
  loadFailed: boolean
  cardsPerGroup: number
  onRetry: () => void
}) {
  return (
    <section
      id={category.id}
      className="group relative scroll-m-16 rounded-2xl border border-dashed border-border/60 bg-muted/20 p-4"
      style={{ minHeight: `${estimateTruncatedSectionHeight(category, cardsPerGroup)}px` }}
      aria-busy={!loadFailed}
      aria-label={loadFailed ? `${category.title}（加载失败）` : `${category.title}（正在加载）`}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-1.5 h-5 rounded-full bg-primary/50" />
          <h2 className="text-base sm:text-xl font-bold tracking-tight text-foreground truncate">{category.title}</h2>
          <span className="text-xs font-mono px-2 py-0.5 rounded-full bg-muted/60 text-muted-foreground border border-border/40 shrink-0">
            {countCategorySites(category)} 站点
          </span>
        </div>
        {loadFailed ? (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-1 rounded-lg border border-border/70 bg-background/80 px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:border-primary/40 hover:text-primary cursor-pointer shrink-0"
          >
            加载失败，点按重试
          </button>
        ) : (
          <span className="inline-flex items-center gap-2 text-xs text-muted-foreground shrink-0">
            <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-primary/30 border-t-primary" aria-hidden="true" />
            正在加载该分类…
          </span>
        )}
      </div>
      {/* 骨架卡片：旧版只有标题行+spinner，快滚落进未挂载区是整屏空白 */}
      {!loadFailed ? (
        <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4" aria-hidden="true">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="h-24 animate-pulse rounded-xl bg-muted/50" />
          ))}
        </div>
      ) : null}
    </section>
  )
}
