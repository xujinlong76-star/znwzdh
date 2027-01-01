/**
 * 架构配方 SOP 完成态本地存档清洗（#844）。
 *
 * 存档由 toggleStep 以 number[] 写入 localStorage，但读取面此前
 * JSON.parse 后直接 setState：存档被旧版本/手动篡改/存储损坏写成
 * 数字、对象或字符串时，渲染期 completedSteps.includes 抛错崩卡片；
 * 字符串步号、重复步号、越界步号又会让完成计数虚高、全部完成
 * 横幅假阳性。完成标记 fail-closed：只认正整数步号，不做
 * truthy 强转（"1" 不算完成），宁可让用户重勾一步。
 */

/** 步号上限：SOP 清单为顺序小整数，超大值必为脏数据。 */
const MAX_STEP = 100_000
/** 存档条数上限：防超长数组拖慢渲染期 includes。 */
const MAX_ENTRIES = 10_000

/**
 * 解析 SOP 完成态存档，返回去重后的正整数步号数组。
 * 非 JSON / 非数组 / 脏元素一律降级为空或跳过，不抛错。
 */
export function parseCompletedSopSteps(raw: string | null | undefined): number[] {
  if (!raw) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  const seen = new Set<number>()
  const steps: number[] = []
  for (const entry of parsed.slice(0, MAX_ENTRIES)) {
    if (
      typeof entry !== 'number' ||
      !Number.isInteger(entry) ||
      entry <= 0 ||
      entry > MAX_STEP ||
      seen.has(entry)
    ) {
      continue
    }
    seen.add(entry)
    steps.push(entry)
  }
  return steps
}

/**
 * 按与当前清单的交集计完成数：存档里不在清单内的步号
 * （配方改版后步号漂移、越界脏值）不计入，防计数虚高与假全完成。
 */
export function countCompletedSopSteps(
  completed: readonly number[],
  checklistSteps: readonly number[],
): number {
  if (completed.length === 0 || checklistSteps.length === 0) return 0
  const done = new Set(completed)
  const counted = new Set<number>()
  for (const step of checklistSteps) {
    if (done.has(step)) counted.add(step)
  }
  return counted.size
}
