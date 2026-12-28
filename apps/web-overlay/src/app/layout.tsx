import "@/styles/globals.css"
// 必须排在 globals.css 之后：同优先级下按加载顺序取胜，这样减弱动态效果的规则才能覆盖动效定义
import "@/styles/reduced-motion.css"
import "@/styles/skip-link.css"
// 展示视图分层（Phase 2）：data-layout/data-surface/data-density 属性选择器与窄容器规则
import "@/styles/display-mode.css"
import { Suspense } from 'react'
import { ThemeProvider } from "@/components/theme-provider"
import { Providers } from '@/components/providers'
// 首屏瘦身 Step 5：六件后台能力件改走客户端挂载壳（ssr:false 动态加载），
// JSX 与挂载位置不动；普通 dynamic 在 Server Component 里不挪字节（已实测）。
import {
  GlobalFloatingDock,
  InstallPrompt,
  MobileNav,
  OfflineBanner,
  PwaRegister,
  SessionSync,
  Toaster,
  UndoBar,
  UserPrefsSync,
  WebVitalsReporter,
  XiaomaomaoLoader,
} from '@/components/shell-background'
import { cacheLife, cacheTag } from 'next/cache'
import { headers } from 'next/headers'
import { connection } from 'next/server'

// Cache Components 下 connection()（RootLayout 内，nonce 档才调用）
// 属于 blocking 动态访问，须 instant=false 才允许。segment config 只收
// 字面量、无法按 env 条件化，故恒为 false。实测副作用：默认构建 50 条
// 路由 ◐→○（动态洞只含可静态解析的缓存数据时整页静态化；含请求期
// 数据的路由仍 ◐/ƒ），关键路径已实测全过，详见 docs/CSP-ROLLOUT.md §7。
export const instant = false
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
// 首页「设为首页」横幅已收拢进向导小窗，本 layout 不再 import 也不渲染它
// （组件本身已删除；负空间守卫见 test/homepage-banner-top-guard.test.ts）。
import { DENSITY_PREPAINT_SCRIPT } from '@/lib/density-bootstrap'
import { FONT_SIZE_PREPAINT_SCRIPT } from '@/lib/font-size'
import { ELDER_MODE_PREPAINT_SCRIPT } from '@/lib/elder-mode'
import { HIGH_CONTRAST_PREPAINT_SCRIPT } from '@/lib/high-contrast'
import { buildThemePrepaintScript } from '@/lib/theme-bootstrap'
import { getCspNonce } from '@/lib/csp-nonce'
import { BAIDU_AUTO_PUSH_SCRIPT } from '@/lib/baidu-auto-push'
import { cspNonceEnabled } from '@/lib/csp-policy'
import { PLUGIN_SHIELD_SCRIPT } from '@/lib/plugin-shield-script'
import {
  HTML_LANG_HEADER,
  HTML_LANG_PREPAINT_SCRIPT,
  resolveHtmlLangHeader,
} from '@/lib/html-lang-prepaint'
import { HtmlLangSync } from '@/components/html-lang-sync'
import { readSiteSettings, readSiteSettingsWithStatus } from '@/lib/site-config-source'
import { homeCacheLife } from '@/lib/server/home-cache-life'
import { isAnnouncementVisible, resolveDefaultTheme, type SiteSettings } from '@/lib/site-settings'
import { AnnouncementBar } from '@/components/announcement-bar'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import { DEFAULT_OG_IMAGE, loadCurrentYear, normalizeBrandName } from '@/lib/seo/metadata'
import type { Metadata, Viewport } from 'next'
import Script from 'next/script'

// 根段默认自愈周期（ISR 3600s）：`/_not-found` 没有可写路由段配置的文件，
// 缺 NAVHUB_SITE_URL 的构建会把兜底地址烤进它的永久快照。各收录页自带更短的
// revalidate（60/300s），这个默认值只兜到没有显式配置的段（当前就是 /_not-found）。
// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

/**
 * 字体配置：原生跨平台系统字体栈（含 PingFang SC / Microsoft YaHei / Noto Sans SC），
 * 定义在 styles/globals.css 的 --font-sans，解耦构建期对外部 Google Fonts 网络的脆弱依赖。
 * 此前这里有一个 Inter 空桩（variable:''）且 --font-sans 前导引用未定义的 --font-inter，
 * 导致整条字体声明失效、中文栈从未生效（同行设计 P0-1）；空桩已删，不要再加回未定义的变量引用。
 */

