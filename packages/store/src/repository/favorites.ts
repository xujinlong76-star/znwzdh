import type { Repository } from "../repository.ts";
import { normalizeQuicklinkPair, type QuicklinkPair } from "@navhub/core";
import { buildKeysetPredicate, encodeKeysetCursor, parseKeysetCursor, type KeysetKey } from "../keyset.ts";
import { randomUUID } from "node:crypto";
import type {
  FavoriteFolderRecord,
  FavoriteRecord,
} from "./records.ts";
import {
  rowToFavorite,
  rowToFolder,
} from "./dialect.ts";
import { chunkList, inPredicate } from "../sql-in.ts";
import { clampOpTimestamp, fetchSyncPageRows, type SyncPageRequest } from "../sync-protocol.ts";
import { bumpClearEpoch, getClearEpoch } from "./clear-epoch.ts";

/**
 * 收藏同步（M1）：批量 ops + 版本游标 + 墓碑软删。
 *
 * 约定：
 * - `updated_at` 既是「最后修改时间」也是同步水位（version）。任何写路径都必须刷新它，
 *   否则增量拉取会漏事件。
 * - 删除写 `deleted_at` 墓碑而非物理删除：物理删除在增量同步里没有痕迹，
 *   另一端永远不知道这条收藏被删了。
 * - 读列表（listFavorites）过滤墓碑；增量拉取（listFavoritesSince）**包含**墓碑。
 */

/** 标签契约（T22）：最多 8 个、每个 1-24 字符（trim 后），去重；空集 = null（未打标签） */
export const FAVORITE_TAGS_MAX = 8;
export const FAVORITE_TAG_MAX_LEN = 24;

/** 返回 JSON 存储串或 null；非法形状一律收敛成 null（调用方无需再判） */
export function normalizeFavoriteTags(input: unknown): string | null {
  if (!Array.isArray(input)) return null;
  const seen = new Set<string>();
  for (const raw of input) {
    if (typeof raw !== "string") continue;
    const tag = raw.trim().slice(0, FAVORITE_TAG_MAX_LEN);
    if (!tag) continue;
    seen.add(tag);
    if (seen.size >= FAVORITE_TAGS_MAX) break;
  }
  return seen.size > 0 ? JSON.stringify([...seen]) : null;
}

/** 库里的 JSON 串 → 数组（读取侧）；坏数据返回 null */
export function parseFavoriteTagsJson(raw: unknown): string[] | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    const tags = parsed.filter((t): t is string => typeof t === "string" && t.trim().length > 0);
    return tags.length > 0 ? tags : null;
  } catch {
    return null;
  }
}

/**
 * Quicklinks 对的局部结算（update 语义）：未传侧取现值，任一侧显式 null
 * = 清除整对（半对不可用，留半截只会制造假同步）；结算结果再过
 * normalizeQuicklinkPair，非法组合收敛双 null。
 */
function settleQuicklinkPair(
  current: QuicklinkPair,
  patch: { quickPrefix?: string | null | undefined; templateUrl?: string | null | undefined },
): QuicklinkPair {
  if (patch.quickPrefix === null || patch.templateUrl === null) {
    return { quickPrefix: null, templateUrl: null };
  }
  return normalizeQuicklinkPair(
    patch.quickPrefix !== undefined ? patch.quickPrefix : current.quickPrefix,
    patch.templateUrl !== undefined ? patch.templateUrl : current.templateUrl,
  );
}

export type FavoriteOp = {
  op: "add" | "update" | "remove";
  siteId: string;
  folderId?: string | null | undefined;
  note?: string | null | undefined;
  /** 标签（T22）：add = 全量覆盖；update 仅在显式传入时写；null = 清除（同步 null 语义） */
  tags?: string[] | null | undefined;
  /**
   * Quicklinks 对（quickPrefix/templateUrl）：add = 全量覆盖对；
   * update 任一字段出现即按对结算（未传侧取现值，任一侧 null = 清除整对）；
   * 非法对收敛双 null（normalizeQuicklinkPair），不卡整批。
   */
  quickPrefix?: string | null | undefined;
  templateUrl?: string | null | undefined;
  /** 客户端事件时间戳；缺省为服务端 now。用于 LWW 冲突判定 */
  at?: number | undefined;
};

export interface FavoriteSyncSlice {
  items: FavoriteRecord[];
  version: number;
  /** 3d 分页：true 表示还有下一页，续拉只认 nextCursor（version 此时只是本页进度） */
  hasMore: boolean;
  nextCursor: string | null;
}

export async function listFavorites(repo: Repository, userId: string): Promise<FavoriteRecord[]> {
  const rows = await repo.raw(
    "SELECT * FROM favorites WHERE user_id = ? AND deleted_at IS NULL ORDER BY created_at DESC",
    [userId],
  );
  return rows.map(rowToFavorite);
}

