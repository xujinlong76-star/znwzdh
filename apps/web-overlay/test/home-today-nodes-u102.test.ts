/**
 * U-102 今日提醒横幅（裁剪版）：纯函数层测试（A1 / A2 / A5 纯函数部分 / A6）。
 *
 * todayNodes 的判定口径（实际三段口径：单日 `today` + 窗口末日 `endsToday`
 * + 窗口首日 `startsToday`，仅当本场当天无更直接今日节点时）：
 *  - 单日节点当天（kind `today`）：examNodeStatus === 'today'；
 *  - 多日窗口末日当天（kind `endsToday`）：status 为 active 且 endISO 就是今天（「今日截止」，
 *    如京考报名、文职缴费在 11-18）——只按自然日判，不新造时刻门控；
 *  - 多日窗口首日当天（kind `startsToday`）：status 为 active 且 startISO 就是今天，但只在
 *    本场考试当天没有更直接的今日节点（today / endsToday）时才收录
 *    （如江西成绩复核在 11-19；新疆成绩复核在 11-18 不收——成考当天
 *    已有三省查询三个今日节点，复核进接续区，不抢今日行）；
 *  - estimated 节点永不进今日集合（A2）。
 * 抑制规则（startsToday 仅当本场无 today / endsToday 时收录）是 11-18「恰好 7 项」的
 * 承重条件：若无该抑制，新疆成绩复核与江苏成绩复核会在 11-18 各多收 1 项，变成 9 项。
 * 11-18 恰好 7 项，11-19 海南成绩查询 + 天津成绩复核 + 上海自考成绩查询 3 项，11-20 不含浙江成绩查询。
 * 接续节点（A5）与今日节点都取自节点数据，不写死日期、不新造节点。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  EXAMS,
  todayFollowUpNodes,
  todayNodes,
} from '../src/lib/exam-calendar'
import {
  EMPTY_MY_EXAMS,
  toggleFollow,
  toggleNodeCheck,
  type MyExamsState,
} from '../src/lib/my-exams'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')

/** 2026-11-18 08:00 北京时间（UTC 午夜）：成考三省查分日、京考报名与文职缴费末日 */
const NOV_18_0800_CST = Date.UTC(2026, 10, 18, 0, 0, 0)
/** 2026-11-19 08:00 北京时间：江西成绩复核首日 */
const NOV_19_0800_CST = Date.UTC(2026, 10, 19, 0, 0, 0)
/** 2026-11-20 08:00 北京时间：浙江成绩查询预计日、广东成绩复核日 */
const NOV_20_0800_CST = Date.UTC(2026, 10, 20, 0, 0, 0)
/** 2026-11-25 08:00 北京时间：浙江成绩查询预计日已过，仍是 estimated */
const NOV_25_0800_CST = Date.UTC(2026, 10, 25, 0, 0, 0)

const labels = (items: { node: { label: string } }[]) => items.map((i) => i.node.label)

