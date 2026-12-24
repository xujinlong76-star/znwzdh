import { formatZhDateIso } from '@/lib/date-format'

/** 插件详情头与市场卡片使用同一上海日历日期，缺失/非法时间戳不显示。 */
export function PluginDetailUpdated({ updatedAt }: { updatedAt?: number | null }) {
  const label = formatZhDateIso(updatedAt)
  if (!label) return null
  return <span className="text-xs text-muted-foreground">更新于 {label}</span>
}