/** 收藏列表的检索 / 排序 / 分页参数（N8：万级收藏可用） */
export interface FavoriteListQuery {
  /** 关键词：匹配收藏备注、站点标题、站点地址（大小写不敏感） */
  q?: string | undefined;
  /** 限定某个收藏夹；空串 / 缺省 = 全部 */
  folderId?: string | null;
  /** created（默认，新→旧）| title（标题升序） */
  sort?: "created" | "title";
  limit?: number;
  offset?: number;
  /** Keyset 游标（M12）：传了就走 WHERE 键谓词，不再 OFFSET；与 offset 二选一，游标优先。 */
  cursor?: string | undefined;
}

export interface FavoriteListPage {
  items: FavoriteRecord[];
  /** 满足筛选条件的总条数（不受 limit 影响），供前端显示「x / y」与判断 hasMore */
  total: number;
  hasMore: boolean;
  /** 游标页的下一页游标；offset 页或已到末页时为 null。 */
  nextCursor: string | null;
}

/**
 * LIKE 通配符转义：用户输入的 `%` / `_` 必须当字面量，否则搜 `100%` 会变成前缀通配。
 * 反斜杠本身要先转义（顺序不能反）。
 */
function escapeLikeTerm(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => "\\" + ch);
}

/**
 * 收藏列表分页版（`GET /api/favorites?limit=…`）。
 *
 * 与 `listFavorites` 的分工：后者是**全量**，供导出 / 书签 HTML / 画像聚合使用——
 * 那些场景少一条就是数据丢失，绝不能加 LIMIT。这里只服务列表 UI。
 *
 * 关键词检索必须 JOIN sites：收藏行本身只有 note，用户眼里的「标题/网址」在 sites 表。
 * 站点被软删时 LEFT JOIN 仍保留收藏行（title/url 为 NULL），只按备注命中。
 */
export async function listFavoritesPage(
  repo: Repository,
  userId: string,
  query: FavoriteListQuery = {},
): Promise<FavoriteListPage> {
  const where: string[] = ["f.user_id = ?", "f.deleted_at IS NULL"];
  const params: unknown[] = [userId];

  const q = (query.q ?? "").trim();
  if (q) {
    // lower() 双方言对齐（同下方排序口径）：SQLite LIKE 对 ASCII 不敏感、
    // PG LIKE 敏感，裸 LIKE 在 standard 模式下小写词命中不了大写标题。
    const term = `%${escapeLikeTerm(q.toLowerCase())}%`;
    where.push("(lower(f.note) LIKE ? ESCAPE '\\' OR lower(s.title) LIKE ? ESCAPE '\\' OR lower(s.url) LIKE ? ESCAPE '\\')");
    params.push(term, term, term);
  }
  if (query.folderId) {
    where.push("f.folder_id = ?");
    params.push(query.folderId);
  }

  const whereSql = where.join(" AND ");
  // 排序表达式必须双方言通用：`COLLATE NOCASE` 是 SQLite 专有，PG 会直接报错。
  // LOWER() 在两边语义一致，中文排序仍按码点（与既有 sort 行为一致）。
  //
  // Keyset 键（M12）：必须与 ORDER BY 逐项一致。两种排序都补了 `f.id DESC`
  // 决胜键——此前 created 排序只有 created_at，同一毫秒的多条收藏跨页会抖动。
  // title 排序的第一键是表达式 `LOWER(COALESCE(s.title, ''))`：SELECT 里把它
  // 别名为 sort_title，游标值直接取这一列，不在 JS 里重算（避免大小写规则漂移）。
  const titleSort = query.sort === "title";
  const orderSql = titleSort
    ? "ORDER BY LOWER(COALESCE(s.title, '')) ASC, f.created_at DESC, f.id DESC"
    : "ORDER BY f.created_at DESC, f.id DESC";
  const keys: KeysetKey[] = titleSort
    ? [
        { column: "LOWER(COALESCE(s.title, ''))", direction: "ASC" },
        { column: "f.created_at", direction: "DESC" },
        { column: "f.id", direction: "DESC" },
      ]
    : [
        { column: "f.created_at", direction: "DESC" },
        { column: "f.id", direction: "DESC" },
      ];
  const keysetValues = parseKeysetCursor(query.cursor, keys.length);
  const keyset = keysetValues ? buildKeysetPredicate(keys, keysetValues) : null;

  const limit = Math.min(Math.max(Math.trunc(query.limit ?? 50), 1), 200);
  const offset = Math.max(Math.trunc(query.offset ?? 0), 0);

  // 不论 offset 还是游标，都多取一行判定 hasMore：有余行就给 nextCursor，
  // 否则 null（已到末页）。offset 页也给游标——客户端可以从第 1 页（offset）
  // 直接切到游标翻页，不用先算 offset。
  const rows = await repo.raw(
    `SELECT f.*, LOWER(COALESCE(s.title, '')) AS sort_title FROM favorites f LEFT JOIN sites s ON s.id = f.site_id
     WHERE ${whereSql}${keyset ? ` AND ${keyset.sql}` : ""} ${orderSql} LIMIT ?${keyset ? "" : " OFFSET ?"}`,
    keyset ? [...params, ...keyset.params, limit + 1] : [...params, limit + 1, offset],
  );
  const countRows = await repo.raw(
    `SELECT COUNT(*) AS c FROM favorites f LEFT JOIN sites s ON s.id = f.site_id WHERE ${whereSql}`,
    params,
  );
  const total = Number(countRows[0]?.c ?? 0);
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const last = hasMore ? pageRows[pageRows.length - 1] : undefined;
  return {
    items: pageRows.map(rowToFavorite),
    total,
    hasMore,
    nextCursor: last
      ? titleSort
        ? encodeKeysetCursor([String(last.sort_title ?? ""), Number(last.created_at ?? 0), String(last.id)])
        : encodeKeysetCursor([Number(last.created_at ?? 0), String(last.id)])
      : null,
  };
}

