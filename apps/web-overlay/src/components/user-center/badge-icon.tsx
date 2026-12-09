'use client'

/**
 * 成就徽章章体（2026-12-01 D 风格 · 极简线条）：
 * 透明底细线圆环 + 单色墨色字形。设计目标见
 * ~/workspace/verify-logs/growth-badge-styles-1201/minimal-line/preview.html
 * （William 2026-12-01 16:21 在 A/B/C/D 四套中选定 D）。
 *
 * 逐枚图标（2026-12-01 18:10 William 令）：33 枚徽章各配一枚按其具体
 * 内容设计的字形（29 个 lucide 字形 + 4 枚手绘 SVG），不再按 14 家族套
 * 通用字形。逐枚对照与理由见
 * ~/workspace/verify-logs/growth-badge-pericon-1201/01-design.md 与
 * 02-comparison.md；手绘 4 枚（猫耳气泡、双栖三阶）path 取设计文档
 * 最终版（双栖·银徽圆 r4.9 对勾 2.2、双栖·金实心星 R5.0 无徽环）。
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

import type { ComponentType } from 'react'
import {
  Binoculars,
  Bookmark,
  CalendarCheck,
  CalendarDays,
  CalendarHeart,
  Cat,
  Compass,
  Crown,
  Flame,
  FlameKindling,
  Footprints,
  Gem,
  Globe,
  Grid2x2,
  History,
  Hourglass,
  Infinity as InfinityIcon,
  LayoutDashboard,
  LayoutGrid,
  Map,
  MapPin,
  Navigation,
  Orbit,
  Popcorn,
  Radar,
  ShieldHouse,
  Star,
  Telescope,
  Timer,
} from 'lucide-react'
import type { BadgeIconId, BadgeTier } from '@/lib/growth'
import { cn } from '@/lib/utils'

type GlyphProps = { className?: string; strokeWidth?: number }
type GlyphComponent = ComponentType<GlyphProps>

/**
 * 手绘字形（24×24 网格、描边式，与 lucide 几何一致）：lucide 无现成
 * 复合字形时的逐枚手绘。例外线宽/填充均为生产尺寸 20px 可读性实测
 * 定稿：猫语眼点与双栖·银对勾 2.2、双栖·银徽环 1.3、双栖·金星徽实心。
 */
function CatTalkGlyph({ className, strokeWidth = 1.6 }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      <rect x="3" y="4" width="18" height="12" rx="3" />
      <path d="M8 16v4l5-4" />
      <path d="M7.5 9 9 6.8 10.5 9" />
      <path d="M13.5 9 15 6.8 16.5 9" />
      <path d="M9 12h.01" strokeWidth={2.2} />
      <path d="M15 12h.01" strokeWidth={2.2} />
      <path d="M11 13.5c.6.5 1.4.5 2 0" />
    </svg>
  )
}

// 双栖 1 级徽章图标
function DualHabitat1Glyph({ className, strokeWidth = 1.6 }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      <rect x="3" y="5" width="8" height="14" rx="1.5" />
      <path d="M5.5 9h3" />
      <path d="M5.5 12h3" />
      <path d="M5.5 15h2" />
      <rect x="13" y="5" width="8" height="14" rx="1.5" />
      <path d="M16 9.5v5l4-2.5z" />
    </svg>
  )
}

// 双栖 2 级徽章图标
function DualHabitat2Glyph({ className, strokeWidth = 1.6 }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      <rect x="3" y="9" width="8" height="11" rx="1.5" />
      <path d="M5.5 12.5h3" />
      <path d="M5.5 15h3" />
      <path d="M5.5 17.5h2" />
      <rect x="13" y="9" width="8" height="11" rx="1.5" />
      <path d="M16 12v4.5l3.6-2.25z" />
      <circle cx="18.3" cy="5.7" r="4.9" strokeWidth={1.3} />
      <path d="M16 5.5l1.7 1.7 2.7-3.1" strokeWidth={2.2} />
    </svg>
  )
}

// 双栖 3 级徽章图标
function DualHabitat3Glyph({ className, strokeWidth = 1.6 }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      <rect x="3" y="11.5" width="8" height="9" rx="1.5" />
      <path d="M5.5 14.5h3" />
      <path d="M5.5 17h3" />
      <path d="M5.5 19.5h2" />
      <rect x="13" y="11.5" width="8" height="9" rx="1.5" />
      <path d="M16 14v4l3.4-2z" />
      <path
        d="M12 0.9L13.23 4.2L16.76 4.35L14 6.55L14.94 9.95L12 8L9.06 9.95L10 6.55L7.24 4.35L10.77 4.2Z"
        fill="currentColor"
        stroke="none"
      />
    </svg>
  )
}

export const BADGE_ICON_IDS: readonly BadgeIconId[] = [
  'footprints',
  'navigation',
  'compass',
  'radar',
  'cat-talk',
  'map-pin',
  'map',
  'globe',
  'grid-2x2',
  'layout-grid',
  'layout-dashboard',
  'dual-habitat-1',
  'dual-habitat-2',
  'dual-habitat-3',
  'popcorn',
  'bookmark',
  'star',
  'gem',
  'binoculars',
  'telescope',
  'orbit',
  'flame',
  'calendar-check',
  'calendar-days',
  'flame-kindling',
  'infinity',
  'calendar-heart',
  'timer',
  'hourglass',
  'history',
  'shield-house',
  'cat',
  'crown',
]

const GLYPHS: Record<BadgeIconId, GlyphComponent> = {
  footprints: Footprints,
  navigation: Navigation,
  compass: Compass,
  radar: Radar,
  'cat-talk': CatTalkGlyph,
  'map-pin': MapPin,
  map: Map,
  globe: Globe,
  'grid-2x2': Grid2x2,
  'layout-grid': LayoutGrid,
  'layout-dashboard': LayoutDashboard,
  'dual-habitat-1': DualHabitat1Glyph,
  'dual-habitat-2': DualHabitat2Glyph,
  'dual-habitat-3': DualHabitat3Glyph,
  popcorn: Popcorn,
  bookmark: Bookmark,
  star: Star,
  gem: Gem,
  binoculars: Binoculars,
  telescope: Telescope,
  orbit: Orbit,
  flame: Flame,
  'calendar-check': CalendarCheck,
  'calendar-days': CalendarDays,
  'flame-kindling': FlameKindling,
  infinity: InfinityIcon,
  'calendar-heart': CalendarHeart,
  timer: Timer,
  hourglass: Hourglass,
  history: History,
  'shield-house': ShieldHouse,
  cat: Cat,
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

/**
 * 徽章图标：按图标 id、等级与获得态渲染徽章。
 * @param icon 徽章图标 id
 * @param tier 徽章等级
 * @param rank 当前排名
 * @param rankMax 排名上限
 * @param earned 是否已获得
 * @returns 徽章图标
 */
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
