'use client'

/**
 * 长辈模式文字按钮（首页胶囊行常驻入口，2026-12-02）：
 * 带汉字「大字版」/「退出大字版」，一点即开，不认图标、不进浮层。
 * 状态逻辑与图标版 ElderModeToggle 同源（loadElderMode / setElderMode /
 * navhub:elder-mode-changed），文案唯一出处是 ELDER_MODE_LABEL，组件内
 * 不硬编码第二份文案；图标版渲染一字不动（浮层与向导页仍在用它）。
 *
 * 首帧文案闪烁：水合前 React 态默认关，刷新后已开启态会短暂显示「大字版」。
 * 故挂载前渲染占位态（invisible 保留占位、不显示错误文案），挂载读库后
 * 再显示真文案；视觉上的长辈态由 prepaint 脚本在水合前已落好，不受影响。
 * 触控目标：开启前就是 44px（min-h-9 + pointer-coarse:min-h-11，与胶囊
 * 行同款 token），不靠开启后 CSS 兜底。
 */

import React from 'react'
import { Accessibility } from 'lucide-react'
import {
  ELDER_MODE_CHANGED_EVENT,
  ELDER_MODE_LABEL,
  loadElderMode,
  setElderMode,
} from '@/lib/elder-mode'
import { cn } from '@/lib/utils'

export function ElderModeTextButton({
  showIcon = true,
  className,
}: {
  /** 移动端去图标只留文字（360px 档保品牌标题不截断）；桌面端图标 + 文字 */
  showIcon?: boolean
  className?: string
}) {
  const [on, setOn] = React.useState(false)
  const [mounted, setMounted] = React.useState(false)

  React.useEffect(() => {
    setOn(loadElderMode(window.localStorage))
    setMounted(true)
    const sync = (event: Event) => {
      const detail = (event as CustomEvent<{ on?: boolean }>).detail
      if (typeof detail?.on === 'boolean') setOn(detail.on)
    }
    window.addEventListener(ELDER_MODE_CHANGED_EVENT, sync)
    return () => window.removeEventListener(ELDER_MODE_CHANGED_EVENT, sync)
  }, [])

  const toggle = () => {
    setOn(setElderMode(!on, window.localStorage))
  }

  const label = on ? ELDER_MODE_LABEL.textOn : ELDER_MODE_LABEL.textOff

  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={on}
      aria-label={label}
      title={on ? ELDER_MODE_LABEL.on : `${ELDER_MODE_LABEL.textOff}：${ELDER_MODE_LABEL.textHint}`}
      // 挂载前不显示可能错误的文案：invisible 占位，挂载读库后才显形。
      aria-hidden={!mounted}
      tabIndex={mounted ? 0 : -1}
      className={cn(
        'inline-flex min-h-9 pointer-coarse:min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-xs font-semibold transition-colors cursor-pointer',
        on
          ? 'bg-primary text-primary-foreground shadow-xs'
          : 'border border-border/50 bg-muted/40 text-muted-foreground hover:border-border hover:bg-muted/80 hover:text-foreground',
        !mounted && 'invisible',
        className,
      )}
    >
      {showIcon ? <Accessibility className="h-3.5 w-3.5 shrink-0" aria-hidden /> : null}
      <span>{label}</span>
    </button>
  )
}
