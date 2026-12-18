/**
 * S1 lang→language 归一 migration 守卫（William 拍板，规格 deliverables/product/facet-labels.md §4/§5）。
 *
 * 守的语义（错误实现必须变红）：
 * - A6 幂等：apply 后 language.zh = 归一前 lang.zh，lang 扩展组消失；再跑影响 0 行、计数不变；
 * - A7 回滚：仅回本次有来源记录的行，回到 fixture 原状态，不误改原有 language 行；
 * - 冲突 fail-closed：同站已有 lang + language 两行时拒绝迁移（主键 (site_id,facet_key,facet_value) 会撞）；
 * - 回滚函数必须登记在 MIGRATION_ROLLBACKS（DS-06 CLI 入口可解析）。
 *
 * 每个用例自建独立内存库，避免顺序耦合（先红时模块不存在即红）。
 */
import { afterEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import {
  LANG_TO_LANGUAGE_VERSION, LEGACY_LANG_TO_LANGUAGE_VERSION, migrateLangToLanguage, rollbackLangToLanguage,
} from "../src/migrations/lang-to-language.ts";
import {
  BUILTIN_MIGRATIONS, getAppliedMigrations, MIGRATION_ROLLBACKS, recordMigration, rollbackMigration,
  runVersionedMigrations,
} from "../src/migrations/schema-migrations.ts";

const VERSION = LANG_TO_LANGUAGE_VERSION;
const at = Date.now();
let db: Db | null = null;

async function fresh(): Promise<Db> {
  const d = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
  // openDb 在空库已记账。先撤销空批次，再模拟升级前存量行。
  await rollbackMigration(d, VERSION);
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

  it("A7 回滚：仅回本批次，原有 language.en 不动", async () => {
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

// Regression fixtures added against the byte-identical desktop implementation first.
const orderedFacets = (d: Db) => d.sqlite!
  .prepare("SELECT site_id, facet_key, facet_value FROM site_facets ORDER BY site_id, facet_key, facet_value")
  .all();

const addFacet = (d: Db, id: string, key: string, value: string) =>
  d.sqlite!.prepare("INSERT INTO site_facets (site_id, facet_key, facet_value) VALUES (?,?,?)").run(id, key, value);

describe("来源安全守卫（真实 SQLite fixture）", () => {
  it("完整往返：已有 language.zh 不改，非 zh 的旧 lang 也原样归还", async () => {
    db = await fresh();
    addFacet(db, "s-existing", "language", "zh");
    addFacet(db, "s-lang", "lang", "en");
    const before = orderedFacets(db);
    expect((await migrateLangToLanguage(db)).changed).toBe(3);
    expect((await migrateLangToLanguage(db)).changed).toBe(0);
    expect(count(db, "language", "zh")).toBe(3);
    expect((await rollbackLangToLanguage(db)).changed).toBe(3);
    expect(orderedFacets(db)).toEqual(before);
  });

  it("非 zh 同站同值冲突提前报归一冲突，所有行不变", async () => {
    db = await fresh();
    addFacet(db, "s-zh", "lang", "en");
    const before = orderedFacets(db);
    await expect(migrateLangToLanguage(db)).rejects.toThrow(/同时存在 lang 与 language/);
    expect(orderedFacets(db)).toEqual(before);
  });

  it("没有可信来源记录时拒绝逆迁已有 language.zh", async () => {
    db = await fresh();
    addFacet(db, "s-existing", "language", "zh");
    const before = orderedFacets(db);
    await expect(rollbackLangToLanguage(db)).rejects.toThrow(/来源记录/);
    expect(orderedFacets(db)).toEqual(before);
  });

  it("正常替换后即使同键重建，也拒绝逆迁整批", async () => {
    db = await fresh();
    await migrateLangToLanguage(db);
    db.sqlite!.prepare("DELETE FROM site_facets WHERE site_id = ? AND facet_key = ? AND facet_value = ?")
      .run("s-lang", "language", "zh");
    addFacet(db, "s-lang", "language", "zh");
    const before = orderedFacets(db);
    await expect(rollbackLangToLanguage(db)).rejects.toThrow(/已变动/);
    expect(orderedFacets(db)).toEqual(before);
  });
});


const registered = BUILTIN_MIGRATIONS.find((m) => m.version === VERSION)!;
const journalExists = (d: Db) => Boolean(d.sqlite!.prepare(
  "SELECT 1 FROM sqlite_master WHERE type='table' AND name='_site_facets_lang_v2_provenance'",
).get());

describe("版本台账与事务边界", () => {
  it("有历史 v1 时启动可继续；v2 不记账，不猜旧行来源，不开放旧版回滚", async () => {
    db = await fresh();
    addFacet(db, "s-existing", "language", "zh");
    await recordMigration(db, {
      version: LEGACY_LANG_TO_LANGUAGE_VERSION, name: "历史 v1", checksum: "v1_lang_to_language",
    });
    const before = orderedFacets(db);
    const result = await runVersionedMigrations(db, { migrations: [registered] });
    expect(result).toEqual({ applied: [], skipped: [], deferred: [VERSION] });
    const applied = await getAppliedMigrations(db);
    expect(applied.has(LEGACY_LANG_TO_LANGUAGE_VERSION)).toBe(true);
    expect(applied.has(VERSION)).toBe(false);
    expect(journalExists(db)).toBe(false);
    await expect(rollbackMigration(db, LEGACY_LANG_TO_LANGUAGE_VERSION)).rejects.toThrow(/没有登记/);
    await expect(rollbackLangToLanguage(db)).rejects.toThrow(/来源记录/);
    expect(orderedFacets(db)).toEqual(before);
  });

  it("迁移写入中止时，数据、来源记录和已应用台账一同撤销", async () => {
    db = await fresh();
    const before = orderedFacets(db);
    db.sqlite!.exec(`CREATE TRIGGER fixture_fail_lang BEFORE UPDATE OF facet_key ON site_facets
      WHEN OLD.site_id = 's-lang' AND NEW.facet_key = 'language'
      BEGIN SELECT RAISE(ABORT, 'fixture update refused'); END`);
    await expect(runVersionedMigrations(db, { migrations: [registered] })).rejects.toThrow(/fixture update refused/);
    expect(orderedFacets(db)).toEqual(before);
    expect(journalExists(db)).toBe(false);
    expect((await getAppliedMigrations(db)).has(VERSION)).toBe(false);
    db.sqlite!.exec("DROP TRIGGER fixture_fail_lang");
    expect((await runVersionedMigrations(db, { migrations: [registered] })).applied).toEqual([VERSION]);
    expect(journalExists(db)).toBe(true);
    expect((await runVersionedMigrations(db, { migrations: [registered] })).skipped).toEqual([VERSION]);
    expect(await rollbackMigration(db, VERSION)).toEqual({ changed: 2 });
    expect(journalExists(db)).toBe(false);
    expect((await getAppliedMigrations(db)).has(VERSION)).toBe(false);
    expect(orderedFacets(db)).toEqual(before);
  });

  it("回滚遇新旧键冲突拒绝整批；保留每行、来源记录和台账", async () => {
    db = await fresh();
    expect((await runVersionedMigrations(db, { migrations: [registered] })).applied).toEqual([VERSION]);
    addFacet(db, "s-lang", "lang", "zh");
    const before = orderedFacets(db);
    await expect(rollbackMigration(db, VERSION)).rejects.toThrow(/新的同键 lang/);
    expect(orderedFacets(db)).toEqual(before);
    expect(journalExists(db)).toBe(true);
    expect((await getAppliedMigrations(db)).has(VERSION)).toBe(true);
  });
});