/**
 * NavHub 改动：站点名改为读取中枢的站点配置。
 *
 * 上游在这里硬编码了 'NavSphere'，导致所有子页面的 <title> 都被追加 " - NavSphere"，
 * 与中枢里的品牌名（NavHub 导航）不一致 —— 用户看到的是两个品牌混在一起。
 * 改成从站点配置读取后，标题里的品牌名与后台配置保持单一来源。
 */
/**
 * 根元数据输入（Cache Components）：generateMetadata 直接 await 的数据
 * 必须是 'use cache' 函数本身，否则元数据预渲染会把填充期取数判成
 * runtime/URL data（官方口径：给 generateMetadata 的数据访问加 use cache）。
 * 返回纯字符串字段，Metadata 对象（含 URL）在缓存外组装。
 */
async function loadRootMetadataInputs(): Promise<{
  siteName: string
  shareImage: string | undefined
  favicon: string | undefined
  appleTouchIcon: string | undefined
  themeColor: string | undefined
}> {
  'use cache'
  cacheTag(HUB_CACHE_TAG)
  const { settings, degraded } = await readSiteSettingsWithStatus()
  // 降级基线短命：根元数据（品牌名/分享图/favicon/主题色）派生自站点
  // 设置，设置降级时本层无条件 30/60/600 会把基线品牌钉住 expire=600，
  // 内层修短命也救不回来。成功守原 60s 契约。
  cacheLife(homeCacheLife(degraded))
  return {
    siteName: normalizeBrandName(settings.basic.title),
    shareImage: settings.basic.ogImage,
    favicon: settings.appearance.favicon,
    appleTouchIcon: settings.appearance.appleTouchIcon,
    themeColor: settings.appearance.themeColor,
  }
}

export async function generateMetadata(): Promise<Metadata> {
  const { siteName, shareImage, favicon, appleTouchIcon } = await loadRootMetadataInputs();
  // canonical / OG 相对地址的解析基准。
  //
  // 这里刻意用 configuredSiteOrigin()（只读 NAVHUB_SITE_URL，绝不碰 headers()）
  // 而不是 siteOrigin()：根布局的 generateMetadata 参与每一条路由的解析，
  // 它一旦读 headers()，`/sites` 这类**没有动态段**的收录页就在构建期被判成
  // ƒ（每次请求现渲），`revalidate` 全废 —— 而 Docker 的 `pnpm build` 阶段拿不到
  // NAVHUB_SITE_URL（它在运行时才注入，见 docker/Dockerfile.web 与 compose）。
  //
  // 代价：构建期没有 origin 时 metadataBase 缺席，首份快照的 og:url 是相对地址，
  // 运行时后台 revalidate 读得到配置，绝对地址在一个周期内自愈。
  // og:image 不参与这个自愈窗口：Next 会拿 metadataBase 的兜底值
  // `http://localhost:3000` 把它绝对化，于是分享图被烤成别人机器上的地址，
  // 且 `revalidate=false` 的静态路由永远不会重生成（实测 /algorithms）。
  // 所以下面缺 origin 时直接不输出图。
  // 生产部署仍必须注入 NAVHUB_SITE_URL（否则永远是相对地址，分享卡质量下降）。
  const origin = configuredSiteOrigin();
  // 后台配了「默认分享大图」就用它，没配回退构建期内置图；两者都只在有 origin 时输出
  const shareImageCard = shareImage
    ? { url: shareImage, alt: siteName }
    : { ...DEFAULT_OG_IMAGE, alt: siteName };

  return {
    ...(origin ? { metadataBase: new URL(origin) } : {}),
    title: {
      default: siteName,
      template: '%s - ' + siteName,
    },
    description: 'AI 原生的网址导航',
    openGraph: {
      type: 'website',
      siteName,
      locale: 'zh_CN',
      // 1200×630 大图卡：512 方图只能进 summary 小卡，分享预览面积不足
      // 缺 origin 时不输出（见上方注释）：相对地址会被 Next 绝对化成 localhost:3000。
      ...(origin ? { images: [shareImageCard] } : {}),
    },
    twitter: {
      card: 'summary_large_image',
      ...(origin ? { images: [{ url: shareImage ?? DEFAULT_OG_IMAGE.url, alt: siteName }] } : {}),
    },
    // 百度移动适配声明：本站响应式同 URL 服务 pc/mobile（闪电算法口径）。
    other: { 'applicable-device': 'pc,mobile' },
    // PWA：manifest 由 app/manifest.ts 自动注入
    manifest: '/manifest.webmanifest',
    appleWebApp: {
      capable: true,
      statusBarStyle: 'default',
      // 原来是硬编码 '58q8'：后台改品牌名后 iOS「添加到主屏幕」仍是旧名
      title: siteName,
    },
    icons: {
      // 后台配了 favicon 就用它，否则回退 PWA icon-192。public/favicon.ico 也已补齐，
      // 浏览器直请 /favicon.ico 不再 404（旧注释「没有 favicon.ico」已过时）。
      icon: favicon || '/icons/icon-192.png',
      apple: appleTouchIcon || '/icons/apple-touch-icon.png',
    },
  };
}

