/**
 * 卡片决策信号行（首页/分类卡 + /sites 目录卡共用）：健康点 + 价格徽 +
 * 分类名次（分位在服务端给了时才拼）。全部字段来自批量信号端点，
 * null 一律不渲染——卡片宁缺勿假，详情页才负责明说「暂无」。
 *
 * includeHealth=false 给首页卡用：首页卡已有分片 health 的
 * CardHealthBadge（口径更细，含延迟分档），信号行只补价格与名次，
 * 避免同一张卡两个健康结论打架。
 */
import { rankSignalText, signalHealthDisplay, type SiteCardSignal } from '@/lib/site-signals'
import { TrustBadges } from '@/components/trust-badge'

function signalDotClass(tone: 'ok' | 'warn' | 'error'): string {
  if (tone === 'error') return 'bg-destructive'
  if (tone === 'warn') return 'bg-pinned'
  return 'bg-success'
}

export function SiteSignalMeta({
  signal,
  includeHealth = true,
  url,
}: {
  signal: SiteCardSignal
  includeHealth?: boolean
  url?: string | null
}) {
  const parts: React.ReactNode[] = []
  const health = includeHealth ? signalHealthDisplay(signal.health) : null
  if (health) {
    parts.push(
      <span key="h" className="inline-flex items-center gap-1">
        <span className={`w-1.5 h-1.5 rounded-full ${signalDotClass(health.tone)}`} aria-hidden />
        {health.label}
      </span>,
    )
  } else if (signal.health.ok === true && signal.health.trend === 'stable') {
    // 卡片级真实存活徽标（单7/单8）：仅稳定可达正证据才渲染，无证据/异常不渲染占位。
    parts.push(
      <TrustBadges
        key="tb"
        size="card"
        input={{
          url,
          health: {
            ok: signal.health.ok,
            trend: signal.health.trend,
            lastCheckedAt: signal.health.lastCheckedAt,
          },
        }}
      />,
    )
  }
  if (signal.pricing) {
    parts.push(
      <span
        key="p"
        className="inline-flex items-center rounded-none bg-secondary/80 border border-border/60 px-1.5 py-px text-[11px] font-medium text-secondary-foreground"
      >
        {signal.pricing.label}
      </span>,
    )
  }
  const rankText = rankSignalText(signal.categoryRank)
  if (rankText) {
    // 排名徽标整段不折行（人工测试：窄卡上「第 X 位」被拆行）；超宽时截断不换行。
    parts.push(
      <span key="r" className="whitespace-nowrap truncate max-w-full">
        {rankText}
      </span>,
    )
  }
  if (parts.length === 0) return null
  return <>{parts}</>
}
