/**
 * DS-07：表口径统一的 CI 守卫。
 *
 * 三处打架的旧账（2026-12-08 第三轮实测 HEAD be564fec）：
 *   1. “DDL_PG 缺 better-auth user 表（73 vs 74）”是误数：双后端 DDL 各
 *      74 张、集合相等，PG 的 "user" 是引号表名，被旧计数漏掉——本测试把
 *      “双后端集合相等 + 含 user/session/account/verification”钉住，
 *      让这类误数以后一跑测试就现形；
 *   2. metrics.json 的 tables 曾是 schema.ts 的 drizzle 声明数（61），比
 *      物理新鲜库少约 1/3——物理口径 = DDL ∪ 迁移建表，本文件与生成器
 *      （scripts/gen-docs-metrics.mjs 的 countPhysicalTables）用同一
 *      提取规则，数字不一致即红；
 *   3. schema.ts（61）与 driver DDL（74）互有独有表：drizzle 声明必须全
 *      在物理并集里（否则有声明无表），DDL 独有表另由下表枚举。
 *
 * 物理表新增/删除时：同步更新本文件的 EXPECTED_PHYSICAL_TABLES 与
 * docs/metrics.json（生成器 --check 是结构性数字，漂移即红）。
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DDL } from "../src/driver.ts";

const STORE_SRC = fileURLToPath(new URL("../src/", import.meta.url));

/** 与生成器同款提取：CREATE TABLE IF NOT EXISTS 字面量（含引号表名）。 */
function tableNames(sql: string): Set<string> {
  return new Set(
    [...sql.matchAll(/CREATE TABLE IF NOT EXISTS\s+"?([A-Za-z_][A-Za-z0-9_]*)"?/g)].map((m) => m[1]!),
  );
}

function read(rel: string): string {
  return readFileSync(join(STORE_SRC, rel), "utf8");
}

/** 物理表并集：driver DDL ∪ migrate.ts ∪ migrations/*.ts（含台账表）。 */
function physicalTables(): Set<string> {
  const union = new Set<string>([...tableNames(DDL.sqlite), ...tableNames(DDL.pg)]);
  const scan = (text: string) => {
    for (const name of tableNames(text)) union.add(name);
  };
  scan(read("migrate.ts"));
  scan(read("migrations/schema-migrations.ts"));
  for (const f of readdirSync(join(STORE_SRC, "migrations"))) {
    if (f.endsWith(".ts")) scan(read(`migrations/${f}`));
  }
  return union;
}

/** drizzle 声明：schema.ts 的 sqliteTable/pgTable("name", ...) 名。 */
function drizzleTables(): Set<string> {
  const src =
    read("schema.ts") +
    "\n" +
    readdirSync(STORE_SRC)
      .filter((f) => f.endsWith("-table.ts"))
      .map((f) => read(f))
      .join("\n");
  return new Set(
    [...src.matchAll(/(?:sqliteTable|pgTable)\(\s*"([A-Za-z_][A-Za-z0-9_]*)"/g)].map((m) => m[1]!),
  );
}

/** 2026-12-08 实测：物理新鲜库 96 张（DDL 76 + 迁移建表 20）。 */
const EXPECTED_PHYSICAL_TABLES = 96;

describe("DS-07：表口径统一（DDL 双后端 / 物理计数 / drizzle 对照）", () => {
  it("双后端 DDL 表集合相等，且含 better-auth 核心四表", () => {
    const sqlite = tableNames(DDL.sqlite);
    const pg = tableNames(DDL.pg);
    expect(sqlite.size).toBe(76);
    expect(pg.size).toBe(76);
    expect([...sqlite].sort()).toEqual([...pg].sort());
    for (const t of ["user", "session", "account", "verification"]) {
      expect(sqlite.has(t), `DDL_SQLITE 缺 ${t}`).toBe(true);
      expect(pg.has(t), `DDL_PG 缺 ${t}`).toBe(true);
    }
  });

  it("物理表口径 = DDL ∪ 迁移建表，共 96 张（与 metrics.json 同口径）", () => {
    expect(physicalTables().size).toBe(EXPECTED_PHYSICAL_TABLES);
  });

  it("drizzle 声明全在物理并集里（有声明必有表）", () => {
    const physical = physicalTables();
    const drizzle = drizzleTables();
    expect(drizzle.size).toBe(63);
    const missing = [...drizzle].filter((t) => !physical.has(t));
    expect(missing).toEqual([]);
  });

  it("DDL 独有表（drizzle 未声明）枚举：新增需同步更新本断言", () => {
    const physical = physicalTables();
    const drizzle = drizzleTables();
    const ddlOnly = [...tableNames(DDL.sqlite)].filter((t) => !drizzle.has(t)).sort();
    expect(ddlOnly).toEqual([
      "category_remaps",
      "daily_briefs",
      "drama_check_states",
      "hotlist_entries",
      "hotlist_sources",
      "plugin_author_profiles",
      "plugin_review_reports",
      "query_site_ctr",
      "screenshot_captures",
      "site_id_aliases",
      "user_custom_sites",
      "video_categories",
      "video_items",
      "video_replacements",
      "watch_entries",
    ]);
  });
});
