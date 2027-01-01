/**
 * 共享日期/时间/数字格式化：固定 zh-CN + Asia/Shanghai。
 * 服务端（UTC 容器）与浏览器（东八区）渲染同一文本，避免 React 水合不一致（#418）。
 */
export function formatZhDate(date: Date | number | string): string {
  return new Date(date).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour12: false,
  })
}

export function formatZhDateMinute(date: Date | number | string): string {
  return new Date(date).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function formatZhDateOnly(date: Date | number | string): string {
  return new Date(date).toLocaleDateString('zh-CN', {
    timeZone: 'Asia/Shanghai',
  })
}

const shanghaiDateParts = new Intl.DateTimeFormat('en-US-u-ca-gregory-nu-latn', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

/** 上海日历日期 YYYY-MM-DD；无/非法时间戳不生成展示文案。 */
export function formatZhDateIso(timestamp: number | null | undefined): string | null {
  if (typeof timestamp !== 'number') return null
  const date = new Date(timestamp)
  if (!Number.isFinite(date.getTime())) return null

  const parts = shanghaiDateParts.formatToParts(date)
  const read = (type: 'year' | 'month' | 'day') => parts.find((part) => part.type === type)?.value
  const year = read('year'), month = read('month'), day = read('day')
  return year && month && day ? `${year.padStart(4, '0')}-${month}-${day}` : null
}

export function formatZhTime(date: Date | number | string): string {
  return new Date(date).toLocaleTimeString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour12: false,
  })
}

export function formatZhNumber(value: number): string {
  return value.toLocaleString('zh-CN')
}

export type GeekTimeParseResult =
  | { ok: true; date: Date }
  | { ok: false; error: string }

/** Date 可表示的毫秒区间（±8.64e15），超出即 Invalid Date，toISOString 会抛 RangeError。 */
const MAX_DATE_MS = 8.64e15

/**
 * 解析极客微工具 time 命令参数：空/now 为当前时间，纯数字按秒/毫秒时间戳，
 * 其余按日期字符串。非法或超区间输入返回错误，绝不静默回落当前时间假成功。
 */
export function parseGeekTimeInput(rawInput: string, nowMs: number): GeekTimeParseResult {
  const raw = rawInput.trim()
  if (!raw || raw === 'now') {
    return { ok: true, date: new Date(nowMs) }
  }
  const num = Number(raw)
  let ms: number
  if (!Number.isNaN(num)) {
    if (!Number.isFinite(num)) {
      return { ok: false, error: `时间戳不是有限数值：${raw.slice(0, 40)}` }
    }
    // 整数位（不含符号）<=10 位为秒，其余为毫秒；科学计数法按量级判（<1e11 为秒）
    const intDigits = raw.replace(/^[+-]/, '').split(/[.eE]/)[0].length
    const isSeconds = /[eE]/.test(raw) ? Math.abs(num) < 1e11 : intDigits <= 10
    ms = isSeconds ? num * 1000 : num
  } else {
    ms = Date.parse(raw)
    if (Number.isNaN(ms)) {
      return { ok: false, error: `无法解析时间输入：${raw.slice(0, 40)}` }
    }
  }
  if (!Number.isFinite(ms) || Math.abs(ms) > MAX_DATE_MS) {
    return { ok: false, error: `时间超出可表示区间：${raw.slice(0, 40)}` }
  }
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) {
    return { ok: false, error: `无法解析时间输入：${raw.slice(0, 40)}` }
  }
  return { ok: true, date }
}
