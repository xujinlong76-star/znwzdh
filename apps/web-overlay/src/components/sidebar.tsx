'use client'

import { useState, useEffect, useCallback, useRef, memo, useId } from 'react'
import Link from 'next/link'
import Image from 'next/image'
import dynamic from 'next/dynamic'
import { cn } from '@/lib/utils'
import { preferredScrollBehavior } from '@/lib/motion'
import { Button } from '@/registry/new-york/ui/button'
import { ScrollArea } from '@/registry/new-york/ui/scroll-area'
import type { NavigationData } from '@/types/navigation'
import type { SiteConfig } from '@/types/site'
import { ChevronDown, ChevronLeft, ChevronRight, Compass, Layers, SlidersHorizontal, Star, X } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { NavIcon } from '@/components/nav-icon'
import { NAV_ICON_FALLBACK, isIconUrl, resolveNavIcon } from '@/lib/nav-icons'
import { WorkspaceSwitcher } from '@/components/workspace/workspace-switcher'
/**
 * CRDT 同步状态小药丸（Bundle 瘦身续刀：CRDT 引擎按需加载）。
 *
 * 小药丸整棵子树（pill 本体 + useCrdtRoaming hook + lib/crdt-sync +
 * lib/crdt-presence，约 19.5KB 代码）只在挂载后经 effect 启动同步引擎，
 * 首屏只需要一个“连接中”态的按钮。`next/dynamic({ ssr: false })` 让
 * 整棵子树离开 `/` 初始 chunk；占位按钮与小药丸 'syncing' 态像素一致
 * （同款式 + 12px 纯 CSS 转圈，不引新图标），chunk 到达后无缝替换、零 CLS。
 * 占位按钮在 chunk 到达前点击无响应（窗口本机 <100ms、慢速网约 300–600ms），
 * 与手柄第三刀 a 接受的“进入编辑态才加载”同一取舍。
 *
 * 与 0622 方案书 §4.1 的差别（已实测纠正）：方案书只让引擎（sync +
 * presence）走 effect 内 await import、小药丸留静态——那样只能省
 * 5.7–7.3KB（hook 经 pill 静态 import 仍在初始 chunk 里），盖不住
 * 7KB 缺口；本刀把整棵子树（含 hook 与 pill 本体）一次 dynamic，
 * 预期省 10.7–13.6KB。（算法实验室曾是引擎的另一静态 import 方，
 * 已于 2026-12-11 删除，不影响本刀。）
 */
const CrdtSyncStatusPill = dynamic(
  () =>
    import('@/components/crdt/crdt-sync-status-pill').then(
      (m) => m.CrdtSyncStatusPill,
    ),
  { ssr: false, loading: () => <CrdtSyncStatusPillPlaceholder /> },
)

/** 小药丸 chunk 到达前的静态占位：与 'syncing' 态同款式、同尺寸、无新依赖。 */

/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

function CrdtSyncStatusPillPlaceholder() {
  return (
    <button
      type="button"
      aria-label="多端协同中… - 查看多端协同状态"
      className="inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-full border border-success/30 bg-success/10 dark:bg-success/15 px-2.5 py-1 text-xs text-success-foreground font-medium transition-all hover:bg-success/20 shadow-2xs"
    >
      <span
        aria-hidden
        className="h-3 w-3 animate-spin rounded-full border-2 border-emerald-600/30 border-t-emerald-600 dark:border-t-emerald-400"
      />
      <span className="text-[11px] shrink-0 whitespace-nowrap font-semibold text-success-foreground inline">
        多端协同中…
      </span>
    </button>
  )
}
import { useHomeDIY } from '@/lib/modular/use-home-diy'
import { useFeatureMask } from '@/lib/modular/feature-mask-store'
import { sidebarShortTitle } from '@/lib/sidebar-titles'
import { sidebarRailTitle } from '@/lib/sidebar-titles'
import { SIDEBAR_COLLAPSED_KEY } from '@/lib/sidebar-bootstrap'
import { partitionSidebarCategories } from '@/lib/homepage-slim'
import { readRaw, removeRaw, writeRaw } from '@/lib/browser-storage'

interface SidebarProps extends React.HTMLAttributes<HTMLDivElement> {
  navigationData: NavigationData
  siteInfo: SiteConfig
  onClose?: () => void
  /** 品牌标题是否渲染为 h1。默认 true；移动抽屉传 false，保证同一页面
      DOM 内恰好一个 h1（复核 2026-11-20 首屏瘦身第 1 项）。 */
  brandAsHeading?: boolean
  /** 当前直达聚焦的一级分类 ID（点击左侧分类后直接完整展示该分类全部内容） */
  focusedCategoryId?: string | null
  /** 当前直达聚焦的二级子分类 ID */
  focusedSubCategoryId?: string | null
  /** 点击侧栏分类/子分类的统一回调；传 null 回到全部探索全景 */
  onSelectCategory?: (categoryId: string | null, subCategoryId?: string | null) => void
}

// P0-2：包 memo——navigationData 已 memo 化、onClose 已 useCallback 化。
/**
 * 侧栏品牌短名（2026-11-21）。
 *
 * 210px 侧栏里放不下「山羊胡网址导航大全」这类长全称（实测 truncate 成
 * 「山羊胡网址导航...」）。这里把可识别的长尾后缀（网址导航大全 / 导航大全 /
 * 网址导航 / 大全）去掉，得到「山羊胡导航」这样的干练主标；全称仍通过
 * Link 的 title / aria-label 完整保留，悬停与读屏都能拿到。
 *
 * 只在「确实过长」时才裁剪（> 6 个字符），短品牌名原样返回，避免把
 * 用户自定义的短站名也削掉。
 */
