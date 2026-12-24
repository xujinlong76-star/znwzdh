import type { Metadata } from 'next'
import Link from 'next/link'
import { Footer } from '@/components/footer'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { GlobalTopBar } from '@/components/global-top-bar'

// 隐私政策页元信息：自指 canonical + 统一分享卡（og/twitter），照 /submit 的 pageShareMetadata 写法。
export async function generateMetadata(): Promise<Metadata> {
  const title = '隐私政策'
  const description = '账号、收藏加密、本机数据、搜索与遥测、Cookie 与第三方链接说明。'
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
              普通收藏同步与 E2EE 金库是两回事，请勿混淆：登录后的普通云端同步，
              收藏的站点、备注、标签、快捷链接与文件夹名以服务端明文字段保存，
              用于跨设备同步与恢复；E2EE 金库（端到端加密）是可选的加密导出，服务端只保存密文，
              主密码只在你的设备上，忘记主密码后金库不可恢复。
            </p>
            <p>
              你可以在「用户中心 → 数据与隐私」按域清除云端收藏，或在收藏页清空云端收藏：
              清除后其它设备下次联网会自动变空，离线期间的改动不会再传上来；
              旧版本设备清除后只能只读收敛。清除不可恢复，建议先导出备份再操作。
              只清本机数据不会影响云端与其它设备，下次同步会把云端收藏拉回来。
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
