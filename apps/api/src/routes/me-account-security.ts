/**
 * 账号安全类路由判定（自 me.ts 抽出，file-line-ratchet 止增殖；行为不变）。
 */
/**
 * 账号安全类路由（security-audit-a-1213 P1-1）：令牌签发/吊销、改密、
 * 注销、踢会话。个人令牌身份调用一律 403（插件级 onRequest 拦截）；
 * PATCH /api/me/profile 的邮箱字段在 handler 内单独拦截。
 */
export function isAccountSecurityRoute(method: string, path: string): boolean {
  if (method === "POST" && (path === "/api/me/tokens" || path === "/api/me/password")) return true;
  if (method === "DELETE" && path === "/api/me") return true;
  if (method === "DELETE" && /^\/api\/me\/(tokens|sessions)\/[^/]+$/.test(path)) return true;
  return false;
}
