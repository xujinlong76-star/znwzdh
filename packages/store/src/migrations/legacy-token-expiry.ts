/**
 * 存量永久个人/管理员令牌回填过期（2026-12-14 安全残留，A 线 P1-2 尾巴）。
 *
 * 背景：#654 只堵新建（默认 365 天、禁止永久）；存量 `expires_at IS NULL`
 * 的令牌仍永久有效，泄露后无法靠「等它过期」止损。本迁移给存量未吊销的
 * NULL 过期令牌统一设一个宽限期过期点：
 *  - 宽限期默认 90 天，自**迁移执行时**起算（不按 created_at，避免老令牌
 *    一部署就集体失效）；`NAVHUB_LEGACY_TOKEN_GRACE_DAYS` 可调，钳制
 *    [7, 365] 天，非法值回落 90。
 *  - 只动 `expires_at IS NULL AND revoked_at IS NULL` 的行；已有过期点、
 *    已吊销行一律不碰。幂等：重跑时 NULL 行已不存在，零改动。
 *  - 不区分个人/管理员令牌：两类永久凭据的风险同构。显式
 *    NAVHUB_TOKEN_ALLOW_PERMANENT=true 的部署同样回填——该开关管的是
 *    「新建时可否选永久」，存量回填是整改动作；宽限期内运营可在令牌
 *    管理页把确需长期的令牌改回更长有效期（或重新签发）。
 *
 * 用户通知：站内令牌面板展示过期日期并对临期令牌出提示（api-tokens-panel），
 * token_audit 巡检对永久/临期令牌落审计 + 日志告警。通知文案见 PR 正文。
 *
 * 回滚：本迁移只写 expires_at 一列。回滚 = 把受影响行 expires_at 置回 NULL
 * （迁移前建议先备份；受影响行可用
 * `SELECT id FROM api_tokens WHERE expires_at = <迁移时点+宽限期>` 近似圈定，
 * 精确回滚依赖部署前备份）。代码回滚不自动还原数据。
 */
import type { Db } from "../driver.ts";

export const LEGACY_TOKEN_GRACE_DEFAULT_DAYS = 90;
export const LEGACY_TOKEN_GRACE_MIN_DAYS = 7;
export const LEGACY_TOKEN_GRACE_MAX_DAYS = 365;

/** 宽限天数解析：env 覆盖、钳制 [7,365]、非法回落默认 90。 */
export function resolveLegacyTokenGraceDays(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env.NAVHUB_LEGACY_TOKEN_GRACE_DAYS;
  if (raw === undefined || raw.trim() === "") return LEGACY_TOKEN_GRACE_DEFAULT_DAYS;
  const n = Number(raw);
  if (!Number.isFinite(n)) return LEGACY_TOKEN_GRACE_DEFAULT_DAYS;
  return Math.min(
    LEGACY_TOKEN_GRACE_MAX_DAYS,
    Math.max(LEGACY_TOKEN_GRACE_MIN_DAYS, Math.floor(n)),
  );
}

/** 存量令牌回填的过期点（毫秒）：迁移时点 + 宽限期。 */
export function legacyTokenExpiryAt(
  now: number = Date.now(),
  env: Record<string, string | undefined> = process.env,
): number {
  return now + resolveLegacyTokenGraceDays(env) * 86_400_000;
}

export async function migrateLegacyTokenExpiry(db: Db): Promise<void> {
  const expiresAt = legacyTokenExpiryAt();
  if (db.dialect === "pg" && db.pg) {
    await db.pg.query(
      "UPDATE api_tokens SET expires_at = $1 WHERE expires_at IS NULL AND revoked_at IS NULL",
      [expiresAt],
    );
  } else if (db.sqlite) {
    db.sqlite
      .prepare("UPDATE api_tokens SET expires_at = ? WHERE expires_at IS NULL AND revoked_at IS NULL")
      .run(expiresAt);
  }
}
