/**
 * 信任徽标组件（双风格一致 · 全站 0px 直角 · 无证据不渲染）。
 *
 * 严格遵循豆包单7/单8 结论：只消费 resolveTrustBadges() 的真实证据项，
 * 空列表直接返回 null，绝不渲染灰色占位、假评分或内部异常指控文案。
 */
import { Award, CheckCircle2, ShieldCheck } from 'lucide-react'
import { cn } from '@/lib/utils'
import { resolveTrustBadges, type TrustBadgeInput, type TrustBadgeItem } from '@/lib/trust-badge'

function badgeIcon(kind: TrustBadgeItem['kind']) {
  if (kind === 'alive') return <CheckCircle2 className="h-3 w-3 shrink-0" aria-hidden />
  if (kind === 'popularity') return <Award className="h-3 w-3 shrink-0" aria-hidden />
  return <ShieldCheck className="h-3 w-3 shrink-0" aria-hidden />
}

export function TrustBadges({
  input,
  size = 'card',
  className,
}: {
  input: TrustBadgeInput
  size?: 'card' | 'detail'
  className?: string
}) {
  const badges = resolveTrustBadges(input)
  if (badges.length === 0) return null

  return (
    <span
      data-trust-badges=""
      className={cn(
        'inline-flex flex-wrap items-center gap-1',
        size === 'detail' && 'gap-1.5',
        className,
      )}
    >
      {badges.map((b) => (
        <span
          key={b.kind}
          data-trust-badge={b.kind}
          title={b.title}
          className={cn(
            'inline-flex items-center gap-1 whitespace-nowrap rounded-none border font-medium leading-4',
            size === 'card' ? 'px-1.5 py-0 text-[11px]' : 'px-2 py-0.5 text-xs',
            b.tone === 'ok'
              ? 'border-success/40 bg-success/10 text-success-foreground'
              : 'border-border bg-muted/60 text-muted-foreground',
          )}
        >
          {badgeIcon(b.kind)}
          <span>{b.label}</span>
        </span>
      ))}
    </span>
  )
}
