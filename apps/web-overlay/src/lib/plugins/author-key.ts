/**
 * 插件作者 key 的格式门槛（纯常量，作者页 / sitemap / proxy 闸共用）。
 * 与 API 路由保持同一格式：非法 key 是 404，不是「上游失败」。
 */
export const AUTHOR_KEY_RE = /^[a-f0-9]{8,64}$/i
