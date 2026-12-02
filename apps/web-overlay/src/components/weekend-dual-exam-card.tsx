import { ArrowUpRight } from 'lucide-react'
import {
  EXAMS,
  JIAOSHI_MIANSHI_URL,
  JINGKAO_APPLY_URL,
  daysUntil,
} from '@/lib/exam-calendar'
import { safeHref } from '@/lib/safe-url'

/**
 * 本周末双考聚合提醒卡（C8 最小版，服务端纯展示）。
 *
 * 数据只读消费 exam-calendar.ts 已有内容：EXAMS 里 jingkao /
 * jiaoshi-mianshi 两个条目的名称，JINGKAO_APPLY_URL 与
 * JIAOSHI_MIANSHI_URL 两个已导出常量；日期与时刻文案逐字取自
 * 两条目已核实的节点 detail（W1/W2 核验），本文件不写新数据，
 * 不改 exam-calendar.ts。
 *
 * 口径（硬）：
 *  - 京考准考证打印 12-01 9:00–12-06 16:30，入口是公告原文的 http
 *    链接（http://rsj.beijing.gov.cn/bm/ztzl/gwy/），不擅自改 https；
 *  - 教资准考证打印只有日期窗口 11-30–12-06，16:00 只是北京口径，
 *    各省以本省公告为准——不得写成「12-06 16:00 全国截止」；
 *  - 两考截止同为 12-06 易混淆：每行写清各自的最晚行动日，均以
 *    「建议」口径呈现（京考建议 12-05 前打印；教资 12-05 场建议
 *    12-04 前打印），不得写成官方截止；两入口按钮分开。
 *
 * 门控：北京时间自然日口径，12-02–12-06 可见，12-07 0 点起整区
 * 隐藏（仿 activeExamReminders 的 validUntilISO 哨兵）；接受
 * revalidate 3600 的最长 1 小时延迟下线，不做时刻级翻转、不做
 * 客户端岛。
 *
 * 样式复用 guokao-admission-reminder.tsx 的红系卡片配方
 * （rounded-xl border-red-500/25 bg-red-500/5 + sky CTA pill，
 * min-h-11 触控目标）；外链一律 safeHref + target _blank +
 * noopener noreferrer。
 */
export const WEEKEND_DUAL_EXAM_VALID_FROM_ISO = '2026-12-02'
export const WEEKEND_DUAL_EXAM_VALID_UNTIL_ISO = '2026-12-06'

/** 门控（纯函数，便于测试）：北京时间 12-02–12-06 可见，12-07 起隐藏。 */
export function isWeekendDualExamCardVisible(nowMs: number = Date.now()): boolean {
  return (
    daysUntil(WEEKEND_DUAL_EXAM_VALID_FROM_ISO, nowMs) <= 0 &&
    daysUntil(WEEKEND_DUAL_EXAM_VALID_UNTIL_ISO, nowMs) >= 0
  )
}

export interface WeekendDualExamCardProps {
  /** 北京时间毫秒（仅测试注入；页面调用方不传，默认当前时刻） */
  nowMs?: number
}

export function WeekendDualExamCard(props: WeekendDualExamCardProps) {
  const nowMs = props.nowMs ?? Date.now()
  if (!isWeekendDualExamCardVisible(nowMs)) return null

  const jingkao = EXAMS.find((e) => e.id === 'jingkao')
  const jiaoshi = EXAMS.find((e) => e.id === 'jiaoshi-mianshi')
  if (!jingkao || !jiaoshi) return null

  return (
    <section aria-labelledby="weekend-dual-exam-heading">
      <div className="rounded-xl border border-red-500/25 bg-red-500/5 p-3.5">
        <h2
          id="weekend-dual-exam-heading"
          className="text-sm font-semibold text-red-700 dark:text-red-400"
        >
          本周末双考 · 准考证打印 12-06 截止
        </h2>
        <p className="mt-1 text-sm leading-relaxed text-foreground">
          两场考试同在 12-05–12-06，打印系统与账号各不相同，请按各自入口打印，别拿一场的时间套另一场。
        </p>

        <div className="mt-3 space-y-3">
          <article aria-label={jingkao.name} className="rounded-lg border border-border/70 bg-card p-3.5">
            <h3 className="text-sm font-bold text-foreground">{jingkao.name}</h3>
            <p className="mt-1 text-sm leading-relaxed text-foreground">
              准考证打印：12-01 9:00 – 12-06 16:30
            </p>
            <p className="mt-0.5 text-sm leading-relaxed text-foreground">
              考试：公安专业科目 12-05 14:00–16:00 · 公共科目 12-06（行测 9:00–11:00、申论
              14:00–16:30）
            </p>
            <p className="mt-0.5 text-sm leading-relaxed text-foreground">
              建议 <strong>12-05</strong> 前打印：12-06 上午就开考，别拖到考试当天。
            </p>
            <a
              href={safeHref(JINGKAO_APPLY_URL)}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-2 inline-flex min-h-11 items-center gap-1 rounded-full border border-sky-500/25 bg-sky-500/5 px-3.5 text-sm font-medium text-sky-700 hover:underline dark:text-sky-400"
            >
              去打印京考准考证
              <ArrowUpRight className="h-4 w-4" aria-hidden />
            </a>
          </article>

          <article aria-label={jiaoshi.name} className="rounded-lg border border-border/70 bg-card p-3.5">
            <h3 className="text-sm font-bold text-foreground">{jiaoshi.name}</h3>
            <p className="mt-1 text-sm leading-relaxed text-foreground">
              准考证打印：11-30 – 12-06（北京 11-30 10:00 – 12-06 16:00，
              <strong>各省以本省公告为准</strong>）
            </p>
            <p className="mt-0.5 text-sm leading-relaxed text-foreground">
              考试：面试 12-05–12-06，具体时间与地点以准考证为准
            </p>
            <p className="mt-0.5 text-sm leading-relaxed text-foreground">
              12-05 场的考生建议 <strong>12-04</strong> 前打印，12-06 场的建议 <strong>12-05</strong>{' '}
              前打印。
            </p>
            <a
              href={safeHref(JIAOSHI_MIANSHI_URL)}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-2 inline-flex min-h-11 items-center gap-1 rounded-full border border-sky-500/25 bg-sky-500/5 px-3.5 text-sm font-medium text-sky-700 hover:underline dark:text-sky-400"
            >
              去打印教资面试准考证
              <ArrowUpRight className="h-4 w-4" aria-hidden />
            </a>
          </article>
        </div>
      </div>
    </section>
  )
}
