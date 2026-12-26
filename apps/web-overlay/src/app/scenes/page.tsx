import type { Metadata } from 'next'
import Link from 'next/link'
import { Container } from '@/components/ui/container'
import { GlobalTopBar } from '@/components/global-top-bar'
import { Footer } from '@/components/footer'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { JsonLd } from '@/components/json-ld'
import { ScenesExplorer } from '@/components/scenes/scenes-explorer'
import { loadScenes } from '@/lib/server/scenes'
import { tryConfiguredSiteOrigin } from '@/lib/seo/origin'
import { absUrl } from '@/lib/seo/json-ld'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { scenesIndexDescription } from '@/lib/seo/scene-meta'

/**
 * 场景包索引页（/scenes，服务端渲染）。
 *
 * 存在理由（SEO_PLAN §二 第一后续项）：24 个场景包此前只活在首页组件与
 * POST /api/ai/find 里，爬虫抓不到、链接没法分享，任务型搜索流量（「做 PPT
 * 的网站」「做短剧流程」）全接不住。这里把每个场景做成可索引的真实页面
 * 入口：数据全部来自中枢只读接口 GET /api/scenes，与首页场景区、AI 找站
 * 同源同口径，页面上的计数都是接口按真实召回算出来的，不写死。
 *
 * 中枢不可达或返回空清单时降级为说明壳并 noindex：不拿空清单冒充完整索引页。
 */

// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

const INDEX_TITLE = '场景包 - 把一件事办完的网站流程'
const CANONICAL = '/scenes'
/** 中枢不可达时的通用描述（不带任何计数，与正常路径的合成口径分开） */
const FALLBACK_DESCRIPTION = '把一件事按先后顺序拆成几步，每一步都给出能直接打开的网站，照着走就能办完。'

/**
 * 场景包索引页元信息：描述含场景数与站点总数。
 *
 * 数据来源：loadScenes；取不到或为空清单时不收录（robots noindex）。
 * 空数组同样是降级：中枢返回 [] 或条目全被 normalize 过滤时 loadScenes
 * 返回 [] 而非 null，此前仍下发可索引 metadata 与 0 计数描述——与
 * /sites、/marketplace 降级口径一致，本页在 sitemap 静态清单内，
 * 不拿空壳冒充完整索引页。恢复非空后标记自动消失，canonical 不变。
 */
export async function generateMetadata(): Promise<Metadata> {
  const scenes = await loadScenes(300)
  if (!scenes || scenes.length === 0) {
    return {
      title: INDEX_TITLE,
      description: FALLBACK_DESCRIPTION,
      alternates: { canonical: CANONICAL },
      robots: { index: false, follow: true },
      // 降级分支同样补分享卡（根布局 openGraph 无 url/title）。
      ...(await pageShareMetadata({
        url: CANONICAL,
        title: INDEX_TITLE,
        description: FALLBACK_DESCRIPTION,
      })),
    }
  }
  const description = scenesIndexDescription({
    sceneCount: scenes.length,
    totalSites: scenes.reduce((n, s) => n + s.siteCount, 0),
    sceneTitles: scenes.map((s) => s.title),
  })
  return {
    title: INDEX_TITLE,
    description,
    alternates: { canonical: CANONICAL },
    ...(await pageShareMetadata({ url: CANONICAL, title: INDEX_TITLE, description })),
  }
}

/**
 * 场景包索引服务端页：按步骤办完一件事的网站流程列表。
 *
 * 数据来源：loadScenes（场景列表，300s 缓存）。
 */
export default async function ScenesIndexPage() {
  const scenes = await loadScenes(300)
  const hasScenes = scenes !== null && scenes.length > 0
  const origin = tryConfiguredSiteOrigin()

  return (
    <>
      <GlobalTopBar />
      <Container as="main" id="main-content">
      <div className="space-y-5 py-4 sm:space-y-6 sm:py-8">
        <Breadcrumbs
          jsonLd={hasScenes}
          items={[
            { label: '首页', path: '/' },
            { label: '场景包', path: CANONICAL },
          ]}
        />
        {origin && scenes && scenes.length > 0 ? (
          <JsonLd
            data={{
              '@context': 'https://schema.org',
              '@type': 'ItemList',
              name: '场景包',
              numberOfItems: scenes.length,
              itemListElement: scenes.map((s, i) => ({
                '@type': 'ListItem',
                position: i + 1,
                name: s.title,
                url: absUrl(origin, `/scenes/${encodeURIComponent(s.id)}`),
              })),
            }}
          />
        ) : null}

        <header className="space-y-2">
          <h1 className="text-2xl font-bold text-foreground sm:text-3xl">场景包：把一件事办完的网站流程</h1>
          <p className="max-w-3xl text-base leading-relaxed text-muted-foreground">
            很多事不是打开一个网站就能办完的：做一份 PPT 要找模板、做稿件、配素材，做一部短剧要写剧本、生图、
            生成视频、配音剪辑再发布。场景包把这类事按先后顺序拆成几步，每一步都给出能直接打开的网站——
            照着走，就能把一件事从头办到尾。
          </p>
          <p className="text-sm leading-relaxed text-muted-foreground">
            只想先确认哪些 AI 工具国内能直接用？看
            <Link href="/cn-direct" className="font-medium text-primary hover:underline">
              国内直连 AI 工具已核验清单
            </Link>
            ，每条都标注官网证据范围与核验日期。
          </p>
        </header>

        {scenes && scenes.length > 0 ? (
          <ScenesExplorer scenes={scenes} />
        ) : (
          <div className="rounded-2xl border border-border bg-card p-5">
            <p className="text-base font-medium text-foreground">场景包暂时加载不出来</p>
            <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
              站内数据服务暂时不可用，场景清单没能取到。你可以先回首页，用 AI 找站说一句话找网站，或从分类里慢慢逛。
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Link
                href="/"
                className="inline-flex min-h-10 items-center rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground"
              >
                回首页找站
              </Link>
              <Link
                href="/category"
                className="inline-flex min-h-10 items-center rounded-xl border border-border px-4 text-sm font-medium text-foreground hover:border-primary/40"
              >
                按分类逛
              </Link>
              <Link
                href="/similar"
                className="inline-flex min-h-10 items-center rounded-xl border border-border px-4 text-sm font-medium text-foreground hover:border-primary/40"
              >
                找平替
              </Link>
              <Link
                href="/sites"
                className="inline-flex min-h-10 items-center rounded-xl border border-border px-4 text-sm font-medium text-foreground hover:border-primary/40"
              >
                全部网站
              </Link>
            </div>
          </div>
        )}
      </div>
        <Footer />
      </Container>
    </>
  )
}
