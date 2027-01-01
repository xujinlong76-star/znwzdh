'use client'

// U-358：本区只在「今日中心」小窗打开时渲染，此前为服务端组件、由 page.tsx 经
// 内容槽位透传——服务端每请求都渲染、客户端岛（daily-focus 等）也随首屏 JS 下发。
// 改为客户端组件后由 NavigationContent 以 dynamic(ssr:false) 按需加载；
// 本体只用纯函数（drama-featured / safe-url）与客户端岛，无服务端取数，
// 渲染结果与服务端版一致（日期按 Asia/Shanghai 显式算，见 todayLabel）。
// 考试专区已随无用功能删除批移除：本区不再含考试倒计时与今日考试节点。
import Link from 'next/link'
import { ArrowRight, Clapperboard } from 'lucide-react'
import DailyFocus from '@/components/daily-focus'
import BriefResurface from '@/app/brief/brief-resurface'
import { safeHref } from '@/lib/safe-url'
import { loadDramaFeatured } from '@/lib/drama-featured'

/**
 * 首页「今日一件事」区（U-24，首屏第一位）。
 *
 * 只拼已有零件，不新增零件、不新增资讯流、不加广告：
 *   - 今日专注（DailyFocus 岛，本机 localStorage，明天自动清空）；
 *   - 今日短剧（drama-featured 清单首部 1 部，标题旁如实标 linkNote，
 *     榜单页 / 报道页 / 百科页不是正片，不写成直达正片）；
 *   - 今日重温（BriefResurface 岛，无可重温收藏时它自己返回 null）。
 *
 * 日期行按 Asia/Shanghai 时区算（“今天”是用户的日子，不写死）；
 * 短剧不写死日期、剧名、URL——事实源只读。
 */

/** 今日日期行：北京时间「11月17日周二」，服务端算、不写死。 */
function todayLabel(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: 'numeric',
    day: 'numeric',
    weekday: 'short',
  }).formatToParts(now)
  // 取 Intl 日期分段里的指定部分（月 / 日 / 星期）
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  // Node 的 zh-CN numeric 月日会拼成「11/17」（CLDR 短格式），这里按站内
  // 惯用写法拼回「11月17日周二」，不依赖运行时的 Intl 字面形态。
  return `${get('month')}月${get('day')}日${get('weekday')}`
}

interface HomeTodayZoneProps {
  /** 注入用时刻（毫秒）：只为测试传 fake now；page.tsx 不传，默认当前时刻。 */
  nowMs?: number
}

/**
 * 今日一件事专区：今日专注、精选短剧与重温提醒，按当前时刻渲染。
 * @param nowMs 当前时刻毫秒
 * @returns 今日一件事专区
 */
export function HomeTodayZone({ nowMs = Date.now() }: HomeTodayZoneProps) {
  const { dramas } = loadDramaFeatured()
  const drama = dramas[0]

  return (
    <section aria-label="今日一件事" className="mx-auto w-full max-w-[1600px] px-3 pt-3 sm:px-5">
      <p className="mb-2 text-sm font-semibold">今日一件事 · {todayLabel(new Date(nowMs))}</p>
      <div className="space-y-3">
        <DailyFocus />
        {drama ? (
          <div className="rounded-2xl border bg-card p-5 sm:p-6">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="inline-flex items-center gap-1.5 text-sm font-semibold">
                <Clapperboard className="h-4 w-4 text-rose-500" aria-hidden />
                今日短剧
              </span>
              <a
                href={safeHref(drama.url)}
                target="_blank"
                rel="nofollow noopener noreferrer"
                className="inline-flex min-h-11 min-w-0 max-w-full items-center truncate text-sm font-medium hover:text-primary"
              >
                {drama.title}
              </a>
              <span className="shrink-0 text-xs text-muted-foreground">
                {drama.platformTitle} · {drama.linkNote}
              </span>
              <Link
                href="/drama"
                className="inline-flex min-h-11 shrink-0 items-center gap-1 text-sm font-medium text-primary hover:underline"
              >
                短剧专区 <ArrowRight className="h-4 w-4" aria-hidden />
              </Link>
            </div>
          </div>
        ) : null}
        <BriefResurface />
      </div>
    </section>
  )
}
