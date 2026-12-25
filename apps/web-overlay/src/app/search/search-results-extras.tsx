import Link from 'next/link'
import { ExternalLink, Globe, Sparkles } from 'lucide-react'
import { SiteOutboundLink } from '@/components/site-outbound-link'
import { isSafeHttpUrl, safeHref } from '@/lib/safe-url'
import { siteDetailPath } from '@/lib/seo/site-url'
import { buildZeroResultEngines, classifyTaskIntent } from '@/lib/zero-result-engines'
import type { HubSearchResult } from '@/lib/navhub-api/types'

/** /search 相关替代条带与外部引擎直达（自 search-results.tsx 拆分，行数棘轮治理）。 */
const TASK_INTENT_LABELS = {
  general: '通用综合优先',
  video: '视频/教程优先',
  code: '代码/开源优先',
} as const

export function RelationBand({
  relations,
  q = '',
  externalRel = 'nofollow noopener noreferrer',
}: {
  relations: NonNullable<HubSearchResult['relationHits']>
  q?: string
  externalRel?: string
}) {
  return (
    <section
      aria-label="相关替代与对标方案"
      className="space-y-2 rounded-xl border border-primary/20 bg-primary/5 p-3"
    >
      <h2 className="flex items-center gap-1.5 text-xs font-semibold text-primary">
        <Sparkles className="h-3.5 w-3.5" aria-hidden />
        相关替代与对标
      </h2>
      <ul className="space-y-1.5">
        {relations.map((rel) => {
          const site = rel.sourceSite
          if (!site) return null
          return (
            <li
              key={rel.id}
              className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-border/60 bg-card/80 px-2.5 py-2"
            >
              <Link
                href={siteDetailPath(site)}
                className="text-sm font-medium text-foreground hover:text-primary hover:underline"
              >
                {site.title}
              </Link>
              <span className="text-[11px] text-muted-foreground">对标 {rel.targetTitle}</span>
              {rel.isFreeOrOpenSource ? (
                <span className="rounded border border-success/25 bg-success/10 px-1.5 py-0.5 text-[10px] font-semibold text-success-foreground">
                  开源/免费
                </span>
              ) : null}
              {rel.note ? (
                <span className="text-[11px] text-muted-foreground">· {rel.note}</span>
              ) : null}
              {isSafeHttpUrl(site.url) ? (
                <SiteOutboundLink
                  siteId={site.id}
                  href={safeHref(site.url)}
                  title={site.title}
                  icon={site.iconKey ?? undefined}
                  rel={externalRel}
                  context={{ query: q }}
                  className="ml-auto inline-flex items-center gap-1 text-xs text-primary hover:underline"
                >
                  直达
                  <ExternalLink className="h-3 w-3" aria-hidden />
                </SiteOutboundLink>
              ) : null}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

export function EngineLinks({ q, heading }: { q: string; heading: string }) {
  const intent = classifyTaskIntent(q)
  const primaryCount = intent === 'video' ? 1 : 2
  return (
    <div data-task-intent={intent} className="space-y-2 border-t border-border/60 pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="flex items-start gap-1 text-xs font-semibold text-foreground">
          <Globe className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
          {heading}
        </p>
        <span className="rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary">
          {TASK_INTENT_LABELS[intent]}
        </span>
      </div>
      <div className="flex flex-wrap gap-2">
        {buildZeroResultEngines(q).map((engine, index) => (
          <a
            key={engine.id}
            href={safeHref(engine.url)}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className={
              index < primaryCount
                ? 'inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-primary/40 bg-primary/5 px-3.5 py-1.5 text-xs font-semibold text-foreground shadow-2xs transition-colors hover:border-primary hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary'
                : 'inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-border bg-card px-3 py-1.5 text-xs text-foreground shadow-2xs transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary'
            }
          >
            <span>{engine.name}</span>
            <ExternalLink className="h-3 w-3 shrink-0" aria-hidden />
          </a>
        ))}
      </div>
    </div>
  )
}
