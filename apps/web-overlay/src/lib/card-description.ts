/**
 * 卡片简介展示清洗（2026-12-13 UX 体验打磨）：
 * 1. 自动剥离简介开头重复的站点名称前缀（如「AdBuddy 腾讯营销智能投放助手」→「腾讯营销智能投放助手」、
 *    「CC Switch 跨平台桌面助手」→「跨平台桌面助手」），避免浪费首行字符把末尾核心卖点挤成省略号；
 * 2. 拦截意外落进简介字段的后台抓取状态词（如「疑似反爬 · HTTP 403」），不向 C 端暴露工程日志；
 * 3. 仅在剥离后剩余文案 ≥ 6 字符时生效，避免把短描述整个剥空。
 */

const PROBE_LEAK_RE = /(?:疑似反爬\s*[·•\-]?\s*)?HTTP\s*(?:401|403|429|5\d{2})/i
const LEADING_SEP_RE = /^[\s:：\-—–·•,，|｜]+/

export function cleanCardDescription(title: string | null | undefined, description: string | null | undefined): string {
  const raw = (description ?? '').trim()
  if (!raw) return ''
  // 若简介本身仅为抓取报错文本，宁可留空也不暴露工程日志
  if (PROBE_LEAK_RE.test(raw) && raw.length <= 40) return ''

  const cleanTitle = (title ?? '').trim()
  if (!cleanTitle || cleanTitle.length < 2) return raw

  const lowerRaw = raw.toLowerCase()
  const lowerTitle = cleanTitle.toLowerCase()
  if (lowerRaw.startsWith(lowerTitle)) {
    const rest = raw.slice(cleanTitle.length)
    // 标题后必须紧跟分隔符或中文字符（防止把 "AI" 从 "AIGC 平台" 误剥掉）
    const hasBoundary = LEADING_SEP_RE.test(rest) || /^[\u4e00-\u9fa5（(【[]/.test(rest)
    if (hasBoundary) {
      const stripped = rest.replace(LEADING_SEP_RE, '').trim()
      if (stripped.length >= 6) return stripped
    }
  }
  return raw
}
