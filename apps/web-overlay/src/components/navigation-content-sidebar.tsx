import { cn } from '@/lib/utils'
import { Sidebar } from '@/components/sidebar'
import type { NavigationData } from '@/types/navigation'
import type { SiteConfig } from '@/types/site'
import type { OverlayBehavior } from '@/components/ui/overlay'

export interface NavigationSidebarProps {
  sidebarNavigationData: NavigationData
  siteData: SiteConfig
  /** 中枢 active 在架口径计数（与目录带 / 分类页同源） */
  activeCounts?: ReadonlyMap<string, number>
  focusedCategoryId: string | null
  focusedSubCategoryId: string | null
  onSelectCategory: (categoryId: string | null, subCategoryId?: string | null) => void
  isSidebarOpen: boolean
  scrimProps: OverlayBehavior['scrimProps']
  containerProps: OverlayBehavior['containerProps']
  drawerSidebarMounted: boolean
  onCloseSidebar: () => void
}

/**
 * 首页侧栏（桌面端常驻导航 + 移动端抽屉），从 NavigationContent 拆出：
 * 纯展示 JSX，状态与回调全由调用方传入。
 */
export function NavigationSidebar({
  sidebarNavigationData,
  siteData,
  activeCounts,
  focusedCategoryId,
  focusedSubCategoryId,
  onSelectCategory,
  isSidebarOpen,
  scrimProps,
  containerProps,
  drawerSidebarMounted,
  onCloseSidebar,
}: NavigationSidebarProps) {
  return (
    <>
      <nav aria-label="站点分类导航" className="hidden lg:block relative z-20">
        <Sidebar
          navigationData={sidebarNavigationData}
          siteInfo={siteData}
          activeCounts={activeCounts}
          focusedCategoryId={focusedCategoryId}
          focusedSubCategoryId={focusedSubCategoryId}
          onSelectCategory={onSelectCategory}
          className="sticky top-0 h-screen"
        />
      </nav>

      <div className={cn(
        "fixed inset-0 z-50 transition-[opacity,visibility] lg:hidden",
        isSidebarOpen ? "opacity-100" : "invisible opacity-0 pointer-events-none"
      )}>
        <div
          {...scrimProps}
          className="absolute inset-0 bg-background/80 backdrop-blur-sm transition-opacity"
        />
        <div
          {...containerProps}
          id="mobile-nav-drawer"
          aria-label="站点导航"
          className={cn(
            "fixed inset-y-0 left-0 w-3/4 max-w-xs bg-background depth-modal transform transition-transform duration-[--duration-base] ease-in-out outline-none focus-visible:ring-2 focus-visible:ring-ring",
            isSidebarOpen ? "translate-x-0" : "-translate-x-full"
          )}
        >
          {drawerSidebarMounted && (
            <Sidebar
              navigationData={sidebarNavigationData}
              siteInfo={siteData}
              activeCounts={activeCounts}
              brandAsHeading={false}
              focusedCategoryId={focusedCategoryId}
              focusedSubCategoryId={focusedSubCategoryId}
              onSelectCategory={onSelectCategory}
              onClose={onCloseSidebar}
            />
          )}
        </div>
      </div>
    </>
  )
}
