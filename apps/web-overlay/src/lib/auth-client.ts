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
export interface AuthAttemptResult {
  ok: boolean
  error?: string | null
  status?: number
}

/** better-auth 的 { data, error } 收敛成 signin-failure 认识的形状 */
function toAttemptResult(res: { data?: unknown; error?: { message?: string; status?: number } | null } | null | undefined): AuthAttemptResult {
  if (res?.error) {
    return { ok: false, error: res.error.message ?? 'CredentialsSignin', status: res.error.status }
  }
  if (res?.data === undefined || res?.data === null) {
    // 什么都没返回：与 next-auth「点了没反应」同构，交给 signin-failure 归到 UNKNOWN_FAILURE
    return { ok: false, error: null }
  }
  return { ok: true }
}

/**
 * 本地管理员简写 'admin' → better-auth 要求的合法邮箱。
 *
 * P2 前 next-auth 的 authorize 把 'admin' 合成 `{ id: 'admin', email: 'admin@navhub.local' }`；
 * better-auth 的 signIn.email 要求合法邮箱，直接传 'admin' 会被服务端的 z.email() 拒绝
 *（INVALID_EMAIL）。映射只认裸简写（trim + 小写比对），其它标识原样透传；
 * API 侧 provisionDevAdmin 有同一份归一逻辑，直接调 API 的调用方同样受益。
 */
export const DEV_ADMIN_EMAIL = 'admin@navhub.local'

export function resolveSignInEmail(identifier: string): string {
  const id = identifier.trim()
  return id.toLowerCase() === 'admin' ? DEV_ADMIN_EMAIL : id
}

/** 邮箱/用户名 + 密码登录（对应原 signIn('credentials', ...)） */
export async function signInWithPassword(input: {
  identifier: string
  password: string
}): Promise<AuthAttemptResult> {
  try {
    const res = await authClient.signIn.email({
      email: resolveSignInEmail(input.identifier),
      password: input.password,
    })
    return toAttemptResult(res as never)
  } catch {
    // 网络层异常：status=0 让 signin-failure 归到「无法连接登录服务」
    return { ok: false, error: null, status: 0 }
  }
}

/** GitHub OAuth 登录：整页跳转，不返回结果（与 next-auth redirect:true 同构） */
export async function signInWithGithub(callbackUrl: string): Promise<void> {
  await authClient.signIn.social({
    provider: 'github',
    callbackURL: callbackUrl,
  })
}

/** 登出。跳转交给调用方（better-auth 的 signOut 没有 callbackUrl 参数）。 */
export async function signOutCurrent(): Promise<void> {
  try {
    await authClient.signOut()
  } catch {
    // 登出失败不该阻塞 UI：会话已在服务端吊销时，本地跳转仍应发生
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
