import { redirect } from 'next/navigation'

// Cache Components 增量采纳：管理后台是登录态子树（布局读 session cookie），
// 逐请求渲染本就是正确口径，故整棵子树退出即时导航校验（instant=false），
// 待后台专项再逐页流式化。试点路由（/brief、/hot）禁用此写法。
export const instant = false
import { isAdminAccessAllowed } from '@/lib/auth.config'
import { readServerSession } from '@/lib/auth-server-session'
import { canonicalUserId } from '@/lib/me-identity'
import { hubSessionRevoked } from '@/lib/server/hub-session-check'
import { AdminLayoutClient } from './AdminLayoutClient'
import { readSiteSettings } from '@/lib/site-config-source'
import { Metadata } from 'next'
import { normalizeBrandName, pageShareMetadata } from '@/lib/seo/metadata'

/**
 * 管理后台元数据：标题模板为“%s · 管理后台”，favicon 取自站点设置。
 * @returns 管理后台的 Metadata（全站后台 noindex）
 */
export async function generateMetadata(): Promise<Metadata> {
  // 后台标签页图标原来写死上游的 /assets/images/favicon.webp：
  // 管理员在站点设置里换了 favicon，前台变了、后台还是上游那张，看起来像「设置没生效」。
  const settings = await readSiteSettings()
  const icon = settings.appearance.favicon || '/icons/icon-192.png'
  return {
    // 管理后台的标题用**嵌套模板**：子页面只写自己的名字（如「审计日志」），
    // 这里拼「· 管理后台 - 站点名」。注意根 layout 的 title.template
    // 不会再向孙级追加（中间层 template 即最近一层、只生效一层，
    // collections/layout 头注释有 2026-10-21 实测），品牌后缀必须
    // 在本层模板里自带；品牌名与根 layout 同源（settings.basic.title
    // 经 normalizeBrandName 收敛）。
    // 原来的 'NavSphere Admin' 既和站点品牌（NavHub）不一致，又让十几个后台页面共用一个标题。
    title: {
      default: '管理后台',
      template: '%s · 管理后台 - ' + normalizeBrandName(settings.basic.title),
    },
    description: '管理后台：站点、分类、标签、资源、审计与运维',
    // 后台必须自行退出索引（2026-11-06 深扫 F-4）。
    // robots.ts 只写了 `Disallow: /admin`，而按爬虫规范 Disallow 只阻止抓取、
    // **不阻止收录**：如果 URL 从外部被链接过，仍可能以「无 description 的空结果」
    // 出现在 SERP。必须同时下发 noindex。项目内 auth / me / favorites / preferences
    // 四个 layout 都已有这一行，这里是遗漏（22 个后台页共用一个 layout）。
    robots: { index: false, follow: true },
    // 分享卡（#844）：此前无 openGraph/twitter，整块继承根层通用卡
    // （og:url 缺失、og:title 为全站名）。经 pageShareMetadata 工厂补
    // og:url=/admin 与后台标题/描述；robots noindex 不动、不写
    // canonical（noindex 页 canonical 是冲突信号，照 #909/#914 口径）。
    // 诚实口径：后台 35 个 client 子页无自有 metadata，整棵后台共用
    // 这一张卡（og:url 指向 /admin），非逐页自指；逐页自指需给子页
    // 逐个加 layout，超出本切片。
    ...(await pageShareMetadata({
      url: '/admin',
      title: '管理后台',
      description: '管理后台：站点、分类、标签、资源、审计与运维',
    })),
    icons: {
      icon,
      shortcut: icon,
      apple: settings.appearance.appleTouchIcon || '/icons/apple-touch-icon.png',
    }
  }
}

/**
 * 会话读取走 edge 安全的分离配置（auth.config），不引 @/lib/auth 全量模块：
 * 后者静态 import node:crypto（服务端令牌加密），而 /admin 下多个底座页面
 * 声明 runtime='edge'，页面运行时会把同段 layout 一起编译到 edge，
 * 静态加载 node:crypto 直接让生产构建在 Collecting page data 阶段失败
 * （2026-11-10 实测卡在 /admin/navigation/[id]/items）。读已有会话 Cookie
 * 只需要 callbacks + secret，不需要 providers 与令牌仓——这是 NextAuth
 * 官方的 edge 分离模式，proxy.ts 已同款用法。
 */
// 会话读取走 api（ADR-0012 P2：Web 不持有认证实例）

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const session = await readServerSession()

  if (!session?.user) {
    redirect('/auth/signin')
  }
  // 页面层守卫：与 proxy.ts / verifyAdminSession 共用同一份白名单口径
  if (!isAdminAccessAllowed({ id: session.user.id, email: session.user.email, name: session.user.name })) {
    redirect('/auth/signin?error=AccessDenied')
  }
  // 会话吊销核对（fullscan-1211 C2-F8）：此前布局只验会话存在 + 白名单，
  // 被踢出/改密吊销的管理员会话仍可渲染后台页面壳（数据面虽被 hub 拒，
  // 页面壳与侧栏信息仍暴露）。与 verifyAdminSession 同口径 fail-closed：
  // 无 sid 或核对不为明确未吊销，一律回登录页。
  const identity = canonicalUserId({ id: session.user.id, provider: session.user.provider })
  if (!identity || !session.sid) {
    redirect('/auth/signin?error=AccessDenied')
  }
  const revoked = await hubSessionRevoked(
    session.sid,
    identity,
    session.issuedAt ?? undefined,
    session.passwordVersion ?? undefined,
  ).catch(() => { /* 吊销查询失败按未确认处理：revoked=null 触发下方 fail-closed 跳登录 */ return null })
  if (revoked !== false) {
    redirect('/auth/signin?error=AccessDenied')
  }

  // 后台侧边栏 logo 走站点设置（与前台、manifest、后台 favicon 同一口径）；
  // 没配品牌图时回退内置图，避免后台回到「上传了 logo 但后台还是上游图」的观感。
  const settings = await readSiteSettings()

  return (
    <>
      {/* K8：管理台全域挂点按区作用域，小屏可点元素最小边 ≥44px */}
      <div className="market-touch">
        <AdminLayoutClient
          brandLogo={settings.appearance.logo || '/icons/icon-192.png'}
          user={{
            name: session.user.name,
            email: session.user.email,
            image: session.user.image
          }}
        >
          {children}
        </AdminLayoutClient>
      </div>
    </>
  )
}