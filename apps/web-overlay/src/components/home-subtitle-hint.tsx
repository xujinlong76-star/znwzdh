'use client'

import { useEffect, useState } from 'react'
import { X } from 'lucide-react'

/**
 * 首屏副标题提示（常驻价值主张，2026-11-29 16:22 进化轮）：
 * 主内容区不再渲染大号 H1 标题块（品牌 h1 已移到左侧边栏），副标题以单行
 * 轻量条常驻在搜索框下方、可关闭，讲清本站是干什么的——「说一句话，AI
 * 帮你找到对的网站」。此前（2026-11-21 首屏瘦身）它只在首次访问出现 6 秒
 * 即自动收起：回访用户首屏没有任何价值主张文案，新用户唯一一次读到的定位
 * 介绍还可能走回退链吐出过时的上游描述句（设计书签站口径），等于 3 秒内
 * 讲不清「与普通导航有何不同、该怎么开始」。常驻后：
 *   - 未聚焦搜索时显示 tagline（内容源 basic.tagline，缺省见下）；
 *   - 搜索框聚焦时切为操作提示（输入中需要一点上下文提示）；
 *   - X 按钮永久关闭（写 dismissed 键），关闭后两种场景均不再出现。
 * 不恢复大 Hero 横幅（2026-11-21 首屏瘦身决策不变）；文案不写站数
 * （290 / 388 / 392 三口径未对齐，写数字即可能被证伪）。
 * 搜索聚焦通过 document focusin/focusout 监听识别：聚焦元素为 placeholder
 * 或 aria-label 含「搜索」的输入框时即视为搜索聚焦（不改顶栏搜索组件）。
 */
const DISMISSED_KEY = 'navhub:subtitle-hint-dismissed'

function isSearchInput(el: Element | null): boolean {
  if (!el) return false
  const tag = el.tagName.toLowerCase()
  if (tag !== 'input' && tag !== 'textarea') return false
  const placeholder = el.getAttribute('placeholder') ?? ''
  const ariaLabel = el.getAttribute('aria-label') ?? ''
  return placeholder.includes('搜索') || ariaLabel.includes('搜索')
}

export const HOME_VALUE_PROP = '说一句话，AI 帮你找到对的网站'

export function HomeSubtitleHint({ tagline }: { tagline?: string }) {
  const [mounted, setMounted] = useState(false)
  const [dismissed, setDismissed] = useState(true)
  const [searchFocused, setSearchFocused] = useState(false)

  useEffect(() => {
    setMounted(true)
    try {
      setDismissed(window.localStorage.getItem(DISMISSED_KEY) === '1')
    } catch {
      // 存储受限时默认展示（不打扰），搜索聚焦仍可触发
      setDismissed(false)
    }

    const onFocusIn = (e: FocusEvent) => {
      setSearchFocused(isSearchInput(e.target as Element | null))
    }
    const onFocusOut = () => {
      setSearchFocused(false)
    }
    document.addEventListener('focusin', onFocusIn)
    document.addEventListener('focusout', onFocusOut)
    // 若挂载时搜索框已聚焦（如 / 快捷键刚呼出），补一次初始判定
    setSearchFocused(isSearchInput(document.activeElement))
    return () => {
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('focusout', onFocusOut)
    }
  }, [])

  const dismiss = () => {
    setDismissed(true)
    try {
      window.localStorage.setItem(DISMISSED_KEY, '1')
    } catch {
      // 存储受限时仅本次隐藏
    }
  }

  if (!mounted || dismissed) return null

  // 常驻单行轻量条（约 20px，无边框无底色纯文本行，关闭钮悬停显形）：
  // 未聚焦时是价值主张，聚焦搜索时切为操作提示。
  return (
    <div
      role="note"
      aria-label="副标题提示"
      className="group/hint mb-1.5 max-h-8 overflow-hidden opacity-100"
    >
      <div className="flex items-center gap-2 px-0.5 text-xs leading-5 text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">
          {searchFocused
            ? '输入关键词快速找站，支持拼音与语义；按 / 呼出超级搜索，按 Esc 收起。'
            : (tagline || HOME_VALUE_PROP)}
        </span>
        <button
          type="button"
          onClick={dismiss}
          aria-label="关闭副标题提示"
          className="inline-flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 group-hover/hint:opacity-100"
        >
          <X className="h-3 w-3" />
        </button>
      </div>
    </div>
  )
}