describe('A1：todayNodes（11-18 恰好 7 项，11-19 海南成绩查询 + 天津成绩复核 + 上海自考成绩查询 3 项）', () => {
  it('11-18 返回恰好 7 项：三省成绩查询 + 京考报名 + 文职缴费 + 江苏成绩查询 + 广东成绩查询（自考）', () => {
    const items = todayNodes(NOV_18_0800_CST)
    expect(items).toHaveLength(7)
    expect([...labels(items)].sort()).toEqual(
      ['江西成绩查询', '广东成绩查询', '新疆成绩查询', '报名', '缴费', '成绩查询', '成绩查询'].sort(),
    )
    // 两个「成绩查询」label（江苏 10:00 无 url vs 广东自考 15:00 有 url）：必须按
    // ${exam.id}:${node.label} 建键，裸 label 键会取到后插入的广东行而变红。
    const byKey = new Map(items.map((i) => [`${i.exam.id}:${i.node.label}`, i]))
    expect(byKey.get('chengkao:江西成绩查询')?.exam.id).toBe('chengkao')
    expect(byKey.get('chengkao:广东成绩查询')?.exam.id).toBe('chengkao')
    expect(byKey.get('chengkao:新疆成绩查询')?.exam.id).toBe('chengkao')
    expect(byKey.get('jingkao:报名')?.exam.id).toBe('jingkao')
    expect(byKey.get('jundui-wenzhi:缴费')?.exam.id).toBe('jundui-wenzhi')
    expect(byKey.get('jiangsu-zikao:成绩查询')?.exam.id).toBe('jiangsu-zikao')
    expect(byKey.get('guangdong-zikao:成绩查询')?.exam.id).toBe('guangdong-zikao')
  })

  it('11-18 三省查询与江苏查询是单日 today，京考报名与文职缴费是窗口末日 endsToday', () => {
    const items = todayNodes(NOV_18_0800_CST)
    const byKey = new Map(items.map((i) => [`${i.exam.id}:${i.node.label}`, i]))
    expect(byKey.get('chengkao:江西成绩查询')?.kind).toBe('today')
    expect(byKey.get('chengkao:广东成绩查询')?.kind).toBe('today')
    expect(byKey.get('chengkao:新疆成绩查询')?.kind).toBe('today')
    expect(byKey.get('jiangsu-zikao:成绩查询')?.kind).toBe('today')
    expect(byKey.get('guangdong-zikao:成绩查询')?.kind).toBe('today')
    expect(byKey.get('jingkao:报名')?.kind).toBe('endsToday')
    expect(byKey.get('jundui-wenzhi:缴费')?.kind).toBe('endsToday')
  })

  it('11-18 新疆成绩复核与江苏成绩复核不进今日行（本场当天已有今日节点，复核进接续区）', () => {
    expect(labels(todayNodes(NOV_18_0800_CST))).not.toContain('新疆成绩复核')
    expect(labels(todayNodes(NOV_18_0800_CST))).not.toContain('成绩复核')
  })

  it('11-19 江西成绩复核与山西成绩复核不进今日行（成考当天已有海南今日节点，复核进接续区）', () => {
    expect(labels(todayNodes(NOV_19_0800_CST))).not.toContain('江西成绩复核')
    expect(labels(todayFollowUpNodes(NOV_19_0800_CST))).toContain('江西成绩复核')
    // U-160：山西成绩复核 11-19→11-20 多日窗口，首日 startsToday 同样被海南
    // 直接节点抑制，不进今日行、退入接续区（与江西复核同款抑制）
    expect(labels(todayNodes(NOV_19_0800_CST))).not.toContain('山西成绩复核')
    expect(labels(todayFollowUpNodes(NOV_19_0800_CST))).toContain('山西成绩复核')
  })

  it('11-19 不再含 11-18 的 7 项，含海南成绩查询（单日 today）、天津成绩复核（单日 today，U-162）与上海自考成绩查询（多日窗口首日 startsToday）；江西成绩复核退接续区', () => {
    const items = todayNodes(NOV_19_0800_CST)
    expect(items).toHaveLength(3)
    const byKey = new Map(items.map((i) => [`${i.exam.id}:${i.node.label}`, i]))
    expect(byKey.get('chengkao:海南成绩查询')?.exam.id).toBe('chengkao')
    expect(byKey.get('chengkao:海南成绩查询')?.kind).toBe('today')
    expect(byKey.get('chengkao:海南成绩查询')?.node.url).toBeUndefined()
    // U-162：天津单日节点是成考当天的直接节点（与海南同款），不受抑制、进今日行
    expect(byKey.get('chengkao:天津成绩复核')?.exam.id).toBe('chengkao')
    expect(byKey.get('chengkao:天津成绩复核')?.kind).toBe('today')
    expect(byKey.get('chengkao:天津成绩复核')?.node.url).toBeUndefined()
    expect(byKey.get('shanghai-zikao:成绩查询')?.exam.id).toBe('shanghai-zikao')
    expect(byKey.get('shanghai-zikao:成绩查询')?.kind).toBe('startsToday')
    // U-164 抑制规则：海南单日节点是成考当天的直接节点，江西成绩复核
    // （startsToday）退出今日行、退入接续区
    expect(labels(items)).not.toContain('江西成绩复核')
    expect(labels(todayFollowUpNodes(NOV_19_0800_CST))).toContain('江西成绩复核')
    // 上海查分是多日窗口（11-19–12-18），不是单日 today；'成绩查询' label 口径
    // 一次覆盖江苏与广东自考两行，上海行也叫「成绩查询」，须按 exam.id 建键区分
    for (const gone of ['江西成绩查询', '广东成绩查询', '新疆成绩查询', '报名', '缴费']) {
      expect(labels(items)).not.toContain(gone)
    }
  })

  it('今日节点只复用 examNodeStatus 的日期口径，不新造时刻门控函数、不给 ExamNode 加时刻字段', () => {
    expect(todayNodes.toString()).not.toContain('getHours')
    expect(todayNodes.toString()).not.toContain('getMinutes')
    expect(todayNodes.toString()).not.toContain('18:00')
    expect(todayFollowUpNodes.toString()).not.toContain('getHours')
    // exam-calendar.ts:454-456 一带「不新造时刻门控函数」的决策原样保留
    expect(read('src/lib/exam-calendar.ts')).toContain('不新造时刻门控函数')
    const iface = read('src/lib/exam-calendar.ts').split('export interface ExamNode {')[1]!
    const ifaceBody = iface.split('\n}')[0]!
    expect(ifaceBody).toContain('label: string')
    expect(ifaceBody).toContain('detail: string')
    expect(ifaceBody).toContain('startISO: string')
    expect(ifaceBody).toContain('endISO: string')
    expect(ifaceBody).toContain('estimated?: boolean')
    expect(ifaceBody).not.toMatch(/hour|minute|deadline|cutoff/i)
  })
})

