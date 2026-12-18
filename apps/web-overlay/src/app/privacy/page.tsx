import type { Metadata } from 'next'
import Link from 'next/link'
import { Footer } from '@/components/footer'
import { pageShareMetadata } from '@/lib/seo/metadata'

const TITLE = '隐私政策'
const DESCRIPTION = '账号、收藏加密、本机数据、搜索与遥测、Cookie 与第三方链接说明。'

// 2026-12-18 深测 N2：此前只有 title/description，缺 canonical 与 og:url。
// canonical 只写相对路径、origin 交 metadataBase（与站内其他页同一主机
// 口径）；og:url 经 pageShareMetadata 工厂产出，避免手写 openGraph
// 整体替换掉根布局的 og:image 等字段（同 /about 修复口径）。
export async function generateMetadata(): Promise<Metadata> {
  return {
    title: TITLE,
    description: DESCRIPTION,
    alternates: { canonical: '/privacy' },
    ...(await pageShareMetadata({ url: '/privacy', title: TITLE, description: DESCRIPTION })),
  }
}

/**
 * 隐私政策页：只写能从代码核实的数据处理事实（账号字段、收藏 E2EE、
 * 成长档案仅本机、设置页遥测开关），不编造法律承诺。
 * 法律口径定稿前须站长过目（2026-12-12 手机端实测发现本站无此页后补建）。
 */
export default function PrivacyPage() {
  return (
    <>
      <GlobalTopBar />
      <main id="main-content" className="container mx-auto max-w-3xl px-4 py-10">
        <h1 className="text-2xl font-extrabold tracking-tight">隐私政策</h1>
        <div className="mt-6 space-y-6 text-sm leading-relaxed text-muted-foreground">
          <section className="space-y-2">
            <h2 className="text-base font-bold text-foreground">账号信息</h2>
            <p>
              注册账号需要用户名、邮箱与密码。邮箱用于登录与发送验证邮件；
              密码以哈希形式存储，我们无法查看你的明文密码。
            </p>
          </section>
          <section className="space-y-2">
            <h2 className="text-base font-bold text-foreground">收藏与同步</h2>
            <p>
              登录后云端同步的收藏采用端到端加密（E2EE）：收藏内容在你的设备上加密后才上传，
              服务端只保存密文。
            </p>
          </section>
          <section className="space-y-2">
            <h2 className="text-base font-bold text-foreground">只存在本机的数据</h2>
            <p>
              成长档案（等级、经验值）与部分偏好只保存在你浏览器的本地存储（localStorage）中，
              不上传服务器；清除浏览器数据会一并清除它们。
            </p>
          </section>
          <section className="space-y-2">
            <h2 className="text-base font-bold text-foreground">搜索与遥测</h2>
            <p>
              搜索与点击事件用于生成热榜、改进搜索排序与推荐质量。
              遥测开关在「用户中心 → 设置」中，你可以随时关闭。
            </p>
          </section>
          <section className="space-y-2">
            <h2 className="text-base font-bold text-foreground">Cookie</h2>
            <p>本站使用 Cookie 维持登录会话与记住偏好设置。</p>
          </section>
          <section className="space-y-2">
            <h2 className="text-base font-bold text-foreground">第三方链接</h2>
            <p>
              目录中的站点为第三方网站。点击外链离开本站后，适用对方网站的隐私政策，
              与本站无关。
            </p>
          </section>
          <section className="space-y-2">
            <h2 className="text-base font-bold text-foreground">联系我们</h2>
            <p>
              对隐私有任何疑问，或希望更正、删除你的账号信息，请通过
              <Link href="/me/feedback" className="text-primary hover:underline">站内反馈</Link>
              联系我们。本政策如有更新，会在本页公布。
            </p>
          </section>
        </div>
      </main>
      <Footer />
    </>
  )
}
