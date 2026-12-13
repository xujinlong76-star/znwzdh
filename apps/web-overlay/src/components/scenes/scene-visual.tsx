import { Briefcase, Clapperboard, Compass, GraduationCap, Sparkles, type LucideIcon } from 'lucide-react'
import type { SceneGroupId } from '@/lib/server/scenes'

/**
 * 分类的视觉口径（图标 + 浅色底纹）。
 *
 * 目的只有一个：扫一眼就能按颜色/图标定位领域，不必逐字读标题。
 * 颜色只做微弱区分（10% 透明度底 + 同色系文字），不抢卡片本身的克制感；
 * 走场景分类语义 Token（--scene-*，DS1204-C6）：基色档做底纹/边框，
 * foreground 档做文字，深浅色由 Token 值切换兜住对比度。
 */
interface SceneGroupStyle {
  Icon: LucideIcon
  /** 图标底纹（卡片左上角小方块） */
  tile: string
  /** 分类名文字色（卡片副标题与 Tab 选中态） */
  text: string
  /** Tab 选中态：底纹 + 文字色都跟随分类，选中后仍能看出属于哪一类 */
  active: string
}

const STYLES: Record<SceneGroupId, SceneGroupStyle> = {
  ai: {
    Icon: Sparkles,
    tile: 'bg-scene-ai/10 text-scene-ai-foreground',
    text: 'text-scene-ai-foreground',
    active: 'border-scene-ai/50 bg-scene-ai/15 text-scene-ai-foreground',
  },
  office: {
    Icon: Briefcase,
    tile: 'bg-scene-office/10 text-scene-office-foreground',
    text: 'text-scene-office-foreground',
    active: 'border-scene-office/50 bg-scene-office/15 text-scene-office-foreground',
  },
  media: {
    Icon: Clapperboard,
    tile: 'bg-scene-media/10 text-scene-media-foreground',
    text: 'text-scene-media-foreground',
    active: 'border-scene-media/50 bg-scene-media/15 text-scene-media-foreground',
  },
  study: {
    Icon: GraduationCap,
    tile: 'bg-scene-study/10 text-scene-study-foreground',
    text: 'text-scene-study-foreground',
    active: 'border-scene-study/50 bg-scene-study/15 text-scene-study-foreground',
  },
  life: {
    Icon: Compass,
    tile: 'bg-scene-life/10 text-scene-life-foreground',
    text: 'text-scene-life-foreground',
    active: 'border-scene-life/50 bg-scene-life/15 text-scene-life-foreground',
  },
}

// 取场景分组的配色样式（未知 id 回落 life，样式表裸读不得把 undefined 交给渲染层）
export function sceneGroupStyle(id: SceneGroupId): SceneGroupStyle {
  return (Object.hasOwn(STYLES, id) ? STYLES[id] : undefined) ?? STYLES.life
}
