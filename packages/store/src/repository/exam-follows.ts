import type { Repository } from "../repository.ts";
import { randomUUID } from "node:crypto";
import type { ExamFollowRecord } from "./records.ts";
import { parseExamChecked, rowToExamFollow, serializeExamChecked } from "./dialect.ts";
import { clampOpTimestamp, fetchSyncPageRows, type SyncPageRequest } from "../sync-protocol.ts";

/**
 * 考试关注同步（U-379）：与追剧清单同步同一套协议 —— 批量 ops + 版本游标 + 墓碑软删。
 *
 * 约定（与 watchlist.ts 保持一致，不另造口径）：
 * - `updated_at` 既是「最后修改时间」也是同步水位（version），任何写路径都必须刷新它。
 * - 取消关注写 `deleted_at` 墓碑而非物理删除，增量拉取（listExamFollowsSince）**包含**墓碑，
 *   读列表（listExamFollows）过滤墓碑。
 * - 一场考试一行，按 (user_id, exam_id) 唯一；勾选节点以 JSON 数组存在 checked_json。
 *
 * 冲突口径（行级 LWW，与收藏/追剧同级）：op 的 `at` 小于存量 updated_at 就整行跳过
 * （同 at 按到达序后到胜出——3c 钳制会把不同到达时刻的未来 at 压到同一值），
 * 新勾选不能盖掉更新的勾选。两端同时勾选同一场考试时，后到的那次编辑获胜——
 * 另一端下次拉取即收敛到同一组勾选（不静默丢整场关注，只以时间戳决胜负）。
 * 取消关注与重新关注同样走行级 LWW：旧的取消关注到得晚，不会复活已重新关注的行。
 */

export type ExamFollowOp = {
  op: "follow" | "check" | "unfollow";
  examId: string;
  /** follow/check 时的全量勾选组（调用方发本地整组，不发增量差分） */
  checked?: string[] | undefined;
  /** 关注创建时间（follow 时由客户端带上，让多端汇合时 created_at 一致） */
  createdAt?: number | undefined;
  /** 客户端事件时间戳；缺省为服务端 now。用于 LWW 冲突判定 */
  at?: number | undefined;
};

export interface ExamFollowSyncSlice {
  items: ExamFollowRecord[];
  version: number;
  /** 3d 分页：true 表示还有下一页，续拉只认 nextCursor（version 此时只是本页进度） */
  hasMore: boolean;
  nextCursor: string | null;
}

// 列某用户关注的考试（未删除，创建时间升序）
export async function listExamFollows(repo: Repository, userId: string): Promise<ExamFollowRecord[]> {
  const rows = await repo.raw(
    "SELECT * FROM exam_follows WHERE user_id = ? AND deleted_at IS NULL ORDER BY created_at ASC",
    [userId],
  );
  return rows.map(rowToExamFollow);
}

/**
 * 增量拉取：updated_at > since 的行（含墓碑）。
 * 不传 page = 旧协议全量返回、version 为全量水位；传 page 进入分页模式
 * （limit + (updated_at,id) 复合游标，见 sync-protocol.ts 的兼容口径）。
 */
export async function listExamFollowsSince(
  repo: Repository,
  userId: string,
  since: number,
  page?: SyncPageRequest,
): Promise<ExamFollowSyncSlice> {
  const { rows, meta, pageEndUpdatedAt } = await fetchSyncPageRows(
    (sql, params) => repo.raw(sql, params),
    "exam_follows",
    userId,
    since,
    page,
  );
  const items = rows.map(rowToExamFollow);
  // 分页未拉完时 version 只报本页进度，末页/旧协议报全量水位（同收藏口径）。
  const version = meta.hasMore
    ? Math.max(pageEndUpdatedAt ?? since, since)
    : await currentVersion(repo, userId, since);
  return { items, version, hasMore: meta.hasMore, nextCursor: meta.nextCursor };
}

/** 当前同步水位：MAX(updated_at)；空表 / 时钟回拨时退回 since，游标不后退 */
async function currentVersion(repo: Repository, userId: string, since: number): Promise<number> {
  const row = (await repo.raw(
    "SELECT MAX(updated_at) AS v FROM exam_follows WHERE user_id = ?",
    [userId],
  ))[0];
  const max = row?.v == null ? 0 : Number(row.v);
  return Math.max(Number.isFinite(max) ? max : 0, since);
}

