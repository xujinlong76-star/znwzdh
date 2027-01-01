import { Container } from '@/components/ui/container'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { safeDecodeParam } from '@/lib/server/route-params'
import { AUTHOR_KEY_RE, loadPluginAuthor } from '@/lib/server/plugin-author'

/**
 * 作者页只挂服务端面包屑；title/description/canonical 由 page.tsx 提供。
 * 旧的静态 title 会让所有作者共享同一个标题，已移除。
 */
export default function MarketplaceAuthorLayout({
  children,
  params,
}: {
  children: React.ReactNode
  params: Promise<{ key: string }>
}) {
  // 不包 Suspense：流式洞会让本路由先刷 200 壳、作者不存在时状态码改不回 404（A-03，与 marketplace 详情 layout 同口径）。
  return <MarketplaceAuthorChrome params={params}>{children}</MarketplaceAuthorChrome>
}

async function MarketplaceAuthorChrome({
  children,
  params,
}: {
  children: React.ReactNode
  params: Promise<{ key: string }>
}) {
  const { key } = await params
  const safeKey = safeDecodeParam(key)
  // BreadcrumbList 只在可索引态输出（#844）：page 的 generateMetadata 在
  // probe=failed 时 noindex,follow、miss/invalid 时 404，layout 此前无门控，
  // 降级/404 壳仍输出 BreadcrumbList 给薄壳背书。判定与 page 同一
  // loadPluginAuthor probe（同 URL 取数走 hub 缓存/在途单飞，不新增上游
  // 往返口径）；非法 key 不打中枢。可见面包屑保留。
  const probe =
    safeKey && AUTHOR_KEY_RE.test(safeKey) ? await loadPluginAuthor(safeKey) : null
  return (
    <>
      <Container className="pt-4">
        <Breadcrumbs
          jsonLd={probe?.status === 'ok'}
          items={[
            { label: '首页', path: '/' },
            { label: '插件市场', path: '/marketplace' },
            ...(safeKey
              ? [{ label: '作者主页', path: `/marketplace/author/${encodeURIComponent(safeKey)}` }]
              : []),
          ]}
        />
      </Container>
      {children}
    </>
  )
}
