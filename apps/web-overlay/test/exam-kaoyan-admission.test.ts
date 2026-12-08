/**
 * 考研准考证下载提醒红线测试（2026-12-02 进化轮）：
 *  - 门控只按北京时间翻：12-01–12-07 倒计时、12-08 预热、12-09–12-18 已开放、
 *    12-19–12-20 末班（初试期间仍可下载、补打），12-01 之前与 12-21 0:00 之后一律不显示；
 *  - 只有考研在 12 月窗口内有提醒，国考 11-29 15:00 后仍为 null，其余考试任何时刻都返回 null；
 *  - 口径：研招网全国表述只有「考前 10 天左右」，12 月 9 日是推算日不是官宣日，
 *    文案全程写「预计」，不写「12 月 9 日一定开通」；窗口尾端 12 月 20 日来自报考点公告口径；
 *  - 入口只挂研招网根域名 https://yz.chsi.com.cn（KAOYAN_ADMISSION_URL 常量），
 *    准考证下载深链未核实，不编、不挂；提醒组件与页面不写死域名，外链一律过 safeHref。
 */
import { describe, expect, it } from 'vitest'
import {
  EXAMS,
  KAOYAN_ADMISSION_URL,
  admissionReminderFor,
  examNodeStatus,
  isNodeActionable,
  kaoyanAdmissionPhase,
  nextExamNode,
  todayNodes,
} from '../src/lib/exam-calendar'

/** 北京时间 2026-11-30 08:00（UTC 11-30 00:00）：倒计时开始前一天 */
const NOV_30_0800_CST = Date.UTC(2026, 10, 30, 0, 0, 0)
/** 北京时间 2026-12-01 00:00（UTC 11-30 16:00）：倒计时开始 */
const DEC_01_0000_CST = Date.UTC(2026, 10, 30, 16, 0, 0)
/** 北京时间 2026-12-01 12:00（UTC 12-01 04:00）：距预计开通 8 天 */
const DEC_01_NOON_CST = Date.UTC(2026, 11, 1, 4, 0, 0)
/** 北京时间 2026-12-07 12:00（UTC 12-07 04:00）：距预计开通 2 天 */
const DEC_07_NOON_CST = Date.UTC(2026, 11, 7, 4, 0, 0)
/** 北京时间 2026-12-08 00:00（UTC 12-07 16:00）：预热开始 */
const DEC_08_0000_CST = Date.UTC(2026, 11, 7, 16, 0, 0)
/** 北京时间 2026-12-08 23:59 */
const DEC_08_2359_CST = Date.UTC(2026, 11, 8, 15, 59, 0)
/** 北京时间 2026-12-09 00:00（UTC 12-08 16:00）：预计开通 */
const DEC_09_0000_CST = Date.UTC(2026, 11, 8, 16, 0, 0)
/** 北京时间 2026-12-09 12:00（UTC 12-09 04:00）：开放期 */
const DEC_09_NOON_CST = Date.UTC(2026, 11, 9, 4, 0, 0)
/** 北京时间 2026-12-18 23:59 */
const DEC_18_2359_CST = Date.UTC(2026, 11, 18, 15, 59, 0)
/** 北京时间 2026-12-19 00:00（UTC 12-18 16:00）：初试首日，末班开始 */
const DEC_19_0000_CST = Date.UTC(2026, 11, 18, 16, 0, 0)
/** 北京时间 2026-12-20 23:59 */
const DEC_20_2359_CST = Date.UTC(2026, 11, 20, 15, 59, 0)
/** 北京时间 2026-12-21 00:00（UTC 12-20 16:00）：提醒下线 */
const DEC_21_0000_CST = Date.UTC(2026, 11, 20, 16, 0, 0)

const kaoyan = EXAMS.find((e) => e.id === 'kaoyan')!
const guokao = EXAMS.find((e) => e.id === 'guokao')!
const admitNode = kaoyan.nodes.find((n) => n.label === '准考证下载')!

