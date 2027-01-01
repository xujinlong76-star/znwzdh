/**
 * 登录/注册表单的客户端校验（纯函数）。
 *
 * 为什么单独抽：空字段此前直接发请求，服务端回 INVALID_EMAIL 之类错误码，
 * 提示又可能被主题样式吞掉，用户只看到「点了没反应」（2026-12-12 手机端
 * 实测）。提交前先在本地拦下并明说缺什么；与输入框 required 原生校验互补
 * （原生气泡不依赖主题 token，必可见）。
 */

/** 邮箱格式（宽松口径：只拦明显不是邮箱的输入，真实性由验证邮件判定） */
export function validateEmail(email: string): string | null {
  const value = email.trim()
  if (!value) return '请输入邮箱'
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return '邮箱格式不正确'
  return null
}

/** 含 @ 的账号按邮箱校验；用户名保留注册时的大小写。 */
export function validateSignInForm(identifier: string, password: string): string | null {
  if (!identifier.trim()) return '请输入邮箱或用户名'
  if (identifier.includes('@')) {
    const emailError = validateEmail(identifier)
    if (emailError) return emailError
  } else if (/\s/.test(identifier)) {
    return '用户名不能包含空白字符'
  }
  if (!password) return '请输入密码'
  return null
}

/**
 * 校验注册表单：用户名/邮箱不能为空，密码至少 8 个字符（与 placeholder 口径一致）。
 * @param username 用户名输入
 * @param email 邮箱输入
 * @param password 密码输入
 * @returns 错误提示；通过返回 null
 */
export function validateSignUpForm(
  username: string,
  email: string,
  password: string,
): string | null {
  if (!username.trim()) return '请输入用户名'
  const emailError = validateEmail(email)
  if (emailError) return emailError
  if (password.length < 8) return '密码至少 8 个字符'
  return null
}
