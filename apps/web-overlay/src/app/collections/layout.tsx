import type { Metadata } from 'next'
import { GlobalTopBar } from '@/components/global-top-bar'
import { getFileContent } from '@/lib/github'
import { normalizeBrandName, pageShareMetadata } from '@/lib/seo/metadata'
import { HUB_KEYWORDS } from '@/lib/seo/keywords'

/**
 * 合集段的标题层：`page.tsx` 是客户端组件（'use client'），无法导出
 * metadata，因此由这一层 server layout 提供。
 *
 * title 为什么是 `{ default, template }` 而不是裸字符串（2026-10-21 实测）：
 * 根 layout 的 `title.template` 向孙级传递时会被中间层的字符串 title
 * 截断——曾经的 `title: '合集'` 让 `/collections/[slug]` 全部拿不到品牌
 * 后缀（实测「合集详情」光杆；/tags、/marketplace 同病，/site/[id] 因
 * 父层无 title 而正常）。改成「default 供本层、template 供子层」后：
 * - 本层渲染「合集 - 站点名」；
 * - `[slug]` 的 generateMetadata 返回的标题由**本层 template** 追加后缀
 *   （Next 的嵌套模板语义：最近一层的 template 生效，不叠床架屋）。
 *
 * template 里的站点名与根 layout 同源取数（site.json 的 basic.title），
 * 不硬编码品牌——根 layout 注释里记着硬编码 'NavSphere' 的历史教训。
 * 取到的原始标题必须过 normalizeBrandName 收敛：site.json 是 vendor
 * 落下来的上游基线，basic.title 实测为 'NavSphere导航'，直用会让合集
 * 索引/详情标题后缀与全站口径分裂（2026-12-18 fixall 实测，本层曾是
 * 全站唯一漏归一的标题层；空字符串时 template 还会变 '%s - '）。
 */
const SITE_PATH = 'src/navsphere/content/site.json'

/**
 * 合集区元数据：标题模板“%s - 站点名”，取自仓库 site.json。
 */
export async function generateMetadata(): Promise<Metadata> {
  const site = await getFileContent<{ basic?: { title?: string } }>(SITE_PATH)
  const siteName = normalizeBrandName(site?.basic?.title)
  const title = '精选网站专题合集'
  const description = '人工精选的主题网站合集与场景工具清单：按使用场景与垂直领域打包优质网站，一键收藏并直达常用效率工具。'
  return {
    title: { default: title, template: '%s - ' + siteName },
    description: description,
    keywords: HUB_KEYWORDS.collectionsIndex,
    alternates: { canonical: '/collections' },
    ...(await pageShareMetadata({
      url: '/collections',
      title,
      description,
    })),
  }
}

/**
 * 合集区布局：直接渲染子内容。
 */
export default function CollectionsLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <GlobalTopBar />
      {children}
    </>
  )
}
