/**
 * C8 本周末双考聚合提醒卡（京考 + 教资面试，2026-12-02 0822 轮 W3）。
 *
 * 门控：北京时间自然日口径，12-02–12-06 可见，12-07 0 点起整区隐藏
 * （仿 activeExamReminders 的 validUntilISO 哨兵；接受 revalidate 3600
 * 的最长 1 小时延迟下线，不做时刻级翻转）。
 *
 * 内容口径（硬，全部取自 exam-calendar.ts 已核实数据，W1/W2 核验）：
 *  - 京考准考证打印 12-01 9:00–12-06 16:30，入口为公告原文 http 链接；
 *  - 教资准考证打印只有日期窗口 11-30–12-06，16:00 只是北京口径，
 *    各省以本省公告为准——不得写成「12-06 16:00 全国截止」；
 *  - 两考截止同为 12-06 易混淆：最晚行动日均以「建议」口径呈现，
 *    不得写成官方截止；两入口按钮分开。
 */
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  WeekendDualExamCard,
  isWeekendDualExamCardVisible,
} from '../src/components/weekend-dual-exam-card'
import {
  JIAOSHI_MIANSHI_URL,
  JINGKAO_APPLY_URL,
} from '../src/lib/exam-calendar'
import { safeHref } from '../src/lib/safe-url'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')

/** 北京时间正午 = UTC 04:00；12-07 0 点（北京时间）= UTC 12-06 16:00 */
const DEC_01_NOON_CST = Date.UTC(2026, 11, 1, 4, 0, 0)
const DEC_02_NOON_CST = Date.UTC(2026, 11, 2, 4, 0, 0)
const DEC_06_NOON_CST = Date.UTC(2026, 11, 6, 4, 0, 0)
const DEC_07_MIDNIGHT_CST = Date.UTC(2026, 11, 6, 16, 0, 0)
const DEC_07_NOON_CST = Date.UTC(2026, 11, 7, 4, 0, 0)

const cardHtml = (nowMs: number) =>
  renderToString(createElement(WeekendDualExamCard, { nowMs }))

/** 去标签后的纯文本：文案断言不依赖行内 <strong> 等标签切分（C1 加粗后仍须通过） */
const textOf = (html: string) => html.replace(/<[^>]*>/g, '')

describe('C8 门控：12-02–12-06 可见，12-07 0 点起隐藏', () => {
  it('12-02 与 12-06（含边界日）可见', () => {
    expect(isWeekendDualExamCardVisible(DEC_02_NOON_CST)).toBe(true)
    expect(isWeekendDualExamCardVisible(DEC_06_NOON_CST)).toBe(true)
    expect(cardHtml(DEC_02_NOON_CST)).toContain('本周末双考')
    expect(cardHtml(DEC_06_NOON_CST)).toContain('本周末双考')
  })

  it('12-01（窗口前）与 12-07 0 点起隐藏，不留空壳', () => {
    expect(isWeekendDualExamCardVisible(DEC_01_NOON_CST)).toBe(false)
    expect(isWeekendDualExamCardVisible(DEC_07_MIDNIGHT_CST)).toBe(false)
    expect(isWeekendDualExamCardVisible(DEC_07_NOON_CST)).toBe(false)
    expect(cardHtml(DEC_01_NOON_CST)).toBe('')
    expect(cardHtml(DEC_07_MIDNIGHT_CST)).toBe('')
    expect(cardHtml(DEC_07_NOON_CST)).toBe('')
  })
})

describe('C8 内容：两考名称、两入口链接、最晚行动日建议口径', () => {
  it('12-06 卡片含两考全称、两条打印窗口与考试时间', () => {
    const html = cardHtml(DEC_06_NOON_CST)
    expect(html).toContain('本周末双考 · 准考证打印 12-06 截止')
    expect(html).toContain('2027 年度北京市公务员考试')
    expect(html).toContain('2026 年下半年中小学教师资格面试')
    expect(html).toContain('12-01 9:00 – 12-06 16:30')
    expect(html).toContain('公安专业科目 12-05 14:00–16:00')
    expect(html).toContain('行测 9:00–11:00、申论 14:00–16:30')
    expect(html).toContain('11-30 – 12-06')
    expect(html).toContain('面试 12-05–12-06，具体时间与地点以准考证为准')
  })

  it('两入口按钮分开，href 恰为 exam-calendar 的两个常量（京考为 http 原文）', () => {
    const html = cardHtml(DEC_06_NOON_CST)
    expect(html).toContain('去打印京考准考证')
    expect(html).toContain('去打印教资面试准考证')
    expect(html).toContain(`href="${safeHref(JINGKAO_APPLY_URL)}"`)
    expect(html).toContain(`href="${safeHref(JIAOSHI_MIANSHI_URL)}"`)
    expect(JINGKAO_APPLY_URL).toBe('http://rsj.beijing.gov.cn/bm/ztzl/gwy/')
    expect(JIAOSHI_MIANSHI_URL).toBe('https://ntce.neea.edu.cn')
    expect(html.match(/<a /g)?.length).toBe(2)
    expect(html).toContain('target="_blank"')
    expect(html).toContain('rel="noopener noreferrer"')
  })

  it('最晚行动日是「建议」口径，不是官方截止；教资不写全国统一 16:00', () => {
    const html = cardHtml(DEC_06_NOON_CST)
    const text = textOf(html)
    expect(text).toContain('建议 12-05 前打印')
    expect(text).toContain('12-05 场的考生建议 12-04 前打印')
    expect(text).toContain('北京 11-30 10:00 – 12-06 16:00，各省以本省公告为准')
    // C1：关键日期与「各省以本省公告为准」须加粗，不埋在括号同色文本里
    expect(html).toContain('<strong>各省以本省公告为准</strong>')
    expect(html).toContain('<strong>12-05</strong>')
    expect(html).toContain('<strong>12-04</strong>')
    expect(html).not.toContain('全国 16:00')
    expect(html).not.toContain('全国截止')
    expect(html).not.toContain('16:00 全国')
    expect(html).not.toContain('16:00 截止')
  })
})

describe('C8 挂载：/exam 页 hero 与倒计时 section 之间独立挂载', () => {
  it('page.tsx 在 hero 后、倒计时 section 前挂载 WeekendDualExamCard', () => {
    const page = read('src/app/exam/page.tsx')
    expect(page).toContain(
      "import { WeekendDualExamCard } from '@/components/weekend-dual-exam-card'",
    )
    expect(page).toContain('<WeekendDualExamCard />')
    const mountAt = page.indexOf('<WeekendDualExamCard />')
    const countdownAt = page.indexOf('倒计时卡 + 时间轴')
    const heroEndAt = page.lastIndexOf('</div>', countdownAt)
    expect(mountAt).toBeGreaterThan(heroEndAt)
    expect(mountAt).toBeLessThan(countdownAt)
  })
})
