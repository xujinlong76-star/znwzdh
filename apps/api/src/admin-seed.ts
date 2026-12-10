/**
 * E2E/dev 专用 admin 播种（fix/admin-seed-e2e-1205）。
 *
 * 背景：better-auth 迁移后空库没有任何 admin 账号播种路径——登录页
 * 「以管理员身份一键进入」走 signIn.email(admin@navhub.local)，账号不存在恒 401，
 * admin-* E2E 24 条必败并烧重试（量测实证：空库 user/account 均为 0 行）。
 *
 * 安全边界（硬约束）：
 *  - 仅当运维显式设置 NAVHUB_E2E_ADMIN_SEED=1 且提供 NAVHUB_E2E_ADMIN_PASSWORD
 *    时才播种；口令只从 env 注入，本文件与仓库不写死任何可用口令。
 *  - 生产环境（NODE_ENV=production）一律拒绝播种，唯一例外是生产构建 E2E
 *    （NAVHUB_E2E_PROD=1，DIY Layout CI 的既有口径）——仍须两个 env 齐全。
 *  - 播种走 store 层特权建号 seedPrivilegedUser（users + better-auth 投影
 *    同事务双写，provider_id='credential'，邮箱预验证）。2026-12-05 集成
 *    组装订正：原走 better-auth signUpEmail，R01（disableSignUp）后原生
 *    注册端点恒拒（"sign up is not enabled"），播种改走特权路径；公开
 *    注册面继续关闭，安全边界不变。
 *  - 幂等：邮箱已存在则跳过（不重置口令、不覆盖真实账号）。
 *  - 显式开启后播种失败直接抛错：让 E2E 在启动期 loud-fail，
 *    而不是 24 条用例逐条超时烧重试。
 */
import type { AppContext } from "./context.ts";
import type { BetterAuthHost } from "./auth-better.ts";

/** 管理员固定身份邮箱（与 web 侧 isAdminAccessAllowed 的固定放行口径一致）。 */
export const E2E_ADMIN_EMAIL = "admin@navhub.local";

export interface AdminSeedPlan {
  enabled: boolean;
  /** 未启用时的原因（可观测，不含口令）。 */
  reason: string;
  email: string;
  password: string | null;
}

export function resolveAdminSeedPlan(env: NodeJS.ProcessEnv): AdminSeedPlan {
  const password = env.NAVHUB_E2E_ADMIN_PASSWORD?.trim() || null;
  if (env.NAVHUB_E2E_ADMIN_SEED !== "1") {
    return { enabled: false, reason: "NAVHUB_E2E_ADMIN_SEED 未开启", email: E2E_ADMIN_EMAIL, password: null };
  }
  if (!password) {
    return { enabled: false, reason: "NAVHUB_E2E_ADMIN_PASSWORD 未提供", email: E2E_ADMIN_EMAIL, password: null };
  }
  const isProd = env.NODE_ENV === "production";
  const isProdE2e = env.NAVHUB_E2E_PROD === "1";
  if (isProd && !isProdE2e) {
    return { enabled: false, reason: "生产环境拒绝播种（NODE_ENV=production）", email: E2E_ADMIN_EMAIL, password: null };
  }
  // P2-5：非回环域名下拒绝播种（防止 NAVHUB_E2E_ADMIN_SEED 被误开启后通过公网 seeding）
  const publicUrl = env.NAVHUB_PUBLIC_URL;
  if (publicUrl) {
    try {
      const u = new URL(publicUrl);
      const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
      const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
      if (!isLoopback && !isProdE2e) {
        return { enabled: false, reason: "非回环域名拒绝播种", email: E2E_ADMIN_EMAIL, password: null };
      }
    } catch {
      return { enabled: false, reason: "NAVHUB_PUBLIC_URL 解析失败", email: E2E_ADMIN_EMAIL, password: null };
    }
  }
  return { enabled: true, reason: "显式开启", email: E2E_ADMIN_EMAIL, password };
}

export interface AdminSeedResult {
  seeded: boolean;
  reason: string;
}

/**
 * 按计划确保 E2E admin 存在。未启用时零写库直接返回；
 * 启用且账号已存在时跳过；启用且播种失败时抛错（fail loud）。
 */
export async function ensureE2eAdminSeeded(
  ctx: AppContext,
  // host 保留签名兼容（播种已改走 store 特权建号，不再经 better-auth 注册端点）
  _host: BetterAuthHost,
  env: NodeJS.ProcessEnv = process.env,
): Promise<AdminSeedResult> {
  const plan = resolveAdminSeedPlan(env);
  if (!plan.enabled || !plan.password) {
    return { seeded: false, reason: plan.reason };
  }
  const existing = await ctx.repo.raw('SELECT id FROM "user" WHERE email = ?', [plan.email]);
  if (existing.length > 0) {
    return { seeded: false, reason: "admin 账号已存在，跳过" };
  }
  await ctx.repo.seedPrivilegedUser(
    "admin",
    plan.email,
    plan.password,
  );
  const accounts = await ctx.repo.raw(
    'SELECT a.provider_id AS pid FROM account a JOIN "user" u ON u.id = a.user_id WHERE u.email = ?',
    [plan.email],
  );
  if (accounts.length !== 1 || accounts[0]?.pid !== "credential") {
    throw new Error("[navhub-auth] E2E admin 播种后 account 行异常（provider 应为 credential 且仅一行）");
  }
  return { seeded: true, reason: "已播种" };
}