/**
 * 批量应用客户端 ops（LWW），口径与 applyWatchOps 一致：
 * 逐条按 `at` 与该行 updated_at 比较，小于存量才跳过（同 at 后到胜出）；全部包在一个事务里。
 * follow = 全量覆盖语义（清墓碑 + 写勾选组）；check = 只改勾选组（无存量行或
 * 已取消关注时跳过——没关注的考试不接受勾选，与纯规则层 toggleNodeCheck 同口径）；
 * unfollow = 写墓碑（无存量行时也落一行墓碑，让「先取消关注后重新关注」的
 * 另一端能得知取消关注发生过）。
 */
export async function applyExamFollowOps(
  repo: Repository,
  userId: string,
  ops: ExamFollowOp[],
): Promise<{ applied: number; version: number; clampedOps: number }> {
  return repo.withTransaction(async () => {
    let applied = 0;
    let clampedOps = 0;
    for (const op of ops) {
      // 3c：at / createdAt 先钳进 [now−30d, now+5min] 再参与 LWW
      // （与收藏/追剧同口径，见 sync-protocol.ts）。
      const now = Date.now();
      const clampedAt = clampOpTimestamp(op.at, now);
      const clampedCreated = clampOpTimestamp(op.createdAt, now);
      if (clampedAt.clamped || clampedCreated.clamped) clampedOps += 1;
      const at = clampedAt.value;
      const createdAtClamped =
        typeof op.createdAt === "number" && Number.isFinite(op.createdAt)
          ? Math.min(clampedCreated.value, at)
          : at;
      const checked = op.checked !== undefined ? parseExamChecked(serializeExamChecked(op.checked)) : [];
      const row = (await repo.raw(
        "SELECT id, updated_at, deleted_at FROM exam_follows WHERE user_id = ? AND exam_id = ? LIMIT 1",
        [userId, op.examId],
      ))[0];
      if (row && at < Number(row.updated_at ?? 0)) continue;

      if (!row) {
        if (op.op === "check") continue;
        const createdAt = createdAtClamped;
        await repo.run(
          `INSERT INTO exam_follows
             (id, user_id, exam_id, checked_json, created_at, updated_at, deleted_at)
           VALUES (?,?,?,?,?,?,?)`,
          [
            randomUUID(),
            userId,
            op.examId,
            op.op === "unfollow" ? "[]" : serializeExamChecked(checked),
            createdAt,
            at,
            op.op === "unfollow" ? at : null,
          ],
        );
        applied += 1;
        continue;
      }

      if (op.op === "unfollow") {
        await repo.run(
          "UPDATE exam_follows SET checked_json = '[]', deleted_at = ?, updated_at = ? WHERE user_id = ? AND exam_id = ?",
          [at, at, userId, op.examId],
        );
        applied += 1;
        continue;
      }

      if (op.op === "check" && row.deleted_at != null) continue;
      // follow 清墓碑并写勾选组；check 只改勾选组（不复活墓碑、不动 created_at）
      if (op.op === "follow") {
        await repo.run(
          "UPDATE exam_follows SET checked_json = ?, deleted_at = NULL, updated_at = ? WHERE user_id = ? AND exam_id = ?",
          [serializeExamChecked(checked), at, userId, op.examId],
        );
      } else {
        await repo.run(
          "UPDATE exam_follows SET checked_json = ?, updated_at = ? WHERE user_id = ? AND exam_id = ?",
          [serializeExamChecked(checked), at, userId, op.examId],
        );
      }
      applied += 1;
    }

    const version = await currentVersion(repo, userId, 0);
    return { applied, version, clampedOps };
  });
}

/** 清空云端考试关注（供数据管理域调用）；软删墓碑供其它端同步取消关注 */
export async function clearExamFollows(repo: Repository, userId: string): Promise<number> {
  const now = Date.now();
  return repo.runCount(
    "UPDATE exam_follows SET checked_json = '[]', deleted_at = ?, updated_at = ? WHERE user_id = ? AND deleted_at IS NULL",
    [now, now, userId],
  );
}
