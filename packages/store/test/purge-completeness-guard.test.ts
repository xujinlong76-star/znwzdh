/**
 * purge 完整性 schema 驱动守卫 + FK 声明钉住（深度研究 P1-4，2026-12-03）。
 *
 * 背景：站点关联在手写 DDL 里几乎没有真实外键（driver DDL 的 REFERENCES
 * 仅 better-auth 的 user_id 四处），purgeSite 的手写 DELETE 是唯一级联。
 * 漏删一表就留悬空引用——已同类第二次发生（#299 补 category_remaps 等）。
 * #299 的测试硬编码表清单，下一个新增引用表仍会静默漏掉。本守卫改为
 * schema 驱动：从双 DDL + migrate.ts + scripts 建表 + schema.ts 声明
 * 枚举全部「引用 sites 的表/列」，逐项断言处置已登记且与真实代码一致：
 *   - purge-delete：purgeSite 源码确有对应 DELETE；
 *   - purge-nullify：purgeSite 源码确有 UPDATE … SET 列 = NULL 断链；
 *   - fk-cascade：建表 DDL 确有 REFERENCES sites(id) ON DELETE CASCADE；
 *   - json-history：JSON 型历史快照/可重建缓存，登记理由不删；
 *   - pending-299：#299（4854ade1）已修、待合入的缺口，登记棘轮基线，
 *     合入后覆盖出现即变红逼改登记（基线只能缩不能涨）。
 * 新增引用表若未登记处置 → 红；登记与真实代码不符 → 红；登记过期 → 红。
 *
 * FK 声明钉住：schema.ts 的 references() 声明必须有真实 DDL REFERENCES
 * 背书。纠偏前 site_tags/site_facets/site_relations/collection_items 等
 * 声明 onDelete cascade 而 DDL 无外键，给人虚假安全感（本守卫首跑即红）；
 * 纠偏后声明与 DDL 一致，级联由 purgeSite 手写、本守卫保完整。
 *
 * R7 replay：把 category_remaps 登记成 purge-delete 喂给 checker（即
 * #299 修复前的真实状态：purgeSite 没删它），必须报处置不符。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DDL } from "../src/driver.ts";

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));

/* ------------------------------------------------------------------ */
/* 解析工具                                                            */
/* ------------------------------------------------------------------ */

function stripComments(sql: string): string {
  return sql.replace(/--[^\n]*/g, "");
}

function balancedBody(sql: string, openIdx: number): string {
  let depth = 0;
  for (let i = openIdx; i < sql.length; i++) {
    if (sql[i] === "(") depth++;
    else if (sql[i] === ")") {
      depth--;
      if (depth === 0) return sql.slice(openIdx + 1, i);
    }
  }
  throw new Error("unbalanced parentheses");
}

function splitTopLevel(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of body) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      parts.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}

interface TableBody {
  columns: Map<string, string>; // 列名 → 原始定义
}