/** PWA 主题色（与 manifest.theme_color 一致；Next 15 的 viewport 导出） */
export async function generateViewport(): Promise<Viewport> {
  const { themeColor } = await loadRootMetadataInputs()
  return {
    width: 'device-width',
    initialScale: 1,
    maximumScale: 5,
    viewportFit: 'cover',
    interactiveWidget: 'resizes-visual',
    themeColor: [
      // 浅色档与 manifest.theme_color 同源（后台 appearance.themeColor，
      // 未配置时同为 #ffffff）；此前 meta 写死 #ffffff、manifest 默认
      // #378ADD，注释称一致实际分裂（2026-12-22 维护轮实测）。
      { media: '(prefers-color-scheme: light)', color: themeColor ?? '#ffffff' },
      { media: '(prefers-color-scheme: dark)', color: '#090d16' },
    ],
  }
}

/**
 * 根布局：读站点设置注入品牌/链接策略与首屏预绘脚本。
 *
 * 数据来源：readSiteSettings（站点配置）；GA_ID 经白名单校验后才注入。
 */
/**
 * 公告可见性门（Cache Components）：'use cache' 60s 一档内计算时间窗口，
 * 公告条随静态壳直出（不流式插入、无布局抖动）；后台改公告经
 * revalidateTag(HUB_CACHE_TAG) 立即失效，定时窗口以 ≤60s 粒度生效。
 */
async function AnnouncementGate({ settings }: { settings: SiteSettings }) {
  'use cache'
  cacheLife({ stale: 30, revalidate: 60, expire: 600 })
  cacheTag(HUB_CACHE_TAG)
  if (!isAnnouncementVisible(settings)) return null
  return <AnnouncementBar announcement={settings.announcement} />
}

/**
 * 动态脚本洞（CSP nonce 路线）：GA 与 dev SW 清理脚本需要每请求 nonce，
 * nonce 只能在请求期读 headers()——把读取收进 Suspense 边界内的本组件，
 * 静态壳照常预渲染、本洞按请求流式补齐（Cache Components PPR 口径）。
 * meta csp-nonce 供客户端 srcdoc 沙盒读取 nonce（lib/csp-nonce-client.ts），
 * 沙盒都在用户交互后挂载，meta 随初始流到达即可。
 * 非 nonce 档 getCspNonce 不读 headers()，本组件渲染与改造前等价。
 */
