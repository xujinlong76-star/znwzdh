'use client'

import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { readRaw, writeRaw, writeRawOrThrow } from '../lib/browser-storage'


/**
 * 首屏副标题提示（首屏瘦身）：
 * 主内容区不再渲染大号 H1 标题块（品牌 h1 已移到左侧边栏），副标题只在两种
 * 场景下以单行轻量条出现，且可关闭：
 *   - 首次访问（本机未记录到访过）
 *   - 搜索框聚焦（输入中需要一点上下文提示）
 * 关闭后写入本机，不再出现（首次访问与搜索聚焦均不再触发）。
 * 搜索聚焦通过 document focusin/focusout 监听识别：聚焦元素为 placeholder
 * 或 aria-label 含「搜索」的输入框时即视为搜索聚焦（不改顶栏搜索组件）。
 * 首访再削（2026-11-21）：提示条退为无边框纯文本行（占位 24px，旧 42px），
 * 且首次访问展示 6 秒后自动平滑收起到 0 高（稳态与回访同高）；收起不写
 * dismissed 键，搜索聚焦的提示功能不受影响。
 */
const DISMISSED_KEY = 'navhub:subtitle-hint-dismissed'
const VISITED_KEY = 'navhub:visited'

// 判断某元素是否为站内搜索输入框（按占位文案或无障碍标签含“搜索”）
function isSearchInput(el: Element | null): boolean {
  if (!el) return false
  const tag = el.tagName.toLowerCase()
  if (tag !== 'input' && tag !== 'textarea') return false
  const placeholder = el.getAttribute('placeholder') ?? ''
  const ariaLabel = el.getAttribute('aria-label') ?? ''
  return placeholder.includes('搜索') || ariaLabel.includes('搜索')
}

/**
 * 首页副标题提示：首次访问显示一句短提示，6 秒后自动收起；搜索聚焦时再出现。
 * @param tagline 提示文案
 * @returns 副标题提示；不满足展示条件时返回 null
 */
export function HomeSubtitleHint({ tagline }: { tagline?: string }) {
  const [mounted, setMounted] = useState(false)
  const [dismissed, setDismissed] = useState(true)
  // 首次访问只判定一次（懒初始化，渲染时读本机）：StrictMode 会两次调用 effect，
  // 若在 effect 里先写 visited 再重读，第二次会误判为「非首次」导致提示不出现。
  // 这里在首帧渲染时就定下 isFirstVisit，effect 只负责把 visited 落盘（供下次访问用），
  // 不再重读重算。SSR 时 window 不存在，返回 false（反正 mounted 前不渲染，无水合差）。
  const [isFirstVisit] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false
    try {
      return readRaw(VISITED_KEY) !== '1'
    } catch {
      return false
    }
  })
  const [searchFocused, setSearchFocused] = useState(false)
  // 首次访问提示 6 秒后自动收起（平滑过渡到 0 高，不再占首屏高度）：
  // 新用户有 6 秒读完这句短提示（默认标语约 18 字、分类描述约 50 字均够读）；
  // 收起只针对首次访问展示，搜索聚焦时不收（渲染条件里 searchFocused 会覆盖），
  // 且不写 dismissed 键——下次访问靠 visited 键本来就不再展示，搜索聚焦的
  // 提示功能也得以保留。X 按钮仍是永久关闭（写 dismissed 键）。
  const [autoHidden, setAutoHidden] = useState(false)

  useEffect(() => {
    setMounted(true)
    try {
      setDismissed(readRaw(DISMISSED_KEY) === '1')
      // 首次访问落盘（供下次访问判定用）；本次的 isFirstVisit 已由懒初始化定下，不重读
      if (isFirstVisit) {
        writeRawOrThrow(VISITED_KEY, '1')
      }
    } catch {
      // 存储受限时默认不展示（不打扰），搜索聚焦仍可触发
      setDismissed(false)
    }

    // 搜索框获得焦点时显示提示
    const onFocusIn = (e: FocusEvent) => {
      setSearchFocused(isSearchInput(e.target as Element | null))
    }
    // 搜索框失焦时隐藏提示
    const onFocusOut = () => {
      setSearchFocused(false)
    }
    document.addEventListener('focusin', onFocusIn)
    document.addEventListener('focusout', onFocusOut)
    // 若挂载时搜索框已聚焦（如 / 快捷键刚呼出），补一次初始判定
    setSearchFocused(isSearchInput(document.activeElement))
    const autoHideTimer = window.setTimeout(() => setAutoHidden(true), 6000)
    return () => {
      window.clearTimeout(autoHideTimer)
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('focusout', onFocusOut)
    }
  }, [isFirstVisit])

  // 永久关闭副标题提示（写本机 dismissed 键）
  const dismiss = () => {
    setDismissed(true)
    try {
      writeRaw(DISMISSED_KEY, '1')
    } catch {
      // 存储受限时仅本次隐藏
    }
  }

  if (!mounted || dismissed) return null
  // 2026-12-13 性能实测（Playwright + 生产环境）：
  // 这条「首访提示」本身要到水合后才绘制，出现时又把首屏内容整体下推一档，
  // 结果是卡片首绘从 1.6s 拖到 4.5s，且提示文本（982px 单行）面积刚好压过卡片，
  // 自己抢成 LCP —— 首访 LCP 8.9s、CLS 0.088；把它关掉后首访 LCP 回到 1.6s。
  // 一次性的欢迎文案不值 3 秒 LCP，改为**仅在搜索框聚焦时**出现（上下文提示仍保留）。
  // isFirstVisit 仍参与「已访问」落盘（见上面的 effect），不再参与渲染判定。
  if (!searchFocused) return null
  // 自动收起只压首次访问展示；搜索聚焦时照常出现（不受 autoHidden 影响）
  const collapsed = autoHidden && !searchFocused

  // 提示条轻量化 + 6 秒自动收起（2026-11-21）：
  // 本地：带边框卡片 → 无边框无底色纯文本行（约 20px，关闭钮悬停显形）；
  // main：6 秒后自动收起（max-h/opacity/margin 平滑过渡 500ms 到 0 高），
  // 稳态首访与回访同高，引导价值保留在前 6 秒与搜索聚焦时。
  return (
    <div
      role="note"
      aria-label="副标题提示"
      aria-hidden={collapsed || undefined}
      className={`group/hint hidden overflow-hidden transition-all duration-500 ease-in-out sm:block ${
        collapsed ? 'mb-0 max-h-0 opacity-0' : 'mb-1.5 max-h-8 opacity-100'
      }`}
    >
      <div className="flex items-center gap-2 px-0.5 text-xs leading-5 text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">
          {searchFocused
            ? '输入关键词快速找站，支持拼音与语义；按 / 呼出超级搜索，按 Esc 收起。'
            : (tagline || 'AI 原生智能网址导航与研发效率中枢')}
        </span>
        <button
          type="button"
          onClick={dismiss}
          aria-label="关闭副标题提示"
          tabIndex={collapsed ? -1 : undefined}
          className="inline-flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 group-hover/hint:opacity-100"
        >
          <X className="h-3 w-3" />
        </button>
      </div>
    </div>
  )
}
