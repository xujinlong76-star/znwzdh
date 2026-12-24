'use client'

/**
 * 认证栈客户端适配层（ADR-0012 §4 · P2）。
 *
 * P2 把实现从 next-auth 换成 better-auth 时，客户端有 5 个调用点
 * （signIn / signOut×2 / getSession / SessionProvider）。它们的**语义**没变——
 * 登录、登出、读会话——只是 API 形状变了：
 *
 *   next-auth                                  better-auth
 *   ---------------------------------------    ------------------------------------------
 *   signIn('credentials', {redirect:false})    authClient.signIn.email({email, password})
 *   signIn('github', {redirect:true})          authClient.signIn.social({provider:'github'})
 *   signOut({callbackUrl:'/'})                 authClient.signOut() + 调用方自行 router.push
 *   getSession()                               authClient.getSession() → {data, error}
 *   <SessionProvider>                          authClient.useSession()（无需 Provider）
 *
 * 这一层存在的理由不是"再包一层"，而是：
 * ① 五个调用点的**错误处理与返回形状**必须统一，否则 signin-failure 的 8 档文案
 *    会散落在各处各自漂移（lib/signin-failure.ts 的既有教训）；
 * ② P2 之后若 better-auth 的 client 形状再变（它还是 1.x），只改这一个文件；
 * ③ 让五个调用点保持"说业务语义"而不是"说库 API"。
 *
 * 刻意不做的事：不在这里做路由跳转（调用方知道自己要回哪），不吞错误
 * （返回结构化的失败，由 lib/signin-failure.ts 翻译成用户能行动的话）。
 */
import { createAuthClient } from 'better-auth/react'

/** 单例：better-auth 的 client 内部持有 session store 与 broadcast channel，重复创建会打架 */
export const authClient = createAuthClient({
  // 走同源相对路径：反代与浏览器看到的都是 /api/auth/*，baseURL 留空即可
  basePath: '/api/auth',
})

/** 登录失败的结构化结果。与 lib/signin-failure.ts 的 SignInResultLike 对齐。 */
interface AuthAttemptResult {
  ok: boolean
  error?: string | null
  /** better-auth 错误码：同为 403 的未验证/旧口令过期靠它区分，不许丢 */
  code?: string | null
  status?: number
}

/** better-auth 的 { data, error } 收敛成 signin-failure 认识的形状 */
function toAttemptResult(res: { data?: unknown; error?: { message?: string; code?: string; status?: number } | null } | null | undefined): AuthAttemptResult {
  if (res?.error) {
    return { ok: false, error: res.error.message ?? 'CredentialsSignin', code: res.error.code ?? null, status: res.error.status }
  }
  if (res?.data === undefined || res?.data === null) {
    // 什么都没返回：与 next-auth「点了没反应」同构，交给 signin-failure 归到 UNKNOWN_FAILURE
    return { ok: false, error: null }
  }
  return { ok: true }
}

/**
 * 登录请求的有界等待（毫秒）。
 *
 * 为什么必须有：better-auth client 的 fetch 没有默认超时，服务端慢/半开
 * 连接时登录页会无限停在「验证凭证中...」（2026-12-11 公网实测）。15s
 * 远大于健康服务的响应时间（公网实测 ~0.2–1.2s），超时后给出可行动的
 * 失败提示而不是无限转圈。导出供守卫测试直测竞速语义。
 */
export const SIGNIN_TIMEOUT_MS = 15_000

/** 与超时竞速：先结算者胜；超时返回哨兵 'timeout'（不取消底层请求） */
export async function raceSignInTimeout<T>(
  promise: Promise<T>,
  ms: number = SIGNIN_TIMEOUT_MS,
): Promise<T | 'timeout'> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), ms)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/** 邮箱 + 密码登录（对应原 signIn('credentials', ...)）。
 * 后端只支持邮箱登录（fullscan-1211 F3）：输入无 @ 时只认管理员用户名
 * admin → admin@navhub.local，其余用户名直接给可读错误指路邮箱，
 * 不再把用户名原样塞给 signIn.email 换回一句 Invalid email。 */
