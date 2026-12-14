'use client'

/**
 * 全局网络访问模式切换开关（🌐 全部站点 ⇄ 🟢 仅国内直连）。
 *
 * 供顶栏常驻使用：
 *   - 有海外网络/代理的用户默认保持「全部站点」，零打扰；
 *   - 无代理用户一键开启「仅国内直连」，自动隐藏全站需海外代理访问的网站并优先展示国内平替。
 */
import { Globe, ShieldCheck } from 'lucide-react'
import { useNetworkMode } from '@/lib/network-mode'
import { cn } from '@/lib/utils'

interface NetworkModeToggleProps {
  compact?: boolean
  className?: string
}

export function NetworkModeToggle({ compact = false, className }: NetworkModeToggleProps) {
  const { isCnDirectOnly, toggleMode } = useNetworkMode()

  return (
    <button
      type="button"
      role="switch"
      aria-checked={isCnDirectOnly}
      data-testid="network-mode-toggle"
      onClick={toggleMode}
      title={
        isCnDirectOnly
          ? '当前：仅国内直连（已自动隐藏需海外网络的站点，点击切换回全部站点）'
          : '当前：全部站点（无海外网络时可点击开启「仅国内直连」，隐藏需代理站点）'
      }
      className={cn(
        'inline-flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors cursor-pointer shrink-0 select-none',
        isCnDirectOnly
          ? 'border-success/40 bg-success/10 text-success-foreground hover:bg-success/15'
          : 'border-border/70 bg-background/80 text-muted-foreground hover:border-primary/40 hover:text-foreground',
        className,
      )}
    >
      {isCnDirectOnly ? (
        <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      ) : (
        <Globe className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      )}
      <span className={compact ? 'hidden sm:inline' : 'inline'}>
        {isCnDirectOnly ? '仅国内直连' : '全部站点'}
      </span>
    </button>
  )
}
