/**
* 站点去重 v4（2026-12-02）：存量重复合并 + url_key 守卫底座。
*
* 背景：v3 taxonomy 清洗的 canonical key 刻意保留 www/scheme/query 且要求标题
* 全等，www/裸域、http/https、语言路径等变体重复漏网。2026-12-02 实况盘点
* （6,040 站）：键相等 22 组、同主机同标题路径变体 20 组、重定向指向另一条目
* 25 条、跨域同名迁移若干（证据见 verify-logs/site-dedupe-1202/plan.md）。
*
* 本模块三部分：
* 1. `planSiteDedupe` 纯函数规划：R1 键相等 / R2 同主机同标题路径变体 /
* MANUAL 人工核实对（按去重键指定）/ R3 重定向证据（标题核心相等）。
* 只产出可证明的合并对；执行期逐对复核证明与附属数据冲突，冲突跳过并记录。
* 2. `mergeSitePair` 附属数据无损迁移：收藏/标签/刻面/关系/事件/健康/归档/
* 上报/候选/待找/关注/唯一附属表/合集/用户画像/治理提案/类目重映射/
* 对照快照/别名全覆盖；被删行整行归档进保留行 metadata，旧 id 写别名表。
* 3. `dedupeSitesV4` 迁移入口：补 url_key 列 → 规划 → 合并 → 回填 url_key →
* 建部分唯一索引 sites_url_key_uniq。索引建失败不砖启动（仓储层 JS 守卫
* 仍生效），失败写 migration_failures 诊断台账。
*/
import { siteDedupeKey} from "@navhub/core";
import { buildIndexFields} from "./repository/dialect.ts";
import { toPgSql} from "./repository/dialect.ts";
import { recordMigrationFailure, tableColumns, withMigrationTransaction, type MigrationDb} from "./migrate.ts";

type Db = MigrationDb;
type Row = Record<string, unknown>;
type Read = (sql: string, params?: unknown[]) => Promise<Row[]>;
type Write = (sql: string, params?: unknown[]) => Promise<void>;

function isRecord(value: unknown): value is Row { return value !== null && typeof value === "object" && !Array.isArray(value); }

function isThenable(value: unknown): value is PromiseLike<unknown> { return value !== null && (typeof value === "object" || typeof value === "function") && typeof (value as { then?: unknown }).then === "function"; }

function rowsFromUnknown(value: unknown): Row[] { if (!Array.isArray(value) || !value.every(isRecord)) throw new TypeError("数据库查询未返回对象行数组"); return value; }

function nullableString(value: unknown): string | null { return value == null ? null : String(value); }

function nullableFiniteNumber(value: unknown): number | null { if (value == null || value === "") return null; const number = Number(value); return Number.isFinite(number) ? number : null; }

function toDedupeSiteRow(row: Row): DedupeSiteRow | null {
  const id = nullableString(row.id);
  const url = nullableString(row.url);
  const title = nullableString(row.title);
  const categoryId = nullableString(row.category_id);
  const status = nullableString(row.status);
  const createdAt = nullableFiniteNumber(row.created_at);
  if (id === null || url === null || title === null || categoryId === null || status === null || createdAt === null) {
    return null;
  }
  const popularityPin = row.popularity_pin == null
    ? null
    : typeof row.popularity_pin === "boolean"
      ? row.popularity_pin
      : nullableFiniteNumber(row.popularity_pin);
  return {
    id,
    url,
    title,
    category_id: categoryId,
    sub_category_id: nullableString(row.sub_category_id),
    status,
    health_ok: nullableFiniteNumber(row.health_ok),
    http_status: nullableFiniteNumber(row.http_status),
    redirect_to: nullableString(row.redirect_to),
    description: nullableString(row.description),
    icon_key: nullableString(row.icon_key),
    popularity_score: nullableFiniteNumber(row.popularity_score),
    popularity_pin: popularityPin,
    created_at: createdAt,
  };
}

function dedupeRowsFromRows(rows: Row[]): DedupeSiteRow[] {
  return rows.map((row) => {
    const site = toDedupeSiteRow(row);
    if (!site) throw new TypeError("sites 查询行缺少去重规划所需字段");
    return site;
  });
}

import {
  canonicalUrlForGroup,
  dedupePathRelation,
  dedupeTitleCore,
  keyParts,
  manualCanonicalUrl,
  normalizedDedupeTitle,
  pickSurvivor,
  DEDUPE_CATEGORY_OVERRIDES,
  MANUAL_DEDUPE_PAIRS,
  MANUAL_URL_FIXES,
} from "./site-dedupe-rules.ts";
import type {
  DedupeConflict,
  DedupePair,
  DedupePlan,
  DedupeRule,
  DedupeSiteRow,
  ManualDedupePair,
} from "./site-dedupe-rules.ts";

// 规则层已拆到 site-dedupe-rules.ts（巨石拆分 2026-12-14）；公开名再导出，调用方零改动。
export {
  dedupePathRelation,
  dedupeTitleCore,
  normalizedDedupeTitle,
  CANONICAL_URL_OVERRIDES,
  DEDUPE_CATEGORY_OVERRIDES,
  MANUAL_DEDUPE_PAIRS,
  MANUAL_URL_FIXES,
} from "./site-dedupe-rules.ts";
export type {
  DedupeConflict,
  DedupePair,
  DedupePlan,
  DedupeRule,
  DedupeSiteRow,
  ManualDedupePair,
} from "./site-dedupe-rules.ts";