describe('A2：estimated 节点永不进今日集合', () => {
  it('浙江成绩查询 estimated:true，11-18 / 11-19 / 11-20 / 11-25 哪天都不出现', () => {
    for (const now of [NOV_18_0800_CST, NOV_19_0800_CST, NOV_20_0800_CST, NOV_25_0800_CST]) {
      expect(labels(todayNodes(now))).not.toContain('浙江成绩查询')
    }
    const zhejiang = EXAMS.find((e) => e.id === 'chengkao')!.nodes.find(
      (n) => n.label === '浙江成绩查询',
    )!
    expect(zhejiang.estimated).toBe(true)
  })

  it('11-20 今日集合只有广东复核（单日）与四省复核（窗口末日）+ 上海自考成绩复核（窗口首日 startsToday），仍无浙江查询', () => {
    const items = todayNodes(NOV_20_0800_CST)
    expect([...labels(items)].sort()).toEqual(
      ['广东成绩复核', '江西成绩复核', '新疆成绩复核', '山西成绩复核', '成绩复核', '成绩复核'].sort(),
    )
    // 两行同名「成绩复核」（江苏 endsToday、上海 startsToday）：须按 exam.id 建键，
    // 裸 label 键会撞上（后插入的上海行覆盖江苏行）
    const byKey = new Map(items.map((i) => [`${i.exam.id}:${i.node.label}`, i]))
    expect(byKey.get('jiangsu-zikao:成绩复核')?.kind).toBe('endsToday')
    expect(byKey.get('shanghai-zikao:成绩复核')?.kind).toBe('startsToday')
    expect(byKey.get('chengkao:广东成绩复核')?.kind).toBe('today')
    expect(byKey.get('chengkao:江西成绩复核')?.kind).toBe('endsToday')
    expect(byKey.get('chengkao:新疆成绩复核')?.kind).toBe('endsToday')
    // U-160：山西复核末日 endsToday 第一遍不抑制，进今日行（与江西/新疆复核同款）
    expect(byKey.get('chengkao:山西成绩复核')?.kind).toBe('endsToday')
  })
})

describe('A5 纯函数：接续节点取自节点数据（文职 / 京考）', () => {
  it('11-18 文职接续恰好是准考证打印 + 全军统一笔试，京考接续恰好是缴费 + 准考证打印 + 公安 + 公共科目', () => {
    const ups = todayFollowUpNodes(NOV_18_0800_CST)
    const jundui = ups.filter((u) => u.exam.id === 'jundui-wenzhi')
    const jingkao = ups.filter((u) => u.exam.id === 'jingkao')
    expect(jundui.map((u) => u.node.label)).toEqual(['准考证打印', '全军统一笔试'])
    expect(jingkao.map((u) => u.node.label)).toEqual([
      '缴费',
      '准考证打印',
      '公安专业科目笔试',
      '公共科目笔试',
    ])
  })

  it('接续节点 detail 原文即含接续日期（文职准考证 12-07–13 + 笔试 12-13、京考准考证 12-01–06 + 笔试 12-06）', () => {
    const ups = todayFollowUpNodes(NOV_18_0800_CST)
    const byKey = new Map(ups.map((u) => [`${u.exam.id}:${u.node.label}`, u.node]))
    expect(byKey.get('jundui-wenzhi:准考证打印')?.detail).toContain('12 月 7 日 9:00 至 12 月 13 日 14:00')
    expect(byKey.get('jundui-wenzhi:全军统一笔试')?.detail).toContain('12 月 13 日')
    expect(byKey.get('jingkao:准考证打印')?.detail).toContain('12 月 1 日 9:00 至 12 月 6 日 16:30')
    expect(byKey.get('jingkao:公共科目笔试')?.detail).toContain('12 月 6 日')
  })

  it('「京考缴费 11-21–23」出现（接续区）：京考接续含缴费节点，全部接续节点仍是 EXAMS 数据原节点', () => {
    const ups = todayFollowUpNodes(NOV_18_0800_CST)
    expect(ups.filter((u) => u.exam.id === 'jingkao').map((u) => u.node.label)).toContain('缴费')
    const dataNodes = new Set(EXAMS.flatMap((e) => e.nodes))
    for (const u of ups) expect(dataNodes.has(u.node)).toBe(true)
  })

  it('成考接续含四省复核、海南成绩查询、天津成绩复核、浙江志愿确认与天津成绩复核结果查询，不含 estimated 的浙江成绩查询', () => {
    const ups = todayFollowUpNodes(NOV_18_0800_CST)
    const chengkao = ups.filter((u) => u.exam.id === 'chengkao').map((u) => u.node.label)
    // U-164：海南成绩查询 11-19 即将开通，11-18 当天已可办（upcoming），成考已有今日节点，
    // 故进接续区；U-160：山西成绩复核 11-19 开启，11-18 当天同样已可办（upcoming）进接续区。
    // U-162：天津成绩复核 11-19 单日，11-18 当天同样已可办（upcoming）进接续区。
    // U-279：天津成绩复核结果查询 11-25 开启，11-18 当天同样已可办（upcoming）进接续区。
    // 按 startISO 排：新疆 11-18、江西/山西/海南/天津 11-19（数组序）、广东 11-20、浙江与天津结果查询 11-25（数组序，浙江在前）。
    expect(chengkao).toEqual(['新疆成绩复核', '江西成绩复核', '山西成绩复核', '海南成绩查询', '天津成绩复核', '广东成绩复核', '浙江志愿确认', '天津成绩复核结果查询'])
  })
})

