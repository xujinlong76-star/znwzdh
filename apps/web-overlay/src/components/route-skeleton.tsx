/**
 * 路由级骨架屏（Server Component，无客户端 JS）。
 *
 * 为什么统一成一个组件：逐个手写骨架很容易与真实布局不一致 —— 骨架和内容
 * 形状对不上时，切换瞬间会「跳一下」，比没有骨架更糟。这里按三种页面形态
 * 给四个近似布局：
 *
 *   grid   —— 卡片墙（/hot、/tags、/videos、/category、/sites、/marketplace）
 *   detail —— 左文右卡（/graph）
 *   list   —— 单列列表（/import、/submit、/custom、/offline）
 *   home   —— 首页复合布局（侧栏 + 搜索顶栏 + 胶囊行 + 分类卡区）：
 *             首页页内 Suspense 的 fallback（app/page.tsx 同步壳），
 *             兼作 vm/ 展示模式变体的 loading 形态。**不接根
 *             app/loading.tsx**——祖先段骨架会给软 404 锁路由先刷
 *             200（见下方回归锁），首页流式边界只收在 page 内。
 *
 * 已接入路由清单（F2：路由级加载骨架补全；门禁见
 * test/route-state-coverage.test.ts，规范见 docs/ROUTE-STATE-CONVENTIONS.md）：
 *
 *   grid   — category/  marketplace/  search/  sites/  tags/
 *   list   — custom/  import/  offline/  submit/
 *
 *   （更早接入：hot/ videos/ graph/；me 族与 admin 族
 *     是形状逐块对齐的手写骨架，见门禁 HANDCRAFTED_SKELETONS，冻结不许再增。
 *     每条路由的 loading.tsx 只是「引这里对应形态」，不要在路由里手写骨架。
 *     原 preferences/ 已于 2026-12-11 并入 /me/settings 并重定向，不再单列；
 *     原 algorithms/ 已于 2026-12-11 删除。）
 *   （错误面 2026-11-08 收口：admin/ me/ graph/ 各自新增
 *     局部 error.tsx，不再落全局边界；加载面口径未变。）
 *   （软 404 回归锁：collections/ 与 site/[id] 不接 loading——骨架屏边界会先
 *     流式刷 200，notFound 就改不了状态码；锁见 collection-detail.test.ts、
 *     site-detail-404.test.ts、site-detail-performance.test.ts。）
 *
 * 说明：骨架只求「占位形状接近」，不追求像素级复刻；真实布局改动后
 * 只需调整这里一处。
 */
import { Skeleton } from "@/components/ui/skeleton";

type RouteSkeletonVariant = "grid" | "detail" | "list" | "home";

/**
 * 路由骨架屏：按 variant 渲染网格 / 详情 / 列表 / 首页占位。
 * @param variant 骨架形态（默认 grid）
 * @param count 占位数量（默认 12；home 形态固定 2 组 × 4 卡，
 *              与首页首屏 SSR 默认口径同构，不读 count）
 * @returns 路由骨架屏
 */
