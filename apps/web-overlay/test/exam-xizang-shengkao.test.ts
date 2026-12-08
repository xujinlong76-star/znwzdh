/**
 * 西藏省考红线测试（2026-12-08 进化 441 轮）：
 *  - 2027 年度西藏自治区高校毕业生公开考录公务员，计划考录 437 人，
 *    公告 2026-12-03 发布（首发西藏组工微信公众号）；西藏单独招考，
 *    不与 12 月 6 日多省省考同日；
 *  - 报名 2026-12-07 09:30–12-11 18:00（全国人事考试服务平台
 *    http://zp.cpta.com.cn，XIZANG_SHENGKAO_APPLY_URL）；
 *    准考证打印 12-24 09:30–12-26 18:00；公共科目笔试 12-26
 *    （行测 09:30–11:30、申论 14:30–17:00），公安专业科目 12-27
 *    09:30–11:30（仅公安机关人民警察职位）；人社厅官网
 *    http://hrss.xizang.gov.cn（XIZANG_SHENGKAO_NOTICE_URL），
 *    只挂首页，公告深链未定位、不编；
 *  - 成绩节点不收：官方未给确切日，按「无确切日 + 无可信占位日 = 不收」。
 */
import { describe, expect, it } from 'vitest'
import {
  EXAMS,
  XIZANG_SHENGKAO_APPLY_URL,
  XIZANG_SHENGKAO_NOTICE_URL,
  admissionReminderFor,
  examNodeStatus,
  isNodeActionable,
  nextExamNode,
  todayNodes,
} from '../src/lib/exam-calendar'

/** 北京时间 2026-12-08 13:22（UTC 12-08 05:22）：报名进行中 */
const DEC_08_1322_CST = Date.UTC(2026, 11, 8, 5, 22, 0)
/** 北京时间 2026-12-11 18:00（UTC 12-11 10:00）：报名截止整点 */
const DEC_11_1800_CST = Date.UTC(2026, 11, 11, 10, 0, 0)
/** 北京时间 2026-12-12 08:00（UTC 12-12 00:00）：报名截止后 */
const DEC_12_0800_CST = Date.UTC(2026, 11, 12, 0, 0, 0)
/** 北京时间 2026-12-26 08:00（UTC 12-26 00:00）：公共科目笔试当天 */
const DEC_26_0800_CST = Date.UTC(2026, 11, 26, 0, 0, 0)
/** 北京时间 2026-12-27 08:00（UTC 12-27 00:00）：公安专业科目当天 */
const DEC_27_0800_CST = Date.UTC(2026, 11, 27, 0, 0, 0)

const xizang = EXAMS.find((e) => e.id === 'xizang-shengkao')!