describe('A6：U-106 回归（11-18 成考可关注、可勾选三省查分）', () => {
  it('11-18 未关注成考可关注：统考已结束但三省查分节点当天仍可办', () => {
    const on = toggleFollow(EMPTY_MY_EXAMS, 'chengkao', NOV_18_0800_CST)
    expect(on.followed).toEqual(['chengkao'])
  })

  it('关注后三省查分节点逐个可勾选', () => {
    let state: MyExamsState = { followed: ['chengkao'], checked: {} }
    for (const label of ['江西成绩查询', '广东成绩查询', '新疆成绩查询']) {
      state = toggleNodeCheck(state, 'chengkao', label, NOV_18_0800_CST)
    }
    expect(state.checked).toEqual({
      chengkao: ['江西成绩查询', '广东成绩查询', '新疆成绩查询'],
    })
  })

  it('跟踪岛 disabled 口径（N1：仅剩 published 节点时仍可关注/勾选，见 my-exam-tracker.tsx:126,171）', () => {
    const island = read('src/app/exam/my-exam-tracker.tsx')
    expect(island).toContain(
      'disabled={storageBlocked !== null || (ended && !hasPendingNodes && !hasPublished && !followed)}',
    )
    expect(island).toContain('disabled={ended && !hasPendingNodes && !hasPublished}')
  })
})

describe('A7 源码守卫：不新增第三条带，今日中心小窗收纳四条内容（U-358 懒加载）', () => {
  const page = read('src/app/page.tsx')

  // U-358：首页考试面仍为两处（今日区内新增行 + 考试条），挂载点由 page.tsx
  // todaySlots 移到导航中心 dynamic(ssr:false) 懒加载；不新增条带组件挂载。
  it('首页考试面仍为两处：HomeTodayZone 内新增行 + HomeExamStrip，不新增条带组件挂载', () => {
    expect(page).not.toContain('<HomeTodayZone />')
    expect(page).not.toContain('<HomeExamStrip />')
    const nav = read('src/components/navigation-content.tsx')
    expect(nav.match(/<TodayZoneContent \/>/g)?.length).toBe(1)
    expect(nav.match(/<ExamStripContent \/>/g)?.length).toBe(1)
    expect(page).not.toContain('TodayBanner')
    expect(page).not.toContain('today-banner')
    expect(page).not.toContain('HomeTodayBanner')
  })

  it('今日中心小窗收纳原有四条内容（dynamic 懒加载），不额外在正文上方堆叠条带', () => {
    expect(page).not.toContain('todaySlots={{')
    const nav = read('src/components/navigation-content.tsx')
    const dialog = nav.indexOf('<TodayCenterDialog')
    expect(dialog).toBeGreaterThan(-1)
    const todayAt = nav.indexOf('todayContent={<TodayZoneContent />}', dialog)
    const briefAt = nav.indexOf('briefContent={<BriefStripContent />}', dialog)
    const examAt = nav.indexOf('examContent={<ExamStripContent />}', dialog)
    const handoffAt = nav.indexOf('<HandoffCardWithCloudContent />', dialog)
    const streakAt = nav.indexOf('<StreakBarContent />', dialog)
    expect(todayAt).toBeGreaterThan(dialog)
    expect(briefAt).toBeGreaterThan(todayAt)
    expect(examAt).toBeGreaterThan(briefAt)
    expect(handoffAt).toBeGreaterThan(examAt)
    expect(streakAt).toBeGreaterThan(handoffAt)
  })

  it('今日区不新增条带组件导出：只导出 HomeTodayZone 一个组件', () => {
    const zone = read('src/components/home-today-zone.tsx')
    expect(zone).toContain('export function HomeTodayZone')
    expect(zone.match(/export function /g)?.length).toBe(1)
  })
})