async function CspNonceScripts({ gaId }: { gaId: string | null }) {
  const nonce = await getCspNonce()
  return (
    <>
      {nonce ? <meta name="csp-nonce" content={nonce} /> : null}
      {/* P2-12：本地开发环境旧 SW 与 CacheStorage 清理（afterInteractive，
          水合后执行即可——清理针对的是历史缓存，不影响当前帧渲染） */}
      <Script
        id="dev-sw-cache-cleanup"
        nonce={nonce}
        strategy="afterInteractive"
        dangerouslySetInnerHTML={{
          __html: `
              (function() {
                if (typeof window === 'undefined') return;
                if (window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') return;
                if ('serviceWorker' in navigator) {
                  navigator.serviceWorker.getRegistrations().then(function(regs) {
                    for (var i = 0; i < regs.length; i++) regs[i].unregister();
                  }).catch(function() {});
                }
                if ('caches' in window) {
                  caches.keys().then(function(keys) {
                    for (var j = 0; j < keys.length; j++) caches.delete(keys[j]);
                  }).catch(function() {});
                }
              })();
            `,
        }}
      />
      {/* 百度自动推送（普通收录 JS 推送，不占 API 配额）：push.js 外发完整
          URL+查询串，必须门控加载——noindex/私有前缀/带查询串或 hash 时
          不加载（见 lib/baidu-auto-push.ts），防私有页 URL 与搜索词外发。
          lazyOnload 不阻塞首屏；CSP script-src 已放行 zz.bdstatic.com。 */}
      <Script
        id="baidu-auto-push"
        nonce={nonce}
        strategy="lazyOnload"
        dangerouslySetInnerHTML={{ __html: BAIDU_AUTO_PUSH_SCRIPT }}
      />
      {gaId ? (
        <>
          <Script
            nonce={nonce}
            strategy="afterInteractive"
            src={`https://www.googletagmanager.com/gtag/js?id=${gaId}`}
          />
          <Script
            id="google-analytics"
            nonce={nonce}
            strategy="afterInteractive"
            dangerouslySetInnerHTML={{
              __html: `
                  window.dataLayer = window.dataLayer || [];
                  function gtag(){dataLayer.push(arguments);}
                  gtag('js', new Date());
                  gtag('config', '${gaId}');
                `,
            }}
          />
        </>
      ) : null}
    </>
  )
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  // CSP nonce 档：PPR 预渲染静态壳里的框架流式内联脚本（$RC/flight 载荷）
  // 在构建期写死、拿不到每请求 nonce，enforce 下会被拦、水合失效
  // （2026-12-07 实测 collect-prod-enforce4：14 次 inline 拦截 + React
  // #419）。nonce 档下用 connection() 把路由切到按请求动态渲染，框架
  // 才能给自身内联脚本盖 nonce——这是 §7 已写明的代价（整页 HTML
  // 静态缓存让位于脚本信任收紧），只在 nonce 档付出，非 nonce 档零影响。
  let htmlLang: 'zh-CN' | 'en' = 'zh-CN'
  if (cspNonceEnabled(process.env)) {
    await connection()
    htmlLang = resolveHtmlLangHeader((await headers()).get(HTML_LANG_HEADER))
  }
  // 站点设置里两个「以前能存不能生效」的字段：默认主题与链接打开方式。
  // generateMetadata 已经读同一份配置（进程内 2.5s 缓存 + Next Data Cache），
  // 这里不会多打一次中枢。
  // 设置与当前年互不依赖，并行取（冷缓存时少一跳串行等待）
  const [settings, currentYear] = await Promise.all([readSiteSettings(), loadCurrentYear()])
  // 注入给客户端消费方（页脚 / 超级控制台）的视图：品牌名在这里收敛一次，
  // 客户端组件不必再 import 服务端的 seo 模块。
  const siteView = {
    currentYear,
    brand: normalizeBrandName(settings.basic.title),
    linkTarget: settings.navigation.linkTarget,
    externalLinkRel: settings.navigation.externalLinkRel,
    footerText: settings.footer?.text,
    icp: settings.footer?.icp,
  }
  // 安全：GA_ID 会内插进 dangerouslySetInnerHTML 与 script src，必须白名单。
  // 非法值（如攻击者通过环境注入 `"'><script>`）直接不注入，避免存储型 XSS。
  const rawGaId = process.env.GA_ID
  const safeGaId = rawGaId && /^G-[A-Z0-9]+$/.test(rawGaId) ? rawGaId : null
  const gaId = safeGaId
  // CSP nonce 档（默认开，NAVHUB_CSP_NONCE=0 关）分工（Cache Components 兼容）：
  // 首屏预绘脚本（主题/密度/字号/长辈/高对比/插件护盾）内容是编译期
  // 常量，靠 script-src 的 sha256 哈希放行（lib/csp-script-hashes.ts），
  // 不读 headers()、不拖动态渲染；每请求 nonce 只给真正动态的脚本
  // （GA 与 dev SW 清理，见 CspNonceScripts，Suspense 动态洞内读
  // headers()）。根布局直接读 headers() 会让全部路由在 Cache
  // Components 下被判 blocking 预渲染（2026-12-07 隔离栈实测）。

  return (
    <html lang={htmlLang} suppressHydrationWarning data-scroll-behavior="smooth">
      <body suppressHydrationWarning>
        {/* PPR 槽位一致性：不再手写 head 元素——Cache Components 下手动 head 与 Next 的元数据/脚本槽位管理冲突，
            是「Expected the resume to render <script>」类槽位不匹配的已知诱因（2026-12-12 首页截断事故：
            resume 槽位错位回落客户端渲染、响应截断 1.5MiB；守卫 test/resume-shell-guard）。预绘脚本改走 next/script
            beforeInteractive（Next 注入 head 且保证水合前执行），link 由 React 自动提升到 head。 */}
        {/* 水合前把解析后的主题 class 写进 <html>：自研 ThemeProvider 的防闪烁
            脚本（判据与 provider 一致，见 lib/theme-bootstrap.ts），须在样式表之前 */}
        {/* 英文路由 lang 双档：nonce 档 SSR 首字节直出 en，非 nonce 档靠此预绘脚本首绘前改 en（见 lib/html-lang-prepaint） */}
        <Script id="html-lang-prepaint" strategy="beforeInteractive" dangerouslySetInnerHTML={{ __html: HTML_LANG_PREPAINT_SCRIPT }} />
        <Script id="theme-prepaint" strategy="beforeInteractive" dangerouslySetInnerHTML={{ __html: buildThemePrepaintScript(resolveDefaultTheme(settings)) }} />
        {/* 水合前把用户存的卡片密度写进 <html data-density>：密度变量决定整片网格的间距，
            等 DensityProvider 的 effect 再落就变成「先按默认档画一屏、水合后集体重排」。
            必须排在 head 最前，样式表之前。 */}
        <Script id="density-prepaint" strategy="beforeInteractive" dangerouslySetInnerHTML={{ __html: DENSITY_PREPAINT_SCRIPT }} />
        {/* 水合前把用户存的字号档位写进 <html> font-size：与密度同理，防大字用户首屏闪烁重排 */}
        <Script id="font-size-prepaint" strategy="beforeInteractive" dangerouslySetInnerHTML={{ __html: FONT_SIZE_PREPAINT_SCRIPT }} />
        {/* 长辈模式：开启时在字号脚本之后覆盖为特大字 + data-elder-mode（宽松间距与触控目标见 globals.css），顺序不能反 */}
        <Script id="elder-mode-prepaint" strategy="beforeInteractive" dangerouslySetInnerHTML={{ __html: ELDER_MODE_PREPAINT_SCRIPT }} />
        {/* 高对比：开启时落 <html data-high-contrast="on">（颜色 token 覆盖见 globals.css），与长辈模式正交可叠加；防首屏闪烁 */}
        <Script id="high-contrast-prepaint" strategy="beforeInteractive" dangerouslySetInnerHTML={{ __html: HIGH_CONTRAST_PREPAINT_SCRIPT }} />
        {/* 浏览器插件隔离护盾：阻断宿主浏览器第三方插件（如 QoderWork 等）产生的无害通讯断开报错（脚本本体见 lib/plugin-shield-script.ts） */}
        <Script id="extension-shield" strategy="beforeInteractive" dangerouslySetInnerHTML={{ __html: PLUGIN_SHIELD_SCRIPT }} />
        {/* iOS 桌面图标（apple-touch-icon）：用显式 link 而不是 metadata.icons.apple——
            实测 Next 15.5 只渲染 appleWebApp 的 meta 而不渲染该 link */}
        <link rel="apple-touch-icon" href={settings.appearance.appleTouchIcon || '/icons/apple-touch-icon.png'} />
        {/* RSS 自动发现全站一份：此前只在首页 alternates.types 声明，/hot、/tags 等
            子页无 alternate，聚合器从子页落地发现不了 feed。不能改走根布局
            alternates.types——Next 元数据浅合并，子页 alternates:{canonical} 会整替
            根布局 alternates（全仓 42 处），types 仍被冲掉；显式 link 由 React
            提升到 head（同 apple-touch-icon 先例），与各页 canonical 互不干扰。 */}
        <link rel="alternate" type="application/rss+xml" title={siteView.brand} href="/feed.xml" />
        {/* OpenSearch 自动发现：浏览器据此把本站添加为地址栏搜索引擎（描述见 app/opensearch.xml/route.ts） */}
        <link rel="search" type="application/opensearchdescription+xml" title={siteView.brand} href="/opensearch.xml" />
        {/* GA preconnect 只在 GA 真正启用时建立：未配置 GA_ID 的部署不该为每个访客
            多开一条到 googletagmanager.com 的 DNS/TLS 连接（隐私 + 首屏开销）。
            GA 与 dev SW 清理脚本本体在 CspNonceScripts（动态洞）里下发。 */}
        {gaId ? <link rel="preconnect" href="https://www.googletagmanager.com" /> : null}
        {/* WCAG 2.4.1 Bypass Blocks：键盘与读屏用户不必逐个 Tab 穿过整条导航才能到主体内容。
            锚点 #main-content 由各页面的主内容地标提供（Container as="main" 或页面自带的 <main>），
            样式在 styles/skip-link.css —— 默认不可见，聚焦后出现在左上角。 */}
        <a href="#main-content" className="skip-to-content">
          {htmlLang === 'en' ? 'Skip to main content' : '跳到主要内容'}
        </a>
        {/* GA/dev 清理脚本的 nonce 动态洞（见 CspNonceScripts 注释） */}
        <Suspense fallback={null}>
          <CspNonceScripts gaId={gaId} />
        </Suspense>
        {/* 全站公告（后台站点设置控制：开关 + 定时窗口判断，关/未到/过期都不渲染）。
            Cache Components：可见性含时间判断，走 60s 缓存档的服务端组件——
            公告条仍在静态壳内直出（无流式插入的布局抖动），定时窗口以
            ≤60s 粒度生效（缓存到期重算）。 */}
        <AnnouncementGate settings={settings} />
        {/* 登录后把会话身份同步到用户中心，并合并本机匿名数据（幂等） */}
        <SessionSync />
        <HtmlLangSync />
        <PwaRegister />
        <InstallPrompt />
        {/* RUM：NEXT_PUBLIC_RUM=1 时采集 LCP/INP/CLS/TTFB，默认关闭 */}
        <WebVitalsReporter />
        <ThemeProvider
          attribute="class"
          defaultTheme={resolveDefaultTheme(settings)}
          enableSystem
          disableTransitionOnChange
        >
          {/* 首页顶部「设为首页」引导条：必须在 {children} 之前渲染。
              原先挂在 ThemeProvider 末尾，落在文档底部、页脚之后，用户
              基本看不到（2026-11-15 第 72 轮核实）。组件自身只在 `/`
              且未关闭、未领取时渲染，非首页恒为 null，放这里不影响
              其他路由；它不依赖 Providers 上下文，移动无依赖风险。 */}
          <Providers site={siteView}>
            {children}
          </Providers>
          {/* 账号级偏好落地：登录后把云端主题/首页模块隐藏同步到本机运行时 */}
          <UserPrefsSync />
          {/* 移动端底部导航（sm 以下可见；footer 已预留安全区，勿再加负 margin） */}
          {/* MobileNav 现走 shell-background 的 ssr:false 挂载（见该文件注释）：
              它读 usePathname，服务端渲染时该 hook 要求包 Suspense，否则构建期
              missing-suspense-with-csr-bailout（317eb97f 裸去 Suspense 的教训）；
              而 Suspense 洞又会让全站路由落成 compute=resuming。ssr:false 后服务端
              恒为 null，水合后挂载，底栏角标本就依赖客户端状态，无可见回归。 */}
          <MobileNav />
          {/* 网络状态提示：全站可见。离线时告诉用户「是你的网络断了，不是站点没数据」 */}
          <OfflineBanner />
          <Toaster />
          {/* 全局撤销条（8 秒内存撤销的唯一出口，不复用 toast：见 components/undo-bar.tsx） */}
          <UndoBar />
          {/* 小猫猫 AI 助手挂件 v7：右下角悬浮小猫（public/xiaomaomao/xiaomaomao.min.js，头像真图多姿势 + 聊天找站 + 摸猫/喂鱼/接星星/语音输入；v6：深色整套图自动切换 + 庆祝视频钩子（media 文件就位即生效）+ 拖动补强（触摸/真尺寸钳制）+ 闲时贴边吸附（安全内边距） + 用户自改形象（图库/上传，本机保存）；v7：猫自身控件平时零遮挡——控件收进猫上方悬浮坞、悬停/轻点才唤出、闲置 3 秒自动收起，全套 UI 图标换手工 SVG；640–1024px 区间猫默认抬到半屏下沉栏之上（见 xiaomaomao.js 内媒体规则，栏高 56px + 呼吸位），拖动过的猫以用户自选位置为准、可能再盖住底栏） */}
          {/* 2026-11-21 统一右下角浮坞：回顶按钮由 React 侧渲染，
              小猫挂件由下面的脚本自绘（已在 CSS 里对齐同一套 right/bottom/z 值）。 */}
          <GlobalFloatingDock />
          {settings.features.xiaomaomao ? <XiaomaomaoLoader /> : null}
        </ThemeProvider>
      </body>
    </html>
  )
}
