'use client'

/**
 * `/vm/[mode]` 轻量变体（W8-02，2026-11-30）。
 *
 * 变体前：`vm/[mode]/page.tsx` 直接 `export { default } from "../../page"`，
 * 与首页共用同一份页面实现、同一份客户端 chunk——预算文件里两者同值 1,486,848 B。
 * 变体后：本组件只渲染「站卡网格 + 搜索入口 + 模式切换」，独立的客户端树。
 *
 * 保留的契约：
 * - 同一份服务端数据（`getData` / `loadDirectoryLinks`，见 lib/server/home-data）；
 * - 同一个展示模式注入：`InitialViewModeProvider` + `resolveEffectiveViewMode`
 *   （含 <640px 的 mobileFallback 降级），根节点同样带 `data-card-mode`；
 * - 同一个首屏分类上限：`initialCategoryLimit` 之外的分类水合后即时挂载；
 * - 卡片速览（`SitePeekDialog`）仍可用，且是动态加载（不在首屏初始 chunk 里）；
 * - 主内容地标 `#main-content` 在本组件上（见 test/main-landmark.test.ts）。
 *
 * 刻意不带的（第二波清单见 lane 笔记）：
 * - 侧栏、顶栏工具条、半屏坞、快捷坞、胶囊行（影院/插件精选/今日中心入口）、
 *   DIY 触发器与编辑态、目录药丸工具条、Bento 画布、页脚；
 * - 添加自定义网址入口：添加按钮只在编辑态（`CategoryInSituControls` 的
 *   `isEditingLayout` 门）与专属私人分类里出现，轻量变体既不进编辑态、也不渲染
 *   专属分类，因此 `setAddSiteTargetCatId` 在这里是空实现——不是死按钮，
 *   是该入口在轻量变体里本来就不存在；
 * - DIY 排序/隐藏偏好仍生效：分类顺序与隐藏取自 `useHomeDIY` 的 store
 *  （与完整首页同一份本地状态），只读、不写。
 *
 * 模式切换：下拉选模式后写 `nav_view_mode` Cookie 并整页重载，proxy 按 Cookie
 * 重写到对应变体（选 standard 则回落首页标准变体）。不经过顶栏切换器——
 * 顶栏本身就是被拆掉的重件之一。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import dynamic from 'next/dynamic'
import { NavigationCategorySection } from '@/components/navigation-category-section'
import { InitialViewModeProvider, useIsMobileViewport } from '@/components/initial-view-mode-context'
import {
  VIEW_MODE_IDS,
  VIEW_MODE_REGISTRY,
  getGridClassForCardMode,
  normalizeCardDisplayMode,
  resolveEffectiveViewMode,
  type CanonicalCardDisplayMode,
} from '@/lib/modular/card-display-modes'
import { useHomeDIY } from '@/lib/modular/use-home-diy'
import { writeViewModeCookie } from '@/lib/modular/view-mode-cookie'
import type { NavigationData, NavigationSubItem } from '@/types/navigation'
import type { SiteConfig } from '@/types/site'

// 卡片速览只在点开时才下载：与完整首页同款动态加载，不进首屏初始 chunk。
const SitePeekDialog = dynamic(
  () => import('@/components/site-peek-dialog').then((m) => m.SitePeekDialog),
  { ssr: false, loading: () => null },
)

export interface VmLightContentProps {
  navigationData: NavigationData
  siteData: SiteConfig
  directoryLinks: Array<{ id: string; slug: string; title: string; count: number }>
  cardsPerGroup: number
  initialCategoryLimit: number
  initialCardDisplayMode: CanonicalCardDisplayMode
}

export function VmLightContent({
  navigationData,
  siteData,
  directoryLinks,
  cardsPerGroup,
  initialCategoryLimit,
  initialCardDisplayMode,
}: VmLightContentProps) {
  // 与完整首页同款：把 SSR 模式喂给 DIY store（卡片排序/隐藏/置顶读同一份本地状态）。
  const { cardDisplayMode, categoryOrder, hiddenCategoryIds } = useHomeDIY(initialCardDisplayMode)
  const isMobileViewport = useIsMobileViewport()
  const effectiveCardDisplayMode = resolveEffectiveViewMode(cardDisplayMode, isMobileViewport)
  const gridColumnsClass = useMemo(
    () => getGridClassForCardMode(effectiveCardDisplayMode, 12),
    [effectiveCardDisplayMode],
  )

  // 首屏分类上限：与完整首页同款——上限外的分类水合后即时挂载（SSR HTML 预算杠杆）。
  const [mounted, setMounted] = useState(false)
  useEffect(() => {
    setMounted(true)
  }, [])

  const categories = useMemo(() => {
    const all = (navigationData?.navigationItems ?? []).filter((c) => c.enabled !== false)
    const hidden = new Set(hiddenCategoryIds ?? [])
    const visible = all.filter((c) => !hidden.has(c.id))
    if (!categoryOrder || categoryOrder.length === 0) return visible
    const rank = new Map(categoryOrder.map((id, i) => [id, i]))
    return [...visible].sort(
      (a, b) => (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER),
    )
  }, [navigationData, categoryOrder, hiddenCategoryIds])
  const allCategoryIds = useMemo(() => categories.map((c) => c.id), [categories])
  const visibleCategories =
    initialCategoryLimit > 0 && !mounted ? categories.slice(0, initialCategoryLimit) : categories

  const siteTitleById = useMemo(() => {
    const map = new Map<string, string>()
    for (const cat of categories) {
      map.set(cat.id, cat.title)
      for (const item of cat.items ?? []) map.set(item.id, item.title)
      for (const sub of cat.subCategories ?? []) {
        map.set(sub.id, sub.title)
        for (const item of sub.items ?? []) map.set(item.id, item.title)
      }
    }
    return map
  }, [categories])

  const [peek, setPeek] = useState<{ item: NavigationSubItem; categoryId?: string } | null>(null)
  // 轻量变体不进编辑态：这两个回调在渲染路径上不会被调用（见文件头注释），
  // 仍用稳定空实现占位，避免每次渲染新建引用、破坏 NavigationCategorySection 的 memo。
  const noop = useCallback(() => {}, [])
  const handlePeekItem = useCallback(
    (item: NavigationSubItem | null, categoryId?: string) =>
      setPeek(item ? { item, categoryId } : null),
    [],
  )

  const brandTitle = siteData?.basic?.title?.trim() || '首页'

  return (
    <InitialViewModeProvider value={initialCardDisplayMode}>
      <div data-card-mode={effectiveCardDisplayMode}>
        <header className="mx-auto w-full max-w-[1600px] px-4 sm:px-6 md:px-8 pt-4">
          <div className="flex flex-wrap items-center gap-3">
            <Link href="/" className="text-base font-bold text-foreground hover:text-primary">
              {brandTitle}
            </Link>
            <form action="/search" method="get" role="search" className="min-w-0 flex-1">
              <label htmlFor="vm-light-search" className="sr-only">
                搜索网站
              </label>
              <input
                id="vm-light-search"
                name="q"
                type="search"
                placeholder="搜索网站…"
                autoComplete="off"
                className="w-full max-w-md rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
              />
            </form>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              展示模式
              <select
                value={effectiveCardDisplayMode}
                onChange={(e) => {
                  const next = normalizeCardDisplayMode(e.target.value)
                  writeViewModeCookie(next)
                  window.location.reload()
                }}
                className="rounded-lg border border-border bg-background px-2 py-2 text-sm text-foreground"
              >
                {VIEW_MODE_IDS.map((id) => (
                  <option key={id} value={id}>
                    {VIEW_MODE_REGISTRY[id].label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {directoryLinks.length > 0 ? (
            <nav aria-label="分类目录" className="mt-3 flex flex-wrap gap-2">
              {directoryLinks.map((link) => (
                <Link
                  key={link.id}
                  href={`/category/${link.slug}`}
                  className="rounded-full border border-border/70 bg-background px-2.5 py-1 text-xs text-foreground hover:text-primary hover:border-primary/40"
                >
                  {link.title}
                </Link>
              ))}
            </nav>
          ) : null}
        </header>

        <main id="main-content" className="mx-auto w-full max-w-[1600px] px-4 sm:px-6 md:px-8">
          {visibleCategories.map((category, index) => (
            <NavigationCategorySection
              key={category.id}
              category={category}
              index={index}
              totalCategories={categories.length}
              allCategoryIds={allCategoryIds}
              gridColumnsClass={gridColumnsClass}
              cardDisplayMode={effectiveCardDisplayMode}
              selectionMode={false}
              selectedIds={[]}
              siteData={siteData}
              setAddSiteTargetCatId={noop}
              setPeekItem={handlePeekItem}
              keyboardHintId="navhub-card-keyboard-hint"
              toggleSelectOne={noop}
              cardsPerGroup={cardsPerGroup}
              siteTitleById={siteTitleById}
            />
          ))}
        </main>

        <footer className="mx-auto w-full max-w-[1600px] px-4 sm:px-6 md:px-8 py-6">
          <nav aria-label="站点目录" className="flex flex-wrap gap-4 text-xs text-muted-foreground">
            <Link href="/sites" className="hover:text-primary">
              全部网站
            </Link>
            <Link href="/category" className="hover:text-primary">
              全部分类
            </Link>
            <Link href="/marketplace" className="hover:text-primary">
              插件市场
            </Link>
            <Link href="/tags" className="hover:text-primary">
              全部标签
            </Link>
          </nav>
        </footer>

        {peek ? (
          <SitePeekDialog
            item={peek.item}
            open
            onOpenChange={(open) => {
              if (!open) setPeek(null)
            }}
            categoryId={peek.categoryId}
          />
        ) : null}
      </div>
    </InitialViewModeProvider>
  )
}
