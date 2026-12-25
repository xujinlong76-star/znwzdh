import type { Metadata } from 'next'
import Link from 'next/link'
import { Footer } from '@/components/footer'
import { GlobalTopBar } from '@/components/global-top-bar'
import { EnInternationalHighlights } from '@/components/en-international-highlights'
import { JsonLd } from '@/components/json-ld'
import { organizationLd, webSiteLd } from '@/lib/seo/json-ld'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { configuredSiteOrigin } from '@/lib/seo/origin'

const TITLE = '58q8 — AI Tools & Website Directory (English)'
const DESCRIPTION =
  '58q8 is a curated directory of AI tools and useful websites, organized by category and task scenario, with verified pricing, free-tier and availability notes.'

/**
 * 英文入口 /en（INT 波次，2026-12-23）：此前公网 404。
 * 手册口径：英文只走无尾斜杠 /en，用户手选优先、不按 IP 强跳；
 * 未真译的详情不冒充英文页——本页如实说明目录主体为中文，
 * 并链回真实存在的中文分区，英文详情随真译批次逐步上线。
 */
export async function generateMetadata(): Promise<Metadata> {
  const title = TITLE
  const description = DESCRIPTION
  return {
    title: { absolute: title },
    description,
    alternates: {
      canonical: '/en',
      languages: { 'zh-CN': '/', en: '/en', 'x-default': '/' },
    },
    ...(await pageShareMetadata({ url: '/en', title, description, locale: 'en_US' })),
  }
}

const SECTIONS: ReadonlyArray<{ href: string; label: string; note: string }> = [
  { href: '/category', label: 'Categories', note: 'Browse all listed sites by topic' },
  { href: '/scenes', label: 'By scenario', note: 'Tool workflows grouped by task' },
  { href: '/similar', label: 'Find alternatives', note: 'Similar sites and substitutes for a tool you use' },
  { href: '/collections', label: 'Collections', note: 'Hand-picked themed lists' },
  { href: '/hot', label: 'Trending', note: 'What people are using lately' },
  { href: '/brief', label: 'Daily brief', note: 'AI tools and industry updates' },
  { href: '/marketplace', label: 'Marketplace', note: 'Plugins and website packs' },
  { href: '/about', label: 'About 58q8', note: 'Listing, ranking and verification rules' },
]

export default function EnglishEntryPage() {
  // 与中文首页等价的结构化数据（SEO 审计 2026-12-24：/en 此前零 JSON-LD）：
  // WebSite 指 /en 且 inLanguage=en，Organization 同一实体（同 @id）；
  // 描述与 metadata 同源英文文案，不编造 sameAs/评分。origin 只读配置，
  // 未配置整份不输出（与首页同口径，相对 URL 的 JSON-LD 无效宁缺勿错）。
  const origin = configuredSiteOrigin()
  return (
    <>
      {origin ? (
        <>
          <JsonLd
            data={webSiteLd(
              origin,
              '58q8',
              DESCRIPTION,
              `${origin.replace(/\/+$/, '')}/search?q={search_term_string}&region=GLOBAL&lang=en`,
              { path: '/en', inLanguage: 'en' },
            )}
          />
          <JsonLd data={organizationLd(origin, '58q8', '/icons/icon-512.png', DESCRIPTION)} />
        </>
      ) : null}
      {/* html lang 由根布局预绘脚本按 pathname 改 en（lib/html-lang-prepaint，
          哈希已登记 CSP 白名单）；main 同步标 lang=en。SSR 首字节 html
          lang 仍 zh-CN 为已知残余（根布局全站共用）。 */}
      <GlobalTopBar />
      <main lang="en" id="main-content" className="container mx-auto max-w-3xl px-4 py-10">
        <p className="text-sm text-muted-foreground">
          <Link href="/" className="text-primary hover:underline">
            中文版
          </Link>
          {' · English'}
        </p>
        <h1 className="mt-3 text-2xl font-extrabold tracking-tight">
          58q8 — AI Tools &amp; Website Directory
        </h1>
        <div className="mt-6 space-y-4 text-sm leading-relaxed text-muted-foreground">
          <p>
            58q8 is a curated directory of AI tools and useful websites. Listings are
            organized by category and task scenario, and decision details such as
            pricing, free tiers and regional availability are checked against official
            pages and labeled with their verification date — unverified items are marked
            as such, never presented as verified.
          </p>
          <p>
            The directory interface is currently in Chinese; this English entry page is
            the first step of our international rollout. The sections below link to the
            live directory (Chinese UI). English detail pages will be added in batches
            as translations are reviewed — we do not publish machine-translated pages
            dressed up as finished English content.
          </p>
          <ul className="space-y-2">
            {SECTIONS.map((s) => (
              <li key={s.href}>
                <Link href={s.href} className="font-medium text-primary hover:underline">
                  {s.label}
                </Link>
                <span> — {s.note} (Chinese UI)</span>
              </li>
            ))}
          </ul>
          <EnInternationalHighlights />
          <p>
            Found a great site, or spotted an error?{' '}
            <Link href="/submit" className="text-primary hover:underline">
              Submit a site
            </Link>{' '}
            or send us{' '}
            <Link href="/me/feedback" className="text-primary hover:underline">
              feedback
            </Link>
            . See what changed recently in the{' '}
            <Link href="/changelog" className="text-primary hover:underline">
              changelog
            </Link>
            .
          </p>
        </div>
      </main>
      <Footer />
    </>
  )
}
