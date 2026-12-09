/**
 * 用户中心身份工具（纯函数，便于单测）。
 *
 * 会话里的 user.id 可能已经是 `github:123` 形态，也可能只是 provider 原始 id。
 * 统一收敛成 `<provider>:<id>`，与中枢 users.id（/api/users/sync 的返回值）一致。
 */

interface SessionUserLike {
  id?: string | null
  provider?: string | null
}

/**
 * 规范化用户 id：拼成 provider:id；已有冒号的不再加前缀；缺 provider 时 admin 走 credentials、其余走 github。
 * @param user 会话用户（id 与 provider）
 * @returns 规范化后的用户 id，缺 id 返回 null
 */
export function canonicalUserId(user: SessionUserLike | null | undefined): string | null {
  const raw = (user?.id ?? '').trim()
  if (!raw) return null
  // 已经是 canonical 形态（例如中枢 sync 后写回的 id），不再重复加前缀
  if (raw.includes(':')) return raw
  const providerRaw = (user?.provider ?? (raw === 'admin' ? 'credentials' : 'github')).trim()
  // better-auth 邮箱/密码的 providerId 是 'credential'，中枢 canonical 口径是 'credentials'
  const provider = providerRaw === 'credential' ? 'credentials' : providerRaw
  return provider + ':' + raw
}

/** 前端生成的匿名 id：anon-<uuid>，限制长度避免异常值进入别名表 */
export function isAnonId(value: unknown): value is string {
  return typeof value === 'string' && /^anon-[A-Za-z0-9_-]{8,80}$/.test(value)
}
