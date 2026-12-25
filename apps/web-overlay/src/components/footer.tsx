'use client'

import Link from 'next/link'
import { useCurrentYear } from '@/lib/use-current-year'
import { useSiteViewModel } from '@/components/site-view-context'
import { NewsletterSubscribe } from '@/components/newsletter-subscribe'
import { VisualStyleToggle } from '@/components/visual-style-toggle'
import type { SiteConfig } from '@/types/site'

interface FooterProps {
  siteInfo?: SiteConfig
}

/**
 * 页脚：品牌名、文案与备案号取自根布局注入的站点视图；底部留足浮坞安全区。
 * @param siteInfo 调用方传入的站点信息（缺省时取站点视图）
 * @returns 页脚
 */
export function Footer({ siteInfo }: FooterProps) {
  // 品牌名 / 页脚文案 / 备案号统一取自根布局注入的站点视图：
  // 这三个字段只有后台能改，若继续依赖调用方传 siteInfo，33 处挂载里有一半传的是
  // undefined（/tags /hot /favorites…），改设置对它们永远是空转。
  // 版权年份同样走站点视图（服务端 'use cache' 算好）：客户端渲染期读
  // new Date() 在 Cache Components 预渲染会被判 unstable value。
  const site = useSiteViewModel()
  // 年份以访客本机年份为准：服务端 'use cache' 年份在跨年/旧构建缓存下
  // 会滞留旧年（58q8 巡检实测 ©2025）。SSR 先用站点视图年份占位，
  // 挂载后校正为本机年份，suppressHydrationWarning 已在渲染处声明。
  const currentYear = useCurrentYear(site?.currentYear)
  const title = site?.brand || siteInfo?.basic?.title || '58q8'
  const footerText = site?.footerText
  const icp = site?.icp

  /*
   * 2026-11-22 底部安全区按浮坞实测高度抬到 6-7rem。
   * 原值：移动端 5.5rem / 平板 4.5rem / 桌面 lg:pb-8(2rem)。
   * 桌面 2rem 明显不够——右下角浮坞（猫 48px + 回顶钮 44px + gap 8px + bottom 16px
   * ≈ 116px）会压住页脚右端的「短剧专区」「DIY」等链接，实测 390x844 复现。
   * 现在统一 6rem(96px) 起、移动端 7rem(112px)，让版权行与链接永远高于浮坞。
   */
  return (
    <footer className="border-t border-border/40 pt-8 bg-muted/10 mt-auto pb-[calc(10rem+env(safe-area-inset-bottom,0px))] min-[640px]:max-[1024px]:pb-[calc(8rem+env(safe-area-inset-bottom,0px))] lg:pb-[calc(8rem+env(safe-area-inset-bottom,0px))]">
      <div className="container flex flex-col items-center justify-between gap-4 md:flex-row px-4">
        {/* 2026-11-21 页脚链接改两组规整排布。
            原实现 17 个链接 + 16 个「·」分隔符全部塞进一个 flex-wrap，
            宽屏下自由折成 3 行、每行长度不均，视觉上很松垮。现按语义分两组：
              第一行「核心入口」：主页 / 用户中心 / 收藏 / 热门 / 简报
              第二行「探索与工具」：图谱 / 短剧 / 标签 / 站点目录 /
                                    合集 / 模块化 / 插件市场 / 视频 / 投稿 / 导入
            每组内部用 gap 而非分隔符排布，左对齐、统一基线。 */}
        {/* 方案 C（2026-12-12）：页脚 18 链接精简为 3 列核心入口，其余入口收进顶栏「更多」与探索/实验室。
            合并 main（#621）后法务三页（关于/隐私/条款）须在页脚可达，作导航底部一行并入，不回退精简结构。 */}
        <nav aria-label="页脚导航" className="flex flex-col gap-2 text-xs text-muted-foreground">
        {/* SEO 内链换位（#844/#856，2026-12-20；2026-12-23 对账）：页脚 18 链
            = sitemap 静态页 17 条（STATIC_PATHS 除 /marketplace/categories 例外）
            + 条件收录页 /cn-direct，全部不重复。此前语义合并叠加出 19 链且
            /brief、/sites、/drama 各重复一次，P0 平替枢纽 /similar 反而缺位，
            与 seo-internal-links 守卫矛盾；本轮换位补 /similar、删重复链净减 2。
            15 链旧限额在 /similar 入 sitemap 后数学上已不可能（16 条静态页
            必须全进页脚），守卫数字同步对齐 18（2026-12-23 /changelog 入 sitemap 静态清单后 +1，更新日记入页脚「更多」列）。sitemap 静态页
            /category /collections /scenes /graph /videos 此前页脚无入链（全站入链
            仅 4–8 处，2026-12-17 量化）入页脚；/me /favorites /import /submit
            /custom 让位（顶栏/移动底栏/命令面板均有入口，mobile-nav 锁五入口）。
            /marketplace/categories 入 sitemap 但不占页脚位，入链由插件市场
            分类页承担。锚文本用页面主题词而非泛词。 */}
         <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-2">
          <div>
            <p className="px-2.5 pb-1 font-semibold text-foreground">核心入口</p>
            <ul className="flex flex-col">
              <li><Link href="/" className="inline-flex min-h-11 sm:min-h-9 items-center rounded-none px-2.5 py-1.5 transition-colors hover:text-foreground">主页</Link></li>
              <li><Link href="/hot" className="inline-flex min-h-11 sm:min-h-9 items-center rounded-none px-2.5 py-1.5 transition-colors hover:text-foreground">热榜</Link></li>
              <li><Link href="/brief" className="inline-flex min-h-11 sm:min-h-9 items-center rounded-none px-2.5 py-1.5 transition-colors hover:text-foreground">今日简报</Link></li>
              <li><Link href="/sites" className="inline-flex min-h-11 sm:min-h-9 items-center rounded-none px-2.5 py-1.5 transition-colors hover:text-foreground">站点目录</Link></li>
            </ul>
          </div>
          <div>
            <p className="px-2.5 pb-1 font-semibold text-foreground">探索</p>
            <ul className="flex flex-col">
              <li><Link href="/category" className="inline-flex min-h-11 sm:min-h-9 items-center rounded-none px-2.5 py-1.5 transition-colors hover:text-foreground">工具分类总览</Link></li>
              <li><Link href="/collections" className="inline-flex min-h-11 sm:min-h-9 items-center rounded-none px-2.5 py-1.5 transition-colors hover:text-foreground">工具合集</Link></li>
              <li><Link href="/scenes" className="inline-flex min-h-11 sm:min-h-9 items-center rounded-none px-2.5 py-1.5 transition-colors hover:text-foreground">场景工作流</Link></li>
              <li><Link href="/topics" className="inline-flex min-h-11 sm:min-h-9 items-center rounded-none px-2.5 py-1.5 transition-colors hover:text-foreground">任务专题</Link></li>
              <li><Link href="/graph" className="inline-flex min-h-11 sm:min-h-9 items-center rounded-none px-2.5 py-1.5 transition-colors hover:text-foreground">工具平替图谱</Link></li>
              <li><Link href="/videos" className="inline-flex min-h-11 sm:min-h-9 items-center rounded-none px-2.5 py-1.5 transition-colors hover:text-foreground">视频库</Link></li>
              <li><Link href="/similar" className="inline-flex min-h-11 sm:min-h-9 items-center rounded-none px-2.5 py-1.5 transition-colors hover:text-foreground">找平替工具</Link></li>
              <li><Link href="/cn-direct" className="inline-flex min-h-11 sm:min-h-9 items-center rounded-none px-2.5 py-1.5 transition-colors hover:text-foreground">国内直连工具</Link></li>
            </ul>
          </div>
          <div>
            <p className="px-2.5 pb-1 font-semibold text-foreground">更多</p>
            <ul className="flex flex-col">
              <li><Link href="/drama" className="inline-flex min-h-11 sm:min-h-9 items-center rounded-none px-2.5 py-1.5 transition-colors hover:text-foreground">短剧专区</Link></li>
              <li><Link href="/tags" className="inline-flex min-h-11 sm:min-h-9 items-center rounded-none px-2.5 py-1.5 transition-colors hover:text-foreground">标签云</Link></li>
              <li><Link href="/marketplace" className="inline-flex min-h-11 sm:min-h-9 items-center rounded-none px-2.5 py-1.5 transition-colors hover:text-foreground">插件市场</Link></li>
              <li><Link href="/changelog" className="inline-flex min-h-11 sm:min-h-9 items-center rounded-none px-2.5 py-1.5 transition-colors hover:text-foreground">更新日记</Link></li>
            </ul>
          </div>
         </div>
          <ul className="flex flex-wrap items-center gap-x-1">
            <li><Link href="/about" className="inline-flex min-h-11 sm:min-h-9 items-center rounded-none px-2.5 py-1.5 transition-colors hover:text-foreground">关于</Link></li>
            <li><Link href="/privacy" className="inline-flex min-h-11 sm:min-h-9 items-center rounded-none px-2.5 py-1.5 transition-colors hover:text-foreground">隐私政策</Link></li>
            <li><Link href="/terms" className="inline-flex min-h-11 sm:min-h-9 items-center rounded-none px-2.5 py-1.5 transition-colors hover:text-foreground">服务条款</Link></li>
            <li><Link href="/en" className="inline-flex min-h-11 sm:min-h-9 items-center rounded-none px-2.5 py-1.5 transition-colors hover:text-foreground">English</Link></li>
          </ul>
        </nav>
        {/* 2026-11-21 修右侧悬浮挂件遮挡版权：
            本块在 md 起右对齐、贴容器右缘，而小猫猫挂件固定在
            right:24px / bottom:24px。1024×768 实测挂件左下角 (958,608)
            与版权文字「58q8网址导航大全」右端 (1008,657) 相交，正好压住
            「大全」二字；1280/1440 只是侥幸没撞上，用户一拖动猫就会再撞。
            这里给右缘留出挂件宽度 + 呼吸位（约 96px），仅在 ≥md 生效
            （窄屏页脚是居中单列，不贴右缘，无需避让）。 */}
        <div className="flex min-w-0 flex-col items-center gap-1 md:min-w-[18rem] md:shrink-0 md:items-end md:pr-24 lg:pr-28">
          {/* 2026-11-21 品牌版权区改两行结构。
              原实现把「© 年份 品牌名 · AI-Native Cognitive Navigation」塞进一个 <p>，
              宽屏下容器宽度不足时被自动折行，正好把品牌名劈成「58q8网址导航」
              与「大全」两段（汉字可在任意字间断行），观感很生硬。
              现在拆成两个独立行：品牌名整行 whitespace-nowrap 保证不被劈开，
              英文副标题独立成行、浅灰等宽小字——信息层级也更清楚。 */}
          <p className="whitespace-nowrap text-center text-xs text-muted-foreground md:text-right">
            &copy; <span suppressHydrationWarning>{currentYear}</span> {title}
          </p>
          <p className="whitespace-nowrap text-center font-mono text-[11px] text-muted-foreground md:text-right">
            AI-Native Cognitive Navigation
          </p>
          {/* 双视觉风格快捷切换（全站含分类页、详情页一键直切） */}
          <div className="pt-1 flex items-center gap-2">
            <span className="text-[11px] text-muted-foreground whitespace-nowrap">界面风格</span>
            <VisualStyleToggle variant="full" />
          </div>
          {/* 快讯订阅入口（分发种子）：双重确认，未确认不发送 */}
          <NewsletterSubscribe />
          {/* 后台「页脚文案」：纯文本渲染，绝不 dangerouslySetInnerHTML */}
          {footerText && (
            <p className="max-w-[46rem] text-center text-xs leading-relaxed text-muted-foreground md:text-right">
              {footerText}
            </p>
          )}
          {icp && (
            <a
              href="https://beian.miit.gov.cn/"
              target="_blank"
              rel="noopener noreferrer nofollow"
              className="inline-flex min-h-11 items-center px-2 text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              {icp}
            </a>
          )}
        </div>
      </div>
    </footer>
  )
}