describe('kaoyanAdmissionPhase（北京时间门控）', () => {
  it('12-01–12-07 倒计时、12-08 预热、12-09–12-18 已开放、12-19–12-20 末班，之外不显示', () => {
    expect(kaoyanAdmissionPhase(DEC_01_NOON_CST)).toBe('countdown')
    expect(kaoyanAdmissionPhase(DEC_07_NOON_CST)).toBe('countdown')
    expect(kaoyanAdmissionPhase(DEC_08_0000_CST)).toBe('warmup')
    expect(kaoyanAdmissionPhase(DEC_08_2359_CST)).toBe('warmup')
    expect(kaoyanAdmissionPhase(DEC_09_0000_CST)).toBe('open')
    expect(kaoyanAdmissionPhase(DEC_18_2359_CST)).toBe('open')
    expect(kaoyanAdmissionPhase(DEC_19_0000_CST)).toBe('last-call')
    expect(kaoyanAdmissionPhase(DEC_20_2359_CST)).toBe('last-call')
  })

  it('12-01 之前仍不显示：11-30 为 null，12-01 0 点整进入倒计时', () => {
    expect(kaoyanAdmissionPhase(NOV_30_0800_CST)).toBeNull()
    expect(kaoyanAdmissionPhase(DEC_01_0000_CST)).toBe('countdown')
  })

  it('12-09 午夜边界：12-08 23:59 仍是预热，12-09 0 点整翻为已开放', () => {
    expect(kaoyanAdmissionPhase(DEC_08_2359_CST)).toBe('warmup')
    expect(kaoyanAdmissionPhase(DEC_09_0000_CST)).toBe('open')
  })

  it('12-21 0 点整下线，之前一分钟仍在末班', () => {
    expect(kaoyanAdmissionPhase(DEC_21_0000_CST)).toBeNull()
    expect(kaoyanAdmissionPhase(DEC_20_2359_CST)).toBe('last-call')
  })
})

describe('admissionReminderFor（考研四档）', () => {
  it('窗口内返回四档文案：倒计时说距预计开通、预热说明天预计开通、开放期说预计已开通、末班说仍可下载补打', () => {
    const countdown = admissionReminderFor(kaoyan, DEC_01_NOON_CST)!
    expect(countdown.phase).toBe('countdown')
    expect(countdown.stripLine).toContain('距预计开通 8 天')
    const warmup = admissionReminderFor(kaoyan, DEC_08_0000_CST)!
    expect(warmup.phase).toBe('warmup')
    expect(warmup.stripLine).toContain('明天预计开通')
    const open = admissionReminderFor(kaoyan, DEC_09_0000_CST)!
    expect(open.phase).toBe('open')
    expect(open.stripLine).toContain('预计已开通下载')
    const last = admissionReminderFor(kaoyan, DEC_19_0000_CST)!
    expect(last.phase).toBe('last-call')
    expect(last.stripLine).toContain('末班提醒')
    expect(last.stripLine).toContain('仍可下载、补打')
    expect(last.cardLine).toContain('仍可下载、补打')
  })

  it('倒计时档文案：12-01 距预计开通 8 天、12-07 距预计开通 2 天', () => {
    const early = admissionReminderFor(kaoyan, DEC_01_NOON_CST)!
    expect(early.stripLine).toContain('距预计开通 8 天')
    expect(early.cardLine).toContain('距预计开通 8 天')
    const late = admissionReminderFor(kaoyan, DEC_07_NOON_CST)!
    expect(late.phase).toBe('countdown')
    expect(late.stripLine).toContain('距预计开通 2 天')
    expect(late.cardLine).toContain('距预计开通 2 天')
  })

  it('四档文案都含「预计」与「研招网」，开放期与末班档含「12 月 20 日」', () => {
    for (const t of [DEC_01_NOON_CST, DEC_08_0000_CST, DEC_09_0000_CST, DEC_19_0000_CST]) {
      const r = admissionReminderFor(kaoyan, t)!
      expect(r.stripLine).toContain('预计')
      expect(r.cardLine).toContain('预计')
      expect(r.stripLine).toContain('研招网')
      expect(r.cardLine).toContain('研招网')
      expect(r.stripLine).not.toContain('一定开通')
      expect(r.cardLine).not.toContain('一定开通')
      // 不出现未核实的准考证下载深链：文案里不许带协议 URL。
      expect(r.stripLine).not.toContain('https://')
      expect(r.cardLine).not.toContain('https://')
      expect(r.cardLine).not.toContain('yzwb/')
    }
    for (const t of [DEC_09_0000_CST, DEC_19_0000_CST]) {
      const r = admissionReminderFor(kaoyan, t)!
      expect(r.stripLine).toContain('12 月 20 日')
      expect(r.cardLine).toContain('12 月 20 日')
    }
  })

  it('四档 card 都含登录与打印准备：网报用户名密码、PDF、A4、多打两份、核对信息、初试日期', () => {
    for (const t of [DEC_01_NOON_CST, DEC_08_0000_CST, DEC_09_0000_CST, DEC_19_0000_CST]) {
      const r = admissionReminderFor(kaoyan, t)!
      expect(r.cardLine).toContain('凭网报用户名和密码登录研招网下载 PDF')
      expect(r.cardLine).toContain('A4 打印')
      expect(r.cardLine).toContain('多打两份备用')
      expect(r.cardLine).toContain('核对姓名、考点、科目')
      expect(r.cardLine).toContain('初试 12 月 19–20 日')
      expect(r.cardLine).toContain('以研招网通知为准')
    }
  })

  it('入口只挂研招网根域名，无门户备用链；标题与主链文案为下载口径', () => {
    expect(KAOYAN_ADMISSION_URL).toBe('https://yz.chsi.com.cn')
    for (const t of [DEC_01_NOON_CST, DEC_08_0000_CST, DEC_09_0000_CST, DEC_19_0000_CST]) {
      const r = admissionReminderFor(kaoyan, t)!
      expect(r.url).toBe('https://yz.chsi.com.cn')
      expect(r.url).toBe(KAOYAN_ADMISSION_URL)
      expect(r).not.toHaveProperty('portalUrl')
      expect(r.slimCardLine).toBeUndefined()
      expect(r.title).toBe('准考证下载提醒')
      expect(r.ctaLabel).toBe('去研招网下载准考证')
    }
  })

  it('窗口外没有提醒：11-30 与 12-21 0 点后为 null', () => {
    expect(admissionReminderFor(kaoyan, NOV_30_0800_CST)).toBeNull()
    expect(admissionReminderFor(kaoyan, DEC_21_0000_CST)).toBeNull()
  })

  it('国考 12 月仍无提醒（11-29 15:00 后已下线），其余考试任何时刻都没有提醒', () => {
    expect(admissionReminderFor(guokao, DEC_09_NOON_CST)).toBeNull()
    for (const exam of EXAMS.filter((e) => e.id !== 'guokao' && e.id !== 'kaoyan')) {
      expect(admissionReminderFor(exam, DEC_09_NOON_CST)).toBeNull()
      expect(admissionReminderFor(exam, DEC_19_0000_CST)).toBeNull()
    }
  })
})

