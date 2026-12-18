/**
 * S1 lang→language 归一 migration 守卫（William 拍板，规格 deliverables/product/facet-labels.md §4/§5）。
 *
 * 守的语义（错误实现必须变红）：
 * - A6 幂等：apply 后 language.zh = 归一前 lang.zh，lang 扩展组消失；再跑影响 0 行、计数不变；
 * - A7 回滚：限定 facet_value='zh'，回到归一前（language.zh=0、lang.zh=归一前），不误改非 zh 来源；
 * - 冲突 fail-closed：同站已有 lang + language 两行时拒绝迁移（主键 (site_id,facet_key,facet_value) 会撞）；
 * - 回滚函数必须登记在 MIGRATION_ROLLBACKS（DS-06 CLI 入口可解析）。
 *
 * 每个用例自建独立内存库，避免顺序耦合（先红时模块不存在即红）。
 */
import { afterEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { migrateLangToLanguage, rollbackLangToLanguage } from "../src/migrations/lang-to-language.ts";
import { MIGRATION_ROLLBACKS } from "../src/migrations/schema-migrations.ts";

const VERSION = "20261218_lang_to_language";
const at = Date.now();
let db: Db | null = null;

async function fresh(): Promise<Db> {
  const d = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
  const s = d.sqlite!;
  const insertSite = s.prepare(
    "INSERT INTO sites (id, url, title, category_id, created_at, updated_at, deleted_at, enabled) VALUES (?,?,?,?,?,?,NULL,1)",
  );
  insertSite.run("s-zh", "https://s-zh.example.com", "S ZH", "cat-1", at, at);
  insertSite.run("s-lang", "https://s-lang.example.com", "S LANG", "cat-1", at, at);
  const facet = s.prepare("INSERT INTO site_facets (site_id, facet_key, facet_value) VALUES (?,?,?)");
  facet.run("s-zh", "language", "en"); // 非 zh 来源，回滚不得动
  facet.run("s-lang", "lang", "zh");
  facet.run("s-zh", "lang", "zh");
  return d;
}
afterEach(async () => { if (db) { await db.close(); db = null; } });

const count = (d: Db, key: string, value: string) =>
  Number((d.sqlite!.prepare("SELECT COUNT(*) c FROM site_facets WHERE facet_key=? AND facet_value=?").get(key, value) as { c: number }).c);

describe("lang→language 归一 migration", () => {
  it("A6 归一 + 幂等：lang.zh→language.zh，重跑 0 行", async () => {
    db = await fresh();
    const before = count(db, "lang", "zh");
    expect(before).toBe(2);
    const r1 = await migrateLangToLanguage(db);
    expect(r1.changed).toBe(before);
    expect(count(db, "lang", "zh")).toBe(0);
    expect(count(db, "language", "zh")).toBe(2);
    expect(count(db, "language", "en")).toBe(1);
    const r2 = await migrateLangToLanguage(db);
    expect(r2.changed).toBe(0);
    expect(count(db, "language", "zh")).toBe(2);
  });

  it("A7 回滚：只回 facet_value='zh'，language.en 不动", async () => {
    db = await fresh();
    await migrateLangToLanguage(db);
    const r = await rollbackLangToLanguage(db);
    expect(r.changed).toBe(2);
    expect(count(db, "lang", "zh")).toBe(2);
    expect(count(db, "language", "zh")).toBe(0);
    expect(count(db, "language", "en")).toBe(1);
  });

  it("回滚已登记 MIGRATION_ROLLBACKS（DS-06 CLI 可解析）", () => {
    expect(MIGRATION_ROLLBACKS[VERSION]).toBeTruthy();
    expect(MIGRATION_ROLLBACKS[VERSION]!.note).toContain("zh");
  });

  it("冲突 fail-closed：同站 lang + language 双键时拒绝迁移", async () => {
    db = await fresh();
    db.sqlite!.prepare("INSERT INTO site_facets (site_id, facet_key, facet_value) VALUES (?,?,?)").run("s-lang", "language", "zh");
    await expect(migrateLangToLanguage(db)).rejects.toThrow(/冲突|conflict/i);
  });
});
