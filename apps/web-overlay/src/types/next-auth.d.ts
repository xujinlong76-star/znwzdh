import 'next-auth'
import type { DefaultSession } from 'next-auth'

declare module 'next-auth' {
  interface Session {
    /**
     * @deprecated 不再下发 GitHub token 给浏览器（安全修复）。
     * 保留字段仅为历史兼容，服务端路由请用 getServerGithubToken(session.user.id)。
     */
    accessToken?: string
    user: {
      /** 用户在 IdP 的唯一 ID（服务端按它索引 token） */
      id?: string
      role?: string
      /**
       * 服务端在 session 回调里按 isAdminAccessAllowed 唯一口径现算的管理员标志
       * （含 GitHub 白名单管理员；只读 session 的 role/id 认不出他们）。
       * 客户端据此决定是否调用管理员接口，不再拿 401 当探测信号。
       */
      isAdmin?: boolean
    } & DefaultSession['user']
  }
  interface JWT {
    accessToken?: string
    role?: string
    provider?: string
    sid?: string
    issuedAt?: number
    passwordVersion?: number
  }
  interface User {
    accessToken?: string
    role?: string
    passwordVersion?: number
  }
}