export async function signInWithPassword(input: {
  identifier: string
  password: string
}): Promise<AuthAttemptResult> {
  const identifier = input.identifier.trim()
  const email = identifier.includes('@')
    ? identifier.toLowerCase()
    : identifier.toLowerCase() === 'admin'
      ? 'admin@navhub.local'
      : null
  if (!email) {
    return { ok: false, error: '请使用注册邮箱登录（管理员账号填 admin@navhub.local）', status: 400 }
  }
  try {
    const res = await raceSignInTimeout(
      authClient.signIn.email({
        email,
        password: input.password,
      }),
    )
    if (res === 'timeout') {
      // 与 lib/signin-failure.ts 的 SIGNIN_TIMEOUT_ERROR 对齐（字符串字面量，
      // 避免客户端包反向 import 文案模块的判定细节）
      return { ok: false, error: 'SignInTimeout' }
    }
    return toAttemptResult(res as never)
  } catch {
    // 网络层异常：status=0 让 signin-failure 归到「无法连接登录服务」
    return { ok: false, error: null, status: 0 }
  }
}

/**
 * 登录态修改密码（fullscan-1211 F6 入口 + C2-F9 改道）：走站内
 * POST /api/me/password（验当前密码 + 版本递增 + 投影同步同事务），
 * 不走 better-auth 原生 change-password——原生端点只改 account.password，
 * 后续投影同步会把旧密码写回（已停用）。版本递增使全部旧会话失效，
 * 成功后用新密码重新登录刷新当前会话；重登失败时密码已改、请手动登录。
 */
export async function changePassword(input: {
  email: string
  currentPassword: string
  newPassword: string
}): Promise<AuthAttemptResult> {
  let res: Response
  try {
    res = await fetch('/api/me/password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentPassword: input.currentPassword, newPassword: input.newPassword }),
    })
  } catch {
    return { ok: false, error: null, status: 0 }
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => { /* 错误体非 JSON 时用默认文案 */ return null })) as { message?: string } | null
    return { ok: false, error: data?.message ?? '修改密码失败', status: res.status }
  }
  const relogin = await signInWithPassword({ identifier: input.email, password: input.newPassword })
  if (!relogin.ok) {
    return { ok: false, error: '密码已修改，但自动重新登录失败，请用新密码手动登录', status: relogin.status }
  }
  return { ok: true }
}

/** GitHub OAuth 登录：整页跳转，不返回结果（与 next-auth redirect:true 同构） */
export async function signInWithGithub(callbackUrl: string): Promise<void> {
  await authClient.signIn.social({
    provider: 'github',
    callbackURL: callbackUrl,
    // 失败必须落回登录页展示中文引导（2026-12-18）：不设 errorCallbackURL 时
    // better-auth 把 ?error=account_not_linked 丢到 callbackURL（常为首页），
    // 首页不读 error，用户只看到「点了没反应」。登录页读 error 并映射文案
    // （lib/signin-failure.ts），未知 error 只给通用提示、不回显原始参数。
    errorCallbackURL: '/auth/signin',
  })
}

/**
 * 登出。跳转交给调用方（better-auth 的 signOut 没有 callbackUrl 参数）。
 *
 * R54：登出失败不再静默吞掉——返回失败结果，由调用方明确提示用户“登出未完成，
 * 请重试”（此前 try/catch 后仍跳转，用户以为已登出而服务端会话可能仍在）。
 * 调用方忽略返回值时行为与旧版一致（仍 await，不抛）。
 */
export async function signOutCurrent(): Promise<AuthAttemptResult> {
  try {
    const res = await authClient.signOut()
    // better-auth client 以 { error } 报失败、不抛异常（见 toAttemptResult）：
    // 只 catch 会把服务端 4xx/5xx 误报成功，绕过调用方「登出未完成不跳转」防线
    if (res?.error) {
      return {
        ok: false,
        error: res.error.message ?? 'sign-out failed',
        code: res.error.code ?? null,
        status: res.error.status,
      }
    }
    return { ok: true }
  } catch {
    // 网络/服务端异常：本地跳转仍由调用方决定，但必须让调用方知道登出没完成
    return { ok: false, error: 'sign-out failed', status: 0 }
  }
}

/** 读当前会话（undefined = 未登录）。失败一律按未登录处理，不抛。 */
export async function getCurrentSession(): Promise<unknown | null> {
  try {
    const res = await authClient.getSession()
    return res?.data ?? null
  } catch {
    return null
  }
}

/**
 * 会话订阅 hook（替代 next-auth 的 <SessionProvider> + useSession）。
 *
 * better-auth 把 useSession 挂在 client 实例上，不是模块级导出——
 * 所以这里做一次重导出，让组件层仍然"从认证层拿 hook"，不直接依赖库形状。
 */
export const useAuthSession = authClient.useSession
