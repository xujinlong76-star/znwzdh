import type { Metadata } from 'next'
import { cacheLife, cacheTag } from 'next/cache'
import { BookmarkImporter } from '@/components/bookmark-importer'
import { Footer } from '@/components/footer'
import { loadNavigationCatalog } from '@/lib/navigation-catalog-read'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { loadCategories } from '@/lib/server/categories'
import {
  buildPublicIndex,
  collectHrefs,
  type CategoryNode,
} from '@/lib/import-workbench'

export async function generateMetadata(): Promise<Metadata> {
  const title = '浏览器书签一键导入'
  const description = '一次解析 HTML 书签、Markdown、OneTab 与 JSON，本地完成隐私脱敏、公共库去重与自动归类，再分流到个人收藏或公共导航库。'
  return {
    title,
    description,
    robots: { index: false, follow: true },
    // 分享卡（#844）：此前无 openGraph/twitter，根 layout OG 无 url，
    // 分享卡缺 og:url。经工厂补齐同源 title/description + 自指 og:url；
    // robots noindex 不动、不写 canonical（noindex 页 canonical 是冲突
    // 信号，照 #909 /videos/player 口径）。
    ...(await pageShareMetadata({ url: '/import', title, description })),
  }
}

/**
 * 与首页同源的实时导航树（use cache 60s + 分片读）。
 *
 * 公共库去重索引在服务端算好，只把「规范化指纹数组」传给浏览器：
 * 目录 JSON 约 3.2MB，指纹数组约 200KB；改走 loadNavigationCatalog 分片读，
 * 避免直读整包 navigation.json 触发 Next Data Cache 2MB 写失败。
 */
async function loadImportPageData() {
  'use cache'
  cacheLife({ stale: 30, revalidate: 60, expire: 600 })
  cacheTag(HUB_CACHE_TAG)
  const [navResult, categoryResult] = await Promise.all([
    // 两者任一失败都只降级为「无数据」：导入页的本职是本地解析书签文件，
    // 站点/分类数据缺失只会让「归类建议」少一档，不该整页 500。
    loadNavigationCatalog({ fresh: true }).catch(() => {
      /* 取数失败按无导航数据处理，见上 */
      return null
    }),
    loadCategories(3600).catch(() => {
      /* 取数失败按无分类数据处理，见上 */
      return null
    }),
  ])

  const navigation = navResult?.data ?? null
  const index = buildPublicIndex(navigation)
  const categories: CategoryNode[] = (categoryResult ?? [])
    .filter((c) => Boolean(c.id))
    .map((c) => ({
      id: c.id,
      slug: String(c.slug ?? c.id),
      title: c.title,
      parentId: c.parentId ?? null,
      enabled: c.enabled ?? true,
    }))

  return {
    publicIndex: index.fingerprints,
    publicSampleUrls: collectHrefs(navigation, 8),
    publicSiteCount: index.siteCount,
    categories,
    indexReady: navResult !== null && !navResult.degraded,
  }
}

/**
 * 书签导入页：本地解析书签文件，服务端只取导航与分类供归类建议。
 *
 * 数据来源：导航分片 + loadCategories；任一失败只降级为无数据，不整页 500。
 */
export default async function ImportPage() {
  const { publicIndex, publicSampleUrls, publicSiteCount, categories, indexReady } =
    await loadImportPageData()

  return (
    <div className="flex flex-col min-h-screen">
      <main id="main-content" className="min-w-0 flex-1">
        <BookmarkImporter
          publicIndex={publicIndex}
          publicSampleUrls={publicSampleUrls}
          publicSiteCount={publicSiteCount}
          categories={categories}
          indexReady={indexReady}
        />
      </main>
      <Footer />
    </div>
  )
}
