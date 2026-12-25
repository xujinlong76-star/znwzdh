import Link from 'next/link'
import { hubGet } from '@/lib/server/hub'
import { searchHref } from '@/lib/search-page'
import { siteDetailPath } from '@/lib/seo/site-url'
import { classifySiteRegion, resolveRegionRankContext } from '@/lib/site-locale/site-locale-rank'
import type { HubSite } from '@/lib/navhub-api/types'

interface IntlSearchResponse {
  hits?: Array<{ site?: HubSite | null }>
}

const EN_CTX = resolveRegionRankContext({ lang: 'en' })

/**
 * /en 英文入口：真实国际/英文优先推荐位（零假数据）。
 * 请求中枢 `region=GLOBAL&lang=en` 并过滤明确非英语本地站（如 `.gov.cn` 政务置顶 / 仅中文无英文），
 * 不硬编码任何站点名称，不造评分；取不到数据（如离线/上游不可用）整段降级为入口提示。
 */
function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return null
  }
}

export async function EnInternationalHighlights() {
  const res = await hubGet<IntlSearchResponse>(
    '/api/search?q=&status=active&limit=40&region=GLOBAL&lang=en',
    60,
    5_000,
  )
  const sites = (res?.hits ?? [])
    .map((h) => h.site)
    .filter((s): s is HubSite => Boolean(s && s.id && s.title && s.url))
    .filter((s) => classifySiteRegion({ url: s.url, tags: s.tags, facets: s.facets }, EN_CTX).kind !== 'local_non_en')
    .slice(0, 12)

  const browseHref = searchHref({ lang: 'en', region: 'GLOBAL' })
  if (sites.length === 0) {
    return (
      <section aria-label="International search" className="rounded-xl border border-border/70 bg-muted/20 p-4">
        <p className="text-sm text-foreground">
          Looking for international or English-friendly tools?{' '}
          <Link href={browseHref} className="font-medium text-primary hover:underline">
            Open international-priority search
          </Link>
          .
        </p>
      </section>
    )
  }

  return (
    <section aria-label="International picks" className="space-y-3 rounded-xl border border-border/70 bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold text-foreground">
          International &amp; global picks
        </h2>
        <Link href={browseHref} className="text-xs font-medium text-primary hover:underline">
          Search with international priority →
        </Link>
      </div>
      <p className="text-xs text-muted-foreground">
        Ranked by verified popularity plus explicit English, multilingual or global evidence — unverified sites are never faked as global.
      </p>
      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {sites.map((site) => {
          const displayTitle = site.titleEn?.trim() || site.title
          const host = hostOf(site.url)
          const hasZhOnlyTitle = !site.titleEn?.trim() && /[\u3400-\u9fff]/.test(site.title)
          const displaySubtitle =
            site.descriptionEn?.trim() ||
            (hasZhOnlyTitle ? `${host ? `${host} · ` : ''}Chinese title` : host)
          return (
            <li key={site.id} className="min-w-0 rounded-lg border border-border/60 bg-background/80 p-2.5">
              <Link href={siteDetailPath(site)} className="block truncate text-sm font-medium text-foreground hover:text-primary hover:underline">
                {displayTitle}
              </Link>
              {displaySubtitle ? (
                <p className="mt-0.5 truncate text-xs text-muted-foreground">{displaySubtitle}</p>
              ) : null}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
