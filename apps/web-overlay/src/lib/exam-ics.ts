/**
 * 考试日历 .ics 生成（/api/exams/calendar.ics?exam=<id>）。
 *
 * 事实源：apps/web-overlay/src/lib/exam-calendar.ts 的 EXAMS（唯一事实源，
 * 本文件不复制任何日期/链接）。口径裁决（2026-11-30 .ics PoC）：
 *  - ExamNode 没有任何时刻字段，startISO/endISO 均为北京时间自然日；
 *    时刻只存在于 detail 自由文本中。实现只能是全日 VEVENT
 *    （DTSTART;VALUE=DATE / DTEND;VALUE=DATE，endExclusive = endISO + 1 天），
 *    时刻原样抄进 DESCRIPTION，不解析、不编造。
 *  - PEAK_DAY_DEADLINE_MINUTES 不得用（渲染层判定源，文件注释明确
 *    「不给 ExamNode 加时刻字段」）。
 *  - estimated: true 的节点不进 feed 为确定日期（考研准考证下载、
 *    省考天津/四川/广东准考证打印、成考浙江/云南成绩查询共 6 处）：
 *    直接跳过，不写“预计”VEVENT——占位日不是官方日期，进 feed 会
 *    被日历当作确定事项提醒用户。
 *  - 不加 VALARM；每条 VEVENT 的 DESCRIPTION 末尾固定附三句强制披露
 *    （ICS_DISCLOSURE_LINES），含 Google 日历不执行订阅 feed 里 VALARM
 *    的提醒。披露文案与按钮下小字共用同一常量，不各写一份。
 *  - URL 原样抄自节点（京考 http://rsj.beijing.gov.cn/bm/ztzl/gwy/
 *    不得“修正”为 https）。
 */

import { EXAMS, type ExamInfo } from './exam-calendar'

/** 强制披露三句（固定文案，DESCRIPTION 与 /exam 卡片按钮下小字共用）。 */
export const ICS_DISCLOSURE_LINES: readonly string[] = [
  '日期为北京时间自然日；具体时刻见事项说明，以准考证与官方公告为准。',
  '预计日期不列入本日历（如“考前 10 天左右”），请以官方公告为准。',
  'Google 日历不执行订阅 feed 里的 VALARM，请手动设提醒。',
]

/** RFC 5545 文本转义：\ ; , 与换行。 */
export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n')
}

/**
 * RFC 5545 行折叠：每行至多 75 个八位字节（不含 CRLF），续行以单个空格开头。
 * 按码位累加 UTF-8 字节数切分，不把多字节字符从中间劈开。
 */
export function foldIcsLine(line: string): string {
  const encoder = new TextEncoder()
  if (encoder.encode(line).length <= 75) return line
  const chunks: string[] = []
  let current = ''
  let currentBytes = 0
  // 首行 75 字节，续行 74 字节内容 + 前导空格 = 75 字节。
  let budget = 75
  for (const ch of line) {
    const chBytes = encoder.encode(ch).length
    if (current !== '' && currentBytes + chBytes > budget) {
      chunks.push(current)
      current = ''
      currentBytes = 0
      budget = 74
    }
    current += ch
    currentBytes += chBytes
  }
  if (current !== '') chunks.push(current)
  return chunks.join('\r\n ')
}

/** YYYY-MM-DD 加一天（UTC 口径，避免本地时区把自然日算偏）。 */
export function addOneDayISO(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  const ms = Date.UTC(y, m - 1, d) + 24 * 3600 * 1000
  const next = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`
}

function formatUtcStamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  )
}

function dateValue(isoDate: string): string {
  return isoDate.replaceAll('-', '')
}

/**
 * 为一场考试生成 .ics 全文。
 * estimated 节点跳过；其余节点每节点一个全日 VEVENT。
 * now 仅用于 DTSTAMP，测试可注入固定时间。
 */
export function buildExamCalendarIcs(exam: ExamInfo, now: Date = new Date()): string {
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//山羊胡网//考试日历//ZH',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:山羊胡网·${exam.shortName}考试日历`,
  ]
  const dtstamp = formatUtcStamp(now)
  let index = 0
  for (const node of exam.nodes) {
    // 预计日期不是官方日期：不进 feed（见文件头口径裁决）。
    if (node.estimated) continue
    const description = [node.detail, '', ...ICS_DISCLOSURE_LINES].join('\n')
    lines.push(
      'BEGIN:VEVENT',
      `UID:navhub-exam-${exam.id}-${index}@shanyanghu.com`,
      `DTSTAMP:${dtstamp}`,
      `DTSTART;VALUE=DATE:${dateValue(node.startISO)}`,
      `DTEND;VALUE=DATE:${dateValue(addOneDayISO(node.endISO))}`,
      `SUMMARY:${escapeIcsText(`${exam.shortName}·${node.label}`)}`,
      `DESCRIPTION:${escapeIcsText(description)}`,
    )
    // URL 原样抄自事实源，不改协议（京考 http 保持 http）。
    if (node.url) lines.push(`URL:${escapeIcsText(node.url)}`)
    lines.push('END:VEVENT')
    index += 1
  }
  lines.push('END:VCALENDAR')
  return `${lines.map(foldIcsLine).join('\r\n')}\r\n`
}

/** 按 id 取考试，未知 id 返回 undefined（路由层据此回 404）。 */
export function findExamForIcs(examId: string | null): ExamInfo | undefined {
  if (!examId) return undefined
  return EXAMS.find((exam) => exam.id === examId)
}