export function planSiteDedupe(
  rows: DedupeSiteRow[],
  refCounts: Map<string, number> = new Map(),
  manualPairs: ManualDedupePair[] = MANUAL_DEDUPE_PAIRS,
): DedupePlan {
  const pairs: DedupePair[] = [];
  const skippedManual: DedupePlan["skippedManual"] = [];
  const pool = new Map<string, DedupeSiteRow>();
  for (const row of rows) pool.set(row.id, row);
// 行的去重键：URL 经 siteDedupeKey 归一化
  const keyOf = (row: DedupeSiteRow) => siteDedupeKey(row.url);

// 一组重复行产出合并对：选幸存者、算规范 URL，其余行逐一记为 dup 并移出幸存池
  const addGroupPairs = (group: DedupeSiteRow[], rule: DedupeRule, reason: string) => {
    const keep = pickSurvivor(group, refCounts);
    const canonicalUrl = canonicalUrlForGroup(group, keep, refCounts);
    const categoryOverride = DEDUPE_CATEGORY_OVERRIDES[keyOf(keep)];
    const spansCategories = new Set(group.map((r) => r.category_id)).size > 1;
    for (const dup of group) {
      if (dup.id === keep.id) continue;
      pairs.push({
        keepId: keep.id,
        dupId: dup.id,
        rule,
        reason,
        canonicalUrl,
        categoryId: spansCategories && categoryOverride ? categoryOverride : undefined,
        scoreMode: "max",
      });
      pool.delete(dup.id);
    }
  };

  // R1：去重键相等
  const byKey = new Map<string, DedupeSiteRow[]>();
  for (const row of pool.values()) {
    const key = keyOf(row);
    if (!key) continue;
    const group = byKey.get(key) ?? [];
    group.push(row);
    byKey.set(key, group);
  }
  for (const [key, group] of byKey) {
    if (group.length > 1) addGroupPairs(group, "R1", `去重键相等：${key}`);
  }

  // R2：同主机 + 规范化标题相等 + 路径变体关系（前缀/语言段）+ query 兼容
  const byHostTitle = new Map<string, DedupeSiteRow[]>();
  for (const row of pool.values()) {
    const key = keyOf(row);
    const title = normalizedDedupeTitle(row.title);
    if (!key || !title) continue;
    const groupKey = keyParts(key).hostPort + "\u0000" + title;
    const group = byHostTitle.get(groupKey) ?? [];
    group.push(row);
    byHostTitle.set(groupKey, group);
  }
  for (const group of byHostTitle.values()) {
    if (group.length < 2) continue;
    // 路径关系是等价闭包：按关系连通分量分组（组内两两不必直接相关）
    const clusters: DedupeSiteRow[][] = [];
    for (const row of group) {
      const home = clusters.find((c) => c.some((m) => dedupePathRelation(keyOf(m), keyOf(row))));
      if (home) home.push(row);
      else clusters.push([row]);
    }
    for (const cluster of clusters) {
      if (cluster.length > 1) {
        addGroupPairs(cluster, "R2", `同主机同标题路径变体：${keyParts(keyOf(cluster[0]!)).hostPort}「${cluster[0]!.title}」`);
      }
    }
  }

  // MANUAL：人工核实对（先于 R3，人工指定的幸存方向优先）
  const poolByKey = new Map<string, DedupeSiteRow>();
  for (const row of pool.values()) {
    const key = keyOf(row);
    if (key && !poolByKey.has(key)) poolByKey.set(key, row);
  }
  for (const manual of manualPairs) {
    const dup = poolByKey.get(manual.dupKey);
    const keep = poolByKey.get(manual.keepKey);
    if (!dup || !keep || dup.id === keep.id) {
      skippedManual.push({
        dupKey: manual.dupKey,
        keepKey: manual.keepKey,
        reason: !dup ? "dup 键不存在或已被合并" : !keep ? "keep 键不存在或已被合并" : "dup 与 keep 同行",
      });
      continue;
    }
    pairs.push({
      keepId: keep.id,
      dupId: dup.id,
      rule: "MANUAL",
      reason: manual.reason,
      canonicalUrl: manual.canonicalUrl ?? manualCanonicalUrl(keep),
      categoryId: manual.categoryId,
      scoreMode: manual.scoreMode ?? "max",
      manualDupKey: manual.dupKey,
      manualKeepKey: manual.keepKey,
    });
    pool.delete(dup.id);
    poolByKey.delete(manual.dupKey);
  }

  // R3：重定向证据——dup.redirect_to 的去重键等于 keep 的去重键，且标题核心相等
  const r3Targets = new Map<string, DedupeSiteRow>();
  for (const row of pool.values()) {
    const key = keyOf(row);
    if (key && !r3Targets.has(key)) r3Targets.set(key, row);
  }
  for (const dup of [...pool.values()]) {
    if (!dup.redirect_to) continue;
    const targetKey = siteDedupeKey(dup.redirect_to);
    if (!targetKey || targetKey === keyOf(dup)) continue;
    const keep = r3Targets.get(targetKey);
    if (!keep || keep.id === dup.id || !pool.has(keep.id)) continue;
    const dupCore = dedupeTitleCore(dup.title);
    if (!dupCore || dupCore !== dedupeTitleCore(keep.title)) continue;
    pairs.push({
      keepId: keep.id,
      dupId: dup.id,
      rule: "R3",
      reason: `重定向证据：${dup.url} → ${dup.redirect_to}，标题核心「${dupCore}」相等`,
      canonicalUrl: keep.url,
      scoreMode: "max",
    });
    pool.delete(dup.id);
  }

  return { pairs, skippedManual };
}

/** 执行期复核：合并对的证明在写前是否仍成立（防规划后数据被并发改动） */
export function verifyDedupePairProof(pair: DedupePair, keep: DedupeSiteRow, dup: DedupeSiteRow): boolean {
  const keepKey = siteDedupeKey(keep.url);
  const dupKey = siteDedupeKey(dup.url);
  switch (pair.rule) {
    case "R1":
      return keepKey !== "" && keepKey === dupKey;
    case "R2":
      return (
        normalizedDedupeTitle(keep.title) !== "" &&
        normalizedDedupeTitle(keep.title) === normalizedDedupeTitle(dup.title) &&
        dedupePathRelation(keepKey, dupKey)
      );
    case "R3":
      return (
        !!dup.redirect_to &&
        siteDedupeKey(dup.redirect_to) === keepKey &&
        dedupeTitleCore(dup.title) !== "" &&
        dedupeTitleCore(dup.title) === dedupeTitleCore(keep.title)
      );
    case "MANUAL":
      return dupKey === pair.manualDupKey && keepKey === pair.manualKeepKey;
  }
}

