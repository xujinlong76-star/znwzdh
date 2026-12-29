/**
 * 视频库的关系化存储（C6 基础设施）。
 *
 * 背景：视频库一直是 `videos.json` 一个整包文档（存在中枢的 KV 里），只能整体读写。
 * 后果：
 *   - 无法「按条查询 / 按分类分页 / 只取某几条的封面」—— 任何读取都要解析整包；
 *   - 单条编辑与采集轮换互相覆盖（后者已由 `ifVersion` 兜住，但本质仍是整包语义）；
 *   - 审计只能靠文档里的 `replacementHistory` 数组，无法按时间/分类查。
 *
 * 这里先把**表结构与读写原语**落地，**不切换事实源**：
 *   - JSON 仍是唯一事实源，页面与采集链路一行没改；
 *   - 表是影子副本，由 `replaceVideoCatalog()` 全量同步（幂等）；
 *   - 将来某轮灰度再把读路径切到这些函数上，切换前只需保证同步任务在跑。
 *
 * 为什么 `payload` 存整段 videoConfig：章节树 + 逐句字幕动辄几十 KB，
 * 拆成列既没有查询需求，也会让「查一个健康状态」变成 join 大表。
 * 列只放可过滤/可排序的字段。
 */
import type { DbRow } from "../driver.ts";
import type { Repository } from "../repository.ts";
import { buildKeysetPredicate, parseKeysetCursor, type KeysetKey } from "../keyset.ts";

export interface VideoCategoryInput {
  id: string;
  title: string;
  description?: string | null;
  icon?: string | null;
  enabled?: boolean;
  sort?: number;
  /** 采集策略（keywords / maxItems / …），整段 JSON 存一列 */
  harvestPolicy?: unknown;
}

export interface VideoCategoryRow {
  id: string;
  title: string;
  description: string | null;
  icon: string | null;
  enabled: boolean;
  sort: number;
  harvestPolicy: unknown;
}

export interface VideoItemInput {
  id: string;
  categoryId: string;
  title: string;
  href: string;
  description?: string | null;
  icon?: string | null;
  enabled?: boolean;
  sort?: number;
  platform?: string | null | undefined;
  externalId?: string | null;
  author?: string | null;
  durationSec?: number | null;
  publishedAt?: string | null;
  qualityScore?: number | null;
  freshnessScore?: number | null;
  healthStatus?: string | null | undefined;
  sourceType?: string | null;
  pinned?: boolean;
  /** 完整 videoConfig（含 chapters / transcript） */
  payload?: unknown;
}

export interface VideoItemRow {
  id: string;
  categoryId: string;
  title: string;
  href: string;
  description: string | null;
  icon: string | null;
  enabled: boolean;
  sort: number;
  platform: string | null;
  externalId: string | null;
  author: string | null;
  durationSec: number | null;
  publishedAt: string | null;
  qualityScore: number | null;
  freshnessScore: number | null;
  healthStatus: string | null;
  sourceType: string | null;
  pinned: boolean;
  payload: unknown;
  updatedAt: number;
}

export interface VideoReplacementInput {
  id: string;
  categoryId: string;
  categoryTitle?: string | null;
  oldItem: unknown;
  newItem: unknown;
  reason?: string | null;
  scoreDiff?: number | null;
  trendKeyword?: string | null;
  rolledBack?: boolean;
  createdAt?: number;
}

/** sqlite 的布尔是 0/1，pg 是真 boolean */
function boolFor(repo: Repository, value: boolean | undefined, fallback = false): boolean | number {
  const v = value ?? fallback;
  return repo.db.dialect === "sqlite" ? (v ? 1 : 0) : v;
}

function asBool(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  return Boolean(value);
}

function asNum(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return null;
}

