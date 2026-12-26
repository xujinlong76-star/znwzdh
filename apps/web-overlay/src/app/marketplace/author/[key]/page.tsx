import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

// A-03 v2：阻塞渲染（instant=false）让元数据与跳转在首字节前定型；
// 真 404 状态码由 proxy 存在性闸承担（lib/detail-gate.ts），页面级
// notFound() 只作 noindex 兜底。connection() 已证伪并禁用（会把路由
// 打回 PPR resume 流式壳，静态壳先刷 200）。
export const instant = false
import { safeDecodeParam } from '@/lib/server/route-params'
import { AUTHOR_KEY_RE, loadPluginAuthor } from '@/lib/server/plugin-author'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { ogImageUrl } from '@/lib/seo/og-text'
import { tryConfiguredSiteOrigin } from '@/lib/seo/origin'
import { profilePageLd } from '@/lib/seo/json-ld'
import { authorItemListLd } from '@/lib/plugins/author-itemlist'
import { JsonLd } from '@/components/json-ld'
import AuthorPluginsView from './author-plugins-view'
import { clampMetaTitle } from '@/lib/seo/meta-title'

/**
 * 公开作者页的服务端入口。
 *
 * 旧实现是纯客户端页：未知 key 也返回 200 + 空态，且所有作者共享一个静态
 * title。这里先校验 key 格式，再用三态 probe 区分「确认不存在」与「中枢抖动」；
 * 只有前者 notFound()，后者保留降级渲染。
 */

export async function generateMetadata({
  params,
}: {
  params: Promise<{ key: string }>
}): Promise<Metadata> {

  const { key } = await params
  const safeKey = safeDecodeParam(key)
  if (!safeKey || !AUTHOR_KEY_RE.test(safeKey)) notFound()

  const probe = await loadPluginAuthor(safeKey)
  if (probe.status === 'miss') notFound()

  const canonical = `/marketplace/author/${encodeURIComponent(safeKey)}`
  if (probe.status === 'failed') {
    // 降级壳（通用标题、无作者数据）不进索引，与详情页降级口径统一
    // （#869）；follow 保留内链权重，恢复后正常态自动可索引。
    return {
      title: '作者主页与插件作品',
      description: '查看作者在插件市场公开发布的全部插件与主页资料',
      alternates: { canonical },
      robots: { index: false, follow: true },
      ...(await pageShareMetadata({
        url: canonical,
        title: '作者主页与插件作品',
        description: '查看作者在插件市场公开发布的全部插件与主页资料',
      })),
    }
  }

  const data = probe.data
  const title = clampMetaTitle(`「${data.author}」的插件主页`)
  const description = `${data.author} 在插件市场发布 ${data.stats.plugins} 个插件，累计 ${data.stats.installs} 次安装。查看全部作品与更新记录。`
  return {
    title,
    description,
    alternates: { canonical },
    // og/twitter 走工厂：补齐根层默认的 siteName/locale/images/type
    ...(await pageShareMetadata({
      url: canonical,
      title,
      description,
      // 本路由有 opengraph-image.tsx，但 Next 的优先级是 Metadata API 覆盖文件
      // 约定——不显式写 imageUrl，og:image 会退回工厂默认图，动态卡成死路由
      // （与 marketplace/[slug] 同口径）；降级分支不指图，避免假信息卡。
      imageUrl: ogImageUrl(canonical),
      imageAlt: `${data.author} · 58q8插件市场`,
    })),
  }
}

/**
 * 作者主页服务端页：取作者数据并输出 ProfilePage 结构化数据。
 *
 * 数据来源：loadPluginAuthor（按 key 取作者数据）。
 */
export default async function PluginAuthorPage({
  params,
}: {
  params: Promise<{ key: string }>
}) {

  return <PluginAuthorBody params={params} />
}

async function PluginAuthorBody({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params
  const safeKey = safeDecodeParam(key)
  if (!safeKey || !AUTHOR_KEY_RE.test(safeKey)) notFound()

  const probe = await loadPluginAuthor(safeKey)
  if (probe.status === 'miss') notFound()

  const origin = tryConfiguredSiteOrigin()
  const canonical = `/marketplace/author/${encodeURIComponent(safeKey)}`
  const ld =
    probe.status === 'ok' && origin
      ? profilePageLd(origin, {
          name: probe.data.author,
          path: canonical,
          description: `插件作者公开主页：已上架 ${probe.data.stats.plugins} 个插件。`,
        })
      : null

  const itemListLd =
    probe.status === 'ok' && origin
      ? authorItemListLd(origin, probe.data.author, probe.data.items)
      : null

  return (
    <>
      {ld ? <JsonLd data={ld} /> : null}
      {itemListLd ? <JsonLd data={itemListLd} /> : null}
      <AuthorPluginsView
        ownerKey={safeKey}
        initialData={probe.status === 'ok' ? probe.data : null}
      />
    </>
  )
}
