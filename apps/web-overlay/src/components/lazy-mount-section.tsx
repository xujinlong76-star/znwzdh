'use client'

import { startTransition, useEffect, useRef, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { ChevronDown } from 'lucide-react'

/**
 * 视口驱动的分区懒挂载（2026-11-08 深度扫描 P0-1）。
 *
 * ## 为什么需要它
 *
 * 首页在 SSR 阶段刻意只渲染前 `initialCategoryLimit` 个分类（默认 4，见 `app/page.tsx`
 * 的 `HOME_INITIAL_SSR_CATEGORIES`），把未压缩 HTML 压在预算内。但客户端水合后
 * `renderedCategories` 会**立即揭示全部分类**——于是浏览器实测被撑到
 * **873 张卡片 / 42,803 个 DOM 节点 / 移动端页高 22,426px**，Lighthouse 的
 * 「excessive DOM size」阈值（3,000）被超过 14 倍，低端机上连首屏按钮都要等
 * 12.5 秒才可点（见 `scripts/scan-mobile-diy-timing.mjs` 的实测）。
 *
 * 也就是说：**水合后的行为把 SSR 阶段精心设的预算又还回去了**。本组件把两边对齐——
 * 分类区块只在接近视口时才真正挂载，滚过去之后再回滚也不会卸载（避免抖动）。
 *
 * ## 与 SEO 的关系（这是本改动最容易被误解的地方）
 *
 * 本组件挂载的是「客户端第二次渲染」，改变不了服务端 HTML：爬虫拿到的首字节
 * 仍然包含 `initialCategoryLimit` 个分类的全部卡片链接，与改动前**完全一致**。
 * 未挂载分类的站点详情页由 `/sitemap.xml`（实测 5,193 条 `<loc>`）与
 * 分类页内链兜底发现，不存在「减少收录」的问题。
 *
 * ## 边界
 *
 * - 编辑态必须全量可见（用户要对所有卡片动手），走 `force`。
 *   多选态不再强制全量（P1-4：旧逻辑挂 873 卡 / 42,803 节点会卡死低端机；
 *   选中态是数据驱动，滚到某分类时它再懒挂载，挂载后 forceFull 展开供点选）。
 * - 不支持 `IntersectionObserver` 的环境直接挂载，不做功能阉割。
 * - 占位块保留分类标题、计数与锚点 id：站内目录带跳转、读屏顺序都不受影响。
 */
interface LazyMountSectionProps {
  /** 分类锚点 id（占位态挂在占位块上，挂载后由真实 section 承载，不会重复） */
  sectionId: string
  /** 分类标题，用于占位块的可见文案与无障碍名称 */
  title: string
  /** 站点计数，用于占位块与高度估算 */
  count: number
  /** 截断态真实高度（P1-7：调用方按分组结构算好传进来；不传则用 count 粗估） */
  estimatedHeight?: number
  /** 是否强制挂载（编辑态、多选态、搜索/筛选激活时都应为 true） */
  force?: boolean
  /** 视口预距，默认提前 800px 挂载 */
  rootMargin?: string
  /**
   * 分区即将挂载时调用（视口触发 / force / 手动展开）。
   * 首页 flight 分片用它触发按需取数：分类数据到齐后调用方重渲染，
   * 真实 section 随之挂载；取数中调用方在 children 里放加载态。
   */
  onVisible?: () => void
  /**
   * 轻量占位（未挂载时渲染）。不传时使用内置的 LazySectionPlaceholder
   * （分类标题 + 计数 + 手动展开入口）。
   */
  placeholder?: ReactNode
  /** 占位态可直达的一级分类链接（供首屏 SSR 内链暴露） */
  categoryHref?: string
  /** 占位态可直达的子分类入口（最多 6 条） */
  subLinks?: Array<{ title: string; href: string }>
  /** 分类一句简介（SSR 直出） */
  description?: string
  /** 分类 Top 6 代表站点链接（SSR 直出，助爬虫收录与用户快达） */
  topSites?: Array<{ id: string; title: string }>
  /** 真实分区内容 */
  children: ReactNode
}

/**
 * 懒挂载区块：进入视口（或收到定位事件）前只渲染占位，滚动到附近才挂载真实内容。
 * @param sectionId 区块 id
 * @param title 区块标题
 * @param count 区块条目数
 * @param estimatedHeight 占位预估高度
 * @param force 是否强制挂载
 * @param rootMargin 视口预加载边距
 * @param placeholder 自定义占位
 * @param children 区块内容
 * @returns 懒挂载区块
 */
export function LazyMountSection({
  sectionId,
  title,
  count,
  estimatedHeight,
  force = false,
  rootMargin = '360px',
  onVisible,
  placeholder,
  categoryHref,
  subLinks,
  description,
  topSites,
  children,
}: LazyMountSectionProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const [mounted, setMounted] = useState(false)
  // onVisible 身份随调用方 state 变化而变，用 ref 承载，避免反复重建 observer。
  const onVisibleRef = useRef(onVisible)
  onVisibleRef.current = onVisible
  const notifyVisible = () => onVisibleRef.current?.()

  useEffect(() => {
    if (typeof window === 'undefined') return
    // 收到定位到本区块的事件时立即挂载
    const handleTarget = (e: Event) => {
      const custom = e as CustomEvent<{ sectionId?: string }>
      if (custom.detail?.sectionId === sectionId) {
        notifyVisible()
        setMounted(true)
      }
    }
    window.addEventListener('lazy-mount-target', handleTarget)
    return () => window.removeEventListener('lazy-mount-target', handleTarget)
  }, [sectionId])

  useEffect(() => {
    if (force) {
      notifyVisible()
      setMounted(true)
      return
    }
    if (mounted) return
    const el = hostRef.current
    if (!el) return
    // 环境不支持时不做功能阉割：直接挂载
    if (typeof IntersectionObserver === 'undefined') {
      notifyVisible()
      setMounted(true)
      return
    }
    const io = new IntersectionObserver(
      (entries) => {
        // 程序化高速跳转进行时，忽略中途掠过的区块，避免大量 DOM 突发膨胀导致的锚点漂移与剧烈抖动；
        // 但若滚动恰停在本区内、intersection 状态不再变化，IO 不再回调会永不挂载——
        // 350ms 后按实时矩形复查一次，仍在预取距内就挂载。
        if (typeof window !== 'undefined' && (window as unknown as { __navhub_programmatic_scroll?: boolean }).__navhub_programmatic_scroll) {
          window.setTimeout(() => {
            const rect = el.getBoundingClientRect()
            if (rect.top < window.innerHeight + 1200 && rect.bottom > -1200) {
              notifyVisible()
              io.disconnect()
              startTransition(() => setMounted(true))
            }
          }, 350)
          return
        }
        if (entries.some((entry) => entry.isIntersecting)) {
          notifyVisible()
          io.disconnect()
          startTransition(() => setMounted(true))
        }
      },
      { rootMargin },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [force, mounted, rootMargin])

  if (mounted || force) return <>{children}</>

  return (
    <div ref={hostRef} id={sectionId} className="col-span-12" aria-label={`${title}（尚未展开）`}>
      {placeholder ?? (
        <LazySectionPlaceholder
          sectionId={sectionId}
          title={title}
          count={count}
          estimatedHeight={estimatedHeight}
          categoryHref={categoryHref}
          subLinks={subLinks}
          description={description}
          topSites={topSites}
        />
      )}
    </div>
  )
}

/**
 * 默认占位块：给出分类标题 / 计数 / 手动展开按钮。
 *
 * 手动展开按钮对键盘用户是**必需**的——没有它，Tab 顺序里这个分类整个不存在，
 * 而「滚动触发」对只按键盘的用户根本不会发生。
 */
export function LazySectionPlaceholder({
  sectionId,
  title,
  count,
  estimatedHeight: estimatedHeightProp,
  categoryHref,
  subLinks,
  description,
  topSites,
}: {
  sectionId: string
  title: string
  count: number
  estimatedHeight?: number
  categoryHref?: string
  subLinks?: Array<{ title: string; href: string }>
  description?: string
  topSites?: Array<{ id: string; title: string }>
}) {
  // P1-7：调用方传了截断态真实高度就用它；否则按全量 count 粗估（上限放宽到 1200px，
  // 旧公式 min(count, 6) 封顶 2 行 288px，与多子组真实高度脱节是滚动跳动的根因）。
  const estimatedHeight =
    estimatedHeightProp ?? Math.min(1200, Math.max(140, Math.ceil(count / 3) * 120 + 48))

  return (
    <section
      id={`${sectionId}-placeholder`}
      className="group relative scroll-m-16 rounded-2xl border border-dashed border-border/60 bg-muted/20 p-4 transition-colors duration-200"
      style={{
        minHeight: `${estimatedHeight}px`,
        containIntrinsicSize: `auto ${estimatedHeight}px`,
      }}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-1.5 h-5 rounded-full bg-primary/50" />
          <h2 className="text-base sm:text-xl font-bold tracking-tight text-foreground truncate">
            {categoryHref ? (
              <Link href={categoryHref} prefetch={false} className="hover:text-primary hover:underline underline-offset-4">
                {title}
              </Link>
            ) : (
              title
            )}
          </h2>
          <span className="text-xs font-mono px-2 py-0.5 rounded-full bg-muted/60 text-muted-foreground border border-border/40 shrink-0">
            {count} 站点
          </span>
        </div>
        <button
          type="button"
          onClick={() => {
            // 直接通知该分区完成挂载，并在下一微任务平滑对齐视口
            if (typeof window !== 'undefined') {
              window.dispatchEvent(new CustomEvent('lazy-mount-target', { detail: { sectionId } }))
            }
            requestAnimationFrame(() => {
              const el = document.getElementById(sectionId)
              el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
            })
          }}
          className="inline-flex items-center gap-1 rounded-lg border border-border/70 bg-background/80 px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:border-primary/40 hover:text-primary cursor-pointer shrink-0"
        >
          <ChevronDown className="w-3.5 h-3.5" />
          <span>滚动加载该分类</span>
        </button>
      </div>
      {description && (
        <p className="mt-1.5 text-xs text-muted-foreground leading-relaxed line-clamp-1">
          {description}
        </p>
      )}
      {(categoryHref || (subLinks && subLinks.length > 0)) && (
        <nav aria-label={`${title} 分类快捷入口`} className="mt-2.5 flex flex-wrap items-center gap-1.5 text-xs">
          {subLinks?.slice(0, 6).map((sub) => (
            <Link
              key={sub.href}
              href={sub.href}
              prefetch={false}
              className="inline-flex items-center rounded-full border border-border/60 bg-background/70 px-2.5 py-0.5 text-[11px] text-muted-foreground hover:border-primary/40 hover:text-primary transition-colors"
            >
              {sub.title}
            </Link>
          ))}
          {categoryHref && (
            <Link
              href={categoryHref}
              prefetch={false}
              className="inline-flex items-center rounded-full border border-primary/25 bg-primary/5 px-2.5 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/15 transition-colors"
            >
              查看全部 {count} 站 →
            </Link>
          )}
        </nav>
      )}
      {topSites && topSites.length > 0 && (
        <nav aria-label={`${title} 精选站点直达`} className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-[11px] text-muted-foreground shrink-0">代表站点：</span>
          {topSites.slice(0, 6).map((site) => (
            <Link
              key={site.id}
              href={`/site/${encodeURIComponent(site.id)}`}
              prefetch={false}
              className="inline-flex items-center rounded-md border border-border/50 bg-background/85 px-2 py-0.5 text-[11px] font-medium text-foreground hover:border-primary/40 hover:text-primary transition-colors"
            >
              {site.title}
            </Link>
          ))}
        </nav>
      )}
      <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4" aria-hidden="true">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="h-24 animate-pulse rounded-xl bg-muted/50" />
        ))}
      </div>
    </section>
  )
}
