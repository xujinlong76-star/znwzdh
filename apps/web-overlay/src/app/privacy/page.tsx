import type { Metadata } from 'next'
import Link from 'next/link'
import { Footer } from '@/components/footer'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { GlobalTopBar } from '@/components/global-top-bar'

// 隐私政策页元信息：自指 canonical + 统一分享卡（og/twitter），照 /submit 的 pageShareMetadata 写法。
export async function generateMetadata(): Promise<Metadata> {
  const title = '隐私政策'
  const description = '账号、收藏同步与清除、本机数据、搜索与遥测、Cookie 与第三方链接说明。'
  return {
    title,
    description,
    alternates: { canonical: '/privacy' },
    ...(await pageShareMetadata({
      url: '/privacy',
      title,
      description,
    })),
  }
}

/**
 * 隐私政策页：只写能从代码核实的数据处理事实（账号字段、普通收藏明文同步
 * 按账号隔离、E2EE 仅金库域、云端回收站 90 天、成长档案仅本机、
 * 设置页遥测开关），不编造法律承诺。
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
              未登录时，收藏只保存在你本机浏览器中。登录后，普通收藏（站点、文件夹、
              备注与标签等）会以明文字段同步并保存在服务端，以便在你的不同设备间显示；
              收藏数据按账号隔离。普通收藏同步不采用端到端加密；端到端加密仅适用于
              加密金库中的数据，不适用于普通收藏。
            </p>
          </section>
          <section className="space-y-2">
            <h2 className="text-base font-bold text-foreground">删除收藏</h2>
            <p>
              删除或清空登录账号的收藏后，条目进入云端回收站，90 天内可逐条恢复，
              期满后删除。注销账号会删除该账号的数据。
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
