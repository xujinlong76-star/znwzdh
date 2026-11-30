/** 模式标识与校验的轻量事实源；Cookie/全局导航不应依赖展示文案与网格注册表。 */
export const VIEW_MODE_IDS = [
  'standard',
  'bento',
  'glass-dock',
  'magazine',
  'rich',
  'icon-wall',
  'terminal',
  'list',
  'compact',
  'directory',
  'minimal',
] as const

export type CanonicalCardDisplayMode = (typeof VIEW_MODE_IDS)[number]
export type CardDisplayMode = CanonicalCardDisplayMode | 'mini-chip'

/** 包含历史别名；规范写入时仍归一化为 minimal。 */
export const VALID_CARD_DISPLAY_MODES: readonly CardDisplayMode[] = [...VIEW_MODE_IDS, 'mini-chip']

export function normalizeCardDisplayMode(mode?: string | null): CanonicalCardDisplayMode {
  if (mode === 'mini-chip') return 'minimal'
  return (VIEW_MODE_IDS as readonly string[]).includes(mode ?? '') ? mode as CanonicalCardDisplayMode : 'standard'
}
