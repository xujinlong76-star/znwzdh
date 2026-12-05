import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ADMISSION_LINK_NOTES,
  ADMISSION_TROUBLESHOOT_DATE,
  ADMISSION_TROUBLESHOOT_PIN_MS,
  admissionTroubleshootRows,
  isAdmissionTroubleshootPinned,
  isAdmissionTroubleshootVisible,
  JIANGSU_SHENGKAO_ADMISSION_URL,
  JINGKAO_APPLY_URL,
  SHANDONG_SHENGKAO_ADMISSION_URL,
  SICHUAN_SHENGKAO_ADMISSION_URL,
  ZHEJIANG_SHENGKAO_ADMISSION_URL,
  shanghaiMidnightMs,
} from '@/lib/exam-calendar'

/**
 * 准考证打印故障自查卡定向测试（436 轮 W1）：
 * 五处从 EXAMS 节点派生（不硬编码 URL、不新增常量）；12-06 显示、
 * 12-07 下线；截止前 2 小时置顶边界；链接状态标注按 2026-12-05
 * curl 实测写（山东 418、浙江 405、四川 000 未核实）。
 * 12-06 12:00（北京时间）= UTC 04:00；用 UTC 毫秒数构造 nowMs。
 */
const DEC6_UTC = Date.UTC(2026, 11, 6, 0, 0, 0)
const utc = (hh: number, mm = 0) => DEC6_UTC + hh * 3600 * 1000 + mm * 60 * 1000

describe('五处行：顺序 / 时刻 / URL 逐字一致', () => {
  it('五处齐全，按截止时刻升序，四川无时刻列末', () => {
    const rows = admissionTroubleshootRows()
    expect(rows.map((r) => r.title)).toEqual([
      '山东省考 · 准考证打印',
      '江苏省考 · 准考证打印',
      '京考 · 准考证打印',
      '浙江省考 · 准考证打印',
      '四川省考 · 准考证打印',
    ])
    expect(rows[0].deadlineLabel).toBe('12 月 6 日 14:15 截止')
    expect(rows[1].deadlineLabel).toBe('12 月 6 日 15:00 截止')
    expect(rows[2].deadlineLabel).toBe('12 月 6 日 16:30 截止')
    expect(rows[3].deadlineLabel).toBe('12 月 6 日 17:00 截止')
    expect(rows[4].deadlineLabel).toBe('12 月 1 日至 12 月 6 日，公告未写时刻')
    expect(rows[4].deadlineMs).toBeUndefined()
    expect(rows[4].pinMs).toBeUndefined()
  })

  it('五处 URL 与 exam-calendar.ts 常量逐字一致，无硬编码域名', () => {
    const rows = admissionTroubleshootRows()
    expect(rows.map((r) => r.url)).toEqual([
      SHANDONG_SHENGKAO_ADMISSION_URL,
      JIANGSU_SHENGKAO_ADMISSION_URL,
      JINGKAO_APPLY_URL,
      ZHEJIANG_SHENGKAO_ADMISSION_URL,
      SICHUAN_SHENGKAO_ADMISSION_URL,
    ])
    expect(SHANDONG_SHENGKAO_ADMISSION_URL).toBe('https://gwy.sdrsks.org.cn/skbm2027.html')
    expect(JIANGSU_SHENGKAO_ADMISSION_URL).toBe('https://jshrss.jiangsu.gov.cn/col/col57253')
    expect(JINGKAO_APPLY_URL).toBe('http://rsj.beijing.gov.cn/bm/ztzl/gwy/')
    expect(ZHEJIANG_SHENGKAO_ADMISSION_URL).toBe('http://gwy.zjks.gov.cn')
    expect(SICHUAN_SHENGKAO_ADMISSION_URL).toBe(
      'https://www.scpta.com.cn/front/Special/Info/44ad63b224814ead8b066b95b0aa6aff',
    )
  })

  it('PEAK 表时刻与节点 detail 一致（四处有时刻）', () => {
    const rows = admissionTroubleshootRows()
    expect(rows[0].deadlineMs).toBe(shanghaiMidnightMs('2026-12-06') + (14 * 60 + 15) * 60 * 1000)
    expect(rows[1].deadlineMs).toBe(shanghaiMidnightMs('2026-12-06') + (15 * 60 + 0) * 60 * 1000)
    expect(rows[2].deadlineMs).toBe(shanghaiMidnightMs('2026-12-06') + (16 * 60 + 30) * 60 * 1000)
    expect(rows[3].deadlineMs).toBe(shanghaiMidnightMs('2026-12-06') + (17 * 60 + 0) * 60 * 1000)
  })

  it('排除天津 / 广东（公告未写截止）与上海（12-05 已截止）', () => {
    const rows = admissionTroubleshootRows()
    expect(rows.some((r) => r.title.includes('天津'))).toBe(false)
    expect(rows.some((r) => r.title.includes('广东'))).toBe(false)
    expect(rows.some((r) => r.title.includes('上海'))).toBe(false)
    expect(rows).toHaveLength(5)
  })

  it('链接状态标注与 2026-12-05 实测一致：山东反爬、浙江 405、四川未核实', () => {
    expect(ADMISSION_LINK_NOTES['shengkao:山东准考证打印']).toContain('反爬')
    expect(ADMISSION_LINK_NOTES['shengkao:浙江准考证打印']).toContain('405')
    expect(ADMISSION_LINK_NOTES['shengkao:四川准考证打印']).toContain('本站未能直连核实')
    expect(ADMISSION_LINK_NOTES['shengkao:江苏准考证打印']).toContain('已核实可达')
    expect(ADMISSION_LINK_NOTES['jingkao:准考证打印']).toContain('已核实可达')
    const rows = admissionTroubleshootRows()
    expect(rows[0].linkNote).toContain('反爬')
    expect(rows[4].linkNote).toContain('本站未能直连核实')
    expect(rows.some((r) => r.linkNote.includes('已核实可达') && r.title.includes('山东'))).toBe(false)
    expect(rows.some((r) => r.linkNote.includes('已核实可达') && r.title.includes('四川'))).toBe(false)
  })
})

