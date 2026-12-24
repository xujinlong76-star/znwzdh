/**
 * 凭据治理巡检任务（token_audit）。
 *
 * 扫描临期、过期、长期闲置的 API 凭据并落审计：凭据过期与泄露往往是
 * 静默发生的，运维不可能天天盯列表，定期巡检可以在凭据失效前预警、
 * 在僵尸凭据存在时提醒吊销。只报告不吊销——吊销是运营决策。
 */
import type { AppContext } from "../../context.ts";
import type { JobRunHandle } from "../../jobs.ts";

export async function runTokenAuditTask(
  ctx: AppContext,
  options: { expiringDays?: number; dormantDays?: number } = {},
  run?: JobRunHandle,
): Promise<void> {
  const tokens = await ctx.repo.listApiTokens();
  const now = Date.now();
  const DAY = 86_400_000;
  const expiringThresholdMs = (options.expiringDays ?? 14) * DAY;
  const dormantThresholdMs = (options.dormantDays ?? 90) * DAY;

  const expired: string[] = [];
  const expiring: string[] = [];
  const dormant: string[] = [];
  // 永久令牌（expiresAt=NULL）：存量回填迁移后应为 0；仍出现说明是回填后
  // 新签的永久令牌（ALLOW_PERMANENT 放行）或回填未跑，必须显式告警，
  // 不能像此前那样在巡检里隐形。
  const permanent: string[] = [];

  for (const t of tokens) {
    // 停手边界：令牌量大时逐条查信号零成本，停机不把整表扫完才收手
    if (run?.shouldStop()) return;
    if (t.revokedAt != null) continue; // 已吊销的不重复告警
    if (t.expiresAt == null) {
      permanent.push(t.id);
    } else if (t.expiresAt != null) {
      if (t.expiresAt <= now) {
        expired.push(t.id);
      } else if (t.expiresAt - now <= expiringThresholdMs) {
        expiring.push(t.id);
      }
    }
    const lastActive = t.lastUsedAt ?? t.createdAt;
    if (now - lastActive >= dormantThresholdMs) {
      dormant.push(t.id);
    }
  }

  if (expired.length > 0 || expiring.length > 0 || dormant.length > 0 || permanent.length > 0) {
    await ctx.repo.audit({
      actor: "system:job-runner",
      actorKind: "job",
      action: "token.audit",
      diff: {
        totalChecked: tokens.length,
        expiredCount: expired.length,
        expiringCount: expiring.length,
        dormantCount: dormant.length,
        permanentCount: permanent.length,
        expiredIds: expired,
        expiringIds: expiring,
        dormantIds: dormant,
        permanentIds: permanent,
      },
    });
    if (expiring.length > 0) {
      console.warn(`[navhub-token-audit] 发现 ${expiring.length} 条凭据即将过期`);
    }
    if (expired.length > 0) {
      console.warn(`[navhub-token-audit] 发现 ${expired.length} 条凭据已过期且尚未吊销`);
    }
    if (permanent.length > 0) {
      console.warn(`[navhub-token-audit] 发现 ${permanent.length} 条永不过期凭据（存量回填后不应存在，请核查签发策略）`);
    }
  }
}
