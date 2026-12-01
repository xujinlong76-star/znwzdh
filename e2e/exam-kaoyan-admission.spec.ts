import { test, expect } from '@playwright/test'
import { KAOYAN_ADMISSION_URL } from '../apps/web-overlay/src/lib/exam-calendar'

/**
 * 考研 12/9 准考证下载提醒 E2E（2026-12-02 进化轮）：
 *  - 时钟 mock 到 12-09 12:00（北京时间）：/exam 考研卡片内出现提醒块，
 *    含「去研招网下载准考证」链接（href 研招网根域名），跟踪器行文案同款；
 *  - 时钟 mock 到 11-30：提醒不出现；12-21 0:00 起提醒消失。
 * 只验本站渲染与链接目标，不点出站外（不做研招网表单操作）。
 * 时钟用 page.clock.install 在 goto 前固定：提醒岛挂载时按 Date.now()
 * 算门控，服务端直出不参与门控判定。
 */

const KAOYAN_CARD = '2027 年全国硕士研究生招生考试'

test.describe('考研准考证下载提醒', () => {
  test('12-09 开放期：考研卡片提醒块在场，链接指向研招网', async ({ page }) => {
    // 北京时间 12-09 12:00 = UTC 12-09 04:00。
    await page.clock.install({ time: new Date('2026-12-09T04:00:00Z') })
    await page.goto('/exam')
    const card = page.getByRole('article', { name: KAOYAN_CARD })
    await expect(card.getByText('准考证下载提醒')).toBeVisible()
    const link = card.getByRole('link', { name: '去研招网下载准考证', exact: true })
    await expect(link).toBeVisible()
    await expect(link).toHaveAttribute('href', KAOYAN_ADMISSION_URL)
    // 跟踪器行：同一卡片内「准考证下载」行的链接文案也是研招网下载口径。
    await expect(
      card.getByRole('link', { name: '准考证下载研招网下载入口（新窗口打开）', exact: true }),
    ).toBeVisible()
  })

  test('11-30 提醒不出现', async ({ page }) => {
    // 北京时间 11-30 08:00 = UTC 11-30 00:00。
    await page.clock.install({ time: new Date('2026-11-30T00:00:00Z') })
    await page.goto('/exam')
    const card = page.getByRole('article', { name: KAOYAN_CARD })
    await expect(card.getByText('准考证下载提醒')).toHaveCount(0)
  })

  test('12-21 提醒消失', async ({ page }) => {
    // 北京时间 12-21 00:00 = UTC 12-20 16:00。
    await page.clock.install({ time: new Date('2026-12-20T16:00:00Z') })
    await page.goto('/exam')
    const card = page.getByRole('article', { name: KAOYAN_CARD })
    await expect(card.getByText('准考证下载提醒')).toHaveCount(0)
  })
})