/**
 * 收藏夹越界（BOLA / OWASP API1:2023）。
 *
 * `favorites.folder_id` 是裸 text 列、没有指向 favorite_folders 的外键（schema.ts:341），
 * 所以「别人的文件夹 id」能被库原样收下——写进去就是跨用户数据串门。
 * REST 单条写入把它映射成 400；批量同步侧不抛（见 applyFavoriteOps 的降级口径）。
 */
export class FavoriteFolderNotOwnedError extends Error {
  readonly userId: string;
  readonly folderId: string;
  constructor(userId: string, folderId: string) {
    super(`收藏夹不存在或不属于该用户：user=${userId} folder=${folderId}`);
    this.name = "FavoriteFolderNotOwnedError";
    this.userId = userId;
    this.folderId = folderId;
  }
}

/**
 * 一次取回「这些 id 里属于该用户的子集」。
 *
 * 用分片 IN 而不是 `WHERE user_id = ?` 全量拉：后者的行数由该用户的文件夹总数决定，
 * 而这里只需要 ops 真正引用到的那几个 id。
 */
async function ownedFolderIds(
  repo: Repository,
  userId: string,
  ids: Array<string | null | undefined>,
): Promise<Set<string>> {
  const unique = [...new Set(ids.filter((id): id is string => typeof id === "string" && id.length > 0))];
  const owned = new Set<string>();
  for (const part of chunkList(unique)) {
    const { sql, params } = inPredicate("id", part);
    const rows = await repo.raw(
      `SELECT id FROM favorite_folders WHERE user_id = ? AND ${sql}`,
      [userId, ...params],
    );
    for (const row of rows) owned.add(String(row.id));
  }
  return owned;
}

/** 不属于自己（或已删除/悬空）的夹子 id 一律当「未归档」，null 原样保留（= 移出文件夹） */
function ownedFolderIdOrNone(folderId: string | null | undefined, owned: Set<string>): string | null {
  return typeof folderId === "string" && folderId && owned.has(folderId) ? folderId : null;
}

export async function addFavorite(repo: Repository, input: { userId: string; siteId: string; folderId?: string | null; note?: string | null | undefined; tags?: string[] | null | undefined; quickPrefix?: string | null | undefined; templateUrl?: string | null | undefined}): Promise<{ favorite: FavoriteRecord; existed: boolean }> {
  const id = randomUUID();
  const now = Date.now();
  const pair = normalizeQuicklinkPair(input.quickPrefix, input.templateUrl);
  // 归属校验（run112）：这一路此前完全不查 folder 属于谁，只有 PATCH 查——
  // 「同一资源的 POST 不设防、PATCH 设防」正是 BOLA 的经典形态。
  if (input.folderId && !(await ownedFolderIds(repo, input.userId, [input.folderId])).has(input.folderId)) {
    throw new FavoriteFolderNotOwnedError(input.userId, input.folderId);
  }
  // 幂等写入：并发双写靠 UNIQUE(user_id, site_id) 兜底，不再「先查后插」——
  // 先查后插在双写竞态下会撞唯一索引抛 500（本可返回 existed:true）。
  const changes = await repo.runCount(
    "INSERT INTO favorites (id, user_id, site_id, folder_id, note, tags, quick_prefix, template_url, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id, site_id) DO NOTHING",
    [id, input.userId, input.siteId, input.folderId ?? null, input.note ?? null, normalizeFavoriteTags(input.tags), pair.quickPrefix, pair.templateUrl, now, now],
  );
  let row = (await repo.raw(
    "SELECT * FROM favorites WHERE user_id = ? AND site_id = ? LIMIT 1",
    [input.userId, input.siteId],
  ))[0];
  if (!row) throw new Error("创建收藏后无法读回");
  // 复活：唯一键上可能是一条墓碑。DO NOTHING 会把它当"已存在"直接返回，
  // 于是用户重新收藏后列表里依然看不到 —— 必须显式清墓碑并覆盖字段。
  if (row.deleted_at != null) {
    await repo.run(
      "UPDATE favorites SET deleted_at = NULL, folder_id = ?, note = ?, tags = ?, quick_prefix = ?, template_url = ?, updated_at = ? WHERE user_id = ? AND site_id = ?",
      [input.folderId ?? null, input.note ?? null, normalizeFavoriteTags(input.tags), pair.quickPrefix, pair.templateUrl, now, input.userId, input.siteId],
    );
    row = (await repo.raw(
      "SELECT * FROM favorites WHERE user_id = ? AND site_id = ? LIMIT 1",
      [input.userId, input.siteId],
    ))[0];
    if (!row) throw new Error("复活收藏后无法读回");
    return { favorite: rowToFavorite(row), existed: false };
  }
  return { favorite: rowToFavorite(row), existed: changes === 0 };
}

