import type { Repository } from "../repository.ts";
import { randomUUID } from "node:crypto";
import type { WatchCadence, WatchEntryRecord } from "./records.ts";
import { parseWatchCadence, rowToWatchEntry, serializeWatchCadence } from "./dialect.ts";
import { clampOpTimestamp, fetchSyncPageRows, type SyncPageRequest } from "../sync-protocol.ts";

/**
 * 追剧清单同步：与收藏同步（M1）同一套协议 —— 批量 ops + 版本游标 + 墓碑软删。
 *
 * 约定（与 favorites.ts 保持一致，不另造口径）：
 * - `updated_at` 既是「最后修改时间」也是同步水位（version），任何写路径都必须刷新它。
 * - 删除写 `deleted_at` 墓碑而非物理删除，增量拉取（listWatchSince）**包含**墓碑，
 *   读列表（listWatchEntries）过滤墓碑。
 * - 条目按 (user_id, drama_key) 唯一：drama_key 由客户端按
 *   `${platformSiteId}::${归一化剧名}` 生成，同一部剧在两台设备上各加一次会自然汇合。
 */

export type WatchOp = {
  op: "add" | "update" | "remove";
  key: string;
  title?: string | undefined;
  platformSiteId?: string | undefined;
  platformTitle?: string | undefined;
  playUrl?: string | undefined;
  icon?: string | null | undefined;
  episode?: number | undefined;
  priority?: "high" | "normal" | undefined;
  cadence?: WatchCadence | undefined;
  remind?: boolean | undefined;
  dismissedOn?: string | null | undefined;
  lastProgressAt?: number | undefined;
  /** 条目创建时间（add 时由客户端带上，让多端汇合时 created_at 一致） */
  createdAt?: number | undefined;
  /** 客户端事件时间戳；缺省为服务端 now。用于 LWW 冲突判定 */
  at?: number | undefined;
};

export interface WatchSyncSlice {
  items: WatchEntryRecord[];
  version: number;
  /** 3d 分页：true 表示还有下一页，续拉只认 nextCursor（version 此时只是本页进度） */
  hasMore: boolean;
  nextCursor: string | null;
}

// 列某用户的追剧条目（未删除，创建时间倒序）
export async function listWatchEntries(repo: Repository, userId: string): Promise<WatchEntryRecord[]> {
  const rows = await repo.raw(
    "SELECT * FROM watch_entries WHERE user_id = ? AND deleted_at IS NULL ORDER BY created_at DESC",
    [userId],
  );
  return rows.map(rowToWatchEntry);
}

/**
 * 增量拉取：updated_at > since 的行（含墓碑）。
 * 不传 page = 旧协议全量返回、version 为全量水位；传 page 进入分页模式
 * （limit + (updated_at,id) 复合游标，见 sync-protocol.ts 的兼容口径）。
 */
export async function listWatchSince(
  repo: Repository,
  userId: string,
  since: number,
  page?: SyncPageRequest,
): Promise<WatchSyncSlice> {
  const { rows, meta, pageEndUpdatedAt } = await fetchSyncPageRows(
    (sql, params) => repo.raw(sql, params),
    "watch_entries",
    userId,
    since,
    page,
  );
  const items = rows.map(rowToWatchEntry);
  // 分页未拉完时 version 只报本页进度，末页/旧协议报全量水位（同收藏口径）。
  const version = meta.hasMore
    ? Math.max(pageEndUpdatedAt ?? since, since)
    : await currentVersion(repo, userId, since);
  return { items, version, hasMore: meta.hasMore, nextCursor: meta.nextCursor };
}

/** 当前同步水位：MAX(updated_at)；空表 / 时钟回拨时退回 since，游标不后退 */
async function currentVersion(repo: Repository, userId: string, since: number): Promise<number> {
  const row = (await repo.raw(
    "SELECT MAX(updated_at) AS v FROM watch_entries WHERE user_id = ?",
    [userId],
  ))[0];
  const max = row?.v == null ? 0 : Number(row.v);
  return Math.max(Number.isFinite(max) ? max : 0, since);
}

// 集数裁到 0–100000（非法值按 0）
function clampEpisode(value: unknown): number {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : 0;
  return Math.min(Math.max(n, 0), 100_000);
}

/**
 * 批量应用客户端 ops（LWW），口径与 applyFavoriteOps 一致：
 * 逐条按 `at` 与该行 updated_at 比较，小于存量才跳过（同 at 后到胜出，
 * 与收藏口径一致）；全部包在一个事务里。
 * add = 全量覆盖语义（清墓碑 + 写全字段，没传的按默认/空）；update = 局部补丁
 * （只改传入字段）；remove = 写墓碑（无存量行时也落一行墓碑，让「先删后加」的
 * 另一端能得知删除发生过）。
 */
