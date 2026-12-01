'use client'

/**
 * 成就徽章章体（2026-12-01 D 风格 · 极简线条）：
 * 透明底细线圆环 + 单色墨色 lucide 字形。设计目标见
 * ~/workspace/verify-logs/growth-badge-styles-1201/minimal-line/preview.html
 * （William 2026-12-01 16:21 在 A/B/C/D 四套中选定 D）。
 *
 * 表达三通道（无色块、无阴影辉光、无渐变）：
 * 环的线条粗细与颜色（铜 1.5px / 银 2px / 金 2.6px / 粉 2.0px /
 * 传说紫 2.0px + 1px 外环）+ 盘下阶数圆点（第 rank 阶 / 共 rankMax 阶，
 * 单枚也画 1 个点）。未解锁态：浅灰虚线环 + 淡色字形 + 空心圆点 +
 * 整体弱化。章体纯装饰（aria-hidden），名称由徽章卡片标题文本提供；
 * 颜色均为中明度显式色阶，浅/深色及 ocean/sky/latte 多皮肤下都不依赖
 * 底色反推；唯字形墨色深色另档（见 globals.css .dark）。
 *
 * 色彩合规（no-raw-palette 门禁）：环色/墨色一律走 globals.css 的
 * --badge-line-* Token（与 P2-1 渐变色板同口径，hex 只出现在 :root），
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

/**
 * D 风格环配方：环色 Token + 环线宽（px）；传说加 1px 外环（outline，
 * offset 5px，与 D 预览一致）。字形统一墨色 var(--badge-line-ink)，
 * 不按 tier 变色——阶梯只靠环与圆点区分。
 */
const TIER_STYLES: Record<BadgeTier, { ring: string; width: number; doubleRing: boolean }> = {
  starter: { ring: 'var(--badge-line-starter)', width: 2.0, doubleRing: false },
  bronze: { ring: 'var(--badge-line-bronze)', width: 1.5, doubleRing: false },
  silver: { ring: 'var(--badge-line-silver)', width: 2.0, doubleRing: false },
  gold: { ring: 'var(--badge-line-gold)', width: 2.6, doubleRing: false },
  legend: { ring: 'var(--badge-line-legend)', width: 2.0, doubleRing: true },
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
  return (
    <span className={cn('flex flex-col items-center gap-1', !earned && 'opacity-70')} aria-hidden>
      <span
        className={cn(
          'flex h-11 w-11 shrink-0 items-center justify-center rounded-full',
          !earned && 'border-dashed',
        )}
        style={
          earned
            ? {
                backgroundColor: 'transparent',
                border: `${style.width}px solid ${style.ring}`,
                color: 'var(--badge-line-ink)',
                outline: style.doubleRing ? `1px solid ${style.ring}` : undefined,
                outlineOffset: style.doubleRing ? '5px' : undefined,
              }
            : {
                backgroundColor: 'transparent',
                border: '1.5px dashed var(--badge-line-locked-ring)',
                color: 'var(--badge-line-locked-ink)',
              }
        }
      >
        <Glyph className="h-5 w-5" strokeWidth={1.6} />
      </span>
      <span className="flex items-center gap-1" aria-hidden>
        {Array.from({ length: rankMax }, (_, i) => {
          const filled = earned && i < rank
          return (
            <span
              key={i}
              className="h-1 w-1 rounded-full"
              style={
                filled
                  ? { backgroundColor: style.ring, border: `1px solid ${style.ring}` }
                  : {
                      backgroundColor: 'transparent',
                      border: '1px solid var(--badge-line-dot-empty)',
                    }
              }
            />
          )
        })}
      </span>
    </span>
  )
}
