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

export function formatZhTime(date: Date | number | string): string {
  return new Date(date).toLocaleTimeString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour12: false,
  })
}

export function formatZhNumber(value: number): string {
  return value.toLocaleString('zh-CN')
}