export async function applyWatchOps(
  repo: Repository,
  userId: string,
  ops: WatchOp[],
  // 请求携带的清除代际（209 单 B 预实施）：线形按 243 收藏 clear_epoch
  // 契约预留，旧客户端不带 = 0。243 的 user_sync_state.clear_epoch 列
  // 合入前本域未启用门控：不比对、不拒绝，响应恒回 clearEpoch=0 /
  // epochRejected=0；243 合入后在此同事务比对 domain='watchlist' 行，
  // 旧代际整批拒绝（epochRejected=ops 数）、pull 照常，与收藏同法。
  // 在此之前离线旧设备仍可能以清除后时间戳 LWW 复活，缺口如实登记，
  // 客户端不得据恒 0 值做丢弃本地队列的决策。
  requestClearEpoch = 0,
): Promise<{ applied: number; version: number; clampedOps: number; clearEpoch: number; epochRejected: number }> {
  void requestClearEpoch;
  return repo.withTransaction(async () => {
    let applied = 0;
    let clampedOps = 0;
    for (const op of ops) {
      // 3c：at / createdAt / lastProgressAt 先钳进 [now−30d, now+5min]
      // 再落库——未来 at 会毒化 LWW 水位，未来 createdAt/lastProgressAt
      // 会污染排序与「最近进度」展示（见 sync-protocol.ts）。
      const now = Date.now();
      const clampedAt = clampOpTimestamp(op.at, now);
      const clampedCreated = clampOpTimestamp(op.createdAt, now);
      // lastProgressAt 的 0/缺省是「未设进度」的既有哨兵，不当断言时间钳
      const progressAsserted =
        typeof op.lastProgressAt === "number" && Number.isFinite(op.lastProgressAt) && op.lastProgressAt > 0;
      const clampedProgress = clampOpTimestamp(progressAsserted ? op.lastProgressAt : undefined, now);
      if (clampedAt.clamped || clampedCreated.clamped || clampedProgress.clamped) clampedOps += 1;
      const at = clampedAt.value;
      // createdAt 缺省沿用 at；断言值钳后仍不得晚于本行 updated_at（at）
      const createdAtClamped =
        typeof op.createdAt === "number" && Number.isFinite(op.createdAt)
          ? Math.min(clampedCreated.value, at)
          : at;
      const progressOr = (fallback: number): number => (progressAsserted ? clampedProgress.value : fallback);
      const row = (await repo.raw(
        "SELECT id, updated_at, deleted_at FROM watch_entries WHERE user_id = ? AND drama_key = ? LIMIT 1",
        [userId, op.key],
      ))[0];
      if (row && at < Number(row.updated_at ?? 0)) continue;

      if (!row) {
        if (op.op === "update") continue;
        const createdAt = createdAtClamped;
        await repo.run(
          `INSERT INTO watch_entries
             (id, user_id, drama_key, title, platform_site_id, platform_title, play_url, icon,
              episode, priority, cadence, remind, dismissed_on, last_progress_at,
              created_at, updated_at, deleted_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [
            randomUUID(),
            userId,
            op.key,
            op.op === "add" ? (op.title ?? "") : "",
            op.op === "add" ? (op.platformSiteId ?? "") : "",
            op.op === "add" ? (op.platformTitle ?? "") : "",
            op.op === "add" ? (op.playUrl ?? "") : "",
            op.op === "add" ? (op.icon ?? null) : null,
            op.op === "add" ? clampEpisode(op.episode) : 0,
            op.op === "add" && op.priority === "high" ? "high" : "normal",
            op.op === "add" ? serializeWatchCadence(op.cadence) : serializeWatchCadence(undefined),
            op.op === "add" && op.remind === false ? 0 : 1,
            op.op === "add" ? (op.dismissedOn ?? null) : null,
            op.op === "add" ? progressOr(createdAt) : createdAt,
            createdAt,
            at,
            op.op === "remove" ? at : null,
          ],
        );
        applied += 1;
        continue;
      }

      if (op.op === "remove") {
        await repo.run(
          "UPDATE watch_entries SET deleted_at = ?, updated_at = ? WHERE user_id = ? AND drama_key = ?",
          [at, at, userId, op.key],
        );
        applied += 1;
        continue;
      }

      const sets: string[] = [];
      const params: unknown[] = [];
      if (op.op === "add") {
        // add 是"全量覆盖"语义：清墓碑并写全字段（没传就是默认/空）
        sets.push(
          "deleted_at = NULL",
          "title = ?",
          "platform_site_id = ?",
          "platform_title = ?",
          "play_url = ?",
          "icon = ?",
          "episode = ?",
          "priority = ?",
          "cadence = ?",
          "remind = ?",
          "dismissed_on = ?",
          "last_progress_at = ?",
        );
        params.push(
          op.title ?? "",
          op.platformSiteId ?? "",
          op.platformTitle ?? "",
          op.playUrl ?? "",
          op.icon ?? null,
          clampEpisode(op.episode),
          op.priority === "high" ? "high" : "normal",
          serializeWatchCadence(op.cadence),
          op.remind === false ? 0 : 1,
          op.dismissedOn ?? null,
          progressOr(at),
        );
      } else {
        // update 是"局部补丁"语义：只改传入的字段，未传的保持原值
        if (op.title !== undefined) { sets.push("title = ?"); params.push(op.title); }
        if (op.platformSiteId !== undefined) { sets.push("platform_site_id = ?"); params.push(op.platformSiteId); }
        if (op.platformTitle !== undefined) { sets.push("platform_title = ?"); params.push(op.platformTitle); }
        if (op.playUrl !== undefined) { sets.push("play_url = ?"); params.push(op.playUrl); }
        if (op.icon !== undefined) { sets.push("icon = ?"); params.push(op.icon); }
        if (op.episode !== undefined) { sets.push("episode = ?"); params.push(clampEpisode(op.episode)); }
        if (op.priority !== undefined) { sets.push("priority = ?"); params.push(op.priority === "high" ? "high" : "normal"); }
        if (op.cadence !== undefined) { sets.push("cadence = ?"); params.push(serializeWatchCadence(op.cadence)); }
        if (op.remind !== undefined) { sets.push("remind = ?"); params.push(op.remind === false ? 0 : 1); }
        if (op.dismissedOn !== undefined) { sets.push("dismissed_on = ?"); params.push(op.dismissedOn); }
        if (op.lastProgressAt !== undefined) { sets.push("last_progress_at = ?"); params.push(progressOr(0)); }
        // 补丁顺带复活墓碑行没有意义：update 命中已删行时保持墓碑（与收藏口径一致，
        // 收藏的 update 同样不清 deleted_at —— 复活只能走 add 全量覆盖）
      }
      sets.push("updated_at = ?");
      params.push(at, userId, op.key);
      await repo.run(`UPDATE watch_entries SET ${sets.join(", ")} WHERE user_id = ? AND drama_key = ?`, params);
      applied += 1;
    }

    const version = await currentVersion(repo, userId, 0);
    return { applied, version, clampedOps, clearEpoch: 0, epochRejected: 0 };
  });
}

export interface ClearWatchlistResult {
  removed: number;
  checkStatesRemoved: number;
}

/**
 * 清空云端追剧清单（209 单 B 预实施，prune watchlist 域触发点）：
 * 同一事务内条目全软删墓碑（供其它端增量同步删除）+ drama_check_states
 * 物理删（集数基线是个人数据，「已清除」后不留云端残留、也不再参与
 * 通知比对）+ 审计（auditStrict，与清除原子提交）。收藏域不触碰，
 * 两域清除互不影响、文案逐域列明（209 §3）。
 * epoch+1 同事务递增待 243 的 clear_epoch 列合入后接线（domain=
 * 'watchlist' 独立行）；在此之前本清除不防离线旧设备 LWW 回灌，
 * 不得对外宣称防复活已生效。本地 localStorage 由前端自行处理（单 C）。
 */
export async function clearWatchlist(
  repo: Repository,
  userId: string,
  audit?: { ip?: string | undefined; via: string },
): Promise<ClearWatchlistResult> {
  return repo.withTransaction(async () => {
    const now = Date.now();
    const removed = await repo.runCount(
      "UPDATE watch_entries SET deleted_at = ?, updated_at = ? WHERE user_id = ? AND deleted_at IS NULL",
      [now, now, userId],
    );
    const checkStatesRemoved = await repo.runCount(
      "DELETE FROM drama_check_states WHERE user_id = ?",
      [userId],
    );
    await repo.auditStrict({
      ip: audit?.ip,
      actor: userId,
      actorKind: "user",
      action: "user.watchlist_clear",
      target: userId,
      diff: { via: audit?.via ?? "clear", removed, checkStatesRemoved },
    });
    return { removed, checkStatesRemoved };
  });
}

/** 清空云端追剧清单（旧门面兼容）；软删墓碑供其它端同步删除 */
export async function clearWatchEntries(repo: Repository, userId: string): Promise<number> {
  const { removed } = await clearWatchlist(repo, userId, { via: "clear" });
  return removed;
}

export { parseWatchCadence };
