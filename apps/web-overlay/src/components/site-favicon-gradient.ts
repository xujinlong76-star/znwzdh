/** 站点徽标确定性渐变与标题净化（自 site-favicon.tsx 拆分，行数棘轮治理）。 */
export const PRESET_GRADIENTS = [
  { from: 'var(--gradient-brand-01-from)', to: 'var(--gradient-brand-01-to)', textColor: 'var(--color-on-gradient-dark)' },
  { from: 'var(--gradient-brand-02-from)', to: 'var(--gradient-brand-02-to)', textColor: 'var(--color-on-gradient-dark)' },
  { from: 'var(--gradient-brand-03-from)', to: 'var(--gradient-brand-03-to)', textColor: 'var(--color-on-gradient-dark)' },
  { from: 'var(--gradient-brand-04-from)', to: 'var(--gradient-brand-04-to)', textColor: 'var(--color-on-gradient-dark)' },
  { from: 'var(--gradient-brand-05-from)', to: 'var(--gradient-brand-05-to)', textColor: 'var(--color-on-gradient-dark)' },
  { from: 'var(--gradient-brand-06-from)', to: 'var(--gradient-brand-06-to)', textColor: 'var(--color-on-gradient-dark)' },
  { from: 'var(--gradient-brand-07-from)', to: 'var(--gradient-brand-07-to)', textColor: 'var(--color-on-gradient-dark)' },
  { from: 'var(--gradient-brand-08-from)', to: 'var(--gradient-brand-08-to)', textColor: 'var(--color-on-gradient-dark)' },
  { from: 'var(--gradient-brand-09-from)', to: 'var(--gradient-brand-09-to)', textColor: 'var(--color-on-gradient-dark)' },
  { from: 'var(--gradient-brand-10-from)', to: 'var(--gradient-brand-10-to)', textColor: 'var(--color-on-gradient-dark)' },
  { from: 'var(--gradient-brand-11-from)', to: 'var(--gradient-brand-11-to)', textColor: 'var(--color-on-gradient-dark)' },
  { from: 'var(--gradient-brand-12-from)', to: 'var(--gradient-brand-12-to)', textColor: 'var(--color-on-gradient-dark)' },
  { from: 'var(--gradient-brand-13-from)', to: 'var(--gradient-brand-13-to)', textColor: 'var(--color-on-gradient-dark)' },
  { from: 'var(--gradient-brand-14-from)', to: 'var(--gradient-brand-14-to)', textColor: 'var(--color-on-gradient-dark)' },
  { from: 'var(--gradient-brand-15-from)', to: 'var(--gradient-brand-15-to)', textColor: 'var(--color-on-gradient)' },
  { from: 'var(--gradient-brand-16-from)', to: 'var(--gradient-brand-16-to)', textColor: 'var(--color-on-gradient)' },
] as const

export function fnv1aHash(str: string): number {
  let hash = 2166136261
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

export function getDeterministicGradient(seed: string): {
  from: string
  to: string
  textColor: string
  angle: number
  cssGradient: string
} {
  const normalizedSeed = (seed || 'navhub').trim().toLowerCase()
  const hash = fnv1aHash(normalizedSeed)
  const paletteIndex = hash % PRESET_GRADIENTS.length
  const palette = PRESET_GRADIENTS[paletteIndex]!
  const angleSteps = [135, 45, 120, 160, 90]
  const angle = angleSteps[(hash >>> 4) % angleSteps.length]!
  return {
    from: palette.from,
    to: palette.to,
    textColor: palette.textColor,
    angle,
    cssGradient: `linear-gradient(${angle}deg, ${palette.from}, ${palette.to})`,
  }
}

export function faviconDisplayTitle(title: string, url?: string): string {
  const clean = (title || '').trim()
  const looksLikeUrl = /^https?:\/\//i.test(clean)
  if (clean && !looksLikeUrl) return clean
  const source = looksLikeUrl ? clean : (url || '').trim()
  if (source) {
    try {
      const host = new URL(source).hostname.replace(/^www\./i, '')
      const label = host.split('.')[0] ?? ''
      if (label) return label
    } catch {
      // 解析不了就退回原 title，monogram 提取还有兜底字
    }
  }
  return clean
}
