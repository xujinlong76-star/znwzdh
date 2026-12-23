import type { Metadata } from 'next'
import Link from 'next/link'
import { Footer } from '@/components/footer'
import { GlobalTopBar } from '@/components/global-top-bar'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { HreflangLinks } from '@/lib/seo/hreflang-links'
import { JsonLd } from '@/components/json-ld'
import { webPageLd } from '@/lib/seo/json-ld'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import Script from 'next/script'

/**
 * 英文入口 /en（INT 波次，2026-12-23）：此前公网 404。
 * 手册口径：英文只走无尾斜杠 /en，用户手选优先、不按 IP 强跳；
 * 未真译的详情不冒充英文页——本页如实说明目录主体为中文，
 * 并链回真实存在的中文分区，英文详情随真译批次逐步上线。
 */
export async function generateMetadata(): Promise<Metadata> {
  const title = '58q8 — AI Tools & Website Directory (English)'
  const description =
    '58q8 is a curated directory of AI tools and useful websites, organized by category and task scenario, with verified pricing, free-tier and availability notes.'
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
  // origin 只读配置：缺 NAVHUB_SITE_URL 时不输出 JSON-LD（与首页同降级口径，
  // 绝不把 localhost/相对地址烤进结构化数据）。
  const origin = configuredSiteOrigin()
  return (
    <>
      <HreflangLinks />
      {origin ? (
        <JsonLd
          data={webPageLd(origin, {
            path: '/en',
            name: '58q8 — AI Tools & Website Directory (English)',
            description:
              '58q8 is a curated directory of AI tools and useful websites, organized by category and task scenario, with verified pricing, free-tier and availability notes.',
            inLanguage: 'en',
          })}
        />
      ) : null}
      {/* 根布局 html lang 恒 zh-CN（全站共用根布局，无法按路由切换）；
          本页水合前把 documentElement.lang 改 en，main 同步标 lang=en，
          读屏/翻译按英文处理。SSR 首字节 html lang 仍 zh-CN 为已知残余。 */}
      <Script id="en-html-lang" strategy="beforeInteractive" dangerouslySetInnerHTML={{ __html: "document.documentElement.lang='en'" }} />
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
