/**
 * 投稿字段校验（两条通道共用入口）。
 *
 * 中枢通道在 apps/api 侧有 zod 长度上限与 5 次/小时限流；GitHub 通道
 * 此前只有真值检查，字段原样插值进 Issue 标题/正文——超长 title 被
 * GitHub 422 回 500、非字符串插值出 [object Object]、description 可塞
 * 到 GitHub body 上限量级。这里按中枢口径统一：类型非 string 或超长
 * 直接拒绝，合法请求在两条通道都不受影响。
 */
import type { SubmissionData } from '@/types/submission'

export const SUBMISSION_FIELD_LIMITS = {
  title: 120,
  url: 2048,
  description: 500,
  category: 64,
  subcategory: 64,
  submitterNote: 500,
} as const

/** GitHub 通道限流口径：与中枢 5 次/小时对齐，另加全局帽兜底 XFF 伪造。 */
export const GITHUB_SUBMISSION_RATE = {
  perIpPerHour: 5,
  globalPerHour: 60,
  windowMs: 60 * 60 * 1000,
} as const

/**
 * 校验投稿字段类型与长度。返回错误消息，合法返回 null。
 * 必填非空仍由路由入口的既有检查负责，这里只管类型与上限，
 * 避免与既有「请填写完整的投稿信息」口径重复。
 */
export function validateSubmissionFields(data: SubmissionData): string | null {
  const fields: Array<[keyof typeof SUBMISSION_FIELD_LIMITS, unknown, string]> = [
    ['title', data.title, '网站名称'],
    ['url', data.url, '网站地址'],
    ['description', data.description, '网站描述'],
    ['category', data.category, '目标分类'],
    ['subcategory', data.subcategory, '子分类'],
    ['submitterNote', data.submitterNote, '投稿者备注'],
  ]
  for (const [key, value, label] of fields) {
    if (value === undefined || value === null) continue
    if (typeof value !== 'string') return `${label}格式不正确`
    if (value.length > SUBMISSION_FIELD_LIMITS[key]) {
      return `${label}不能超过 ${SUBMISSION_FIELD_LIMITS[key]} 个字符`
    }
  }
  return null
}
