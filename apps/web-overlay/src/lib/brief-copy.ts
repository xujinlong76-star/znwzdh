/**
 * 简报开场白展示层人话化（纯函数，服务端页与客户端岛共用）。
 *
 * 存量 opening 文本里混入过结构化字段名（recentProgress / interpretation /
 * hot 以标签形态出现，2026-12-12 手机端复测），前端原样透传即内部泄漏。
 * 生成侧 anchoredOpening 已拒绝这类输出（apps/api brief），这里清存量：
 * 只替换带冒号的标签形态，不误伤正常英文标题里的单词。
 */
export function humanizeBriefOpening(text: string): string {
  return text
    .replace(/\brecentProgress\s*[:：]\s*/g, '近期进展：')
    .replace(/\binterpretation\s*[:：]\s*/g, '解读：')
    .replace(/(^|[\s，。；、（(])hot\s*[:：]\s*/g, '$1热榜：')
}