export function RouteSkeleton({
  variant = "grid",
  count = 12,
}: {
  variant?: RouteSkeletonVariant;
  count?: number;
}) {
  if (variant === "home") {
    // 与真实首页同构（navigation-content.tsx 外框 flex-col md:flex-row
    // min-h-screen；侧栏默认宽 md:w-64=256px、移动端为抽屉不占位；
    // 顶栏 px-3 sm:px-6 + min-h-14、搜索表单 h-10 rounded-xl、图标位
    // h-11 w-11；胶囊 min-h-9 pointer-coarse:min-h-11；卡区容器
    // px-3 sm:px-6 md:px-8、卡 min-h-[68px]）。搜索占位是块不是真
    // 表单——真搜索随数据区到达，骨架期不可输入，不冒充可交互。
    // 2 组 × 4 卡同 HOME_INITIAL_SSR_CATEGORIES_DEFAULT /
    // HOME_CARDS_PER_GROUP_DEFAULT（app/page.tsx）；总高 min-h-screen
    // 保证替换时内容向下生长、不回缩。
    return (
      <div className="flex flex-col md:flex-row min-h-screen" aria-busy="true" aria-live="polite">
        <span className="sr-only">正在加载内容</span>
        <div aria-hidden="true" className="hidden md:block w-64 shrink-0 border-r border-border/40 px-3 py-4 space-y-2">
          <Skeleton className="h-9 w-32 rounded-lg mb-4" />
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-9 w-full rounded-lg" />
          ))}
        </div>
        <div aria-hidden="true" className="flex-1 min-w-0 flex flex-col">
          <div className="px-3 sm:px-6 border-b border-border/40">
            <div className="flex min-h-14 items-center gap-2 py-1">
              <Skeleton className="h-10 flex-1 rounded-xl border" />
              <Skeleton className="h-11 w-11 rounded-lg shrink-0" />
              <Skeleton className="h-11 w-11 rounded-lg shrink-0 hidden sm:block" />
              <Skeleton className="h-11 w-11 rounded-lg shrink-0 hidden sm:block" />
            </div>
          </div>
          <div className="flex gap-1.5 px-3 sm:px-6 md:px-8 pt-2 overflow-hidden">
            {["w-24", "w-28", "w-24", "w-32"].map((w, i) => (
              <Skeleton key={i} className={`min-h-9 pointer-coarse:min-h-11 ${w} rounded-full shrink-0`} />
            ))}
          </div>
          <div className="px-3 sm:px-6 md:px-8 xl:px-4 pt-1 sm:pt-2 pb-8 flex-1 space-y-6">
            {Array.from({ length: 2 }).map((_, g) => (
              <div key={g} className="space-y-3">
                <Skeleton className="h-6 w-40 rounded-lg" />
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                  {Array.from({ length: 4 }).map((_, i) => (
                    <div key={i} className="min-h-[68px] rounded-xl border bg-card/50 p-3 flex items-center gap-3">
                      <Skeleton className="h-10 w-10 rounded-lg shrink-0" />
                      <div className="space-y-1.5 flex-1">
                        <Skeleton className="h-4 w-3/4 rounded" />
                        <Skeleton className="h-3 w-1/2 rounded" />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="container mx-auto px-4 py-8 max-w-7xl space-y-6" aria-busy="true" aria-live="polite">
      <span className="sr-only">正在加载内容</span>

      {/* 标题区：三条路由都有，形状一致 */}
      <div className="space-y-2">
        <Skeleton className="h-7 w-40 rounded-lg" />
        <Skeleton className="h-4 w-72 rounded" />
      </div>

      {variant === "grid" && (
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
          {Array.from({ length: count }).map((_, i) => (
            <div key={i} className="p-4 rounded-xl border bg-card/50 space-y-3">
              <div className="flex items-center gap-3">
                <Skeleton className="h-10 w-10 rounded-lg shrink-0" />
                <div className="space-y-1.5 flex-1">
                  <Skeleton className="h-4 w-3/4 rounded" />
                  <Skeleton className="h-3 w-1/2 rounded" />
                </div>
              </div>
              <Skeleton className="h-8 w-full rounded" />
            </div>
          ))}
        </div>
      )}

      {variant === "detail" && (
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-6">
          <div className="space-y-4">
            <div className="flex items-center gap-4">
              <Skeleton className="h-16 w-16 rounded-2xl" />
              <div className="space-y-2 flex-1">
                <Skeleton className="h-6 w-1/2 rounded" />
                <Skeleton className="h-4 w-2/3 rounded" />
              </div>
            </div>
            <Skeleton className="h-24 w-full rounded-xl" />
            <Skeleton className="h-40 w-full rounded-xl" />
          </div>
          <div className="space-y-4">
            <Skeleton className="h-32 w-full rounded-xl" />
            <Skeleton className="h-24 w-full rounded-xl" />
          </div>
        </div>
      )}

      {variant === "list" && (
        <div className="space-y-3">
          {Array.from({ length: count }).map((_, i) => (
            <div key={i} className="flex items-center gap-3 p-3 rounded-xl border bg-card/50">
              <Skeleton className="h-10 w-10 rounded-lg shrink-0" />
              <div className="space-y-1.5 flex-1">
                <Skeleton className="h-4 w-1/3 rounded" />
                <Skeleton className="h-3 w-1/2 rounded" />
              </div>
              <Skeleton className="h-8 w-20 rounded" />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