function asStr(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function parseJson(value: unknown): unknown {
  if (typeof value !== "string" || value === "") return {}
  try {
    return JSON.parse(value)
  } catch {
    return {}
  }
}

function rowToVideoItem(row: DbRow): VideoItemRow {
  const strOrNull = (v: unknown): string | null => (v == null ? null : String(v));
  return {
    id: String(row.id),
    categoryId: String(row.category_id),
    title: String(row.title),
    href: String(row.href),
    description: strOrNull(row.description),
    icon: strOrNull(row.icon),
    enabled: asBool(row.enabled),
    sort: asNum(row.sort) ?? 0,
    platform: strOrNull(row.platform),
    externalId: strOrNull(row.external_id),
    author: strOrNull(row.author),
    durationSec: asNum(row.duration_sec),
    publishedAt: strOrNull(row.published_at),
    qualityScore: asNum(row.quality_score),
    freshnessScore: asNum(row.freshness_score),
    healthStatus: strOrNull(row.health_status),
    sourceType: strOrNull(row.source_type),
    pinned: asBool(row.pinned),
    payload: parseJson(row.payload),
    updatedAt: asNum(row.updated_at) ?? 0,
  }
}

/**
 * 全量替换视频库。
 *
 * 语义与 `videos.json` 一致：**传入的就是全部**，未出现的分类/条目会被删除。
 * 幂等：同样的输入反复调用结果不变。
 *
 * 放在一个事务里：中途失败不会留下「分类已删、条目没写」的半截状态。
 */
export async function replaceVideoCatalog(
  repo: Repository,
  categories: VideoCategoryInput[],
  items: VideoItemInput[],
): Promise<{ categories: number; items: number }> {
  const now = Date.now()
  await repo.withTransaction(async () => {
    if (repo.db.dialect === "sqlite") {
      const db = repo.db.sqlite!;
      db.prepare("DELETE FROM video_items").run()
      db.prepare("DELETE FROM video_categories").run()

      const insCat = db.prepare(
        "INSERT INTO video_categories (id,title,description,icon,enabled,sort,harvest_policy,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
      )
      for (const [idx, c] of categories.entries()) {
        insCat.run(
          c.id,
          c.title,
          c.description ?? null,
          c.icon ?? null,
          boolFor(repo, c.enabled, true),
          c.sort ?? idx,
          JSON.stringify(c.harvestPolicy ?? {}),
          now,
          now,
        )
      }

      const insItem = db.prepare(
        "INSERT INTO video_items (id,category_id,title,href,description,icon,enabled,sort,platform,external_id,author,duration_sec,published_at,quality_score,freshness_score,health_status,source_type,pinned,payload,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      )
      for (const [idx, it] of items.entries()) {
        insItem.run(
          it.id,
          it.categoryId,
          it.title,
          it.href,
          it.description ?? null,
          it.icon ?? null,
          boolFor(repo, it.enabled, true),
          it.sort ?? idx,
          it.platform ?? null,
          it.externalId ?? null,
          it.author ?? null,
          it.durationSec ?? null,
          it.publishedAt ?? null,
          it.qualityScore ?? null,
          it.freshnessScore ?? null,
          it.healthStatus ?? null,
          it.sourceType ?? null,
          boolFor(repo, it.pinned, false),
          JSON.stringify(it.payload ?? {}),
          now,
          now,
        )
      }
      return
    }

    await repo.db.pg!.query("DELETE FROM video_items")
    await repo.db.pg!.query("DELETE FROM video_categories")

    for (const [idx, c] of categories.entries()) {
      await repo.db.pg!.query(
        "INSERT INTO video_categories (id,title,description,icon,enabled,sort,harvest_policy,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        [c.id, c.title, c.description ?? null, c.icon ?? null, boolFor(repo, c.enabled, true), c.sort ?? idx, JSON.stringify(c.harvestPolicy ?? {}), now, now],
      )
    }
    for (const [idx, it] of items.entries()) {
      await repo.db.pg!.query(
        "INSERT INTO video_items (id,category_id,title,href,description,icon,enabled,sort,platform,external_id,author,duration_sec,published_at,quality_score,freshness_score,health_status,source_type,pinned,payload,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)",
        [
          it.id, it.categoryId, it.title, it.href, it.description ?? null, it.icon ?? null,
          boolFor(repo, it.enabled, true), it.sort ?? idx, it.platform ?? null, it.externalId ?? null,
          it.author ?? null, it.durationSec ?? null, it.publishedAt ?? null, it.qualityScore ?? null,
          it.freshnessScore ?? null, it.healthStatus ?? null, it.sourceType ?? null,
          boolFor(repo, it.pinned, false), JSON.stringify(it.payload ?? {}), now, now,
        ],
      )
    }
  })

  return { categories: categories.length, items: items.length }
}

/**
 * 列出全部视频分类（按 sort 升序）。
 *
 * 视频库的分类数量是个位数，不做分页；`harvestPolicy` 由 TEXT 列解析回来。
 */
export async function listVideoCategories(repo: Repository): Promise<VideoCategoryRow[]> {
  const map = (r: Record<string, unknown>): VideoCategoryRow => ({
    id: String(r.id),
    title: String(r.title ?? ''),
    description: asStr(r.description),
    icon: asStr(r.icon),
    enabled: asBool(r.enabled),
    sort: asNum(r.sort) ?? 0,
    harvestPolicy: parseJson(r.harvest_policy),
  })

  if (repo.db.dialect === "sqlite") {
    const rows = await repo.raw("SELECT * FROM video_categories ORDER BY sort, id", []);
    return rows.map(map);
  }
  const res = await repo.db.pg!.query("SELECT * FROM video_categories ORDER BY sort, id")
  return (res.rows as Array<Record<string, unknown>>).map(map)
}

/**
 * 视频条目排序键（M12 keyset）：category_id ASC, sort ASC, id ASC——
 * 与 ORDER BY 逐项一致，id 是决胜键。
 */
export const VIDEO_ITEM_KEYSET_KEYS: KeysetKey[] = [
  { column: "category_id", direction: "ASC", valueType: "string" },
  { column: "sort", direction: "ASC", valueType: "int32" },
  { column: "id", direction: "ASC", valueType: "string" },
];

/** 取一行的 keyset 键值：路由层据此给末行编 nextCursor。 */
export function videoItemKeysetValues(row: VideoItemRow): [string, number, string] {
  return [row.categoryId, row.sort, row.id];
}

/** 按分类分页列出条目（只返回列字段 + payload，不做 join） */
export async function listVideoItems(
  repo: Repository,
  opts: { categoryId?: string | undefined; limit?: number | undefined; offset?: number | undefined; healthStatus?: string | undefined; platform?: string | undefined; cursor?: string | undefined} = {},
): Promise<VideoItemRow[]> {
  const limit = Math.max(1, Math.min(opts.limit ?? 50, 500))
  const offset = Math.max(0, opts.offset ?? 0)
  // Keyset 游标（M12）：传了就走 WHERE (category_id,sort,id) > (?,?,?)，不再 OFFSET；
  // 无效游标抛 InvalidKeysetCursorError，由路由层映射成 400。
  const keysetValues = parseKeysetCursor(opts.cursor, VIDEO_ITEM_KEYSET_KEYS)

  if (repo.db.dialect === "sqlite") {
    const where: string[] = []
    const args: unknown[] = []
    if (opts.categoryId) { where.push("category_id = ?"); args.push(opts.categoryId) }
    if (opts.healthStatus) { where.push("health_status = ?"); args.push(opts.healthStatus) }
    if (opts.platform) { where.push("platform = ?"); args.push(opts.platform) }
    const keyset = keysetValues ? buildKeysetPredicate(VIDEO_ITEM_KEYSET_KEYS, keysetValues) : null
    if (keyset) { where.push(keyset.sql); args.push(...keyset.params) }
    const sql =
      "SELECT * FROM video_items" +
      (where.length ? " WHERE " + where.join(" AND ") : "") +
      ` ORDER BY category_id, sort, id LIMIT ?${keyset ? "" : " OFFSET ?"}`
    const rows = (await repo.raw(sql, [...args, limit, ...(keyset ? [] : [offset])])) as DbRow[];
    return rows.map(rowToVideoItem)
  }

  const where: string[] = []
  const args: unknown[] = []
  if (opts.categoryId) { args.push(opts.categoryId); where.push(`category_id = $${args.length}`) }
  if (opts.healthStatus) { args.push(opts.healthStatus); where.push(`health_status = $${args.length}`) }
  if (opts.platform) { args.push(opts.platform); where.push(`platform = $${args.length}`) }
  // PG 分支直接调 pg.query，占位符必须手写 $n：谓词从 args.length 起连续编号。
  const keyset = keysetValues
    ? buildKeysetPredicate(VIDEO_ITEM_KEYSET_KEYS, keysetValues, { placeholderStart: args.length })
    : null
  if (keyset) { where.push(keyset.sql); args.push(...keyset.params) }
  args.push(limit); const limitIdx = args.length
  let offsetIdx = -1
  if (!keyset) { args.push(offset); offsetIdx = args.length }
  const sql =
    "SELECT * FROM video_items" +
    (where.length ? " WHERE " + where.join(" AND ") : "") +
    ` ORDER BY category_id, sort, id LIMIT $${limitIdx}${keyset ? "" : ` OFFSET $${offsetIdx}`}`
  const res = await repo.db.pg!.query(sql, args)
  return (res.rows as DbRow[]).map(rowToVideoItem)
}

export async function getVideoItem(repo: Repository, id: string): Promise<VideoItemRow | null> {
  if (repo.db.dialect === "sqlite") {
    const row = (await repo.raw("SELECT * FROM video_items WHERE id = ?", [id]))[0]
    return row ? rowToVideoItem(row) : null
  }
  const res = await repo.db.pg!.query("SELECT * FROM video_items WHERE id = $1", [id])
  const row = res.rows[0] as DbRow | undefined
  return row ? rowToVideoItem(row) : null
}

export interface VideoItemCountFilter {
  categoryId?: string | undefined
  platform?: string | undefined
  healthStatus?: string | undefined
}

/**
 * 统计条目数。
 *
 * `filter` 兼容旧的 `countVideoItems(repo, categoryId)` 写法；新增 platform /
 * healthStatus 是为了让分页接口的 `total` 与筛选条件口径一致 —— 否则带筛选时
 * 前端会拿到「全分类总数」，分页器直接失真。
 */
export async function countVideoItems(
  repo: Repository,
  filter: string | VideoItemCountFilter = {},
): Promise<number> {
  const f: VideoItemCountFilter = typeof filter === "string" ? { categoryId: filter } : filter

  if (repo.db.dialect === "sqlite") {
    const where: string[] = []
    const args: unknown[] = []
    if (f.categoryId) { where.push("category_id = ?"); args.push(f.categoryId) }
    if (f.platform) { where.push("platform = ?"); args.push(f.platform) }
    if (f.healthStatus) { where.push("health_status = ?"); args.push(f.healthStatus) }
    const sql = "SELECT COUNT(*) AS n FROM video_items" + (where.length ? " WHERE " + where.join(" AND ") : "")
    const row = (await repo.raw(sql, args))[0] as { n: number } | undefined
    return Number(row?.n ?? 0)
  }

  const where: string[] = []
  const args: unknown[] = []
  if (f.categoryId) { args.push(f.categoryId); where.push(`category_id = $${args.length}`) }
  if (f.platform) { args.push(f.platform); where.push(`platform = $${args.length}`) }
  if (f.healthStatus) { args.push(f.healthStatus); where.push(`health_status = $${args.length}`) }
  const sql = "SELECT COUNT(*)::int AS n FROM video_items" + (where.length ? " WHERE " + where.join(" AND ") : "")
  const res = await repo.db.pg!.query(sql, args)
  return Number((res.rows[0] as { n?: number } | undefined)?.n ?? 0)
}

/**
 * 可见视频数（58q8 巡检 ③）：与 web 侧 lib/video-count 的可见口径一致——
 * 条目启用、所属分类存在且启用、子分类（payload.sub）未停用。
 * `countVideoItems` 是分页/缩水保护的全量口径（含停用），两者并存：
 * 公开面展示总数用本函数，分页 total 继续用全量口径（与返回行对齐）。
 * 子分类启用态只在 payload 里，SQL 跨方言取 JSON 容易漂移，故取
 * 最小列集在 JS 里判（与树重建 rebuildVideoCatalog 同一判据）。
 */
export async function countVisibleVideoItems(repo: Repository): Promise<number> {
  const catRows = (await repo.raw("SELECT id, enabled FROM video_categories")) as Array<{ id: string; enabled: unknown }>
  const enabledCats = new Set(catRows.filter((c) => asBool(c.enabled)).map((c) => String(c.id)))
  if (enabledCats.size === 0) return 0
  const rows = (await repo.raw(
    "SELECT category_id, enabled, payload FROM video_items",
  )) as Array<{ category_id: string; enabled: unknown; payload: unknown }>
  let n = 0
  for (const row of rows) {
    if (!asBool(row.enabled)) continue
    if (!enabledCats.has(String(row.category_id))) continue
    let payload: unknown = row.payload
    if (typeof payload === "string") {
      try { payload = JSON.parse(payload) } catch { payload = null }
    }
    const sub = payload && typeof payload === "object" ? (payload as { sub?: unknown }).sub : null
    if (sub && typeof sub === "object" && (sub as { enabled?: unknown }).enabled === false) continue
    n += 1
  }
  return n
}

/** 记录一条替换审计（供未来按时间/分类检索，替代文档里的 replacementHistory 数组） */
export async function logVideoReplacement(
  repo: Repository,
  record: VideoReplacementInput,
): Promise<void> {
  const createdAt = record.createdAt ?? Date.now()
  const oldItem = JSON.stringify(record.oldItem ?? {})
  const newItem = JSON.stringify(record.newItem ?? {})

  await repo.run(
    "INSERT INTO video_replacements (id,category_id,category_title,old_item,new_item,reason,score_diff,trend_keyword,rolled_back,created_at) VALUES (?,?,?,?,?,?,?,?,?,?) " +
    "ON CONFLICT(id) DO UPDATE SET rolled_back = excluded.rolled_back",
    [
      record.id, record.categoryId, record.categoryTitle ?? null, oldItem, newItem,
      record.reason ?? null, record.scoreDiff ?? null, record.trendKeyword ?? null,
      boolFor(repo, record.rolledBack, false), createdAt,
    ],
  )
}

export async function listVideoReplacements(
  repo: Repository,
  opts: { categoryId?: string | undefined; limit?: number | undefined} = {},
): Promise<Array<VideoReplacementInput & { createdAt: number; rolledBack: boolean }>> {
  const limit = Math.max(1, Math.min(opts.limit ?? 50, 500))

  const map = (r: Record<string, unknown>) => ({
    id: String(r.id),
    categoryId: String(r.category_id),
    categoryTitle: asStr(r.category_title),
    oldItem: parseJson(r.old_item),
    newItem: parseJson(r.new_item),
    reason: asStr(r.reason),
    scoreDiff: asNum(r.score_diff),
    trendKeyword: asStr(r.trend_keyword),
    rolledBack: asBool(r.rolled_back),
    createdAt: asNum(r.created_at) ?? 0,
  })

  if (repo.db.dialect === "sqlite") {
    const rows = opts.categoryId
      ? await repo.raw("SELECT * FROM video_replacements WHERE category_id = ? ORDER BY created_at DESC LIMIT ?", [opts.categoryId, limit])
      : await repo.raw("SELECT * FROM video_replacements ORDER BY created_at DESC LIMIT ?", [limit])
    return rows.map(map)
  }

  const res = opts.categoryId
    ? await repo.db.pg!.query("SELECT * FROM video_replacements WHERE category_id = $1 ORDER BY created_at DESC LIMIT $2", [opts.categoryId, limit])
    : await repo.db.pg!.query("SELECT * FROM video_replacements ORDER BY created_at DESC LIMIT $1", [limit])
  return (res.rows as Array<Record<string, unknown>>).map(map)
}

/**
 * 全量替换替换审计（幂等）。
 *
 * 为什么需要「全量替换」而不是逐条 upsert：
 *   审计的权威副本是 `video-replacements.json`（不截断），它是**整份文档**语义 ——
 *   同步时传进来的就是全部。如果只 upsert，被外部删掉的记录会永远留在表里，
 *   表与权威副本悄悄分叉。
 *
 * 与 `replaceVideoCatalog` 一样放在事务里：中途失败不会留下「删完了但没写回」的空表。
 */
export async function replaceVideoReplacements(
  repo: Repository,
  records: VideoReplacementInput[],
): Promise<number> {
  const rows = records.map((record) => ({
    id: record.id,
    categoryId: record.categoryId,
    categoryTitle: record.categoryTitle ?? null,
    oldItem: JSON.stringify(record.oldItem ?? {}),
    newItem: JSON.stringify(record.newItem ?? {}),
    reason: record.reason ?? null,
    scoreDiff: record.scoreDiff ?? null,
    trendKeyword: record.trendKeyword ?? null,
    rolledBack: boolFor(repo, record.rolledBack, false),
    createdAt: record.createdAt ?? Date.now(),
  }))

  const seen = new Set<string>()
  const unique = rows.filter((row) => {
    if (seen.has(row.id)) return false
    seen.add(row.id)
    return true
  })

  await repo.withTransaction(async () => {
    if (repo.db.dialect === "sqlite") {
      const db = repo.db.sqlite!
      db.prepare("DELETE FROM video_replacements").run()
      const ins = db.prepare(
        "INSERT INTO video_replacements (id,category_id,category_title,old_item,new_item,reason,score_diff,trend_keyword,rolled_back,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      )
      for (const row of unique) {
        ins.run(
          row.id, row.categoryId, row.categoryTitle, row.oldItem, row.newItem,
          row.reason, row.scoreDiff, row.trendKeyword, row.rolledBack, row.createdAt,
        )
      }
      return
    }

    await repo.db.pg!.query("DELETE FROM video_replacements")
    for (const row of unique) {
      await repo.db.pg!.query(
        "INSERT INTO video_replacements (id,category_id,category_title,old_item,new_item,reason,score_diff,trend_keyword,rolled_back,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
        [
          row.id, row.categoryId, row.categoryTitle, row.oldItem, row.newItem,
          row.reason, row.scoreDiff, row.trendKeyword, row.rolledBack, row.createdAt,
        ],
      )
    }
  })

  return unique.length
}