describe('西藏省考条目数据', () => {
  it('条目字段与考试窗口：12-26–12-27，短名西藏省考', () => {
    expect(xizang.name).toBe('2027 年度西藏自治区高校毕业生公开考录公务员')
    expect(xizang.shortName).toBe('西藏省考')
    expect(xizang.tagline).toBe('报名 12 月 7–11 日 · 笔试 12 月 26–27 日')
    expect(xizang.examDateLabel).toBe('12 月 26–27 日')
    expect(xizang.startISO).toBe('2026-12-26')
    expect(xizang.endISO).toBe('2026-12-27')
    expect(xizang.firstExamDayISO).toBeUndefined()
    expect(xizang.note).toBe('西藏单独招考，不与 12 月 6 日多省省考同日；考区一经选定不允许更改（区内 7 个＋区外 5 个）。')
  })

  it('恰好四个节点：报名、准考证打印、公共科目笔试、公安专业科目笔试，无成绩节点', () => {
    expect(xizang.nodes.map((n) => n.label)).toEqual(['报名', '准考证打印', '公共科目笔试', '公安专业科目笔试'])
    expect(xizang.nodes.map((n) => [n.startISO, n.endISO])).toEqual([
      ['2026-12-07', '2026-12-11'],
      ['2026-12-24', '2026-12-26'],
      ['2026-12-26', '2026-12-26'],
      ['2026-12-27', '2026-12-27'],
    ])
  })

  it('报名节点：窗口、免收报名费、12-10 12:00 后不显示确认人数、挂报名站', () => {
    const apply = xizang.nodes[0]
    expect(apply.detail).toBe(
      '12 月 7 日 9:30 至 12 月 11 日 18:00，登录全国人事考试服务平台报名；12 月 10 日 12:00 后不再显示各职位确认报名人数；免收报名费',
    )
    expect(apply.url).toBe(XIZANG_SHENGKAO_APPLY_URL)
    expect(apply.url).toBe('http://zp.cpta.com.cn')
  })

  it('准考证打印节点：窗口与自行下载打印，挂报名站', () => {
    const admit = xizang.nodes[1]
    expect(admit.detail).toBe(
      '12 月 24 日 9:30 至 12 月 26 日 18:00，通过资格审查后登录报名网站自行下载打印准考证',
    )
    expect(admit.url).toBe(XIZANG_SHENGKAO_APPLY_URL)
  })

  it('笔试节点：公共科目行测/申论时段、公安专业科目仅公安职位，挂人社厅官网', () => {
    const written = xizang.nodes[2]
    expect(written.detail).toBe('12 月 26 日：行测 9:30–11:30，申论 14:30–17:00')
    expect(written.url).toBe(XIZANG_SHENGKAO_NOTICE_URL)
    expect(written.url).toBe('http://hrss.xizang.gov.cn')
    const police = xizang.nodes[3]
    expect(police.detail).toBe('12 月 27 日 9:30–11:30（仅公安机关人民警察职位）')
    expect(police.url).toBe(XIZANG_SHENGKAO_NOTICE_URL)
  })

  it('常量只挂已核实首页：报名站 http 协议与公告原文一致，人社厅不挂未定位的深链', () => {
    expect(XIZANG_SHENGKAO_APPLY_URL).toBe('http://zp.cpta.com.cn')
    expect(XIZANG_SHENGKAO_NOTICE_URL).toBe('http://hrss.xizang.gov.cn')
    for (const node of xizang.nodes) {
      expect(node.url).not.toContain('xzgwy.appms.cn')
    }
  })
})

describe('西藏省考节点状态流转（北京时间）', () => {
  it('报名进行中：12-08 下一步是报名，报名节点 active、准考证节点 upcoming', () => {
    expect(nextExamNode(xizang, DEC_08_1322_CST)?.label).toBe('报名')
    expect(examNodeStatus(xizang.nodes[0], DEC_08_1322_CST)).toBe('active')
    expect(examNodeStatus(xizang.nodes[1], DEC_08_1322_CST)).toBe('upcoming')
  })

  it('报名截止后：12-12 报名 done，下一步切到准考证打印', () => {
    expect(examNodeStatus(xizang.nodes[0], DEC_12_0800_CST)).toBe('done')
    expect(isNodeActionable(xizang.nodes[0], xizang, DEC_12_0800_CST)).toBe(false)
    expect(nextExamNode(xizang, DEC_12_0800_CST)?.label).toBe('准考证打印')
  })

  it('笔试当天：12-26 公共科目 today 且进今日行，12-27 公安专业科目 today', () => {
    expect(examNodeStatus(xizang.nodes[2], DEC_26_0800_CST)).toBe('today')
    expect(todayNodes(DEC_26_0800_CST).some((i) => i.exam.id === 'xizang-shengkao' && i.node.label === '公共科目笔试')).toBe(true)
    expect(examNodeStatus(xizang.nodes[3], DEC_27_0800_CST)).toBe('today')
    expect(todayNodes(DEC_27_0800_CST).some((i) => i.exam.id === 'xizang-shengkao' && i.node.label === '公安专业科目笔试')).toBe(true)
  })

  it('报名截止整点 12-11 18:00 仍可办（当日含当日有效），次日翻 done', () => {
    expect(examNodeStatus(xizang.nodes[0], DEC_11_1800_CST)).toBe('active')
    expect(examNodeStatus(xizang.nodes[0], DEC_12_0800_CST)).toBe('done')
  })
})

describe('西藏省考无准考证提醒档位（不走 admissionReminderFor）', () => {
  it('任何时刻都不返回提醒：报名期与笔试期均为 null', () => {
    expect(admissionReminderFor(xizang, DEC_08_1322_CST)).toBeNull()
    expect(admissionReminderFor(xizang, DEC_26_0800_CST)).toBeNull()
  })
})
