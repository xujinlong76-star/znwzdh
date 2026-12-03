'use client'

/**
 * 客户端鉴权自动保障器 —— **刻意不做自动登录**。
 *
 * 早期版本在这里硬编码 `username=admin / password=admin` 并直接 POST
 * `/api/auth/callback/credentials`，三个后果都不可接受：
 *   1. 口令常量进了客户端 bundle，等于把默认凭证对公开发布（可被自动扫描）；
 *   2. `auth.ts` 里 `username = rawUsername || 'admin'` 且未配置
 *      `NAVHUB_ADMIN_PASSWORD` 的实例上，这段请求会**真的成功**——
 *      任何访客点开视频采集控制台即拿到管理员会话；
 *   3. 失败时静默 `return false`，调用方分不清「未登录」与「登录失败」。
 *
 * 现在的语义只有一条：**如实回答「当前是不是管理员会话」，不代用户做认证**。
 * 需要管理员权限的操作应当引导用户登录，而不是替他猜口令。
 * 守卫测试：apps/web/test/client-hardcoded-credentials.test.ts。
 */
export async function ensureAdminSession(): Promise<boolean> {
  try {
    const res = await fetch('/api/auth/session', { cache: 'no-store' })
    if (!res.ok) return false
    const session = (await res.json()) as { user?: { id?: string; role?: string; isAdmin?: boolean } } | null
    const user = session?.user
    // isAdmin 是服务端在 session 回调里按唯一口径（isAdminAccessAllowed，含 GitHub
    // 白名单）现算的；role/id 两条是旧会话/凭证管理员的兼容判断。
    return user?.isAdmin === true || user?.role === 'admin' || user?.id === 'admin'
  } catch {
    // 会话读取失败按「不是管理员」处理：调用方会提示登录，不会误判为已授权
    return false
  }
}

/**
 * 服务端口径的「当前用户是不是管理员」——给“是否展示管理员入口”这类
 * 显隐决策用（F-09：videos 页头“采集最新技术视频”按钮）。
 *
 * 与 ensureAdminSession 的区别：上面那个读 session 里的服务端现算标志
 * （isAdmin，isAdminAccessAllowed 唯一口径，含 GitHub 白名单），无额外请求；
 * 这里是当场问服务端（verifyAdminSession，同一口径），探
 * GET /api/videos/harvest?probe=1：probe 模式**永远回 200 + { admin }**，
 * 不返回任何运营数据、不触发采集。原先直接探不带 probe 的同一路由，非管理员
 * 拿 401——语义对，但每个访客打开 /videos 都会在 DevTools 留一条红色错误
 * （2026-12-01 实测四视口一致），看起来像坏接口；probe 消掉了这条噪声。
 * 鉴权口径没有放宽；失败按「不是管理员」处理（fail-closed）。
 * 调用方按需取舍：新代码优先用 ensureAdminSession；这里只保留给沿用历史
 * 行为的调用方，不新增调用。
 */
export async function hasAdminAccess(): Promise<boolean> {
  try {
    const res = await fetch('/api/videos/harvest?probe=1', { cache: 'no-store' })
    if (!res.ok) return false
    const body = (await res.json()) as { admin?: boolean } | null
    return body?.admin === true
  } catch {
    return false
  }
}