describe('日期门控：仅 12-06 显示，12-07 下线', () => {
  it('12-06 全天可见（北京时间 00:00 / 12:00 / 23:59）', () => {
    expect(isAdmissionTroubleshootVisible(utc(0) - 8 * 3600 * 1000)).toBe(true)
    expect(isAdmissionTroubleshootVisible(utc(12) - 8 * 3600 * 1000)).toBe(true)
    expect(isAdmissionTroubleshootVisible(utc(23, 59) - 8 * 3600 * 1000)).toBe(true)
  })

  it('12-05 与 12-07 均不可见', () => {
    expect(isAdmissionTroubleshootVisible(Date.UTC(2026, 11, 5, 12))).toBe(false)
    expect(isAdmissionTroubleshootVisible(Date.UTC(2026, 11, 7, 0))).toBe(false)
    expect(isAdmissionTroubleshootVisible(Date.UTC(2026, 11, 7, 12))).toBe(false)
  })

  it('显示日常量即 2026-12-06', () => {
    expect(ADMISSION_TROUBLESHOOT_DATE).toBe('2026-12-06')
  })
})

describe('截止前 2 小时置顶边界', () => {
  it('山东 12:15 / 江苏 13:00 / 京考 14:30 / 浙江 15:00 各翻一次（北京时间）', () => {
    const rows = admissionTroubleshootRows()
    const at = (hh: number, mm: number) => utc(hh, mm) - 8 * 3600 * 1000
    // 触发前 1 分钟不置顶，触发时刻置顶
    expect(isAdmissionTroubleshootPinned(rows[0], at(12, 14))).toBe(false)
    expect(isAdmissionTroubleshootPinned(rows[0], at(12, 15))).toBe(true)
    expect(isAdmissionTroubleshootPinned(rows[1], at(12, 59))).toBe(false)
    expect(isAdmissionTroubleshootPinned(rows[1], at(13, 0))).toBe(true)
    expect(isAdmissionTroubleshootPinned(rows[2], at(14, 29))).toBe(false)
    expect(isAdmissionTroubleshootPinned(rows[2], at(14, 30))).toBe(true)
    expect(isAdmissionTroubleshootPinned(rows[3], at(14, 59))).toBe(false)
    expect(isAdmissionTroubleshootPinned(rows[3], at(15, 0))).toBe(true)
    // 已截止不再置顶；四川无时刻永不置顶
    expect(isAdmissionTroubleshootPinned(rows[0], at(14, 15))).toBe(false)
    expect(isAdmissionTroubleshootPinned(rows[4], at(12, 0))).toBe(false)
    expect(isAdmissionTroubleshootPinned(rows[4], at(23, 0))).toBe(false)
  })

  it('置顶触发时刻常量与 PEAK 截止时刻差 2 小时', () => {
    const base = shanghaiMidnightMs('2026-12-06')
    expect(ADMISSION_TROUBLESHOOT_PIN_MS['shengkao:山东准考证打印']).toBe(
      base + (12 * 60 + 15) * 60 * 1000,
    )
    expect(ADMISSION_TROUBLESHOOT_PIN_MS['shengkao:江苏准考证打印']).toBe(
      base + (13 * 60 + 0) * 60 * 1000,
    )
    expect(ADMISSION_TROUBLESHOOT_PIN_MS['jingkao:准考证打印']).toBe(
      base + (14 * 60 + 30) * 60 * 1000,
    )
    expect(ADMISSION_TROUBLESHOOT_PIN_MS['shengkao:浙江准考证打印']).toBe(
      base + (15 * 60 + 0) * 60 * 1000,
    )
    expect(ADMISSION_TROUBLESHOOT_PIN_MS['shengkao:四川准考证打印']).toBeUndefined()
  })
})

