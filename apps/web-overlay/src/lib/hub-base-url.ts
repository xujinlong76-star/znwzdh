/**
 * 中枢（apps/api）上游地址的唯一解析入口（2026-12-18 登录态分裂修复）。
 *
 * 此前有两套 env 家族各写一份回落链：
 *  - auth 族（auth 转发 / 服务端会话 / 治理 / proxy）：STORAGE ?? API_BASE_URL
 *  - hub 族（hub 代理 / me BFF / server hub）：STORAGE ?? API_URL ?? NEXT_PUBLIC
 * 生产只配其中一套时，另一族静默回落本机 8787——/me 已登录而
 * /favorites、/me/settings 匿名、主题列表上游不可达，就是这么分裂的。
 * 空串同样致命：.env.example 里 STORAGE 留空，`??` 不跳过空串，
 * 基址变 '' 后 fetch 直接抛错。
 *
 * 现在所有服务端上游地址只从这里取：四种历史变量名都认、空串跳过、
 * 优先级固定。新增调用方禁止再手写回落链（守卫测试扫 src 全树）。
 */
const HUB_BASE_ENV_KEYS = [
  'NAVHUB_STORAGE_BASE_URL',
  'NAVHUB_API_BASE_URL',
  'NAVHUB_API_URL',
  'NEXT_PUBLIC_API_URL',
] as const

/**
 * 解析中枢基址：按优先级取第一个非空 env，缺省本机 8787；去末尾斜杠。
 * @param env 环境变量表（缺省 process.env，测试可注入）
 * @returns 中枢基址（无末尾斜杠）
 */
export function hubBaseUrl(env: Record<string, string | undefined> = process.env): string {
  for (const key of HUB_BASE_ENV_KEYS) {
    const value = env[key]?.trim()
    if (value) return value.replace(/\/+$/, '')
  }
  return 'http://127.0.0.1:8787'
}
