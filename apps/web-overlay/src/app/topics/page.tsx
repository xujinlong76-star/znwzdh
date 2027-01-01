import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowRight, Compass, Layers } from 'lucide-react'
import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { JsonLd } from '@/components/json-ld'
import { LONGTAIL_TOPICS } from '@/lib/longtail-topics'
import { topicCanonicalPath, type LongtailTopic } from '@/lib/longtail-topics-types'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { clampMetaTitle } from '@/lib/seo/meta-title'
import { clampMetaDescription } from '@/lib/seo/site-description'

const GROUP_ORDER: readonly LongtailTopic['group'][] = [
  'AI效率',
  '图片设计',
  '办公学术',
  '生活查询',
  '开发开源',
]

export async function generateMetadata(): Promise<Metadata> {
  const title = clampMetaTitle(`任务专题导航（${LONGTAIL_TOPICS.length}个常见搜索任务） - 58q8`)
  const description = clampMetaDescription(
    `围绕日常高频搜索任务整理 ${LONGTAIL_TOPICS.length} 个直答专题页：每个专题精选 5–10 个站内真实网站，附费用/中文/免注册对比表与常见问题解答，零假评分。`,
  )
  const canonical = '/topics'
  return {
    title,
    description,
    alternates: { canonical },
    ...(await pageShareMetadata({ url: canonical, title, description })),
  }
}

export default function TopicsIndexPage() {
  const origin = configuredSiteOrigin()
  const grouped = GROUP_ORDER.map((group) => ({
    group,
    topics: LONGTAIL_TOPICS.filter((t) => t.group === group),
  })).filter((g) => g.topics.length > 0)

  const listLd = origin
    ? {
        '@context': 'https://schema.org',
        '@type': 'ItemList',
        name: `58q8 任务专题导航（${LONGTAIL_TOPICS.length} 个专题）`,
        url: `${origin}/topics`,
        numberOfItems: LONGTAIL_TOPICS.length,
        itemListElement: LONGTAIL_TOPICS.map((t, i) => ({
          '@type': 'ListItem',
          position: i + 1,
          name: t.query,
          url: `${origin}${topicCanonicalPath(t.slug)}`,
          description: t.verdict,
        })),
      }
    : null

  return (
    <Container as="main" id="main-content">
      {listLd ? <JsonLd data={listLd} /> : null}
      <div className="py-6 sm:py-10 max-w-5xl mx-auto space-y-8">
        <Breadcrumbs
          items={[
            { label: '首页', path: '/' },
            { label: '任务专题', path: '/topics' },
          ]}
        />

        <header className="space-y-3 border border-border/70 bg-card p-5 sm:p-7 shadow-2xs">
          <div className="inline-flex items-center gap-1.5 text-xs font-medium text-primary">
            <Compass className="w-4 h-4" aria-hidden />
            <span>可信任务专题导航 · 共 {LONGTAIL_TOPICS.length} 个专题</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-foreground">
            把一件事办完：高频搜索任务专题
          </h1>
          <p className="text-sm text-muted-foreground leading-relaxed max-w-3xl">
            不按枯燥大类翻找，直接按你要做的任务进入：每个专题先给结论，再给 5–10 个站内真实入口、费用/中文/免注册对比表与常见问题解答，不编造评分，不确定项一律标注以官网为准。
          </p>
          <div className="flex flex-wrap gap-2 pt-1 text-xs">
            <Link href="/category" className="inline-flex min-h-11 sm:min-h-8 items-center border border-border/70 bg-muted/40 px-3 py-1 hover:border-primary hover:text-primary">
              浏览全部工具分类
            </Link>
            <Link href="/scenes" className="inline-flex min-h-11 sm:min-h-8 items-center border border-border/70 bg-muted/40 px-3 py-1 hover:border-primary hover:text-primary">
              看步骤化场景包
            </Link>
            <Link href="/similar" className="inline-flex min-h-11 sm:min-h-8 items-center border border-border/70 bg-muted/40 px-3 py-1 hover:border-primary hover:text-primary">
              找平替网站
            </Link>
          </div>
        </header>

        <div className="space-y-8">
          {grouped.map(({ group, topics }) => (
            <section key={group} aria-label={group} className="space-y-3">
              <div className="flex items-center justify-between border-b border-border/60 pb-2">
                <h2 className="flex items-center gap-2 text-base font-bold text-foreground">
                  <Layers className="w-4 h-4 text-primary" aria-hidden />
                  <span>{group}</span>
                </h2>
                <span className="font-mono text-xs text-muted-foreground">{topics.length} 个专题</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                {topics.map((topic) => (
                  <Link
                    key={topic.slug}
                    href={topicCanonicalPath(topic.slug)}
                    className="group flex flex-col justify-between border border-border/70 bg-card p-4 shadow-2xs transition-colors hover:border-primary hover:bg-primary/5"
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="text-sm font-bold text-foreground group-hover:text-primary leading-snug">
                          {topic.query}
                        </h3>
                        <span className="shrink-0 font-mono text-[11px] text-muted-foreground border border-border/60 bg-muted/40 px-1.5 py-0.5">
                          {topic.entries.length} 站
                        </span>
                      </div>
                      <p className="text-xs text-muted-foreground leading-relaxed line-clamp-2">
                        {topic.verdict}
                      </p>
                    </div>
                    <div className="mt-3 pt-2 border-t border-border/40 flex items-center justify-between text-xs font-medium text-primary">
                      <span>进入专题与对比表</span>
                      <ArrowRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5" aria-hidden />
                    </div>
                  </Link>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
      <Footer />
    </Container>
  )
}
