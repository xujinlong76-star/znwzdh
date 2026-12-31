import { cache } from 'react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { hubGet } from '@/lib/server/hub'
import {
  marketplaceCatalogHref,
  marketplaceCatalogPage,
  marketplaceCatalogQuery,
  parseMarketplaceCatalogPage,
} from '@/lib/plugins/marketplace-catalog'
import { pageShareMetadata } from '@/lib/seo/metadata'

// Keep this route in (catalog), outside categories/loading.tsx: deep links must render without JS.
export const instant = false

type Props = { params: Promise<{ page: string }> }

// Anonymous fetch; metadata and page share one snapshot in the same render.
const readCatalog = cache(async (page: number) =>
  marketplaceCatalogPage(await hubGet<unknown>(marketplaceCatalogQuery(page), 60), page),
)

async function resolveCatalog(params: Props['params']) {
  const page = parseMarketplaceCatalogPage((await params).page)
  if (page === null) notFound()
  const catalog = await readCatalog(page)
  if (catalog.status === 'missing') notFound()
  return { page, catalog }
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { page, catalog } = await resolveCatalog(params)
  const canonical = marketplaceCatalogHref(page)
  const title = `全部插件目录 · 第 ${page} 页`
  // 第 1 页是唯一收录页，description 写清目录构成；深分页 noindex，保持短句。
  const description =
    page === 1
      ? '58q8 插件市场全部公开插件目录：网站包、工作台预设、主题与搜索引擎包按发布时间排列，可进入详情查看用途与安装方式。'
      : `按发布时间浏览58q8插件市场的公开插件，第 ${page} 页。`
  return {
    title,
    description,
    alternates: { canonical },
    // 深分页（page≥2）与分类 /category/[slug]/p/[n] 同口径 noindex,follow：
    // 目录页只是长尾详情的发现通道（follow 保留内链传导），第 2 页起是
    // 薄列表页，不与第 1 页争收录；空态/失败态同样不收录。
    ...(page === 1 && catalog.status === 'ok'
      ? {}
      : { robots: { index: false, follow: true } }),
    ...(await pageShareMetadata({ url: canonical, title, description })),
  }
}

// 空态/失败态共用的 P0 枢纽出口（#844）：目录无插件或上游失败时，
// 除原句/重试外再给场景/平替/合集三个承接枢纽，避免可抓取分页成死路。
function CatalogHubNav() {
  return (
    <nav aria-label="工具发现入口" className="flex flex-wrap gap-4 text-sm">
      <Link href="/scenes" prefetch={false} className="text-primary underline">按场景找工具</Link>
      <Link href="/similar" prefetch={false} className="text-primary underline">找相似站与平替</Link>
      <Link href="/collections" prefetch={false} className="text-primary underline">浏览专题合集</Link>
    </nav>
  )
}

export default async function MarketplaceCatalog({ params }: Props) {
  const { page, catalog } = await resolveCatalog(params)
  return (
    <main id="main-content" className="mx-auto max-w-4xl space-y-6 px-4 py-8 sm:px-6">
      <nav aria-label="插件市场入口" className="flex flex-wrap gap-4 text-sm">
        <Link href="/marketplace" prefetch={false} className="text-primary underline">返回插件市场</Link>
        <Link href="/marketplace/categories" prefetch={false} className="text-primary underline">按分类浏览</Link>
      </nav>
      <header>
        <h1 className="text-2xl font-bold">全部插件目录</h1>
        <p className="text-sm text-muted-foreground">按发布时间浏览 · 第 {page} 页</p>
      </header>
      {catalog.status === 'ok' ? (
        <>
          <ul className="divide-y divide-border rounded-lg border">
            {catalog.items.map((item) => (
              <li key={item.encodedSlug} className="px-4 py-3">
                <Link href={`/marketplace/${item.encodedSlug}`} prefetch={false} className="font-medium text-primary underline">
                  {item.name}
                </Link>
                {item.description && <p className="mt-1 text-sm text-muted-foreground">{item.description}</p>}
              </li>
            ))}
          </ul>
          <nav aria-label="插件目录分页" className="flex flex-wrap gap-4 text-sm">
            {catalog.previous && <a href={catalog.previous} className="text-primary underline">上一页</a>}
            <span aria-current="page">第 {page} 页</span>
            {catalog.next && <a href={catalog.next} className="text-primary underline">下一页</a>}
          </nav>
        </>
      ) : catalog.status === 'empty' ? (
        <>
          <p>暂时没有公开发布的插件。</p>
          <CatalogHubNav />
        </>
      ) : (
        <>
          <p>目录暂时无法加载。<a href={marketplaceCatalogHref(page)} className="text-primary underline">重试本页</a></p>
          <CatalogHubNav />
        </>
      )}
    </main>
  )
}