export async function removeFavorite(repo: Repository, userId: string, siteId: string): Promise<boolean> {
  const now = Date.now();
  // 软删：保留 id/site_id 作为墓碑，供增量同步把「删除」传播到其它端。
  const changes = await repo.runCount(
    "UPDATE favorites SET deleted_at = ?, updated_at = ? WHERE user_id = ? AND site_id = ? AND deleted_at IS NULL",
    [now, now, userId, siteId],
  );
  return changes > 0;
}

/**
 * 增量拉取：updated_at > since 的行（含墓碑）。
 * 不传 page = 旧协议全量返回、version 为全量水位；传 page 进入分页模式
 * （limit + (updated_at,id) 复合游标，见 sync-protocol.ts 的兼容口径）。
 */
export async function listFavoritesSince(
  repo: Repository,
  userId: string,
  since: number,
  page?: SyncPageRequest,
): Promise<FavoriteSyncSlice> {
  const { rows, meta, pageEndUpdatedAt } = await fetchSyncPageRows(
    (sql, params) => repo.raw(sql, params),
    "favorites",
    userId,
    since,
    page,
  );
  const items = rows.map(rowToFavorite);
  // 分页未拉完时 version 只报本页进度（末行 updated_at），不许客户端据此
  // 推进持久游标跳过未拉页；末页/旧协议报全量水位。
  const version = meta.hasMore
    ? Math.max(pageEndUpdatedAt ?? since, since)
    : await currentVersion(repo, userId, since);
  return { items, version, hasMore: meta.hasMore, nextCursor: meta.nextCursor };
}