/* ------------------------------------------------------------------ *
 * 合并执行器
 * ------------------------------------------------------------------ */

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

// 解析 JSON 对象字符串；空值返回 {}，非法或非对象返回 null
function parseJsonObject(raw: unknown): Record<string, unknown> | null {
  if (raw == null || raw === "") return {};
  if (typeof raw !== "string") return isRecord(raw) ? raw : null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// 解析 JSON 字符串数组；空值返回 []，非法或元素非字符串返回 null
function parseStringArray(raw: unknown): string[] | null {
  if (raw == null || raw === "") return [];
  if (typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every((v) => typeof v === "string") ? parsed : null;
  } catch {
    return null;
  }
}

// 合并多条备注：去空、去重后换行拼接；全空返回 null
function mergeNotes(...values: unknown[]): string | null {
  const notes = [...new Set(values.map((v) => String(v ?? "").trim()).filter(Boolean))];
  return notes.length > 0 ? notes.join("\n") : null;
}

// 按指定列拼接键分组行（以 NUL 字符分隔各列值）
function groupBy(rows: Row[], columns: string[]): Map<string, Row[]> {
  const out = new Map<string, Row[]>();
  for (const row of rows) {
    const key = columns.map((c) => String(row[c] ?? "")).join("\u0000");
    const list = out.get(key) ?? [];
    list.push(row);
    out.set(key, list);
  }
  return out;
}

const comparable = (row: Row, omitId = false): string =>
  stableJson(Object.fromEntries(Object.entries(row).filter(([k]) => k !== "site_id" && (!omitId || k !== "id"))));

/** 唯一键附属表：(site_id) 或 (owner_identity, site_id) 唯一，内容不同则拒绝合并 */
const UNIQUE_ATTACHMENT_TABLES = ["site_radar", "site_prices", "submission_reviews", "submission_owners"] as const;
// embeddings 不在此列：向量是派生数据（标题/简介/URL 的函数），两行向量不同
// 不构成无损合并障碍——保留行有向量则删被合并方的，没有则改指过去；
// 合并后文本变化的幸存者由 reindex 任务刷新向量（演练实测 17 对曾因此被误跳过）。
/** 直接改指 site_id 的附属表 */
const REPOINT_TABLES = ["events", "health_checks", "site_archives", "site_reports", "site_discovery_candidates"] as const;

export interface MergeContext {
  read: Read;
  write: Write;
  /** 现存表集合（可选表缺失时跳过对应迁移） */
  tables: Set<string>;
  /** sites 现存列集合（古老库缺列时跳过对应写入） */
  siteCols: Set<string>;
  /** sites 是否有 popularity_* 列（知名度分支的列，main 基底可能没有） */
  hasPopularity: boolean;
  now: number;
}

/** 返回空数组才证明该 pair 的附属数据可无损合并（与 v3 同口径，另加两张新表） */
async function attachmentConflicts(ctx: MergeContext, keepId: string, dupId: string): Promise<string[]> {
  const { read, tables } = ctx;
  const reasons: string[] = [];
  const aliases = await read("SELECT * FROM site_id_aliases WHERE old_site_id IN (?,?)", [keepId, dupId]);
  for (const alias of aliases) {
    const oldId = String(alias.old_site_id);
    const canonical = String(alias.canonical_site_id);
    if (oldId === dupId && canonical === keepId) continue;
    reasons.push(`site_id_aliases 已有冲突映射 ${oldId} -> ${canonical}`);
  }

  const favorites = await read("SELECT * FROM favorites WHERE site_id IN (?,?)", [keepId, dupId]);
  for (const rows of groupBy(favorites, ["user_id"]).values()) {
    if (rows.length < 2) continue;
    const a = rows[0]!;
    const b = rows[1]!;
    if (a.folder_id !== b.folder_id || a.deleted_at !== b.deleted_at || parseStringArray(a.tags) === null || parseStringArray(b.tags) === null) {
      reasons.push(`favorites 用户 ${a.user_id} 的文件夹/墓碑状态冲突或 tags 非字符串数组`);
    }
    if (![a.created_at, a.updated_at, b.created_at, b.updated_at].every((v) => Number.isFinite(Number(v)))) {
      reasons.push(`favorites 用户 ${a.user_id} 的时间戳不是有限数值，无法证明合并顺序`);
    }
  }

  const collectionItems = await read("SELECT * FROM collection_items WHERE site_id IN (?,?)", [keepId, dupId]);
  if (collectionItems.some((row) => !Number.isFinite(Number(row.sort)))) {
    reasons.push("collection_items.sort 不是有限数值，无法无损合并排序");
  }

  for (const table of UNIQUE_ATTACHMENT_TABLES) {
    if (!tables.has(table)) continue;
    const rows = await read(`SELECT * FROM ${table} WHERE site_id IN (?,?)`, [keepId, dupId]);
    for (const pair of groupBy(rows, table === "site_prices" ? ["owner_identity"] : []).values()) {
      if (pair.length > 1 && comparable(pair[0]!, table === "site_prices") !== comparable(pair[1]!, table === "site_prices")) {
        reasons.push(`${table} 唯一键冲突且内容不同`);
      }
    }
  }

  const eventCollision = await read(
    `SELECT d.id AS id FROM events d JOIN events k
       ON k.kind = d.kind AND k.site_id = ? AND k.event_id = d.event_id AND k.event_day = d.event_day
     WHERE d.site_id = ? AND d.event_id IS NOT NULL LIMIT 1`,
    [keepId, dupId],
  );
  if (eventCollision.length > 0) reasons.push("events 幂等键在合并后冲突");

  const keepRow = await read("SELECT metadata FROM sites WHERE id = ?", [keepId]);
  if (keepRow[0]) {
    const metadata = parseJsonObject(keepRow[0].metadata);
    if (metadata === null) {
      reasons.push("保留站点 metadata 不是合法 JSON 对象，无法追加合并审计快照");
    } else if (
      (metadata._navhubMigration != null && !isRecord(metadata._navhubMigration)) ||
      (isRecord(metadata._navhubMigration) &&
        metadata._navhubMigration.mergedSites != null &&
        !isRecord(metadata._navhubMigration.mergedSites))
    ) {
      reasons.push("保留站点 metadata._navhubMigration 结构冲突，拒绝覆盖");
    }
  }

  const profiles = await read(
    "SELECT user_id, visited_site_ids, favorite_site_ids FROM user_profiles WHERE visited_site_ids LIKE ? OR favorite_site_ids LIKE ?",
    [`%${dupId}%`, `%${dupId}%`],
  );
  for (const profile of profiles) {
    if (parseStringArray(profile.visited_site_ids) === null || parseStringArray(profile.favorite_site_ids) === null) {
      reasons.push(`user_profiles ${profile.user_id} 的站点 ID 列表不是合法字符串数组`);
      break;
    }
  }

  const proposals = await read("SELECT id, target_id, meta FROM taxonomy_proposals WHERE target_id = ? OR meta LIKE ?", [dupId, `%${dupId}%`]);
  for (const proposal of proposals) {
    if (proposal.meta != null && parseJsonObject(proposal.meta) === null) {
      reasons.push(`taxonomy_proposals ${proposal.id} 的 meta 不是合法 JSON 对象`);
      break;
    }
  }

  if (tables.has("comparison_snapshots")) {
    const snapshots = await read("SELECT id, site_ids FROM comparison_snapshots WHERE site_ids LIKE ?", [`%${dupId}%`]);
    for (const snap of snapshots) {
      if (parseStringArray(snap.site_ids) === null) {
        reasons.push(`comparison_snapshots ${snap.id} 的 site_ids 不是合法字符串数组`);
        break;
      }
    }
  }
  return [...new Set(reasons)];
}

/**
 * 执行一对合并。调用方须已复核证明（verifyDedupePairProof）；
 * 本函数再查附属冲突，有冲突返回 reasons 且不写任何数据。
 */
export async function mergeSitePair(ctx: MergeContext, pair: DedupePair): Promise<string[]> {
  const { read, write, tables, now } = ctx;
  const keepId = pair.keepId;
  const dupId = pair.dupId;
  const currentKeep = (await read("SELECT * FROM sites WHERE id = ? AND deleted_at IS NULL", [keepId]))[0];
  const currentDup = (await read("SELECT * FROM sites WHERE id = ? AND deleted_at IS NULL", [dupId]))[0];
  if (!currentKeep || !currentDup) return ["保留行或被合并行已不存在（可能已被先行合并）"];
  const keepSite = toDedupeSiteRow(currentKeep);
  const dupSite = toDedupeSiteRow(currentDup);
  if (!keepSite || !dupSite || !verifyDedupePairProof(pair, keepSite, dupSite)) {
    return ["写前证明已失效（URL/标题/重定向与规划时不一致）"];
  }
  const reasons = await attachmentConflicts(ctx, keepId, dupId);
  if (reasons.length > 0) return reasons;

  // 完整保留被删站点行（含未合并字段）与撞 collection 的源行快照
  const keepMetadata = parseJsonObject(currentKeep.metadata)!;
  const migrationMeta = isRecord(keepMetadata._navhubMigration) ? keepMetadata._navhubMigration : {};
  const mergedSites =
    isRecord(migrationMeta.mergedSites)
      ? migrationMeta.mergedSites
      : {};
  const dupCollections = await read("SELECT * FROM collection_items WHERE site_id = ?", [dupId]);
  const keepCollectionIds = new Set(
    (await read("SELECT collection_id FROM collection_items WHERE site_id = ?", [keepId])).map((r) => String(r.collection_id)),
  );
  mergedSites[dupId] = {
    mergedAt: now,
    reason: `site_dedupe_v4 ${pair.rule}: ${pair.reason}`,
    site: currentDup,
    collectionItems: dupCollections.filter((row) => keepCollectionIds.has(String(row.collection_id))),
  };
  migrationMeta.mergedSites = mergedSites;
  keepMetadata._navhubMigration = migrationMeta;

  // 保留行字段合并：简介补空、访问量求和、分数/pin 按口径、分类覆盖、规范 URL
  const keepVisits = Number(currentKeep.visit_count ?? 0);
  const dupVisits = Number(currentDup.visit_count ?? 0);
  const lastVisitedValues = [currentKeep.last_visited_at, currentDup.last_visited_at]
    .map((v) => Number(v ?? 0))
    .filter((v) => Number.isFinite(v) && v > 0);
  const finalUrl = pair.canonicalUrl ?? String(currentKeep.url);
  const urlChanged = finalUrl !== String(currentKeep.url);
  // 古老库缺列时跳过对应写入（metadata/description 等由 COLUMN_ALTERS 保证存在，
  // 这里仍按现存列集合逐项判定，避免任何一列缺失打挂整批迁移）
  const sets: string[] = ["updated_at = ?"];
  const params: unknown[] = [now];
  if (ctx.siteCols.has("metadata")) {
    sets.push("metadata = ?");
    params.push(JSON.stringify(keepMetadata));
  }
  if (ctx.siteCols.has("description")) {
    sets.push("description = CASE WHEN description IS NULL OR description = '' THEN ? ELSE description END");
    params.push(currentDup.description ?? null);
  }
  if (ctx.siteCols.has("visit_count")) {
    sets.push("visit_count = ?");
    params.push((Number.isFinite(keepVisits) ? keepVisits : 0) + (Number.isFinite(dupVisits) ? dupVisits : 0));
  }
  if (ctx.siteCols.has("last_visited_at")) {
    sets.push("last_visited_at = ?");
    params.push(lastVisitedValues.length > 0 ? Math.max(...lastVisitedValues) : null);
  }
  // url 变更不在此执行：规范 URL 可能正是被合并行当前占用的 URL，
  // 先改会撞 sites_url_uniq_v2 精确唯一索引。等被合并行删除后再改（见下方）。
  if (pair.categoryId && pair.categoryId !== String(currentKeep.category_id)) {
    const catExists = await read("SELECT id FROM categories WHERE id = ?", [pair.categoryId]);
    if (catExists.length > 0) {
      sets.push("category_id = ?");
      params.push(pair.categoryId);
      if (ctx.siteCols.has("sub_category_id")) {
        // 子类目跟随提供该分类的成员行（分类覆盖来自组内成员时其子类目一并采用）
        const donorSub = String(currentDup.category_id) === pair.categoryId ? currentDup.sub_category_id : null;
        sets.push("sub_category_id = ?");
        params.push(donorSub ?? null);
      }
    }
  }
  if (ctx.hasPopularity) {
    const keepScore = Number(currentKeep.popularity_score ?? 0) || 0;
    const dupScore = Number(currentDup.popularity_score ?? 0) || 0;
    const mergedScore = pair.scoreMode === "max" ? Math.max(keepScore, dupScore) : keepScore;
    const mergedPin = Boolean(currentKeep.popularity_pin) || Boolean(currentDup.popularity_pin);
    sets.push("popularity_score = ?", "popularity_pin = ?");
    params.push(mergedScore, mergedPin ? 1 : 0);
    if (mergedScore === dupScore && dupScore > keepScore && currentDup.popularity_source) {
      sets.push("popularity_source = ?");
      params.push(currentDup.popularity_source);
    }
  }
  params.push(keepId);
  await write(`UPDATE sites SET ${sets.join(", ")} WHERE id = ?`, params);

  // favorites：同用户同文件夹且墓碑状态一致才合并；notes/tags 求并
  const dupFavorites = await read("SELECT * FROM favorites WHERE site_id = ?", [dupId]);
  for (const fav of dupFavorites) {
    const keepFav = (await read("SELECT * FROM favorites WHERE user_id = ? AND site_id = ?", [fav.user_id, keepId]))[0];
    if (!keepFav) {
      await write("UPDATE favorites SET site_id = ? WHERE id = ?", [keepId, fav.id]);
      continue;
    }
    const tags = [...new Set([...(parseStringArray(keepFav.tags) ?? []), ...(parseStringArray(fav.tags) ?? [])])];
    await write("UPDATE favorites SET note = ?, tags = ?, created_at = ?, updated_at = ?, deleted_at = ? WHERE id = ?", [
      mergeNotes(keepFav.note, fav.note),
      tags.length > 0 ? JSON.stringify(tags) : null,
      Math.min(Number(keepFav.created_at), Number(fav.created_at)),
      Math.max(Number(keepFav.updated_at), Number(fav.updated_at)),
      keepFav.deleted_at,
      keepFav.id,
    ]);
    await write("DELETE FROM favorites WHERE id = ?", [fav.id]);
  }

  // tags / facets：唯一键相同仅代表同一事实
  await write("INSERT INTO site_tags (site_id, tag_id) SELECT ?, tag_id FROM site_tags WHERE site_id = ? ON CONFLICT DO NOTHING", [keepId, dupId]);
  await write("DELETE FROM site_tags WHERE site_id = ?", [dupId]);
  await write(
    "INSERT INTO site_facets (site_id, facet_key, facet_value) SELECT ?, facet_key, facet_value FROM site_facets WHERE site_id = ? ON CONFLICT DO NOTHING",
    [keepId, dupId],
  );
  await write("DELETE FROM site_facets WHERE site_id = ?", [dupId]);

  // relations 两个方向都重定向；self relation 也保留
  await write("UPDATE site_relations SET source_site_id = ?, updated_at = ? WHERE source_site_id = ?", [keepId, now, dupId]);
  await write("UPDATE site_relations SET target_site_id = ?, updated_at = ? WHERE target_site_id = ?", [keepId, now, dupId]);

  for (const table of REPOINT_TABLES) {
    if (tables.has(table)) await write(`UPDATE ${table} SET site_id = ? WHERE site_id = ?`, [keepId, dupId]);
  }
  await write("UPDATE wanted_searches SET notified_site_id = ? WHERE notified_site_id = ?", [keepId, dupId]);
  await write("UPDATE watch_entries SET platform_site_id = ?, updated_at = ? WHERE platform_site_id = ?", [keepId, now, dupId]);
  if (tables.has("category_remaps")) {
    await write("UPDATE category_remaps SET site_id = ? WHERE site_id = ?", [keepId, dupId]);
  }

  // embeddings（派生向量）：保留行已有向量则删被合并方的（保留行的文本口径
  // 更接近幸存者最终文本）；保留行没有则把被合并方的改指过去，不丢向量覆盖。
  if (tables.has("embeddings")) {
    const keepEmb = await read("SELECT site_id FROM embeddings WHERE site_id = ?", [keepId]);
    if (keepEmb.length > 0) {
      await write("DELETE FROM embeddings WHERE site_id = ?", [dupId]);
    } else {
      await write("UPDATE embeddings SET site_id = ? WHERE site_id = ?", [keepId, dupId]);
    }
  }

  // 唯一附属表：完全相同的事实去重，其余行改指保留站点
  for (const table of UNIQUE_ATTACHMENT_TABLES) {
    if (!tables.has(table)) continue;
    const dupRows = await read(`SELECT * FROM ${table} WHERE site_id = ?`, [dupId]);
    const keepRows = await read(`SELECT * FROM ${table} WHERE site_id = ?`, [keepId]);
    const keyColumns = table === "site_prices" ? ["owner_identity"] : [];
    const keepByKey = new Map([...groupBy(keepRows, keyColumns)].map(([key, rows]) => [key, rows[0]]));
    for (const row of dupRows) {
      const key = keyColumns.map((c) => String(row[c] ?? "")).join("\u0000");
      const same = keepByKey.get(key);
      if (same && comparable(same, table === "site_prices") === comparable(row, table === "site_prices")) {
        await write(`DELETE FROM ${table} WHERE ${table === "site_prices" ? "id" : "site_id"} = ?`, [table === "site_prices" ? row.id : dupId]);
      } else {
        await write(`UPDATE ${table} SET site_id = ? WHERE ${table === "site_prices" ? "id" : "site_id"} = ?`, [
          keepId,
          table === "site_prices" ? row.id : dupId,
        ]);
      }
    }
  }

  // collection_items：撞同一 collection 时合并 note、取最早排序，并归档源行
  for (const collectionId of [...new Set(dupCollections.map((r) => String(r.collection_id)))]) {
    const dupRows = dupCollections.filter((r) => String(r.collection_id) === collectionId);
    const keepRows = await read("SELECT * FROM collection_items WHERE collection_id = ? AND site_id = ?", [collectionId, keepId]);
    if (keepRows.length === 0) {
      await write("UPDATE collection_items SET site_id = ? WHERE site_id = ? AND collection_id = ?", [keepId, dupId, collectionId]);
    } else {
      await write("UPDATE collection_items SET note = ?, sort = ? WHERE collection_id = ? AND site_id = ?", [
        mergeNotes(...keepRows.map((r) => r.note), ...dupRows.map((r) => r.note)),
        Math.min(...keepRows.map((r) => Number(r.sort ?? 0)), ...dupRows.map((r) => Number(r.sort ?? 0))),
        collectionId,
        keepId,
      ]);
      await write("DELETE FROM collection_items WHERE site_id = ? AND collection_id = ?", [dupId, collectionId]);
    }
  }

  // 用户画像里的站点 ID 数组重定向并去重
  const profiles = await read(
    "SELECT user_id, visited_site_ids, favorite_site_ids FROM user_profiles WHERE visited_site_ids LIKE ? OR favorite_site_ids LIKE ?",
    [`%${dupId}%`, `%${dupId}%`],
  );
  for (const profile of profiles) {
    const redirect = (raw: unknown): string =>
      JSON.stringify([...new Set((parseStringArray(raw) ?? []).map((id) => (id === dupId ? keepId : id)))]);
    await write("UPDATE user_profiles SET visited_site_ids = ?, favorite_site_ids = ?, updated_at = ? WHERE user_id = ?", [
      redirect(profile.visited_site_ids),
      redirect(profile.favorite_site_ids),
      now,
      profile.user_id,
    ]);
  }

  // 治理提案的 category_change target 与 meta.siteIds 指向同一站点
  const proposals = await read("SELECT * FROM taxonomy_proposals WHERE target_id = ? OR meta LIKE ?", [dupId, `%${dupId}%`]);
  for (const proposal of proposals) {
    const meta = parseJsonObject(proposal.meta) ?? {};
    if (Array.isArray(meta.siteIds)) {
      meta.siteIds = [...new Set(meta.siteIds.map((id: unknown) => (String(id) === dupId ? keepId : id)))];
    }
    await write("UPDATE taxonomy_proposals SET target_id = ?, meta = ? WHERE id = ?", [
      proposal.kind === "category_change" && String(proposal.target_id) === dupId ? keepId : proposal.target_id,
      proposal.meta == null ? proposal.meta : JSON.stringify(meta),
      proposal.id,
    ]);
  }

  // 对照快照的 site_ids 是活引用（snapshot_json 为冻结历史，不改写）
  if (tables.has("comparison_snapshots")) {
    const snapshots = await read("SELECT id, site_ids FROM comparison_snapshots WHERE site_ids LIKE ?", [`%${dupId}%`]);
    for (const snap of snapshots) {
      const ids = parseStringArray(snap.site_ids) ?? [];
      const next = [...new Set(ids.map((id) => (id === dupId ? keepId : id)))];
      await write("UPDATE comparison_snapshots SET site_ids = ? WHERE id = ?", [JSON.stringify(next), snap.id]);
    }
  }

  // 完整 alias：保留旧标题/旧 URL/原因，并压平所有指向 dup 的旧 alias 链
  await write("UPDATE site_id_aliases SET canonical_site_id = ? WHERE canonical_site_id = ?", [keepId, dupId]);
  const existingAlias = (await read("SELECT * FROM site_id_aliases WHERE old_site_id = ?", [dupId]))[0];
  const aliasReason = `site_dedupe_v4 ${pair.rule}: ${pair.reason}; full row archived in sites.metadata._navhubMigration.mergedSites`;
  if (existingAlias) {
    await write("UPDATE site_id_aliases SET canonical_site_id = ?, old_title = ?, old_url = ?, reason = ?, merged_at = ? WHERE old_site_id = ?", [
      keepId,
      currentDup.title,
      currentDup.url,
      aliasReason,
      now,
      dupId,
    ]);
  } else {
    await write("INSERT INTO site_id_aliases (old_site_id, canonical_site_id, old_title, old_url, reason, merged_at) VALUES (?,?,?,?,?,?)", [
      dupId,
      keepId,
      currentDup.title,
      currentDup.url,
      aliasReason,
      now,
    ]);
  }

  await write("DELETE FROM sites WHERE id = ?", [dupId]);

  // 被合并行已删，规范 URL 现在可安全落到幸存行（不会撞精确唯一索引）；
  // URL 变了则清掉旧的健康检查结论，等巡检重测新 URL。
  if (urlChanged) {
    const urlSets = ["url = ?", "url_key = ?", "updated_at = ?"];
    if (ctx.siteCols.has("redirect_to")) urlSets.push("redirect_to = NULL");
    if (ctx.siteCols.has("last_checked_at")) urlSets.push("last_checked_at = NULL");
    await write(`UPDATE sites SET ${urlSets.join(", ")} WHERE id = ?`, [finalUrl, siteDedupeKey(finalUrl), now, keepId]);
  }

  // 检索索引字段随最终 title/description/url/tags 重算（FTS 触发器盯 fts_tokens 列）
  const descCol = ctx.siteCols.has("description") ? "description" : "NULL AS description";
  const finalKeep = (await read(`SELECT title, ${descCol}, url FROM sites WHERE id = ?`, [keepId]))[0];
  if (finalKeep) {
    const tagRows = await read(
      "SELECT t.name AS name FROM site_tags st JOIN tags t ON t.id = st.tag_id WHERE st.site_id = ?",
      [keepId],
    );
    const index = buildIndexFields({
      title: String(finalKeep.title),
      description: finalKeep.description == null ? null : String(finalKeep.description),
      url: String(finalKeep.url),
      tags: tagRows.map((r) => String(r.name)),
    });
    await write("UPDATE sites SET fts_tokens = ?, pinyin_full = ?, pinyin_initials = ? WHERE id = ?", [
      index.ftsTokens,
      index.pinyinFull,
      index.pinyinInitials,
      keepId,
    ]);
  }
  return [];
}

/* ------------------------------------------------------------------ *
 * 迁移入口 dedupeSitesV4
 * ------------------------------------------------------------------ */

export interface SiteDedupeV4Result {
  dryRun: boolean;
  planned: number;
  merged: number;
  conflicts: DedupeConflict[];
  skippedManual: DedupePlan["skippedManual"];
  urlFixesApplied: number;
  indexCreated: boolean;
  remainingCollisions: number;
}

// 造读写闭包：sqlite 走 prepare、pg 走连接池；dryRun 时写操作直接空转
function makeReadWrite(db: Db, dryRun: boolean): { read: Read; write: Write } {
  const isSqlite = db.dialect !== "pg" && !!db.sqlite;
// 读：sqlite 同步取 all，pg 走 toPgSql 转译后取 rows
  const read: Read = async (sql, params = []) => {
    if (isSqlite && db.sqlite) {
      const maybe: unknown = db.sqlite.prepare(sql).all(...params);
      return rowsFromUnknown(isThenable(maybe) ? await maybe : maybe);
    }
    if (!db.pg) return [];
    return rowsFromUnknown((await db.pg.query(toPgSql(sql), params)).rows);
  };
// 写：dryRun 时直接返回不写库；否则 sqlite 走 run、pg 走 toPgSql
  const write: Write = async (sql, params = []) => {
    if (dryRun) return;
    if (isSqlite && db.sqlite) {
      const maybe: unknown = db.sqlite.prepare(sql).run(...params);
      if (isThenable(maybe)) await maybe;
      return;
    }
    if (db.pg) await db.pg.query(toPgSql(sql), params);
  };
  return { read, write };
}

// 列出现有表名集合：sqlite 查 sqlite_master，pg 查 information_schema
async function listTables(db: Db, read: Read): Promise<Set<string>> {
  if (db.dialect !== "pg" && db.sqlite) {
    const rows = await read("SELECT name FROM sqlite_master WHERE type IN ('table','view')");
    return new Set(rows.map((r) => String(r.name)));
  }
  const rows = await read("SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public'");
  return new Set(rows.map((r) => String(r.name)));
}

// 去重 v4 事务内实现：补 url_key 列 → 规划合并对 → 执行合并 → 建部分唯一索引
async function dedupeSitesV4InTransaction(db: Db, dryRun: boolean): Promise<SiteDedupeV4Result> {
  const { read, write } = makeReadWrite(db, dryRun);
  const now = Date.now();

  // 1. url_key 列（存量库靠本迁移补列；新库 driver DDL 与 COLUMN_ALTERS 已登记）
  const siteCols = await tableColumns(db, "sites");
  if (!siteCols) throw new Error("sites 表不存在，无法执行 site_dedupe_v4");
  if (!siteCols.has("url_key") && !dryRun) {
    const ddl = db.dialect === "pg" ? "TEXT NOT NULL DEFAULT ''" : "TEXT NOT NULL DEFAULT ''";
    if (db.dialect !== "pg" && db.sqlite) {
      const maybe: unknown = db.sqlite.exec(`ALTER TABLE sites ADD COLUMN url_key ${ddl}`);
      if (isThenable(maybe)) await maybe;
    } else if (db.pg) {
      await db.pg.query(`ALTER TABLE sites ADD COLUMN url_key ${ddl}`);
    }
    siteCols.add("url_key");
  }
  const hasPopularity = siteCols.has("popularity_score");
  const tables = await listTables(db, read);

  // 2. 读取规划输入 + 引用计数（幸存者排名用）
  // 古老库可能缺 health_ok/http_status/redirect_to/icon_key 等列（COLUMN_ALTERS
  // 未登记）：缺列以 NULL 兜底，规划口径不变（缺失=无证据）。
  const opt = (name: string) => (siteCols.has(name) ? name : `NULL AS ${name}`);
  const popCols = hasPopularity ? ", popularity_score, popularity_pin" : "";
  const rows = dedupeRowsFromRows(await read(
    `SELECT id, url, title, category_id, ${opt("sub_category_id")}, status, ${opt("health_ok")}, ${opt("http_status")}, ${opt("redirect_to")},
            ${opt("description")}, ${opt("icon_key")}, created_at${popCols}
     FROM sites WHERE deleted_at IS NULL ORDER BY created_at ASC, id ASC`,
  ));
  const refCounts = new Map<string, number>();
  for (const table of ["favorites", "collection_items", "events", "site_tags"]) {
    if (!tables.has(table)) continue;
    const counts = await read(`SELECT site_id, COUNT(*) AS n FROM ${table} GROUP BY site_id`);
    for (const r of counts) refCounts.set(String(r.site_id), (refCounts.get(String(r.site_id)) ?? 0) + Number(r.n ?? 0));
  }

  const plan = planSiteDedupe(rows, refCounts);
  const ctx: MergeContext = { read, write, tables, siteCols, hasPopularity, now };
  const conflicts: DedupeConflict[] = [];
  let merged = 0;

  if (dryRun) {
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const pair of plan.pairs) {
      const keep = byId.get(pair.keepId);
      const dup = byId.get(pair.dupId);
      if (!keep || !dup || !verifyDedupePairProof(pair, keep, dup)) {
        conflicts.push({ keepId: pair.keepId, dupId: pair.dupId, rule: pair.rule, reason: "proof_failed", detail: "规划证明不成立" });
        continue;
      }
      const reasons = await attachmentConflicts(ctx, pair.keepId, pair.dupId);
      if (reasons.length > 0) {
        conflicts.push({ keepId: pair.keepId, dupId: pair.dupId, rule: pair.rule, reason: "attachment_conflict", detail: reasons.join("；") });
      }
    }
    return {
      dryRun,
      planned: plan.pairs.length,
      merged: 0,
      conflicts,
      skippedManual: plan.skippedManual,
      urlFixesApplied: 0,
      indexCreated: false,
      remainingCollisions: 0,
    };
  }

  // 3. 逐对合并（写前复核证明与附属冲突；冲突跳过并记录，绝不强删）
  for (const pair of plan.pairs) {
    const reasons = await mergeSitePair(ctx, pair);
    if (reasons.length > 0) {
      conflicts.push({ keepId: pair.keepId, dupId: pair.dupId, rule: pair.rule, reason: "merge_skipped", detail: reasons.join("；") });
    } else {
      merged++;
    }
  }

  // 4. URL 修复（条目保留，URL 改到现行落地页；新键撞存量则跳过并记录）
  let urlFixesApplied = 0;
  for (const fix of MANUAL_URL_FIXES) {
    const candidates = await read(`SELECT id, url, title, ${opt("description")} FROM sites WHERE deleted_at IS NULL`);
    const target = candidates.find((r) => siteDedupeKey(String(r.url)) === fix.fromKey);
    if (!target) continue;
    const newKey = siteDedupeKey(fix.toUrl);
    const collision = candidates.find((r) => String(r.id) !== String(target.id) && siteDedupeKey(String(r.url)) === newKey);
    if (collision) {
      conflicts.push({
        keepId: String(collision.id),
        dupId: String(target.id),
        rule: "MANUAL",
        reason: "url_fix_collision",
        detail: `URL 修复目标键 ${newKey} 已被站点 ${collision.id} 占用，跳过修复`,
      });
      continue;
    }
    const fixSets = ["url = ?", "url_key = ?", "updated_at = ?"];
    if (siteCols.has("redirect_to")) fixSets.push("redirect_to = NULL");
    if (siteCols.has("last_checked_at")) fixSets.push("last_checked_at = NULL");
    await write(`UPDATE sites SET ${fixSets.join(", ")} WHERE id = ?`, [fix.toUrl, newKey, now, target.id]);
    const tagRows = await read("SELECT t.name AS name FROM site_tags st JOIN tags t ON t.id = st.tag_id WHERE st.site_id = ?", [target.id]);
    const index = buildIndexFields({
      title: String(target.title),
      description: target.description == null ? null : String(target.description),
      url: fix.toUrl,
      tags: tagRows.map((r) => String(r.name)),
    });
    await write("UPDATE sites SET fts_tokens = ?, pinyin_full = ?, pinyin_initials = ? WHERE id = ?", [
      index.ftsTokens,
      index.pinyinFull,
      index.pinyinInitials,
      target.id,
    ]);
    urlFixesApplied++;
  }

  // 5. 回填 url_key（全部行，含回收站行保持一致）
  const allRows = await read("SELECT id, url, url_key FROM sites");
  for (const row of allRows) {
    const key = siteDedupeKey(String(row.url));
    if (String(row.url_key ?? "") !== key) {
      await write("UPDATE sites SET url_key = ? WHERE id = ?", [key, row.id]);
    }
  }

  // 6. 建部分唯一索引；仍有冲突对（附属冲突跳过）时不砖启动：记诊断台账，仓储层 JS 守卫继续生效
  const collisions = await read(
    "SELECT url_key, COUNT(*) AS n FROM sites WHERE deleted_at IS NULL AND url_key <> '' GROUP BY url_key HAVING COUNT(*) > 1",
  );
  let indexCreated = false;
  if (collisions.length === 0) {
    const indexSql = "CREATE UNIQUE INDEX IF NOT EXISTS sites_url_key_uniq ON sites(url_key) WHERE deleted_at IS NULL AND url_key <> ''";
    if (db.dialect !== "pg" && db.sqlite) {
      const maybe: unknown = db.sqlite.exec(indexSql);
      if (isThenable(maybe)) await maybe;
    } else if (db.pg) {
      await db.pg.query(indexSql);
    }
    indexCreated = true;
  } else {
    await recordMigrationFailure(
      db,
      "site_dedupe_v4_index",
      new Error(
        `仍有 ${collisions.length} 组 url_key 冲突（多为附属冲突跳过的合并对），sites_url_key_uniq 未创建；仓储层守卫继续生效。冲突键：${collisions
          .slice(0, 20)
          .map((c) => String(c.url_key))
          .join(", ")}`,
      ),
    );
  }
  if (conflicts.length > 0) {
    await recordMigrationFailure(db, "site_dedupe_v4_conflicts", new Error(JSON.stringify(conflicts)));
  }

  return {
    dryRun,
    planned: plan.pairs.length,
    merged,
    conflicts,
    skippedManual: plan.skippedManual,
    urlFixesApplied,
    indexCreated,
    remainingCollisions: collisions.length,
  };
}