/** 从一段 SQL/TS 源码里解析全部 CREATE TABLE 的表体（同名表合并列）。 */
function parseCreateTables(src: string, into: Map<string, TableBody>): void {
  const clean = stripComments(src);
  for (const m of clean.matchAll(/CREATE TABLE IF NOT EXISTS\s+"?(\w+)"?\s*\(/g)) {
    const body = balancedBody(clean, m.index + m[0].length - 1);
    const table = into.get(m[1]) ?? { columns: new Map<string, string>() };
    for (const part of splitTopLevel(body)) {
      const cm = part.trim().match(/^"?(\w+)"?\s+(.+)$/s);
      if (!cm) continue;
      if (/^(PRIMARY|FOREIGN|UNIQUE|CHECK|CONSTRAINT)$/i.test(cm[1])) continue;
      if (!table.columns.has(cm[1])) table.columns.set(cm[1], cm[2]);
    }
    into.set(m[1], table);
  }
}

function allTableBodies(): Map<string, TableBody> {
  const into = new Map<string, TableBody>();
  parseCreateTables(DDL.sqlite, into);
  parseCreateTables(DDL.pg, into);
  parseCreateTables(readFileSync(`${REPO_ROOT}packages/store/src/migrate.ts`, "utf8"), into);
  parseCreateTables(readFileSync(`${REPO_ROOT}scripts/taxonomy-migrate.mjs`, "utf8"), into);
  return into;
}

/* ------------------------------------------------------------------ */
/* 站点引用枚举                                                        */
/* ------------------------------------------------------------------ */

const FK_LIKE_COLUMNS = new Set([
  "site_id",
  "source_site_id",
  "target_site_id",
  "old_site_id",
  "canonical_site_id",
  "platform_site_id",
  "notified_site_id",
]);
const JSON_COLUMNS = new Set(["site_ids", "visited_site_ids", "favorite_site_ids"]);

export interface SiteRefPair {
  table: string;
  column: string;
  kind: "fk-like" | "json";
  fkCascade: boolean; // 建表 DDL 有 REFERENCES sites(id) ON DELETE CASCADE
}

function enumerateSiteRefs(bodies: Map<string, TableBody>): SiteRefPair[] {
  const pairs: SiteRefPair[] = [];
  for (const [table, body] of bodies) {
    for (const [column, def] of body.columns) {
      const referencesSites = /\bREFERENCES\s+"?sites"?\s*\(/i.test(def);
      if (!FK_LIKE_COLUMNS.has(column) && !JSON_COLUMNS.has(column) && !referencesSites) continue;
      pairs.push({
        table,
        column,
        kind: JSON_COLUMNS.has(column) ? "json" : "fk-like",
        fkCascade: /\bREFERENCES\s+"?sites"?\s*\(\s*id\s*\)\s+ON DELETE CASCADE/i.test(def),
      });
    }
  }
  return pairs.sort((a, b) => `${a.table}.${a.column}`.localeCompare(`${b.table}.${b.column}`));
}

/* ------------------------------------------------------------------ */
/* purgeSite 真实覆盖解析                                              */
/* ------------------------------------------------------------------ */

interface PurgeCoverage {
  deletes: Set<string>; // "table.column"
  nullifies: Set<string>;
}

function parsePurgeCoverage(sitesSource: string): PurgeCoverage {
  const start = sitesSource.indexOf("export async function purgeSite");
  if (start < 0) throw new Error("purgeSite not found in sites.ts");
  const rest = sitesSource.slice(start);
  const nextExport = rest.indexOf("\nexport ", 10);
  const body = nextExport > 0 ? rest.slice(0, nextExport) : rest;
  const deletes = new Set<string>();
  const nullifies = new Set<string>();
  for (const m of body.matchAll(/DELETE FROM\s+(\w+)\s+WHERE\s+([^"']+)/g)) {
    for (const col of m[2].matchAll(/\b(\w+)\s*=/g)) deletes.add(`${m[1]}.${col[1]}`);
  }
  for (const m of body.matchAll(/UPDATE\s+(\w+)\s+SET\s+([^"']+)/g)) {
    for (const col of m[2].matchAll(/\b(\w+)\s*=\s*NULL/g)) nullifies.add(`${m[1]}.${col[1]}`);
  }
  return { deletes, nullifies };
}

/* ------------------------------------------------------------------ */
/* 处置登记（棘轮：pending 基线只能缩）                                  */
/* ------------------------------------------------------------------ */

type Disposition = "purge-delete" | "purge-nullify" | "fk-cascade" | "json-history" | "pending-299";

interface RegistryEntry {
  disposition: Disposition;
  reason: string;
  /** pending-299 合入后应变成的处置，变基时按此改登记。 */
  afterMerge?: Exclude<Disposition, "pending-299">;
}

const REGISTRY: Record<string, RegistryEntry> = {
  "site_tags.site_id": { disposition: "purge-delete", reason: "purgeSite 手写删除（无真实 FK）" },
  "site_facets.site_id": { disposition: "purge-delete", reason: "purgeSite 手写删除（无真实 FK）" },
  "site_relations.source_site_id": { disposition: "purge-delete", reason: "purgeSite 双向删除（无真实 FK）" },
  "site_relations.target_site_id": { disposition: "purge-delete", reason: "purgeSite 双向删除（无真实 FK）" },
  "embeddings.site_id": { disposition: "purge-delete", reason: "purgeSite 手写删除" },
  "site_radar.site_id": { disposition: "purge-delete", reason: "purgeSite 手写删除" },
  "site_archives.site_id": { disposition: "purge-delete", reason: "整页 HTML 存档，purgeSite 手写删除" },
  "health_checks.site_id": { disposition: "purge-delete", reason: "巡检历史，purgeSite 手写删除" },
  "screenshot_captures.site_id": { disposition: "purge-delete", reason: "站点截图捕获记录，purgeSite 手写删除（截图管线 #319 带入的新表，2026-12-07 补登记）" },
  "favorites.site_id": { disposition: "purge-delete", reason: "用户收藏，purgeSite 手写删除" },
  "favorite_ask_embeddings.site_id": {
    disposition: "purge-delete",
    reason: "问问我的收藏的派生检索向量（P1-1 线A 1b 新表，键 (user_id, site_id)、无真实 FK）：站点硬删后收藏行已清，向量残留既悬空又留备注语义，purgeSite 按 site_id 跨用户手写删除（2026-12-10 补登记）",
  },
  "collection_items.site_id": { disposition: "purge-delete", reason: "合集条目，purgeSite 手写删除（无真实 FK）" },
  "events.site_id": { disposition: "purge-delete", reason: "行为事件，purgeSite 手写删除" },
  "query_site_ctr.site_id": { disposition: "purge-delete", reason: "query→site CTR 聚合行，purgeSite 手写删除（P1-1 1e 新表，无真实 FK）" },
  "site_reports.site_id": {
    disposition: "fk-cascade",
    reason: "migrate 建表 DDL 有 REFERENCES sites(id) ON DELETE CASCADE（SQLite foreign_keys=ON、PG 恒强制）；#299 另加显式删双保险",
  },
  "submission_reviews.site_id": {
    disposition: "fk-cascade",
    reason: "migrate 建表 DDL 有 REFERENCES sites(id) ON DELETE CASCADE；#299 另加显式删双保险",
  },
  "submission_owners.site_id": {
    disposition: "fk-cascade",
    reason: "migrate 建表 DDL 有 REFERENCES sites(id) ON DELETE CASCADE；#299 另加显式删双保险",
  },
  "comparison_snapshots.site_ids": {
    disposition: "json-history",
    reason: "对比历史快照的 JSON 内容，保留即历史（#299 复核结论）",
  },
  "user_profiles.visited_site_ids": {
    disposition: "json-history",
    reason: "可重建画像缓存，读路径按现存站点过滤、下次重建收敛（#299 复核结论）",
  },
  "user_profiles.favorite_site_ids": {
    disposition: "json-history",
    reason: "可重建画像缓存，读路径按现存站点过滤、下次重建收敛（#299 复核结论）",
  },
  "category_remaps.site_id": {
    disposition: "purge-delete",
    reason: "#299 已合入：purgeSite 实际处置与登记一致（2026-12-06 变基）",
  },
  "site_prices.site_id": {
    disposition: "purge-delete",
    reason: "#299 已合入：purgeSite 实际处置与登记一致（2026-12-06 变基）",
  },
  "watch_entries.platform_site_id": {
    disposition: "purge-delete",
    reason: "#299 已合入：purgeSite 实际处置与登记一致（2026-12-06 变基）",
  },
  "site_id_aliases.old_site_id": {
    disposition: "purge-delete",
    reason: "#299 已合入：purgeSite 实际处置与登记一致（2026-12-06 变基）",
  },
  "site_id_aliases.canonical_site_id": {
    disposition: "purge-delete",
    reason: "#299 已合入：purgeSite 实际处置与登记一致（2026-12-06 变基）",
  },
  "site_discovery_candidates.site_id": {
    disposition: "purge-nullify",
    reason: "#299 已合入：purgeSite 实际处置与登记一致（2026-12-06 变基）",
  },
  "wanted_searches.notified_site_id": {
    disposition: "pending-299",
    afterMerge: "purge-nullify",
    reason: "#299（4854ade1）已补 UPDATE 置空并重新 open，待合入；合入后改登记 purge-nullify",
  },
};

/** #299 覆盖的缺口基线（棘轮：pending 只能是此集合的子集，只缩不涨）。 */
const PENDING_299_BASELINE = new Set([
  "category_remaps.site_id",
  "site_prices.site_id",
  "watch_entries.platform_site_id",
  "site_id_aliases.old_site_id",
  "site_id_aliases.canonical_site_id",
  "site_discovery_candidates.site_id",
  "wanted_searches.notified_site_id",
]);

/* ------------------------------------------------------------------ */
/* checker                                                             */
/* ------------------------------------------------------------------ */

export function findPurgeProblems(
  pairs: SiteRefPair[],
  coverage: PurgeCoverage,
  registry: Record<string, RegistryEntry>,
): string[] {
  const problems: string[] = [];
  const pairKeys = new Set(pairs.map((p) => `${p.table}.${p.column}`));

  for (const pair of pairs) {
    const key = `${pair.table}.${pair.column}`;
    const entry = registry[key];
    if (!entry) {
      problems.push(`站点引用 ${key} 未登记处置（新增引用表必须登记 purge 处置）`);
      continue;
    }
    if (!entry.reason.trim()) problems.push(`站点引用 ${key} 登记缺理由`);
    switch (entry.disposition) {
      case "purge-delete":
        if (!coverage.deletes.has(key)) problems.push(`站点引用 ${key} 登记 purge-delete 但 purgeSite 无对应 DELETE`);
        break;
      case "purge-nullify":
        if (!coverage.nullifies.has(key)) problems.push(`站点引用 ${key} 登记 purge-nullify 但 purgeSite 无对应 UPDATE 置空`);
        break;
      case "fk-cascade":
        if (!pair.fkCascade) problems.push(`站点引用 ${key} 登记 fk-cascade 但建表 DDL 无 REFERENCES sites(id) ON DELETE CASCADE`);
        break;
      case "json-history":
        if (pair.kind !== "json") problems.push(`站点引用 ${key} 登记 json-history 但列不是 JSON 型引用`);
        break;
      case "pending-299":
        if (!PENDING_299_BASELINE.has(key)) problems.push(`站点引用 ${key} 登记 pending-299 但不在 #299 棘轮基线内（新缺口不得停放）`);
        if (coverage.deletes.has(key) || coverage.nullifies.has(key)) {
          problems.push(`站点引用 ${key} 的 pending-299 登记已过期：purgeSite 已覆盖，应改登记为实际处置`);
        }
        break;
    }
    // 双向核对：真实覆盖与登记处置不得矛盾（fk-cascade 允许 #299 的显式删双保险）
    if (entry.disposition !== "purge-delete" && entry.disposition !== "fk-cascade" && coverage.deletes.has(key)) {
      problems.push(`站点引用 ${key} 实际被 purgeSite 删除，但登记为 ${entry.disposition}`);
    }
    if (entry.disposition !== "purge-nullify" && entry.disposition !== "fk-cascade" && coverage.nullifies.has(key)) {
      problems.push(`站点引用 ${key} 实际被 purgeSite 置空，但登记为 ${entry.disposition}`);
    }
  }

  for (const key of Object.keys(registry)) {
    if (!pairKeys.has(key)) problems.push(`处置登记 ${key} 已过期：站点引用已不存在，应删除登记`);
  }
  return problems;
}

/* ------------------------------------------------------------------ */
/* schema.ts FK 声明钉住                                               */
/* ------------------------------------------------------------------ */

interface SchemaRef {
  table: string;
  column: string;
  targetTable: string;
}

function parseSchemaRefs(): SchemaRef[] {
  const src = readFileSync(`${REPO_ROOT}packages/store/src/schema.ts`, "utf8");
  const varToTable = new Map<string, string>();
  for (const m of src.matchAll(/export const (\w+) = sqliteTable\("(\w+)"/g)) varToTable.set(m[1], m[2]);
  const refs: SchemaRef[] = [];
  for (const m of src.matchAll(/export const (\w+) = sqliteTable\("(\w+)", \{/g)) {
    const table = m[2];
    // 平衡括号取列定义块（无索引回调的表以 `});` 结尾，正则惰性匹配会吞过界）
    let depth = 0;
    let end = m.index + m[0].length - 1;
    for (let i = end; i < src.length; i++) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}") {
        depth--;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    const block = src.slice(m.index + m[0].length, end);
    for (const r of block.matchAll(/(\w+): (?:text|integer|real)\("(\w+)"\)[^\n]*?\.references\(\(\) => (\w+)\.id/g)) {
      const targetTable = varToTable.get(r[3]);
      if (targetTable) refs.push({ table, column: r[2], targetTable });
    }
  }
  return refs;
}

function findSchemaRefProblems(refs: SchemaRef[], bodies: Map<string, TableBody>): string[] {
  const problems: string[] = [];
  for (const ref of refs) {
    const def = bodies.get(ref.table)?.columns.get(ref.column) ?? "";
    const backed = new RegExp(`REFERENCES\\s+"?${ref.targetTable}"?\\s*\\(`, "i").test(def);
    if (!backed) {
      problems.push(
        `schema 声明 ${ref.table}.${ref.column} references ${ref.targetTable} 但建表 DDL 无 REFERENCES 背书（虚假 cascade 声明）`,
      );
    }
  }
  return problems;
}

/* ------------------------------------------------------------------ */
/* 断言                                                                */
/* ------------------------------------------------------------------ */

function realPairs(): SiteRefPair[] {
  return enumerateSiteRefs(allTableBodies());
}

function realCoverage(): PurgeCoverage {
  return parsePurgeCoverage(readFileSync(`${REPO_ROOT}packages/store/src/repository/sites.ts`, "utf8"));
}

describe("purge 完整性 schema 驱动守卫", () => {
  it("全部站点引用均已登记处置且与 purgeSite 真实覆盖一致", () => {
    expect(findPurgeProblems(realPairs(), realCoverage(), REGISTRY)).toEqual([]);
  });

  it("枚举完整性：站点引用对数量与逐项清单钉住（防枚举静默缩水）", () => {
    const keys = realPairs().map((p) => `${p.table}.${p.column}`);
    // 清单变更记录（逐项更新须写明原因，不许只改数字凑绿）：
    // 2026-12-10 新增 favorite_ask_embeddings.site_id —— P1-1 线A 1b 新增
    // 收藏向量表 favorite_ask_embeddings（driver 双 DDL + schema.ts 声明，
    // site_id 为站点引用列），枚举由 25 对增至 26 对；处置已登记
    // purge-delete 且 purgeSite 真实 DELETE 覆盖（见 REGISTRY 与
    // purge-site-cascade.test.ts 的行为断言）。
    expect(keys).toEqual([
      "category_remaps.site_id",
      "collection_items.site_id",
      "comparison_snapshots.site_ids",
      "embeddings.site_id",
      "events.site_id",
      "favorite_ask_embeddings.site_id",
      "favorites.site_id",
      "health_checks.site_id",
      "query_site_ctr.site_id",
      "screenshot_captures.site_id",
      "site_archives.site_id",
      "site_discovery_candidates.site_id",
      "site_facets.site_id",
      "site_id_aliases.canonical_site_id",
      "site_id_aliases.old_site_id",
      "site_prices.site_id",
      "site_radar.site_id",
      "site_relations.source_site_id",
      "site_relations.target_site_id",
      "site_reports.site_id",
      "site_tags.site_id",
      "submission_owners.site_id",
      "submission_reviews.site_id",
      "user_profiles.favorite_site_ids",
      "user_profiles.visited_site_ids",
      "wanted_searches.notified_site_id",
      "watch_entries.platform_site_id",
    ]);
  });

  it("schema.ts 的 references() 声明均有真实 DDL REFERENCES 背书", () => {
    expect(findSchemaRefProblems(parseSchemaRefs(), allTableBodies())).toEqual([]);
  });

  it("R7 replay：#299 修复前状态（category_remaps 登记 purge-delete 而 purge 未删）必须报处置不符", () => {
    const registry = {
      ...REGISTRY,
      "category_remaps.site_id": { disposition: "purge-delete" as const, reason: "replay 旧错" },
    };
    // #299 合入后真实 purgeSite 已删 category_remaps：replay 须同时把覆盖回退到修复前
    // （从真实覆盖里摘掉该键），才复现「登记 purge-delete 而 purge 未删」的旧错。
    const coverage = realCoverage();
    coverage.deletes.delete("category_remaps.site_id");
    const problems = findPurgeProblems(realPairs(), coverage, registry);
    expect(problems.some((p) => p.includes("category_remaps.site_id 登记 purge-delete 但 purgeSite 无对应 DELETE"))).toBe(true);
  });

  it("R7 replay：新增未登记站点引用必须报缺登记；新缺口停放 pending-299 必须被棘轮拒绝", () => {
    const pairs = [...realPairs(), { table: "future_table", column: "site_id", kind: "fk-like" as const, fkCascade: false }];
    const missing = findPurgeProblems(pairs, realCoverage(), REGISTRY);
    expect(missing.some((p) => p.includes("future_table.site_id 未登记处置"))).toBe(true);

    const parked = findPurgeProblems(pairs, realCoverage(), {
      ...REGISTRY,
      "future_table.site_id": { disposition: "pending-299", reason: "replay 停放" },
    });
    expect(parked.some((p) => p.includes("不在 #299 棘轮基线内"))).toBe(true);
  });

  it("R7 replay：虚假 cascade 声明必须被钉住检出", () => {
    const problems = findSchemaRefProblems(
      [{ table: "site_tags", column: "site_id", targetTable: "sites" }],
      allTableBodies(),
    );
    expect(problems.some((p) => p.includes("site_tags.site_id"))).toBe(true);
  });
});