/** 轻量水位查询（B3 多端一致性轮询）：只取 MAX(updated_at)，不拉行 */
export async function getFavoritesVersion(repo: Repository, userId: string): Promise<number> {
  const rows = await repo.raw(
    "SELECT MAX(updated_at) AS v FROM favorites WHERE user_id = ?",
    [userId],
  );
  const v = Number(rows[0]?.v ?? 0);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/** 当前同步水位：MAX(updated_at)；空表 / 时钟回拨时退回 since，游标不后退 */
async function currentVersion(repo: Repository, userId: string, since: number): Promise<number> {
  const row = (await repo.raw(
    "SELECT MAX(updated_at) AS v FROM favorites WHERE user_id = ?",
    [userId],
  ))[0];
  const max = row?.v == null ? 0 : Number(row.v);
  return Math.max(Number.isFinite(max) ? max : 0, since);
}

/**
 * 批量应用客户端 ops（LWW）。
 *
 * 逐条按 `at` 与该行 updated_at 比较：小于存量才跳过（旧事件不能覆盖新状态）；
 * 同 at 按到达序判后到胜出——3c 钳制会把不同到达时刻的未来 at 压到同一
 * now+5min 值，平局判旧会吞掉同毫秒到达的真实后续 op。
 * 全部包在一个事务里：批量同步要么整体生效，要么整体回滚，避免客户端重放时
 * 看到「一半已应用、水位却已推进」的中间态。
 *
 * 文件夹归属（run112）：ops 里的 folderId 同样来自客户端，可能是别人的夹子或已删的夹子。
 * 这里**不抛错**——整批回滚会让客户端无限重放同一批不可修复的 op，水位永远推不动。
 * 口径：add 把外夹降级成 null（收藏照样落库，只是未归档）；update 跳过 folder_id 字段
 * （保持原值），其余字段照常生效。两种都只损失「归档位置」这一项信息。
 */
export async function applyFavoriteOps(
  repo: Repository,
  userId: string,
  ops: FavoriteOp[],
  // 请求携带的清除代际；旧客户端不带 = 0（198 契约 4）。账号 epoch=0 时
  // 行为与旧协议完全一致；epoch>0 后旧代际整批拒绝、pull 不受影响。
  requestClearEpoch = 0,
): Promise<{ applied: number; version: number; skippedSiteIds: string[]; clampedOps: number; clearEpoch: number; epochRejected: number }> {
  return repo.withTransaction(async () => {
    // epoch 比对必须与应用 ops 同事务：清除与同步竞态先到者胜——清除后到
    // 则墓碑盖掉刚同步的，同步后到则 epoch 不符全拒，绝不半批复活。
    // 请求 epoch > 当前不可能发生（epoch 只由服务端递增），防御性按相等
    // 处理正常 LWW，不为伪造的未来 epoch 开后门也不误伤。
    const clearEpoch = await getClearEpoch(repo, userId);
    if (ops.length > 0 && requestClearEpoch < clearEpoch) {
      const version = await currentVersion(repo, userId, 0);
      return { applied: 0, version, skippedSiteIds: [], clampedOps: 0, clearEpoch, epochRejected: ops.length };
    }
    let applied = 0;
    let clampedOps = 0;
    const skippedSiteIds: string[] = [];
    const ownedFolders = await ownedFolderIds(repo, userId, ops.map((op) => op.folderId));
    for (const op of ops) {
      // 3c：at 先钳进 [now−30d, now+5min] 再参与 LWW——未来 at 原样落库
      // 会把该行 updated_at 顶到未来，永久拒绝真实后续 op（见 sync-protocol.ts）。
      const clamped = clampOpTimestamp(op.at, Date.now());
      if (clamped.clamped) clampedOps += 1;
      const at = clamped.value;
      const row = (await repo.raw(
        "SELECT id, updated_at, deleted_at, quick_prefix, template_url FROM favorites WHERE user_id = ? AND site_id = ? LIMIT 1",
        [userId, op.siteId],
      ))[0];
      // LWW 跳过：op 比云端存量旧（U-371：客户端必须知道哪些 op 被跳过，
      // 否则会把「提交数」当成「成功数」报给用户，还会清掉它们的脏标记）。
      if (row && at < Number(row.updated_at ?? 0)) {
        skippedSiteIds.push(op.siteId);
        continue;
      }

      if (!row) {
        // update 无事可做；add/remove 都需要落一行（remove 落墓碑，
        // 否则「先删后加」的另一端无法得知删除发生过）。
        if (op.op === "update") continue;
        const pair = op.op === "add" ? normalizeQuicklinkPair(op.quickPrefix, op.templateUrl) : { quickPrefix: null, templateUrl: null };
        await repo.run(
          "INSERT INTO favorites (id, user_id, site_id, folder_id, note, tags, quick_prefix, template_url, created_at, updated_at, deleted_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
          [
            randomUUID(),
            userId,
            op.siteId,
            op.op === "add" ? ownedFolderIdOrNone(op.folderId, ownedFolders) : null,
            op.op === "add" ? op.note ?? null : null,
            op.op === "add" ? normalizeFavoriteTags(op.tags) : null,
            pair.quickPrefix,
            pair.templateUrl,
            at,
            at,
            op.op === "remove" ? at : null,
          ],
        );
        applied += 1;
        continue;
      }

      if (op.op === "remove") {
        await repo.run(
          "UPDATE favorites SET deleted_at = ?, updated_at = ? WHERE user_id = ? AND site_id = ?",
          [at, at, userId, op.siteId],
        );
        applied += 1;
        continue;
      }

      const sets: string[] = [];
      const params: unknown[] = [];
      if (op.op === "add") {
        // add 是"全量覆盖"语义：清墓碑并写全字段（没传就是 null）
        const pair = normalizeQuicklinkPair(op.quickPrefix, op.templateUrl);
        sets.push("deleted_at = NULL", "folder_id = ?", "note = ?", "tags = ?", "quick_prefix = ?", "template_url = ?");
        params.push(ownedFolderIdOrNone(op.folderId, ownedFolders), op.note ?? null, normalizeFavoriteTags(op.tags), pair.quickPrefix, pair.templateUrl);
      } else {
        // update 是"局部补丁"语义：只改传入的字段，未传的保持原值
        // folderId 为 null = 移出文件夹（合法）；非空但不属于自己 = 整个字段跳过，保持原值
        if (op.folderId !== undefined && (op.folderId === null || ownedFolders.has(op.folderId))) {
          sets.push("folder_id = ?");
          params.push(op.folderId);
        }
        if (op.note !== undefined) {
          sets.push("note = ?");
          params.push(op.note);
        }
        if (op.tags !== undefined) {
          sets.push("tags = ?");
          params.push(normalizeFavoriteTags(op.tags));
        }
        // Quicklinks 对结算：任一侧出现即按对写（未传侧取现值，任一侧 null 清整对）
        if (op.quickPrefix !== undefined || op.templateUrl !== undefined) {
          const pair = settleQuicklinkPair(
            { quickPrefix: row.quick_prefix == null ? null : String(row.quick_prefix), templateUrl: row.template_url == null ? null : String(row.template_url) },
            op,
          );
          sets.push("quick_prefix = ?", "template_url = ?");
          params.push(pair.quickPrefix, pair.templateUrl);
        }
      }
      sets.push("updated_at = ?");
      params.push(at, userId, op.siteId);
      await repo.run(`UPDATE favorites SET ${sets.join(", ")} WHERE user_id = ? AND site_id = ?`, params);
      applied += 1;
    }

    const version = await currentVersion(repo, userId, 0);
    return { applied, version, skippedSiteIds, clampedOps, clearEpoch, epochRejected: 0 };
  });
}


export async function listFavoriteFolders(repo: Repository, userId: string): Promise<FavoriteFolderRecord[]> {
  const rows = await repo.raw(
    "SELECT * FROM favorite_folders WHERE user_id = ? ORDER BY sort ASC, created_at ASC",
    [userId],
  );
  return rows.map(rowToFolder);
}

export async function createFavoriteFolder(repo: Repository, userId: string, name: string): Promise<FavoriteFolderRecord> {
  const id = randomUUID();
  const now = Date.now();
  // 取号 + 插入必须原子：并发创建文件夹时裸跑会都读到同一个 MAX(sort) 生成重复
  // 排序值，拖拽/上移下移重排后顺序不稳定（同 custom-sites 的 sort 竞态）。
  return repo.withTransaction(async () => {
    // 同名去重必须进事务：路由层「先查后建」在并发 POST 下会双双重名。
    // 放进事务后 SQLite 的 BEGIN IMMEDIATE 写锁让检查与插入串行；
    // PG 普通 BEGIN 不串行化，另加 advisory xact lock 按 userId 串行（跨进程）。
    if (repo.db.dialect === "pg") {
      await repo.raw("SELECT pg_advisory_xact_lock(hashtext(?))", ["navhub:favorite-folders:" + userId]);
    }
    const existing = (await repo.raw("SELECT * FROM favorite_folders WHERE user_id = ?", [userId])).find(
      (row) => String(row.name ?? "").trim().toLowerCase() === name.trim().toLowerCase(),
    );
    if (existing) return rowToFolder(existing);
    // 追加到队尾而不是恒写 0：sort 是拖拽/上移下移重排的依据，
    // 恒 0 会让所有夹子同权、顺序退化为创建序（T16 修复）。
    const maxRow = (
      await repo.raw("SELECT MAX(sort) AS m FROM favorite_folders WHERE user_id = ?", [userId])
    )[0];
    const sort = Number(maxRow?.m ?? 0) + 1;
    await repo.run(
      "INSERT INTO favorite_folders (id, user_id, name, sort, created_at) VALUES (?,?,?,?,?)",
      [id, userId, name.trim(), sort, now],
    );
    const row = (await repo.raw("SELECT * FROM favorite_folders WHERE id = ?", [id]))[0];
    if (!row) throw new Error("创建收藏夹后无法读回");
    return rowToFolder(row);
  });
}

export async function deleteFavoriteFolder(repo: Repository, userId: string, folderId: string): Promise<void> {
  const now = Date.now();
  // 两条写语句必须原子：先移出收藏再删夹，中途失败会留下"收藏仍指向已删夹"的悬空态
  await repo.withTransaction(async () => {
    await repo.run(
      "UPDATE favorites SET folder_id = NULL, updated_at = ? WHERE user_id = ? AND folder_id = ?",
      [now, userId, folderId],
    );
    await repo.run("DELETE FROM favorite_folders WHERE id = ? AND user_id = ?", [folderId, userId]);
  });
}

export type FavoriteUpdateResult =
  | { ok: true; favorite: FavoriteRecord }
  | { ok: false; reason: "not_found" | "folder_not_found" };

/**
 * 更新收藏的文件夹 / 备注。
 *
 * 文件夹归属必须校验：folderId 是客户端传的，不校验就能把收藏挂到别人的文件夹上
 * （列表按 user_id 读，挂错后用户自己的文件夹树里就会出现不属于自己的项）。
 */
export async function updateFavorite(
  repo: Repository,
  userId: string,
  siteId: string,
  patch: { folderId?: string | null | undefined; note?: string | null | undefined; tags?: string[] | null | undefined; quickPrefix?: string | null | undefined; templateUrl?: string | null | undefined},
): Promise<FavoriteUpdateResult> {
  const row = (await repo.raw(
    "SELECT * FROM favorites WHERE user_id = ? AND site_id = ? AND deleted_at IS NULL LIMIT 1",
    [userId, siteId],
  ))[0];
  if (!row) return { ok: false, reason: "not_found" };

  if (patch.folderId) {
    const folder = (await repo.raw(
      "SELECT id FROM favorite_folders WHERE id = ? AND user_id = ? LIMIT 1",
      [patch.folderId, userId],
    ))[0];
    if (!folder) return { ok: false, reason: "folder_not_found" };
  }

  const sets: string[] = [];
  const params: unknown[] = [];
  if (patch.folderId !== undefined) {
    sets.push("folder_id = ?");
    params.push(patch.folderId);
  }
  if (patch.note !== undefined) {
    sets.push("note = ?");
    params.push(patch.note);
  }
  // 标签（T22）：显式传入才写（undefined = 不变；null = 清除）
  if (patch.tags !== undefined) {
    sets.push("tags = ?");
    params.push(normalizeFavoriteTags(patch.tags));
  }
  // Quicklinks 对：任一侧出现即按对结算（与同步 update 同口径）
  if (patch.quickPrefix !== undefined || patch.templateUrl !== undefined) {
    const pair = settleQuicklinkPair(
      { quickPrefix: row.quick_prefix == null ? null : String(row.quick_prefix), templateUrl: row.template_url == null ? null : String(row.template_url) },
      patch,
    );
    sets.push("quick_prefix = ?", "template_url = ?");
    params.push(pair.quickPrefix, pair.templateUrl);
  }
  if (sets.length === 0) return { ok: true, favorite: rowToFavorite(row) };

  sets.push("updated_at = ?");
  params.push(Date.now(), userId, siteId);
  await repo.run(`UPDATE favorites SET ${sets.join(", ")} WHERE user_id = ? AND site_id = ?`, params);
  const updated = (await repo.raw(
    "SELECT * FROM favorites WHERE user_id = ? AND site_id = ? LIMIT 1",
    [userId, siteId],
  ))[0];
  if (!updated) return { ok: false, reason: "not_found" };
  return { ok: true, favorite: rowToFavorite(updated) };
}

export interface ClearFavoritesResult {
  removed: number;
  foldersRemoved: number;
  clearEpoch: number;
}

/**
 * 清空云端收藏（198 契约 2，三触发点共用）：同一事务内 epoch+1 + 收藏全
 * 软删墓碑（供其它端增量同步删除、回收站 90 天可恢复单条）+ 文件夹物理删
 * （文件夹名是个人数据，「已清除」后不留云端残留）+ 审计（auditStrict，
 * 与清除原子提交）。本地 localStorage 由前端自行处理。
 * 回收站清空（clearTrashedFavorites 物理删墓碑）不走这里、不递增 epoch：
 * 条目此前已逐条删除，非全量清除语义（198 契约 2 明示决定）。
 */
export async function clearFavorites(
  repo: Repository,
  userId: string,
  audit?: { ip?: string | undefined; via: string },
): Promise<ClearFavoritesResult> {
  return repo.withTransaction(async () => {
    const now = Date.now();
    const clearEpoch = await bumpClearEpoch(repo, userId, now);
    const removed = await repo.runCount(
      "UPDATE favorites SET deleted_at = ?, updated_at = ? WHERE user_id = ? AND deleted_at IS NULL",
      [now, now, userId],
    );
    const foldersRemoved = await repo.runCount(
      "DELETE FROM favorite_folders WHERE user_id = ?",
      [userId],
    );
    await repo.auditStrict({
      ip: audit?.ip,
      actor: userId,
      actorKind: "user",
      action: "user.favorites_clear",
      target: userId,
      diff: { via: audit?.via ?? "clear", removed, foldersRemoved, clearEpoch },
    });
    return { removed, foldersRemoved, clearEpoch };
  });
}

/* ------------------------- 收藏回收站（墓碑即回收站） ------------------------- */

/**
 * 读某用户的墓碑列表（回收站视图）：deleted_at 倒序，limit 默认 200。
 * 不新增表——favorites.deleted_at 就是云端回收站。
 */
export async function listTrashedFavorites(
  repo: Repository,
  userId: string,
  limit = 200,
  offset = 0,
): Promise<FavoriteRecord[]> {
  const rows = await repo.raw(
    "SELECT * FROM favorites WHERE user_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC, site_id ASC LIMIT ? OFFSET ?",
    [userId, Math.max(1, Math.min(500, Math.trunc(limit) || 200)), Math.min(10000, Math.max(0, Math.trunc(offset) || 0))],
  );
  return rows.map(rowToFavorite);
}

/** 回收站真实总数（D2#5：total 不再拿页长冒充） */
export async function countTrashedFavorites(repo: Repository, userId: string): Promise<number> {
  const rows = await repo.raw(
    "SELECT COUNT(*) AS c FROM favorites WHERE user_id = ? AND deleted_at IS NOT NULL",
    [userId],
  );
  return Number(rows[0]?.c ?? 0);
}

/** 读单条墓碑（恢复/彻底删除先确认它确实在回收站里） */
export async function getTrashedFavorite(
  repo: Repository,
  userId: string,
  siteId: string,
): Promise<FavoriteRecord | null> {
  const row = (await repo.raw(
    "SELECT * FROM favorites WHERE user_id = ? AND site_id = ? AND deleted_at IS NOT NULL LIMIT 1",
    [userId, siteId],
  ))[0];
  return row ? rowToFavorite(row) : null;
}

/** 物理删除单条墓碑（回收站里的"彻底删除"，无快照可回，调用方必须二次确认） */
export async function purgeFavorite(repo: Repository, userId: string, siteId: string): Promise<boolean> {
  const changes = await repo.runCount(
    "DELETE FROM favorites WHERE user_id = ? AND site_id = ? AND deleted_at IS NOT NULL",
    [userId, siteId],
  );
  return changes > 0;
}

/** 物理清空某用户的全部墓碑（回收站"清空"） */
export async function clearTrashedFavorites(repo: Repository, userId: string): Promise<number> {
  return repo.runCount(
    "DELETE FROM favorites WHERE user_id = ? AND deleted_at IS NOT NULL",
    [userId],
  );
}

/**
 * 物理清理过期墓碑。
 *
 * D6 门禁已解除：William 2026-12-06 明确批准收藏墓碑 90 天自动清理
 * （P1-4 线C1），本方法已接进 purge_trash 定时任务（olderThanMs=90 天）。
 * 90 天内墓碑仍可恢复；超期物理删除不可逆，批准依据记录在此。
 */
export async function purgeExpiredDeletedFavorites(
  repo: Repository,
  olderThanMs: number,
): Promise<{ purged: number }> {
  const threshold = Date.now() - olderThanMs;
  const purged = await repo.runCount(
    "DELETE FROM favorites WHERE deleted_at IS NOT NULL AND deleted_at < ?",
    [threshold],
  );
  return { purged };
}

export type FavoriteFolderUpdateResult =
  | { ok: true; folder: FavoriteFolderRecord }
  | { ok: false; reason: "not_found" | "name_taken" };

/**
 * 文件夹改名 / 排序；只允许操作自己的文件夹。
 *
 * 改名同名检查与 UPDATE 必须同事务（与 createFavoriteFolder 同口径）：
 * 此前改名不查同名，能改出两个同名夹，导入按名复用/同步映射随即歧义；
 * 并发双改同名也会双双成功。事务串行化是等效唯一约束——不加
 * (user_id, lower(trim(name))) 表达式唯一索引，因为存量库若已有重名夹，
 * 建索引会在启动迁移期直接崩（可用性红线），而事务检查对存量重名只拦新增。
 * PG 下普通 BEGIN 不串行化同用户并发写，另加 advisory xact lock 按 userId 串行。
 */
export async function updateFavoriteFolder(
  repo: Repository,
  userId: string,
  folderId: string,
  patch: { name?: string | undefined; sort?: number | undefined },
): Promise<FavoriteFolderUpdateResult> {
  return repo.withTransaction(async () => {
    if (repo.db.dialect === "pg") {
      await repo.raw("SELECT pg_advisory_xact_lock(hashtext(?))", ["navhub:favorite-folders:" + userId]);
    }
    const sets: string[] = [];
    const params: unknown[] = [];
    if (patch.name !== undefined) {
      const name = patch.name.trim().slice(0, 30);
      if (!name) return { ok: false, reason: "not_found" } as const;
      const duplicate = (await repo.raw(
        "SELECT id, name FROM favorite_folders WHERE user_id = ? AND id <> ?",
        [userId, folderId],
      )).some((row) => String(row.name ?? "").trim().toLowerCase() === name.toLowerCase());
      if (duplicate) return { ok: false, reason: "name_taken" } as const;
      sets.push("name = ?");
      params.push(name);
    }
    if (patch.sort !== undefined) {
      sets.push("sort = ?");
      params.push(Math.trunc(patch.sort));
    }
    if (sets.length === 0) {
      const existing = (await repo.raw(
        "SELECT * FROM favorite_folders WHERE id = ? AND user_id = ? LIMIT 1",
        [folderId, userId],
      ))[0];
      return existing ? { ok: true, folder: rowToFolder(existing) } as const : { ok: false, reason: "not_found" } as const;
    }
    params.push(folderId, userId);
    const changes = await repo.runCount(
      `UPDATE favorite_folders SET ${sets.join(", ")} WHERE id = ? AND user_id = ?`,
      params,
    );
    if (changes === 0) return { ok: false, reason: "not_found" } as const;
    const row = (await repo.raw("SELECT * FROM favorite_folders WHERE id = ? LIMIT 1", [folderId]))[0];
    if (!row) return { ok: false, reason: "not_found" } as const;
    return { ok: true, folder: rowToFolder(row) } as const;
  });
}
