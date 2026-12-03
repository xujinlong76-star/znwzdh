import NextAuth from 'next-auth'
import type { NextAuthConfig } from 'next-auth'

/**
 * 认证栈适配层 · 处理器侧（ADR-0012 §4 · P1「接口抽离」）。
 *
 * 与 auth-adapter.ts 分文件的原因见那边的注释：会话侧只许依赖 `next-auth/jwt`，
 * 主入口 `next-auth` 只允许被真正构造处理器的调用方（auth.ts / proxy.ts / admin layout）拉进来。
 * 合并会把 next-auth 主入口拖进 session-governance 的依赖链，让 5 条 cookie 治理测试崩掉。
 *
 * **P1 阶段纯转发**：把 config 原样交给 NextAuth，返回值原样返回。P2 换成 better-auth 时
 * 由本函数抹平 `{ auth, handlers: { GET, POST } }` 这层形状差异，调用方不用动。
 */
export function createAuthHandler(config: NextAuthConfig) {
  return NextAuth(config)
}
