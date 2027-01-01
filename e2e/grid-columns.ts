/**
 * 首页网格列数推导（纯函数，responsive-matrix.spec.ts 量测断言用；
 * 单测见 apps/web-overlay/test/e2e-capsule-expand-guard.test.ts）。
 *
 * 为什么不写死断点：实测网格的类名随展示模式/嵌入方式而变——标准模式嵌
 * Bento 时为 `grid-cols-1 @[420px]:grid-cols-2 @[680px]:grid-cols-3
 * @[960px]:grid-cols-4`，其余走 CARD_GRID 系（@xl 576 / @4xl 896 /
 * @6xl 1152）。2026-12-05 的 1366=3 列与 12-08 起稳定的 4 列并存，
 * 说明断点随类名/种子状态而变；写死任一阈值都会在另一状态下误报。
 * 无法解析的类名返回 null，调用方必须 loud fail（不要静默放过）。
 *
 * 2026-12-29：旧解析器只认容器查询类名，不识 sm:/lg: 视口断点——
 * #1666 胶囊改版后量测 fallback 抓到胶囊精选网格
 * `grid-cols-1 sm:grid-cols-2 lg:grid-cols-4`，1366 实际 4 列被推导
 * 为 1 列误报。补视口断点解析（按视口宽推导），仍有无法识别的
 * :grid-cols- 变体则返回 null 由调用方 loud fail。
 */

/* Tailwind v4 容器断点（rem → px，按 16px 根字号；与 responsive-grid.ts 同源） */
const CONTAINER_BP_PX: Record<string, number> = {
  '3xs': 256, '2xs': 288, xs: 320, sm: 384, md: 448, lg: 512, xl: 576,
  '2xl': 672, '3xl': 768, '4xl': 896, '5xl': 1024, '6xl': 1152, '7xl': 1280,
}

/** Tailwind 视口断点（px）：胶囊精选网格等非容器驱动网格用 sm:/lg: 系 */
const VIEWPORT_BP_PX: Record<string, number> = {
  sm: 640, md: 768, lg: 1024, xl: 1280, '2xl': 1536,
}

export function expectedColumnsForWidth(
  gridClass: string,
  width: number,
  viewportWidth: number = width,
): number | null {
  // 容器步按容器宽推导、视口步按视口宽推导；步按断点升序依次覆盖
  // （本站网格不同时混用两类驱动，混用时调用方区间并集吸收差异）。
  const steps: Array<{ bp: number; cols: number; at: number; order: number }> = []
  const re = /@\[(\d+)px\]:grid-cols-(\d+)|@([0-9a-z]+):grid-cols-(\d+)|(?:^|\s)(sm|md|lg|xl|2xl):grid-cols-(\d+)/g
  let mm: RegExpExecArray | null
  let order = 0
  while ((mm = re.exec(gridClass)) !== null) {
    if (mm[1] !== undefined) steps.push({ bp: Number(mm[1]), cols: Number(mm[2]), at: width, order: order++ })
    else if (mm[3] !== undefined) {
      if (CONTAINER_BP_PX[mm[3]] === undefined) return null
      steps.push({ bp: CONTAINER_BP_PX[mm[3]], cols: Number(mm[4]), at: width, order: order++ })
    } else if (mm[5] !== undefined) {
      steps.push({ bp: VIEWPORT_BP_PX[mm[5]], cols: Number(mm[6]), at: viewportWidth, order: order++ })
    }
  }
  const variantCount = (gridClass.match(/:grid-cols-\d+/g) ?? []).length
  if (variantCount !== steps.length) return null
  const base = /(?:^|\s)grid-cols-(\d+)(?:\s|$)/.exec(gridClass)
  if (steps.length === 0 && !base) return null
  let cols = base ? Number(base[1]) : 1
  for (const s of steps.sort((a, b) => a.bp - b.bp || a.order - b.order)) {
    if (s.at >= s.bp) cols = s.cols
  }
  return cols
}
