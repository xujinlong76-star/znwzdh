/**
 * YouTube 可嵌性判定（M7，2026-12-11 全站深扫）。
 *
 * oEmbed 对「禁止嵌入」的视频仍返回 200，只查 oEmbed 会把禁嵌视频
 * 判成健康，播放器里只剩 YouTube 的内嵌错误屏。watch 页的
 * ytInitialPlayerResponse 带 playableInEmbed 标志，是无 API key 时
 * 唯一可靠的禁嵌信号；LOGIN_REQUIRED（年龄限制）在嵌入场景同样
 * 播不了，一并归 embed_blocked。无信号一律 inconclusive，不误杀。
 */
export type YoutubeEmbeddableVerdict = 'embeddable' | 'embed_blocked' | 'inconclusive'

export function parseYoutubeEmbeddable(html: string): YoutubeEmbeddableVerdict {
  if (!html) return 'inconclusive'
  if (/"playableInEmbed"\s*:\s*false/.test(html)) return 'embed_blocked'
  if (/"status"\s*:\s*"LOGIN_REQUIRED"/.test(html)) return 'embed_blocked'
  if (/"playableInEmbed"\s*:\s*true/.test(html)) return 'embeddable'
  return 'inconclusive'
}

export type YoutubeEmbedErrorKind = 'embed_blocked' | 'not_found' | 'invalid' | 'player_error'

/**
 * IFrame API onError 错误码分类（官方文档口径）：
 * 2 参数无效；5 HTML5 播放器错误；100 视频不存在/已删/私密；
 * 101 与 150 均为所有者禁止嵌入（150 是 101 的同义码）。
 */
export function classifyYoutubeEmbedError(code: number): YoutubeEmbedErrorKind {
  if (code === 101 || code === 150) return 'embed_blocked'
  if (code === 100) return 'not_found'
  if (code === 2) return 'invalid'
  return 'player_error'
}
