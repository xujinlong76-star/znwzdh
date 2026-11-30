/**
 * 考试日历 .ics PoC 测试（2026-11-30）：
 *  - 全日 VEVENT：DTSTART/DTEND 均为 VALUE=DATE，DTEND = endISO + 1 天；
 *  - estimated 节点不进 feed 为确定日期（考研准考证下载、省考天津/四川/广东）；
 *  - DESCRIPTION 含时刻原文 + 强制披露三句；无 VALARM；
 *  - 路由冒烟：已知 exam 回 200 + text/calendar，未知 id / 缺参数回 404。
 * 事实源只读 EXAMS，不在测试里重写日期；断言的日期/文案均引自事实源。
 */
import { describe, expect, it } from 'vitest'
import { EXAMS } from '@/lib/exam-calendar'
import {
  ICS_DISCLOSURE_LINES,
  buildExamCalendarIcs,
  escapeIcsText,
  foldIcsLine,
} from '@/lib/exam-ics'
import { GET } from '@/app/api/exams/calendar.ics/route'

const FIXED_NOW = new Date('2026-11-30T01:00:00.000Z')

function examById(id: string) {
  const exam = EXAMS.find((e) => e.id === id)
  if (!exam) throw new Error(`测试事实源缺失考试 ${id}`)
  return exam
}

function countVevents(ics: string): number {
  return ics.split('\r\n').filter((line) => line === 'BEGIN:VEVENT').length
}

/** 展开折叠行：DESCRIPTION 等长行断言前先展开，否则折行会劈开子串。 */
function unfold(ics: string): string {
  return ics.replaceAll('\r\n ', '')
}