/**
 * 站点去重 v4：存量合并 + url_key 守卫底座。默认 dry-run（与 v3 同口径，
 * 版本化迁移注册处显式传 dryRun:false 真写）。
 */
export async function dedupeSitesV4(db: Db, options: { dryRun?: boolean } = {}): Promise<SiteDedupeV4Result> {
  const dryRun = options.dryRun ?? true;
  try {
    const result = await withMigrationTransaction(db, (txDb) => dedupeSitesV4InTransaction(txDb, dryRun));
    if (result.conflicts.length > 0) {
      console.warn(
        `[migrate] site_dedupe_v4 冲突 ${result.conflicts.length} 对，已保留重复：${result.conflicts
          .map((c) => `${c.dupId} -> ${c.keepId} (${c.reason}: ${c.detail})`)
          .join("; ")}`,
      );
    }
    console.info(
      `[migrate] site_dedupe_v4 完成：dry-run=${dryRun}，规划 ${result.planned} 对，合并 ${result.merged} 条，` +
        `URL 修复 ${result.urlFixesApplied} 条，url_key 索引 ${result.indexCreated ? "已建" : "未建"}，残留冲突键 ${result.remainingCollisions} 组`,
    );
    return result;
  } catch (err) {
    await recordMigrationFailure(db, "site_dedupe_v4", err);
    throw err;
  }
}
