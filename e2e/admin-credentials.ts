/**
 * E2E 管理员凭据（2026-12-05）。
 *
 * 为什么不再点「以管理员身份一键进入」：
 *   better-auth 迁移后，那条按钮发的是空口令，服务端 verify 桥对空口令直接判失败
 *   （apps/api/src/auth-better.ts:53），且 E2E 库每轮重置后没有任何管理员账号。
 *   于是改成：起栈后由 apps/api/scripts/e2e-seed-admin.mjs 播一条 credential 管理员，
 *   用例走登录表单填邮箱 + 口令。口令只在测试进程内使用，产品代码与客户端 bundle 都不落常量。
 *
 * 可用 NAVHUB_ADMIN_PASSWORD 覆盖（本地想沿用真实管理口令时）。
 */
export const E2E_ADMIN_ID = 'admin';
export const E2E_ADMIN_EMAIL = 'admin@navhub.local';
export const E2E_ADMIN_PASSWORD = process.env.NAVHUB_ADMIN_PASSWORD || 'navhub-e2e-admin-pass';
