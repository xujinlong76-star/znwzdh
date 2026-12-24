/**
 * 收藏清除代际 clear_epoch（198 派单包①，206 线）：独立成文件避免
 * safety.ts ↔ identity.ts 循环导入（safety 聚合读 identity，identity
 * 合并与 user-data 注销又要读写 epoch）。
 */
import type { Repository } from "../repository.ts";

/**
 * 收藏清除代际 clear_epoch（2026-12-24，198 派单包①）：只用 domain='favorites' 行。
 * 清除动作在同一事务内 +1；批量同步在同一事务内比对，旧 epoch 整批拒绝，
 * 防离线设备以清除后时间戳回灌复活（墓碑 LWW 挡不住、purge 后更无参照）。
 * epoch 只增不减、永不重置；recordSyncSuccess/Failure 的 upsert 不写此列，
 * ON CONFLICT 更新也不得触碰它（守卫：水位写入后 epoch 不变）。
 * 无行 = 0（从未清除），与旧客户端不带 clearEpoch 视为 0 对齐。
 */
export async function getClearEpoch(repo: Repository, identity: string): Promise<number> {
  const row = (
    await repo.raw(
      "SELECT clear_epoch FROM user_sync_state WHERE identity = ? AND domain = 'favorites' LIMIT 1",
      [identity],
    )
  )[0];
  const v = Number(row?.clear_epoch ?? 0);
  return Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0;
}

/**
 * epoch+1 并回读新值。调用方必须已在事务内（清除三触发点同事务原子完成）：
 * PG 靠行锁串行化并发清除（恰 +2），SQLite 靠 BEGIN IMMEDIATE 写锁。
 * upsert 只动 clear_epoch/updated_at，不清同步水位字段。
 */
export async function bumpClearEpoch(repo: Repository, identity: string, at = Date.now()): Promise<number> {
  await repo.run(
    `INSERT INTO user_sync_state (identity, domain, last_success_at, last_failure_at, last_error_code, updated_at, clear_epoch)
     VALUES (?, 'favorites', NULL, NULL, NULL, ?, 1)
     ON CONFLICT(identity, domain) DO UPDATE SET clear_epoch = user_sync_state.clear_epoch + 1, updated_at = excluded.updated_at`,
    [identity, at],
  );
  return getClearEpoch(repo, identity);
}

/** epoch 抬到至少 floor（合并取 max / 注销墓碑），永不回退。事务内调用。 */
export async function raiseClearEpochTo(repo: Repository, identity: string, floor: number, at = Date.now()): Promise<number> {
  const target = Math.max(0, Math.trunc(floor) || 0);
  await repo.run(
    `INSERT INTO user_sync_state (identity, domain, last_success_at, last_failure_at, last_error_code, updated_at, clear_epoch)
     VALUES (?, 'favorites', NULL, NULL, NULL, ?, ?)
     ON CONFLICT(identity, domain) DO UPDATE SET clear_epoch = CASE WHEN user_sync_state.clear_epoch < excluded.clear_epoch THEN excluded.clear_epoch ELSE user_sync_state.clear_epoch END, updated_at = excluded.updated_at`,
    [identity, at, target],
  );
  return getClearEpoch(repo, identity);
}

