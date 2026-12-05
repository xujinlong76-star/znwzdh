import { Briefcase, Clapperboard, Compass, GraduationCap, Sparkles, type LucideIcon } from 'lucide-react'
import type { SceneGroupId } from '@/lib/server/scenes'

/**
 * 分类的视觉口径（图标 + 浅色底纹）。
 *
 * 目的只有一个：扫一眼就能按颜色/图标定位领域，不必逐字读标题。
 * 颜色只做微弱区分（10% 透明度底 + 同色系文字），不抢卡片本身的克制感；
 * 深浅色模式都靠 `text-<color>-700 dark:text-<color>-300` 这一对兜住对比度。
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
    tile: 'bg-violet-500/10 text-violet-700 dark:text-violet-300',
    text: 'text-violet-700 dark:text-violet-300',
    active: 'border-violet-500/50 bg-violet-500/15 text-violet-700 dark:text-violet-300',
  },
  office: {
    Icon: Briefcase,
    tile: 'bg-sky-500/10 text-sky-700 dark:text-sky-300',
    text: 'text-sky-700 dark:text-sky-300',
    active: 'border-sky-500/50 bg-sky-500/15 text-sky-700 dark:text-sky-300',
  },
  media: {
    Icon: Clapperboard,
    tile: 'bg-rose-500/10 text-rose-700 dark:text-rose-300',
    text: 'text-rose-700 dark:text-rose-300',
    active: 'border-rose-500/50 bg-rose-500/15 text-rose-700 dark:text-rose-300',
  },
  study: {
    Icon: GraduationCap,
    tile: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
    text: 'text-emerald-700 dark:text-emerald-300',
    active: 'border-emerald-500/50 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  },
  life: {
    Icon: Compass,
    tile: 'bg-amber-500/10 text-amber-700 dark:text-amber-300',
    text: 'text-amber-700 dark:text-amber-300',
    active: 'border-amber-500/50 bg-amber-500/15 text-amber-700 dark:text-amber-300',
  },
}

// 取场景分组的配色样式
export function sceneGroupStyle(id: SceneGroupId): SceneGroupStyle {
  return STYLES[id]
}
