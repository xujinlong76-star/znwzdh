import { expect, type Locator, type Page } from '@playwright/test'

// 条件等待助手（W2-04，2026-11-30）：替代 E2E 里固定 `waitForTimeout` 睡眠。
//
// 固定睡眠的问题不是“慢”，而是“与状态无关”：机器一抖就超时或误判，
// 负载低时又白白空转。下面三个助手都只等“状态真的到了”，到即返回、
// 不到才等满 timeout；timeout 仍是兜底，不是期望耗时。
//
// 下列等待不属于本文件的改造范围（仍用显式等待并在调用处注释原因）：
//   - 手势编排（拖拽前 60/80ms、步进 20ms、hold 悬停）：时间本身就是
//     手势输入的一部分（PointerSensor 距离阈值、合并意图 400ms  dwell），
//     没有可观测的状态可等；
//   - 60 秒闲置 soak（home-cat-widget-occlusion）：闲置时长就是被测行为；
//   - 轮询循环内的 600/800ms 间隔（scrollToRealBottom）：循环本身的节拍。

export const DIY_STORAGE_KEY = 'navhub_home_diy_config_v3'

/**
 * 布局落定：同一 locator 的 boundingBox 连续两次采样相同即返回。
 * 用于拖拽/尺寸变化/入场动画后的几何量取（替代 150–600ms 固定等待）。
 * 动画进行中 box 持续变化，不会提前返回；动画结束即返回，不用等满。
 */
export async function waitForBoxSettled(locator: Locator, timeout = 5000): Promise<void> {
  let prev = ''
  await expect
    .poll(
      async () => {
        const box = await locator.boundingBox()
        const cur = box ? `${box.x},${box.y},${box.width},${box.height}` : 'null'
        const settled = prev !== '' && prev === cur
        prev = cur
        return settled
      },
      { timeout, intervals: [100] },
    )
    .toBe(true)
}

/** 滚动落定：window.scrollY 连续两次采样相同即返回（替代滚后 200–450ms 等待）。 */
export async function waitForScrollSettled(page: Page, timeout = 5000): Promise<void> {
  let prev = -1
  await expect
    .poll(
      async () => {
        const y = await page.evaluate(() => window.scrollY)
        const settled = prev >= 0 && prev === y
        prev = y
        return settled
      },
      { timeout, intervals: [100] },
    )
    .toBe(true)
}

/**
 * 持续断言 soak：`check()` 在整个 `ms` 窗口内每 100ms 采样一次，必须每次
 * 都为真；任一采样失败即立刻报错。用于“在窗口内不得发生某事”的断言
 * （气泡不得重现、轮询不得再涨、焦点不得被抢、不得提交），替代
 * “睡 N 秒再断言一次”——睡后断言只能证明最后一刻的状态，soak 证明
 * 整个窗口内都没发生。
 */
export async function expectStays(page: Page, check: () => Promise<boolean>, ms: number, message: string): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < ms) {
    if (!(await check())) throw new Error(`expectStays 失败（${message}）：窗口内条件不再成立`)
    await page.waitForTimeout(100)
  }
  if (!(await check())) throw new Error(`expectStays 失败（${message}）：窗口结束时条件不再成立`)
}

/**
 * DIY 防抖落盘：localStorage 里的 DIY 配置（300ms 防抖写）在 `before`
 * 的基础上发生变化即返回。`before` 必须在拖拽/改动之前采样（改动后
 * 采样会把已落盘的值当成 before，永远等不到变化）。
 */
export async function waitForDiyPersisted(page: Page, before: string | null, timeout = 5000): Promise<void> {
  await expect
    .poll(async () => page.evaluate((key) => localStorage.getItem(key), DIY_STORAGE_KEY), { timeout })
    .not.toBe(before)
}
