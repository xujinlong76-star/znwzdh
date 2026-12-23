import type { Metadata } from 'next'
import { Footer } from '@/components/footer'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { GlobalTopBar } from '@/components/global-top-bar'
import { CHANGELOG_DAYS, CHANGELOG_MILESTONES } from './changelog-data'

// 更新日记元信息：自指 canonical + 统一分享卡，照 /about 的写法。
export async function generateMetadata(): Promise<Metadata> {
  const title = '更新日记'
  const description = '58q8 每次完成的工作都在此记录：日期、做了什么、状态（已上线/已合并未部署如实标注）与可复核证据。'
  return {
    title,
    description,
    alternates: { canonical: '/changelog' },
    ...(await pageShareMetadata({
      url: '/changelog',
      title,
      description,
    })),
  }
}

/**
 * 更新日记：数据源 ./changelog-data.ts，每次完成的工作按日期追加，
 * 状态如实标注，未部署不写成已上线。
 */
export default function ChangelogPage() {
  return (
    <>
      <GlobalTopBar />
      <main id="main-content" className="container mx-auto max-w-3xl px-4 py-10">
        <h1 className="text-2xl font-extrabold tracking-tight">更新日记</h1>
        <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
          58q8 每次完成的工作都在此记录。状态如实标注：「已合并未部署」表示已进入主线代码、
          尚未发布到线上，部署并回读可见后才改为「已上线」。
        </p>
        {CHANGELOG_DAYS.map((day) => (
          <section key={day.date} className="mt-8">
            <h2 className="text-base font-bold">{day.date}</h2>
            <ul className="mt-3 space-y-2 text-sm leading-relaxed">
              {day.entries.map((entry) => (
                <li key={`${entry.title}-${entry.evidence ?? ''}`} className="flex flex-wrap items-baseline gap-x-2">
                  <span>{entry.title}</span>
                  <span className="text-xs text-muted-foreground">[{entry.status}]</span>
                  {entry.evidence ? (
                    <span className="text-xs text-muted-foreground">{entry.evidence}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        ))}
        <section className="mt-10">
          <h2 className="text-base font-bold">版本里程碑（已上线）</h2>
          <ul className="mt-3 space-y-2 text-sm leading-relaxed">
            {CHANGELOG_MILESTONES.map((m) => (
              <li key={m.version}>
                <span className="font-semibold">{m.version}</span>
                <span className="text-xs text-muted-foreground"> {m.date} </span>
                {m.summary}
              </li>
            ))}
          </ul>
        </section>
      </main>
      <Footer />
    </>
  )
}
