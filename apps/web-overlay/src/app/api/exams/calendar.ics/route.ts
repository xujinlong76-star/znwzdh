/**
 * 考试日历订阅 feed：GET /api/exams/calendar.ics?exam=<id>。
 *
 * 请求时读同一事实源（exam-calendar.ts 的 EXAMS）实时生成 .ics，
 * 不缓存、不落盘。force-dynamic：/exam 页 revalidate 3600 的缓存写法
 * 不能用在这里，否则开窗时刻可能滞后 1 小时。
 * 未知 exam id 返回 404；estimated 节点不进 feed（见 lib/exam-ics.ts）。
 * 全日 VEVENT，无 VALARM；Content-Type: text/calendar。
 */

import { buildExamCalendarIcs, findExamForIcs } from '@/lib/exam-ics'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  const examId = new URL(request.url).searchParams.get('exam')
  const exam = findExamForIcs(examId)
  if (!exam) {
    return new Response(JSON.stringify({ error: '未知考试' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    })
  }
  return new Response(buildExamCalendarIcs(exam), {
    status: 200,
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      // 不设 Content-Disposition: attachment：订阅端（Google 日历等）
      // 直接取这个 URL，inline 才能被当作订阅源；下载场景由按钮的
      // download 属性处理。no-store：开窗时刻不滞后。
      'Cache-Control': 'no-store',
    },
  })
}