describe('文案守卫：不编造电话、不写存疑照片项、不写教资第 6 行', () => {
  const here = dirname(fileURLToPath(import.meta.url))
  const cardSrc = readFileSync(
    join(here, '../src/app/exam/admission-troubleshoot-card.tsx'),
    'utf8',
  )
  const rowsSrc = readFileSync(
    join(here, '../src/components/admission-troubleshoot-rows.tsx'),
    'utf8',
  )
  const pageSrc = readFileSync(join(here, '../src/app/exam/page.tsx'), 'utf8')

  it('自查第 3 项是换电脑 / 换打印机，不含「照片」「白底」「1 寸」', () => {
    expect(cardSrc).toContain('换一台电脑 / 换一台打印机再试')
    expect(cardSrc).not.toContain('照片')
    expect(cardSrc).not.toContain('白底')
    expect(cardSrc).not.toContain('1 寸')
  })

  it('兜底文案是「去官网公告页查招考办联系方式」，不含电话号码', () => {
    expect(cardSrc).toContain('去对应省份公告页查招考办联系方式')
    expect(cardSrc).not.toMatch(/1[3-9]\d{9}/)
    expect(cardSrc).not.toMatch(/0\d{2,3}-\d{7,8}/)
    expect(cardSrc).not.toContain('代打印』。')
    expect(cardSrc).toContain('不要轻信非官方「代打印」')
  })

  it('教资只在脚注提一句，不列第 6 行', () => {
    expect(cardSrc).toContain('教资面试准考证各省窗口不一，北京 16:00 截止')
    expect(cardSrc).not.toContain('教资面试 · 准考证打印')
    expect(admissionTroubleshootRows()).toHaveLength(5)
  })

  it('组件不硬编码 http 域名，外链走 safeHref，按钮 min-h-11、链接可复制', () => {
    expect(rowsSrc).not.toContain('http://')
    expect(rowsSrc).not.toContain('https://')
    expect(rowsSrc).toContain('safeHref')
    expect(rowsSrc).toContain('min-h-11')
    expect(rowsSrc).toContain('select-all')
    expect(rowsSrc).toContain('距截止不足 2 小时')
    expect(cardSrc).toContain('rounded-2xl border border-border bg-card p-5')
  })

  it('/exam 页在倒计时区后挂载自查卡', () => {
    expect(pageSrc).toContain('AdmissionTroubleshootCard')
    // 首次出现是指顶部的 import 行；挂载位置以 JSX 用法为准
    const mountAt = pageSrc.indexOf('<AdmissionTroubleshootCard />')
    expect(mountAt).toBeGreaterThan(0)
    expect(mountAt).toBeGreaterThan(pageSrc.indexOf('exam-countdown-heading'))
    expect(mountAt).toBeLessThan(pageSrc.indexOf('exam-reminders-heading'))
  })
})
