'use client'

/**
 * 成就徽章章体（2026-12-01 重设计）：
 * emoji → lucide 线条字形 + 金属渐变圆盘。设计见
 * ~/workspace/verify-logs/growth-badge-icons-1201/01-design.md。
 *
 * 表达三通道：金属色（粉 starter / 铜 / 银 / 金 / 传说紫）+ 盘下阶数圆点
 * （第 rank 阶 / 共 rankMax 阶）+ 金/传说微光阴影。未解锁态：灰盘 + 虚线边
 * + muted 字形 + 圆点全灰 + 整体弱化。章体纯装饰（aria-hidden），
 * 名称由徽章卡片标题文本提供；颜色均为中明度显式色阶，浅/深色及
 * ocean/sky/latte 多皮肤下都不依赖底色反推。
 *
 * 色彩合规（no-raw-palette 门禁）：金属色一律走 globals.css 的
 * --badge-metal-* Token（与 P2-1 渐变色板同口径，hex 只出现在 :root），
 * 组件内只引变量名，不写任何调色板类名；灰阶（zinc）本就豁免。
 */

import {
  BookOpen,
  Clapperboard,
  Compass,
  Crown,
  Flame,
  Home,
  Hourglass,
  LayoutGrid,
  Map,
  MessagesSquare,
  PawPrint,
  Popcorn,
  Star,
  Telescope,
  type LucideIcon,
} from 'lucide-react'
import type { BadgeIconId, BadgeTier } from '@/lib/growth'
import { cn } from '@/lib/utils'

export const BADGE_ICON_IDS: readonly BadgeIconId[] = [
  'paw',
  'compass',
  'chat',
  'map',
  'grid',
  'clapperboard',
  'popcorn',
  'star',
  'telescope',
  'flame',
  'hourglass',
  'home',
  'book',
  'crown',
]

const GLYPHS: Record<BadgeIconId, LucideIcon> = {
  paw: PawPrint,
  compass: Compass,
  chat: MessagesSquare,
  map: Map,
  grid: LayoutGrid,
  clapperboard: Clapperboard,
  popcorn: Popcorn,
  star: Star,
  telescope: Telescope,
  flame: Flame,
  hourglass: Hourglass,
  home: Home,
  book: BookOpen,
  crown: Crown,
}

/** 金属配方：盘底渐变双档 + 字形墨色（globals.css --badge-metal-* Token）；金/传说加微光。 */
const TIER_STYLES: Record<BadgeTier, { from: string; to: string; ink: string; glow: boolean }> = {
  starter: { from: 'var(--badge-metal-starter-from)', to: 'var(--badge-metal-starter-to)', ink: 'var(--badge-metal-starter-ink)', glow: false },
  bronze: { from: 'var(--badge-metal-bronze-from)', to: 'var(--badge-metal-bronze-to)', ink: 'var(--badge-metal-bronze-ink)', glow: false },
  silver: { from: 'var(--badge-metal-silver-from)', to: 'var(--badge-metal-silver-to)', ink: 'var(--badge-metal-silver-ink)', glow: false },
  gold: { from: 'var(--badge-metal-gold-from)', to: 'var(--badge-metal-gold-to)', ink: 'var(--badge-metal-gold-ink)', glow: true },
  legend: { from: 'var(--badge-metal-legend-from)', to: 'var(--badge-metal-legend-to)', ink: 'var(--badge-metal-legend-ink)', glow: true },
}

export function BadgeIcon({
  icon,
  tier,
  rank,
  rankMax,
  earned,
}: {
  icon: BadgeIconId
  tier: BadgeTier
  rank: number
  rankMax: number
  earned: boolean
}) {
  const Glyph = GLYPHS[icon]
  const style = TIER_STYLES[tier]
  const showPips = rankMax > 1
  return (
    <span className={cn('flex flex-col items-center gap-1', !earned && 'opacity-70')} aria-hidden>
      <span
        className={cn(
          'flex h-11 w-11 shrink-0 items-center justify-center rounded-full border-2',
          !earned && 'border-dashed border-zinc-300 bg-gradient-to-br from-zinc-200 to-zinc-300 dark:border-zinc-700 dark:from-zinc-700 dark:to-zinc-800',
        )}
        style={
          earned
            ? {
                backgroundImage: `linear-gradient(135deg, ${style.from}, ${style.to})`,
                borderColor: style.to,
                color: style.ink,
                boxShadow: style.glow
                  ? `0 1px 2px 0 color-mix(in srgb, ${style.to} 30%, transparent)`
                  : undefined,
              }
            : undefined
        }
      >
        <Glyph
          className={cn('h-[22px] w-[22px]', !earned && 'text-zinc-500 dark:text-zinc-400')}
          strokeWidth={2}
        />
      </span>
      {showPips && (
        <span className="flex items-center gap-[3px]" aria-hidden>
          {Array.from({ length: rankMax }, (_, i) => (
            <span
              key={i}
              className={cn(
                'h-[3px] w-[3px] rounded-full',
                earned ? i >= rank && 'opacity-30' : 'bg-zinc-400 dark:bg-zinc-600',
              )}
              style={earned ? { backgroundColor: style.to } : undefined}
            />
          ))}
        </span>
      )}
    </span>
  )
}