describe('buildExamCalendarIcs', () => {
  it('教资面试：两节点全进 feed，准考证为全日且 DTEND = end + 1 天', () => {
    const ics = buildExamCalendarIcs(examById('jiaoshi-mianshi'), FIXED_NOW)
    expect(countVevents(ics)).toBe(2)
    expect(ics).toContain('DTSTART;VALUE=DATE:20261130')
    expect(ics).toContain('DTEND;VALUE=DATE:20261207')
    expect(ics).toContain('DTSTART;VALUE=DATE:20261205')
    expect(ics).toContain('DTEND;VALUE=DATE:20261207')
    // 北京窗口只在 DESCRIPTION 原文里，不另起独立 VEVENT、不当全国窗口
    expect(unfold(ics)).toContain('北京：11 月 30 日 10:00 至 12 月 6 日 16:00')
    expect(unfold(ics)).toContain('URL:https://ntce.neea.edu.cn')
  })

  it('京考：五节点全进，http 官方链接原样保留不“修正”为 https', () => {
    const ics = buildExamCalendarIcs(examById('jingkao'), FIXED_NOW)
    expect(countVevents(ics)).toBe(5)
    expect(ics).toContain('DTSTART;VALUE=DATE:20261205')
    expect(ics).toContain('DTEND;VALUE=DATE:20261206')
    expect(unfold(ics)).toContain('12 月 6 日：行测 9:00–11:00，申论 14:00–16:30')
    expect(unfold(ics)).toContain('URL:http://rsj.beijing.gov.cn/bm/ztzl/gwy/')
    expect(unfold(ics)).not.toContain('https://rsj.beijing.gov.cn')
  })

  it('estimated 节点不进 feed：考研准考证下载排除，初试保留', () => {
    const ics = buildExamCalendarIcs(examById('kaoyan'), FIXED_NOW)
    expect(countVevents(ics)).toBe(1)
    expect(ics).not.toContain('准考证下载')
    expect(ics).not.toContain('20261209')
    expect(ics).toContain('SUMMARY:考研·初试')
    expect(ics).toContain('DTSTART;VALUE=DATE:20261219')
    expect(ics).toContain('DTEND;VALUE=DATE:20261221')
  })

  it('estimated 节点不进 feed：省考天津/四川/广东准考证排除，其余四省保留', () => {
    const ics = buildExamCalendarIcs(examById('shengkao'), FIXED_NOW)
    expect(ics).not.toContain('天津准考证打印')
    expect(ics).not.toContain('四川准考证打印')
    expect(ics).not.toContain('广东准考证打印')
    expect(ics).toContain('山东准考证打印')
    expect(ics).toContain('浙江准考证打印')
    expect(ics).toContain('江苏准考证打印')
    expect(ics).toContain('上海准考证打印')
  })

  it('每条 VEVENT 的 DESCRIPTION 都含强制披露三句，全 feed 无 VALARM 组件', () => {
    for (const exam of EXAMS) {
      const ics = buildExamCalendarIcs(exam, FIXED_NOW)
      // 断言无 VALARM 组件（BEGIN:VALARM / TRIGGER），不是无“VALARM”一词——
      // 披露第三句本身就提到 VALARM（“Google 日历不执行订阅 feed 里的 VALARM”）。
      expect(ics).not.toContain('BEGIN:VALARM')
      expect(ics).not.toContain('TRIGGER:')
      const unfolded = unfold(ics)
      for (const line of ICS_DISCLOSURE_LINES) {
        expect(unfolded).toContain(escapeIcsText(line))
      }
    }
    expect(ICS_DISCLOSURE_LINES).toHaveLength(3)
    expect(ICS_DISCLOSURE_LINES[2]).toContain(
      'Google 日历不执行订阅 feed 里的 VALARM，请手动设提醒。',
    )
  })

  it('全日格式：所有 DTSTART/DTEND 均为 VALUE=DATE，不带时刻', () => {
    for (const exam of EXAMS) {
      const ics = buildExamCalendarIcs(exam, FIXED_NOW)
      for (const line of ics.split('\r\n')) {
        if (line.startsWith('DTSTART') || line.startsWith('DTEND')) {
          expect(line).toMatch(/^DT(START|END);VALUE=DATE:\d{8}$/)
        }
      }
    }
  })

  it('DTSTAMP 取注入时间，UID 按考试 + 序号稳定', () => {
    const ics = buildExamCalendarIcs(examById('jingkao'), FIXED_NOW)
    expect(ics).toContain('DTSTAMP:20261130T010000Z')
    expect(ics).toContain('UID:navhub-exam-jingkao-0@shanyanghu.com')
    expect(ics).toContain('UID:navhub-exam-jingkao-4@shanyanghu.com')
  })

  it('RFC 5545：CRLF 行尾，每物理行至多 75 字节', () => {
    const encoder = new TextEncoder()
    for (const exam of EXAMS) {
      const ics = buildExamCalendarIcs(exam, FIXED_NOW)
      // 只有 CRLF 行尾，不含裸 LF
      expect(ics).not.toMatch(/(?<!\r)\n/)
      for (const line of ics.split('\r\n')) {
        expect(encoder.encode(line).length).toBeLessThanOrEqual(75)
      }
    }
  })

  it('转义与折叠：逗号/分号/反斜杠/换行被转义，长行被折叠', () => {
    expect(escapeIcsText('a,b;c\\d\ne')).toBe('a\\,b\\;c\\\\d\\ne')
    const long = `X:${'汉'.repeat(40)}`
    const folded = foldIcsLine(long)
    const encoder = new TextEncoder()
    for (const line of folded.split('\r\n')) {
      expect(encoder.encode(line).length).toBeLessThanOrEqual(75)
    }
    expect(folded).toContain('\r\n ')
    expect(folded.replaceAll('\r\n ', '')).toBe(long)
  })
})

describe('GET /api/exams/calendar.ics', () => {
  it('已知 exam：200 + text/calendar，全日 feed 可直接订阅', async () => {
    const res = await GET(
      new Request('http://localhost/api/exams/calendar.ics?exam=jingkao'),
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toContain('text/calendar')
    const body = await res.text()
    expect(body).toContain('BEGIN:VCALENDAR')
    expect(body).toContain('SUMMARY:京考·准考证打印')
    expect(body).toContain('DTSTART;VALUE=DATE:20261201')
  })

  it('教资窗口今天已开：feed 含 11-30 起的准考证打印全日事项', async () => {
    const res = await GET(
      new Request('http://localhost/api/exams/calendar.ics?exam=jiaoshi-mianshi'),
    )
    expect(res.status).toBe(200)
    const body = await res.text()
    expect(body).toContain('DTSTART;VALUE=DATE:20261130')
    expect(body).toContain('SUMMARY:教资面试·准考证打印')
  })

  it('未知 exam id：404', async () => {
    const res = await GET(
      new Request('http://localhost/api/exams/calendar.ics?exam=not-an-exam'),
    )
    expect(res.status).toBe(404)
  })

  it('缺 exam 参数：404', async () => {
    const res = await GET(new Request('http://localhost/api/exams/calendar.ics'))
    expect(res.status).toBe(404)
  })
})
