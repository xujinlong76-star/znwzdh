/**
 * 卡片决策信号行（首页/分类卡 + /sites 目录卡共用）：信任徽标（服务端
 * 单源派生子集，客户端只渲染不重算）+ 健康点 + 价格徽 + 分类名次
 * （分位在服务端给了时才拼）。全部字段来自批量信号端点，null/空一律
 * 不渲染——卡片宁缺勿假，详情页才负责明说「暂无」。
 *
 * includeHealth=false 给首页卡用：首页卡已有分片 health 的
 * CardHealthBadge（口径更细，含延迟分档），信号行只补价格与名次，
 * 避免同一张卡两个健康结论打架。
 */
import { rankSignalText, signalHealthDisplay, type SiteCardSignal } from '@/lib/site-signals'
import { cardTrustBadges } from '@/lib/trust-badge'

function signalDotClass(tone: 'ok' | 'warn' | 'error'): string {
  if (tone === 'error') return 'bg-destructive'
  if (tone === 'warn') return 'bg-pinned'
  return 'bg-success'
}

export function SiteSignalMeta({
  signal,
  includeHealth = true,
}: {
  signal: SiteCardSignal
  includeHealth?: boolean
}) {
  const parts: React.ReactNode[] = []
  const badges = cardTrustBadges(signal.trustBadges)
  for (const badge of badges) {
    parts.push(
      <span
        key={`tb-${badge.kind}`}
        data-trust-badge={badge.kind}
        title={badge.title}
        className="inline-flex items-center whitespace-nowrap rounded-md bg-success/10 border border-success/30 px-1.5 py-px text-[10px] font-medium text-success-foreground"
      >
        {badge.label}
      </span>,
    )
  }
  // 已有「巡检稳定」徽标时不再叠健康文字，避免同一结论说两遍
  const hasStableBadge = badges.some((b) => b.kind === 'health_stable')
  const health = includeHealth && !hasStableBadge ? signalHealthDisplay(signal.health) : null
  if (health) {
    parts.push(
      <span key="h" className="inline-flex items-center gap-1">
        <span className={`w-1.5 h-1.5 rounded-full ${signalDotClass(health.tone)}`} aria-hidden />
        {health.label}
      </span>,
    )
  }
  if (signal.pricing) {
    parts.push(
      <span
        key="p"
        className="inline-flex items-center rounded-md bg-secondary/80 border border-border/60 px-1.5 py-px text-[10px] font-medium text-secondary-foreground"
      >
        {signal.pricing.label}
      </span>,
    )
  }
  const rankText = rankSignalText(signal.categoryRank)
  if (rankText) {
    // 排名徽标整段不折行（人工测试：窄卡上「第 X 位」被拆行）。
    parts.push(
      <span key="r" className="whitespace-nowrap">
        {rankText}
      </span>,
    )
  }
  if (parts.length === 0) return null
  return <>{parts}</>
}
