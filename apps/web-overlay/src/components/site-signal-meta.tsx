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
  const health = includeHealth ? signalHealthDisplay(signal.health) : null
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
    const totalSuffix =
      signal.categoryRank && signal.categoryRank.total > 0
        ? `（共 ${signal.categoryRank.total} 站）`
        : ''
    parts.push(<span key="r">{rankText}{totalSuffix}</span>)
  }
  if (parts.length === 0) return null
  return <>{parts}</>
}
