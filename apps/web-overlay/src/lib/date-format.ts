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