function shortBrandName(full: string): string {
  const name = (full || '').trim()
  if (name.length <= 6) return name
  // 只削「网址」「大全」这类冗余修饰，**保留「导航」**——
  // 上一版正则 /(网址)?导航(大全)?$/ 会把「导航」一起吃掉，
  // 结果「山羊胡网址导航大全」变成光秃秃的「山羊胡」（实测宽度只剩 41px）。
  const trimmed = name.replace(/网址/g, '').replace(/大全/g, '').trim()
  if (!trimmed) return name
  // 仍超过 6 字时按字面截断，保证在 210px 侧栏内不出现省略号
  return trimmed.length > 6 ? trimmed.slice(0, 6) : trimmed
}

/**
 * 侧栏一级分类短标题见 lib/sidebar-titles.ts（P0 C 线）：
 * 7 个 5–6 字分类收成 4 字行内显示，全称仍挂 title / tooltip / aria-label。
 */
export const Sidebar = memo(function Sidebar({
  className,
  navigationData,
  siteInfo,
  onClose,
  brandAsHeading = true,
  focusedCategoryId = null,
  focusedSubCategoryId = null,
  onSelectCategory,
}: SidebarProps) {
  /* 侧栏不再渲染通知铃铛：订阅源只保留顶栏一处（见页脚注释）。 */
  /* 2026-11-21：侧栏铃铛已移除，未读订阅与角标文案随之删掉——
     同一个订阅源现在只服务顶栏铃铛一处，避免两处红点不同步。 */
  /* 桌面侧栏与移动抽屉同页双挂载：子分类展开区 id 必须带实例前缀，
     否则 subcategory-* 重复（DS1204-D videos 实测 12 处）且 aria-controls 串扰。 */
  const uid = useId().replace(/:/g, '')
  const { collapsedCategoryIds, hiddenCategoryIds, expandCategory } = useHomeDIY()
  const { isModuleHidden, isCategoryHidden, isSubcategoryHidden, bypassMaskTemporarily } = useFeatureMask()

  // 滚到指定分类：先发懒挂载事件让目标区先渲染，再程序化滚动
  const scrollToSection = (id: string, parentCategoryId?: string) => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('lazy-mount-target', { detail: { sectionId: id } }))
      ;(window as unknown as { __navhub_programmatic_scroll?: boolean }).__navhub_programmatic_scroll = true
      setTimeout(() => {
        if (typeof window !== 'undefined') {
          ;(window as unknown as { __navhub_programmatic_scroll?: boolean }).__navhub_programmatic_scroll = false
        }
      }, 700)
    }
    if (parentCategoryId && collapsedCategoryIds.includes(parentCategoryId)) {
      expandCategory(parentCategoryId)
    } else if (collapsedCategoryIds.includes(id)) {
      expandCategory(id)
    }

    // 若刚展开了折叠分类，DOM 节点在下一帧呈现，通过 requestAnimationFrame 执行平滑滚动
    requestAnimationFrame(() => {
      const element = document.getElementById(id)
      if (element) {
        element.scrollIntoView({ behavior: preferredScrollBehavior() })
        onClose?.()
      } else {
        setTimeout(() => {
          const retry = document.getElementById(id)
          if (retry) {
            retry.scrollIntoView({ behavior: preferredScrollBehavior() })
            onClose?.()
          }
        }, 60)
      }
    })
  }

  // 点分类：切换激活分类并收起其他已展开的子分类
  const handleCategoryClick = (categoryId: string) => {
    setActiveCategoryId(categoryId)
    if (onSelectCategory) {
      onSelectCategory(categoryId, null)
      onClose?.()
      // 切换不同分类时自动收起其他无关分类已展开的子分类列表，保持侧栏清爽不撑高
      setExpandedCategories((prev) => (Object.hasOwn(prev, categoryId) && prev[categoryId] ? { [categoryId]: true } : {}))
      return
    }
    scrollToSection(categoryId)

    // 如果有子分类，切换展开/收起状态（手风琴模式：展开新类时自动收起其他类）
    const category = navigationData.navigationItems.find(cat => cat.id === categoryId)
    if (category?.subCategories && category.subCategories.length > 0) {
      toggleCategory(categoryId)
    }
  }

  // 渲染分类图标：无图标用默认图标，URL 图标用图片渲染
  const renderIcon = (iconName?: string) => {
    if (!iconName) return <NAV_ICON_FALLBACK className="h-4 w-4" />;

    if (isIconUrl(iconName)) {
      return (
        <Image
          src={iconName}
          alt=""
          width={16}
          height={16}
          className="h-4 w-4"
        />
      );
    }

    // 已知名字走静态映射（可被 tree-shaking，零额外体积、无闪烁）；
    // 表外名字交给 NavIcon 按需拉取，行为与旧的整包查找一致。
    const StaticIcon = resolveNavIcon(iconName);
    if (StaticIcon) return <StaticIcon className="h-4 w-4" />;
    return <NavIcon name={iconName} className="h-4 w-4" />;
  }

  // 品牌 Logo 加载失败回退（58q8 ④）：配置值可能是已失效的旧路径，
  // 加载失败后切到站内真实资产 /icons/icon-192.png，不再裂图。
  const [failedLogoSrc, setFailedLogoSrc] = useState<string | null>(null)
  const configuredLogo = siteInfo.appearance.logo || '/logo.png'
  const brandLogoSrc = failedLogoSrc === configuredLogo ? '/icons/icon-192.png' : configuredLogo

  // 使用对象存储每个分类的展开状态（默认收起）
  const [expandedCategories, setExpandedCategories] = useState<Record<string, boolean>>(() => {
    return navigationData.navigationItems.reduce((acc, category) => {
      setOwnRecordValue(acc, category.id, false)
      return acc
    }, {} as Record<string, boolean>)
  })

  // 当前在视口内激活的一级分类 ID（用于左侧导航高亮与指示条）
  const [activeCategoryId, setActiveCategoryId] = useState<string | null>(() => {
    return navigationData.navigationItems[0]?.id ?? null
  })

  // 监听主区分类滚动位置与侧边栏主动点击，实时同步当前激活分类
  useEffect(() => {
    // 监听懒挂载目标事件：主区分类滚动到某分类时同步侧栏激活态
    const onTarget = (e: Event) => {
      const targetId = (e as CustomEvent<{ sectionId?: string }>).detail?.sectionId
      if (!targetId) return
      const matchedCat = navigationData.navigationItems.find(
        (cat) => cat.id === targetId || cat.subCategories?.some((s) => s.id === targetId),
      )
      if (matchedCat) setActiveCategoryId(matchedCat.id)
    }
    window.addEventListener('lazy-mount-target', onTarget)

    let rafId: number | null = null
    // 主区滚动：rAF 节流后按最近分类同步侧栏激活态，程序化滚动时不抢
    const onScroll = () => {
      if (rafId !== null) return
      rafId = requestAnimationFrame(() => {
        rafId = null
        if ((window as unknown as { __navhub_programmatic_scroll?: boolean }).__navhub_programmatic_scroll) {
          return
        }
        let bestId: string | null = null
        let bestOffset = Number.POSITIVE_INFINITY
        for (const cat of navigationData.navigationItems) {
          const el = document.getElementById(cat.id)
          if (!el) continue
          const rect = el.getBoundingClientRect()
          if (rect.bottom > 110 && rect.top < window.innerHeight * 0.65) {
            const dist = Math.abs(rect.top - 110)
            if (dist < bestOffset) {
              bestOffset = dist
              bestId = cat.id
            }
          }
        }
        if (bestId) setActiveCategoryId(bestId)
      })
    }

    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      window.removeEventListener('lazy-mount-target', onTarget)
      window.removeEventListener('scroll', onScroll)
      if (rafId !== null) cancelAnimationFrame(rafId)
    }
  }, [navigationData.navigationItems])

  // 展开 / 收起分类子列表：手风琴式，展开一个自动收起其他
  const toggleCategory = (categoryId: string) => {
    // 手风琴自动收起：展开某一分类子列表时，自动收起其他无关分类的子列表
    setExpandedCategories((prev) => (Object.hasOwn(prev, categoryId) && prev[categoryId] ? {} : { [categoryId]: true }))
  }

  const [sidebarWidth, setSidebarWidth] = useState<number | null>(null)
  const [isResizingSidebar, setIsResizingSidebar] = useState(false)
  // 2026-11-25 左侧栏自由折叠为「仅显示图标」模式（持久化本机，水合安全，仅桌面端生效）
  const [isCollapsed, setIsCollapsed] = useState(false)
  const collapsed = !onClose && isCollapsed

  useEffect(() => {
    try {
      const saved = readRaw(SIDEBAR_COLLAPSED_KEY)
      if (saved === '1') {
        setIsCollapsed(true)
        document.documentElement.setAttribute('data-sidebar-collapsed', 'true')
        return
      }
      if (saved === '0') {
        document.documentElement.setAttribute('data-sidebar-collapsed', 'false')
        return
      }
      /**
       * 没有显式选择时按宽度给默认值（2026-12-01 UI 实测）：
       * 1440 下侧栏固定吃 256px、主区只剩 1184；1024–1279 更紧（侧栏被钳到
       * 244，主区 ~780 只剩三列）。窄桌面默认收成 64px 图标栏，把宽度还给内容；
       * ≥1280 保持展开（与改动前一致）。用户一旦点过开关就写 '0'/'1'，此后
       * 无论视口多宽都尊重用户的显式选择。
       */
      /**
       * Priority+ 三档断点收敛（2026-12-13）：
       * - 1024–1439px（13 寸笔记本，含 1280/1366）：默认 68px 微缩导轨（图标 + 2 字短标），
       *   释放 140px+ 横向空间保主内容区 3–4 列卡片；
       * - >= 1440px（桌面宽屏）：默认完整展开，彻底消灭盲盒导航；
       * - 用户手动切换写入 localStorage，视口 resize 回 >=1440px 时自动恢复用户偏好。
       */
      if (window.matchMedia('(min-width: 1024px) and (max-width: 1439px)').matches) {
        setIsCollapsed(true)
        document.documentElement.setAttribute('data-sidebar-collapsed', 'true')
      } else {
        document.documentElement.setAttribute('data-sidebar-collapsed', 'false')
      }
    } catch {
      // 忽略本地存储读取失败
    }
  }, [])

  // 1024–1439px 区间追踪 + 防误触 250ms 悬停悬浮展开（position: fixed Overlay，绝不挤压主区触发 CLS）
  const [isLaptopRange, setIsLaptopRange] = useState(false)
  const [overlayExpanded, setOverlayExpanded] = useState(false)
  const [showMoreCategories, setShowMoreCategories] = useState(false)
  const hoverTimerRef = useRef<number | null>(null)

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const mq = window.matchMedia('(min-width: 1024px) and (max-width: 1439px)')
    const sync = () => {
      const inRange = mq.matches
      setIsLaptopRange(inRange)
      if (!inRange) setOverlayExpanded(false)
      // 断点自动接管（细则 #2）：未手动锁定时，resize 进入 1024–1439px 收成 68px 导轨，回到 >=1440px 自动恢复展开
      try {
        const saved = window.localStorage?.getItem(SIDEBAR_COLLAPSED_KEY)
        if (saved !== '1' && saved !== '0') {
          setIsCollapsed(inRange)
          document.documentElement.setAttribute('data-sidebar-collapsed', inRange ? 'true' : 'false')
        }
      } catch {
        // 忽略
      }
    }
    sync()
    mq.addEventListener?.('change', sync)
    return () => mq.removeEventListener?.('change', sync)
  }, [])

  const clearHoverTimer = useCallback(() => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = null
    }
  }, [])

  useEffect(() => clearHoverTimer, [clearHoverTimer])

  const handleRailPointerEnter = useCallback(() => {
    if (onClose || !isLaptopRange || !isCollapsed) return
    clearHoverTimer()
    hoverTimerRef.current = window.setTimeout(() => {
      setOverlayExpanded(true)
    }, 250)
  }, [onClose, isLaptopRange, isCollapsed, clearHoverTimer])

  const handleRailPointerLeave = useCallback(() => {
    clearHoverTimer()
    if (overlayExpanded) setOverlayExpanded(false)
  }, [clearHoverTimer, overlayExpanded])

  const toggleCollapsed = useCallback(() => {
    clearHoverTimer()
    // 1024–1439px 区间展开走 position: fixed 浮层抽屉，不挤主区卡片列宽防 CLS
    if (!onClose && isLaptopRange) {
      setOverlayExpanded((prev) => !prev)
      return
    }
    setIsCollapsed((prev) => {
      const next = !prev
      try {
        writeRaw(SIDEBAR_COLLAPSED_KEY, next ? '1' : '0')
        document.documentElement.setAttribute('data-sidebar-collapsed', next ? 'true' : 'false')
      } catch {
        // 忽略写入失败
      }
      return next
    })
  }, [clearHoverTimer, onClose, isLaptopRange])
  // P1-1 残留（2026-11-21）：侧栏最大宽随视口钳制。工具栏最小需 ~704px
  //（搜索 min 260 + 右侧工具组 ~430 + gap）+ 头部 padding 48px，主区至少留
  // 780px；420px 侧栏在 1024px 档只剩 604px，工具栏溢出约 148px
  //（header-layout-guard 锁 md:flex-nowrap，不能靠换行修）。故最大宽 =
  // min(420, 视口宽 − 780)，下限仍为最小宽 180（窄视口下桌面侧栏本就贴边）。
  const [viewportMaxWidth, setViewportMaxWidth] = useState(420)

  useEffect(() => {
    // 按视口宽算侧栏最大宽（180–420px），超宽时收窄当前宽
    const applyViewportMax = () => {
      const max =
        typeof window === 'undefined'
          ? 420
          : Math.max(180, Math.min(420, window.innerWidth - 780))
      setViewportMaxWidth(max)
      setSidebarWidth((prev) => {
        if (prev === null || prev <= max) return prev
        try {
          writeRaw('navhub_sidebar_width_px', String(max))
        } catch {
          // 忽略写入失败
        }
        return max
      })
    }
    applyViewportMax()
    window.addEventListener('resize', applyViewportMax)
    return () => window.removeEventListener('resize', applyViewportMax)
  }, [])

  useEffect(() => {
    try {
      const saved = readRaw('navhub_sidebar_width_px')
      if (saved) {
        const parsed = parseInt(saved, 10)
        // 存量宽度同样受视口钳制（1024px 档存 420 会读回 244）。
        const max =
          typeof window === 'undefined'
            ? 420
            : Math.max(180, Math.min(420, window.innerWidth - 780))
        if (Number.isFinite(parsed) && parsed >= 180 && parsed <= max) {
          setSidebarWidth(parsed)
        } else if (Number.isFinite(parsed) && parsed > max) {
          setSidebarWidth(max)
        }
      }
    } catch {
      // 忽略本地存储读取失败
    }
  }, [])

  const handleSidebarResizeStart = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      e.preventDefault()
      e.stopPropagation()
      const startX = e.clientX
      const startW = sidebarWidth ?? 256
      setIsResizingSidebar(true)
      const prevCursor = document.body.style.cursor
      const prevSelect = document.body.style.userSelect
      document.body.style.cursor = 'col-resize'
      document.body.style.userSelect = 'none'

      let latestW = startW
      let rafId: number | null = null

      // 拖拽改侧栏宽：rAF 节流，钳制在 180 到视口最大宽之间
      const onMove = (ev: PointerEvent) => {
        if (rafId !== null) return
        rafId = requestAnimationFrame(() => {
          rafId = null
          // P1-1 残留：拖拽上界为视口钳制后的最大宽（窄视口下 < 420）。
          const nextW = Math.max(180, Math.min(viewportMaxWidth, Math.round(startW + (ev.clientX - startX))))
          latestW = nextW
          setSidebarWidth(nextW)
        })
      }
      // 结束拖拽：取消待处理的 rAF、恢复光标与选中态
      const onUp = () => {
        if (rafId !== null) {
          cancelAnimationFrame(rafId)
          rafId = null
        }
        document.body.style.cursor = prevCursor
        document.body.style.userSelect = prevSelect
        setIsResizingSidebar(false)
        try {
          writeRaw('navhub_sidebar_width_px', String(latestW))
        } catch {
          // 忽略写入失败
        }
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onUp)
      }
      window.addEventListener('pointermove', onMove, { passive: true })
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onUp)
    },
    [sidebarWidth, viewportMaxWidth]
  )

  const handleSidebarResetWidth = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setSidebarWidth(null)
    try {
      removeRaw('navhub_sidebar_width_px')
    } catch {
      // 忽略删除失败
    }
  }, [])

  // P1-18：侧边栏宽度手柄键盘可用。方向键 ±16px（180–视口钳制最大宽，与拖拽
  // 边界一致）、Home/End 到两端、Enter 复位默认 256px（与双击同义）。
  // 键盘改动与拖拽一样写 localStorage，下次打开保持同一宽度。
  const handleSidebarResizeKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLButtonElement>) => {
      const current = sidebarWidth ?? 256
      const step = 16
      let next: number | null = null
      if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = Math.max(180, current - step)
      else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = Math.min(viewportMaxWidth, current + step)
      else if (e.key === 'Home') next = 180
      else if (e.key === 'End') next = viewportMaxWidth
      else if (e.key === 'Enter') {
        e.preventDefault()
        e.stopPropagation()
        setSidebarWidth(null)
        try {
          removeRaw('navhub_sidebar_width_px')
        } catch {
          // 忽略删除失败
        }
        return
      } else return
      e.preventDefault()
      e.stopPropagation()
      setSidebarWidth(next)
      try {
        writeRaw('navhub_sidebar_width_px', String(next))
      } catch {
        // 忽略写入失败
      }
    },
    [sidebarWidth, viewportMaxWidth]
  )

  const effectiveSidebarWidth =
    sidebarWidth !== null
      ? Math.min(sidebarWidth, viewportMaxWidth)
      : viewportMaxWidth < 256
        ? viewportMaxWidth
        : null

  const isOverlayFloating = !onClose && isLaptopRange && overlayExpanded
  const visualCollapsed = collapsed && !isOverlayFloating

  const visibleCategories = navigationData.navigationItems.filter((category) => {
    if (!bypassMaskTemporarily && (hiddenCategoryIds.includes(category.id) || isCategoryHidden(category.id))) {
      return false
    }
    const directCount = category.items?.length || 0
    const subCount = category.subCategories?.reduce((acc, sub) => acc + (sub.items?.length || 0), 0) || 0
    if (category.title === '未分类' && directCount + subCount === 0) return false
    return true
  })

  // 核心区常驻前 6 个高频垂直大类，其余泛目录折叠进「更多分类」；若当前激活项在折叠区则自动展开
  const CORE_SIDEBAR_COUNT = 6
  const coreCategories = visibleCategories.slice(0, CORE_SIDEBAR_COUNT)
  const extraCategories = visibleCategories.slice(CORE_SIDEBAR_COUNT)
  const activeIdResolved = focusedCategoryId ?? activeCategoryId
  const activeInExtra = extraCategories.some((c) => c.id === activeIdResolved)
  const extraVisible = showMoreCategories || activeInExtra || Boolean(onClose)

  return (
    <TooltipProvider>
    {/* 1024–1439px 悬浮展开时保留 68px 静态流占位，杜绝主区网格横向重排 CLS */}
    {isOverlayFloating && <div aria-hidden="true" className="hidden lg:block shrink-0" style={{ width: '68px' }} />}
    <div
      data-sidebar-desktop={!onClose ? '' : undefined}
      data-sidebar-collapsed={visualCollapsed ? 'true' : 'false'}
      data-sidebar-overlay={isOverlayFloating ? 'true' : undefined}
      onPointerEnter={handleRailPointerEnter}
      onPointerLeave={handleRailPointerLeave}
      style={
        !onClose
          ? isOverlayFloating
            ? { width: '220px' }
            : visualCollapsed
              ? { width: '68px' }
              : effectiveSidebarWidth
                ? { width: `${effectiveSidebarWidth}px` }
                : undefined
          : undefined
      }
      className={cn(
        "relative group/sidebar w-full md:w-64 h-full bg-background border-r border-border/40 flex flex-col",
        isOverlayFloating && "fixed! left-0 top-0 bottom-0 z-40 shadow-2xl ring-1 ring-border/60",
        !isResizingSidebar && "transition-[width,box-shadow] duration-200 ease-out",
        className
      )}
    >
      {/* 桌面端侧边栏右边缘左右拖拉调整宽度手柄（P1-18：可聚焦按钮 + role=slider，键盘可用；收起图标模式时隐藏） */}
      {!onClose && !visualCollapsed && !isOverlayFloating && (
        <button
          type="button"
          role="slider"
          aria-label="调整侧边导航栏宽度"
          aria-valuenow={effectiveSidebarWidth ?? 256}
          aria-valuemin={180}
          aria-valuemax={viewportMaxWidth}
          aria-orientation="horizontal"
          aria-valuetext={`${effectiveSidebarWidth ?? 256} 像素`}
          data-sidebar-resizer=""
          onPointerDown={handleSidebarResizeStart}
          onDoubleClick={handleSidebarResetWidth}
          onKeyDown={handleSidebarResizeKeyDown}
          style={{ touchAction: 'none' }}
          title="左右拖拉调整侧边导航栏宽度（双击或回车恢复默认 256px；方向键 ±16px）"
          className={cn(
            "hidden md:flex absolute inset-y-0 -right-1.5 w-3 z-30 cursor-col-resize items-center justify-center select-none transition-opacity focus-visible:opacity-100",
            isResizingSidebar ? "opacity-100" : "opacity-0 group-hover/sidebar:opacity-100 hover:opacity-100"
          )}
        >
          <div
            className={cn(
              "w-[2px] h-full transition-colors duration-[--duration-fast]",
              isResizingSidebar ? "bg-primary" : "bg-transparent hover:bg-primary/50"
            )}
          />
        </button>
      )}

      {/* 桌面端分割线正中：极简无边框 < / > 收放图标（去边框去阴影，零视觉干扰） */}
      {!onClose && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              data-testid="sidebar-collapse-toggle"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={toggleCollapsed}
              aria-expanded={!visualCollapsed}
              aria-label={visualCollapsed ? '展开完整侧边栏' : '收起侧边栏为微缩导轨'}
              className="hidden md:flex absolute top-1/2 -right-3 -translate-y-1/2 z-40 h-11 w-6 items-center justify-center bg-transparent text-muted-foreground transition-colors duration-150 hover:text-primary cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md"
            >
              {visualCollapsed ? (
                <ChevronRight className="h-4 w-4 stroke-[2]" aria-hidden />
              ) : (
                <ChevronLeft className="h-4 w-4 stroke-[2]" aria-hidden />
              )}
            </button>
          </TooltipTrigger>
          <TooltipContent side="right" sideOffset={6}>
            {visualCollapsed ? '展开侧边栏' : '收起为微缩导轨'}
          </TooltipContent>
        </Tooltip>
      )}
      <div
        className={cn(
          "flex min-h-[3.5rem] items-center pt-[max(env(safe-area-inset-top,0px),0px)] border-b border-border/40",
          visualCollapsed ? "justify-center px-2" : "justify-between px-3.5 gap-2"
        )}
      >
        {/* 2026-11-21 修品牌名截断（「山羊胡网址导航...」）：
            210px 侧栏里 图标 24px + gap 6px + 28px 边距 = 58px，剩约 150px。
            「山羊胡网址导航大全」9 个汉字按 14px 需 ~126px，但字重 700 + 字间距
            实际溢出，于是 truncate 成省略号。
            解法（采用需求给的第二方案）：主标收成短名「山羊胡导航」，副标
            保留 AI-Native Hub；全称挂 title + aria-label，悬停即可看到。 */}
        <Link
          href="/"
          title={`${siteInfo.basic.title} AI-Native Hub`}
          aria-label={`${siteInfo.basic.title} AI-Native Hub`}
          onClick={(e) => {
            if (focusedCategoryId && onSelectCategory) {
              e.preventDefault()
              onSelectCategory(null, null)
              onClose?.()
            }
          }}
          className={cn(
            "flex min-w-0 items-center font-bold text-sm tracking-tight transition-opacity hover:opacity-90",
            visualCollapsed ? "justify-center" : "gap-1.5"
          )}
        >
          <Image
            src={brandLogoSrc}
            alt={siteInfo.basic.title}
            width={24}
            height={24}
            className="h-6 w-6 rounded-md object-contain shrink-0"
            onError={() => setFailedLogoSrc(configuredLogo)}
          />
          <div className={cn("min-w-0 flex-col", visualCollapsed ? "sr-only" : "flex")}>
            {/* 侧边栏品牌为页面唯一 h1（主内容区大号 H1 已移除；收起图标模式时保留 sr-only h1 维持单 h1 SEO 契约）。
                移动抽屉传 brandAsHeading={false} 渲染为 span，保证 DOM 内恰好一个 h1。 */}
            {brandAsHeading ? (
              <h1 className="truncate text-sm font-bold leading-tight tracking-tight text-foreground">
                {shortBrandName(siteInfo.basic.title)}
              </h1>
            ) : (
              <span className="truncate text-sm font-bold leading-tight tracking-tight text-foreground">
                {shortBrandName(siteInfo.basic.title)}
              </span>
            )}
            <span className="truncate font-mono text-[10px] font-normal text-muted-foreground">AI-Native Hub</span>
          </div>
        </Link>

        {/* 移动模式下的关闭按钮 */}
        {onClose && (
          <Button
            variant="ghost"
            size="icon"
            className="ml-auto md:hidden h-8 w-8 rounded-lg"
            onClick={onClose}
            aria-label="关闭侧边栏"
          >
            <X className="h-4 w-4" />
          </Button>
        )}
      </div>

      {!visualCollapsed && (
        <div className="px-3 py-2 border-b border-border/40">
          <WorkspaceSwitcher />
        </div>
      )}

      {/*
       * 场景包一级导航入口（W352，SPEC-SCENE-NAV-2026-12-04 §2 裁定 C）。
       *
       * 裁定要点：「一级导航的『场景』是一个固定入口，指向 /scenes」——
       * 不是把 24 个场景包平铺进导航（§2 明写「那会把导航撑爆」）。
       * 所以这里只有 1 个链接，不带任何场景清单数据：侧栏在首屏 chunk 链路
       * 上，拉场景数据即等于把 /api/scenes 的 24 项塞进首屏，而 /vm/[mode]
       * 预算刚按实测零余量收紧（1,487,455 B = 预算）。
       *
       * 放在分类树 ScrollArea 之上、独立成区（设计规范 §一「与分类树并列，
       * 不混入分类列表」的层级主张），但形态按 SPEC 收成一个入口。
       * 折叠态（64px 图标栏）保留一个图标按钮，否则该入口在窄桌面消失。
       */}
      <nav
        aria-label="场景入口"
        data-scene-nav-entry=""
        className={cn(
          'shrink-0 border-b border-border/40',
          visualCollapsed ? 'flex justify-center px-1 py-1.5' : 'px-2.5 py-2',
        )}
      >
        {visualCollapsed ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Link
                href="/scenes"
                aria-label="场景包 - 把一件事办完的网站流程"
                className="flex min-h-11 w-14 flex-col items-center justify-center gap-0.5 rounded-xl py-1 text-muted-foreground transition-colors duration-150 hover:bg-muted/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Layers className="h-4 w-4 shrink-0" aria-hidden />
                <span className="text-[10px] font-medium leading-none">场景</span>
              </Link>
            </TooltipTrigger>
            <TooltipContent side="right" sideOffset={10}>
              场景包
            </TooltipContent>
          </Tooltip>
        ) : (
          <Link
            href="/scenes"
            className="group flex min-h-10 items-center gap-1.5 rounded-xl px-1.5 text-[12.5px] font-medium text-foreground/80 transition-colors hover:bg-muted/65 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span
              aria-hidden
              className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-md border border-border/50 bg-muted/45 text-muted-foreground transition-all group-hover:border-primary/25 group-hover:bg-primary/10 group-hover:text-primary"
            >
              <Layers className="h-3.5 w-3.5" />
            </span>
            <span className="truncate">场景包</span>
          </Link>
        )}
      </nav>

      <div className="relative flex-1 min-h-0 flex flex-col">
        <ScrollArea
          className={cn(
            "flex-1 py-2 [&_[data-radix-scroll-area-viewport]>div]:!block",
            visualCollapsed ? "px-1" : "px-2.5"
          )}
        >
          <div className={cn("pb-6", visualCollapsed ? "flex flex-col items-center space-y-1" : "space-y-0.5")}>
          {(() => {
            const renderCategoryItem = (category: NavigationData['navigationItems'][number]) => {
              const visibleSubCategories = (category.subCategories || []).filter(
                (sub) =>
                  (!sub.items || sub.items.length > 0) &&
                  (bypassMaskTemporarily || !isSubcategoryHidden(sub.id))
              );
              const directCount = category.items?.length || 0;
              const subTotalCount = visibleSubCategories.reduce((acc, sub) => acc + (sub.items?.length || 0), 0);
              const totalSiteCount = directCount + subTotalCount;
              const isActive = (focusedCategoryId ?? activeCategoryId) === category.id;
              const isExpanded = Boolean(Object.hasOwn(expandedCategories, category.id) && expandedCategories[category.id]);

              if (visualCollapsed) {
                return (
                  <Tooltip key={category.id}>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => handleCategoryClick(category.id)}
                        aria-label={totalSiteCount > 0 ? `${category.title}（${totalSiteCount} 站）` : category.title}
                        aria-current={isActive ? 'location' : undefined}
                        className={cn(
                          "relative flex h-auto min-h-11 w-14 flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1.5 transition-all duration-150 cursor-pointer",
                          isActive
                            ? "bg-primary/[0.10] text-primary ring-1 ring-inset ring-primary/25 shadow-2xs dark:bg-primary/[0.16]"
                            : "text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                        )}
                      >
                        {isActive && (
                          <span
                            aria-hidden="true"
                            className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full bg-primary"
                          />
                        )}
                        {renderIcon(category.icon)}
                        <span className="max-w-full truncate text-[10px] font-medium leading-none">
                          {sidebarRailTitle(category.title)}
                        </span>
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="right" sideOffset={10} className="flex items-center gap-1.5">
                      <span className="font-medium">{category.title}</span>
                      {totalSiteCount > 0 && (
                        <span className="rounded-full bg-background/20 px-1.5 py-0.2 font-mono text-[10px] tabular-nums opacity-85">
                          {totalSiteCount}
                        </span>
                      )}
                    </TooltipContent>
                  </Tooltip>
                );
              }

              return (
            <div key={category.id} className="py-0">
              <div
                className={cn(
                  "group relative flex min-w-0 items-center rounded-xl transition-all duration-150",
                  isActive
                    ? "bg-primary/[0.08] text-foreground shadow-2xs ring-1 ring-inset ring-primary/20 dark:bg-primary/[0.14]"
                    : "hover:bg-muted/65"
                )}
              >
                {isActive && (
                  <span
                    aria-hidden
                    className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r-full bg-primary"
                  />
                )}
                <Button
                  variant="ghost"
                  className={cn(
                    "min-w-0 flex-1 justify-start gap-1.5 h-8 px-1.5 rounded-xl text-[12.5px] transition-colors cursor-pointer hover:bg-transparent",
                    isActive
                      ? "font-semibold text-foreground"
                      : "font-medium text-foreground/80 group-hover:text-foreground"
                  )}
                  onClick={() => handleCategoryClick(category.id)}
                >
                  <span
                    className={cn(
                      "flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-md border transition-all",
                      isActive
                        ? "border-primary/30 bg-primary/15 text-primary shadow-2xs"
                        : "border-border/50 bg-muted/45 text-muted-foreground group-hover:border-primary/25 group-hover:bg-primary/10 group-hover:text-primary"
                    )}
                  >
                    {renderIcon(category.icon)}
                  </span>
                  <span
                    className="truncate min-w-0 flex-1 text-left"
                    title={category.title}
                  >
                    {sidebarShortTitle(category.title)}
                  </span>
                  {totalSiteCount > 0 && (
                    <span
                      /* 2026-11-25 阶段 C（UI 评审 P0-2 ②）：计数降噪——非当前类目的
                         站数徽章默认隐形，悬停 / 键盘聚焦 / 触屏（无 hover 能力）时显示。
                         用 opacity 而不是 hidden：① 只为视觉让位给类目名，读屏与
                         aria 照读；② 宽度不塌缩，行高与右侧内边距不抖动。
                         当前类目恒显（你正在看它，量级是位置感知的一部分）。 */
                      className={cn(
                        "ml-0.5 shrink-0 rounded-full px-1.5 py-0.2 font-mono text-[10px] tabular-nums transition-[opacity,background-color,color] duration-[--duration-fast]",
                        isActive
                          ? "bg-primary/15 font-semibold text-primary opacity-100"
                          : "bg-muted/70 text-muted-foreground group-hover:bg-muted group-hover:text-foreground/80 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100"
                      )}
                    >
                      {totalSiteCount}
                    </span>
                  )}
                </Button>

                {visibleSubCategories.length > 0 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className={cn(
                      "h-11 w-11 shrink-0 px-0 mr-0.5 rounded-lg hover:bg-muted/70 cursor-pointer transition-colors",
                      isActive ? "text-primary" : "text-muted-foreground group-hover:text-foreground"
                    )}
                    onClick={() => toggleCategory(category.id)}
                    aria-label={isExpanded ? `折叠分类：${category.title}` : `展开分类：${category.title}`}
                    aria-expanded={isExpanded}
                    aria-controls={`subcategory-${uid}-${category.id}`}
                  >
                    {isExpanded ? (
                      <ChevronDown className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5" />
                    )}
                  </Button>
                )}
              </div>

              {visibleSubCategories.length > 0 && (
                <div
                  id={`subcategory-${uid}-${category.id}`}
                  className={cn(
                    "grid transition-all duration-[--duration-base] ease-in-out",
                    isExpanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
                  )}
                >
                  <div
                    aria-hidden={!isExpanded}
                    inert={!isExpanded}
                    className="mt-0.5 mb-1 ml-4 pl-2.5 border-l border-border/60 space-y-0.5 overflow-hidden"
                  >
                    {visibleSubCategories.map((subCategory) => {
                      const subCount = subCategory.items?.length || 0;
                      const isSubActive = focusedCategoryId === category.id && focusedSubCategoryId === subCategory.id;
                      return (
                        <Button
                          key={subCategory.id}
                          variant="ghost"
                          className={cn(
                            "w-full justify-between h-7 px-2 text-xs rounded-lg cursor-pointer transition-colors",
                            isSubActive
                              ? "bg-primary/10 font-semibold text-primary"
                              : "text-muted-foreground hover:text-foreground hover:bg-muted/60"
                          )}
                          onClick={() => {
                            setActiveCategoryId(category.id)
                            setExpandedCategories({ [category.id]: true })
                            if (onSelectCategory) {
                              onSelectCategory(category.id, subCategory.id)
                              onClose?.()
                            } else {
                              scrollToSection(subCategory.id, category.id)
                            }
                          }}
                        >
                          <span className="truncate min-w-0 text-left">{subCategory.title}</span>
                          {subCount > 0 && (
                            <span className="ml-1.5 shrink-0 font-mono text-[10px] text-muted-foreground tabular-nums">
                              {subCount}
                            </span>
                          )}
                        </Button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
              )
            }

            return (
              <>
                {coreCategories.map(renderCategoryItem)}
                {extraCategories.length > 0 && (
                  <>
                    <div
                      role="separator"
                      className={cn(
                        "my-1.5 border-t border-border/50",
                        visualCollapsed ? "w-8" : "mx-1.5"
                      )}
                    />
                    {!onClose && (
                      <button
                        type="button"
                        data-testid="sidebar-more-categories-toggle"
                        aria-expanded={extraVisible}
                        onClick={() => setShowMoreCategories((v) => !v)}
                        className={cn(
                          "flex items-center text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted/65 hover:text-foreground cursor-pointer",
                          visualCollapsed
                            ? "min-h-10 w-14 flex-col justify-center gap-0.5 rounded-xl px-1 py-1"
                            : "w-full justify-between rounded-lg px-2 py-1.5"
                        )}
                      >
                        {visualCollapsed ? (
                          <>
                            <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", extraVisible && "rotate-180")} aria-hidden />
                            <span className="text-[10px] leading-none">{extraVisible ? '收起' : '更多'}</span>
                          </>
                        ) : (
                          <>
                            <span>{extraVisible ? '收起泛目录分类' : `更多分类 (${extraCategories.length})`}</span>
                            <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", extraVisible && "rotate-180")} aria-hidden />
                          </>
                        )}
                      </button>
                    )}
                    {extraVisible && extraCategories.map(renderCategoryItem)}
                  </>
                )}
              </>
            )
          })()}
          </div>
        </ScrollArea>
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-5 bg-gradient-to-t from-background to-transparent"
        />
      </div>

      <div
        className={cn(
          "p-2.5 pb-[max(env(safe-area-inset-bottom,0px),0.625rem)] border-t border-border/40 flex items-center",
          visualCollapsed ? "justify-center" : "justify-between"
        )}
      >
        {!visualCollapsed ? (
          !isModuleHidden('mod:crdt-pill') ? (
            <div data-feature-id="mod:crdt-pill">
              <CrdtSyncStatusPill />
            </div>
          ) : (
            <span />
          )
        ) : null}
        {/* 2026-11-21 清理重复入口：**移除侧栏这枚铃铛**。
            全站通知入口统一收口到右上角顶栏铃铛（它自带未读红点）。
            两处铃铛曾是同一订阅源的两个消费者，视觉重复且角标可能不同步；
            现在只保留顶栏一处。这里只留下小猫猫开关。 */}
        {/* 2026-11-24 入口收口：移除侧栏重复的第二个「探索与专题 🧭」指南针下拉
            （顶栏探索矩阵已升级为 2 列网格全站枢纽，不再双处重复），保留纯净的偏好设置直达。 */}
        <div className="flex items-center gap-1">
          <Tooltip>
            <TooltipTrigger asChild>
              <Link
                href="/me/settings"
                aria-label="个性化偏好设置"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <SlidersHorizontal className="h-4 w-4" aria-hidden />
              </Link>
            </TooltipTrigger>
            <TooltipContent side={visualCollapsed ? 'right' : 'top'} sideOffset={visualCollapsed ? 10 : 6}>
              个性化偏好设置
            </TooltipContent>
          </Tooltip>
        </div>
      </div>
    </div>
    </TooltipProvider>
  )
})