describe('考研准考证节点数据（窗口 12/9–12/20）', () => {
  it('节点补 url、endISO 改为 12-20、estimated 保留、detail 含预计口径', () => {
    expect(admitNode.startISO).toBe('2026-12-09')
    expect(admitNode.endISO).toBe('2026-12-20')
    expect(admitNode.url).toBe(KAOYAN_ADMISSION_URL)
    expect(admitNode.url).toBe('https://yz.chsi.com.cn')
    expect(admitNode.portalUrl).toBeUndefined()
    expect(admitNode.estimated).toBe(true)
    expect(admitNode.detail).toContain('预计 12 月 9 日前后开通')
    expect(admitNode.detail).toContain('下载至 12 月 20 日')
    expect(admitNode.detail).toContain('以研招网通知为准')
  })

  it('预计节点恒为 estimated：12-09 与 12-20 当天都不翻 done，12-09 的下一步仍是准考证下载', () => {
    expect(examNodeStatus(admitNode, DEC_09_NOON_CST)).toBe('estimated')
    expect(examNodeStatus(admitNode, DEC_20_2359_CST)).toBe('estimated')
    expect(nextExamNode(kaoyan, DEC_09_NOON_CST)?.label).toBe('准考证下载')
  })

  it('12-19 起初试开考，准考证下载不再可办，下一步切到初试', () => {
    expect(isNodeActionable(admitNode, kaoyan, DEC_19_0000_CST)).toBe(false)
    expect(nextExamNode(kaoyan, DEC_19_0000_CST)?.label).toBe('初试')
  })

  it('今日行不进考研准考证节点（estimated 节点永不进 todayNodes）', () => {
    const items = todayNodes(DEC_09_NOON_CST)
    expect(items.some((i) => i.exam.id === 'kaoyan' && i.node.label === '准考证下载')).toBe(false)
  })
})
