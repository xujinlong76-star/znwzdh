import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { describe, expect, it } from "vitest";
import type { Db } from "../src/driver.ts";
import {
  LANG_TO_LANGUAGE_VERSION, migrateLangToLanguage, rollbackLangToLanguage,
} from "../src/migrations/lang-to-language.ts";
import {
  BUILTIN_MIGRATIONS, getAppliedMigrations, rollbackMigration, runVersionedMigrations,
} from "../src/migrations/schema-migrations.ts";
import { announcePgSkip, pgEnvSkipReason } from "./pg-guard.ts";

const databaseUrl = process.env.NAVHUB_TEST_DATABASE_URL;
if (!databaseUrl) announcePgSkip("lang-to-language-pg.e2e", pgEnvSkipReason());

// Use a private schema per fixture, even when the CI PostgreSQL service is shared.
async function withFixture<T>(run: (db: Db, pool: pg.Pool) => Promise<T>): Promise<T> {
  if (!databaseUrl) throw new Error(pgEnvSkipReason());
  const owner = new pg.Pool({ connectionString: databaseUrl, max: 1 });
  const schema = "facet_migration_" + randomUUID().replaceAll("-", "");
  let pool: pg.Pool | undefined;
  try {
    await owner.query(`CREATE SCHEMA "${schema}"`);
    pool = new pg.Pool({
      connectionString: databaseUrl,
      options: `-c search_path=${schema}`,
      max: 4,
    });
    await pool.query(`
      CREATE TABLE site_facets (
        site_id TEXT NOT NULL, facet_key TEXT NOT NULL, facet_value TEXT NOT NULL,
        PRIMARY KEY (site_id, facet_key, facet_value)
      );
      INSERT INTO site_facets VALUES ('s-native','language','zh'), ('s-old','lang','zh'), ('s-old','lang','en');
    `);
    const scopedPool = pool;
    const db: Db = { dialect: "pg", pg: scopedPool, orm: drizzle(scopedPool), close: () => scopedPool.end() };
    return await run(db, scopedPool);
  } finally {
    try { await pool?.end(); }
    finally {
      try { await owner.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); }
      finally { await owner.end(); }
    }
  }
}

const rows = async (pool: pg.Pool) =>
  (await pool.query("SELECT * FROM site_facets ORDER BY site_id, facet_key, facet_value")).rows;

describe.skipIf(!databaseUrl)("分面迁移，真实 PostgreSQL", () => {
  it("混合历史值精确往返；原有 canonical zh 保留", async () => {
    await withFixture(async (db, pool) => {
      const before = await rows(pool);
      expect((await migrateLangToLanguage(db)).changed).toBe(2);
      expect((await migrateLangToLanguage(db)).changed).toBe(0);
      expect((await rollbackLangToLanguage(db)).changed).toBe(2);
      expect(await rows(pool)).toEqual(before);
    });
  });

  it("缺少可信来源记录时拒绝回滚，已有 canonical 行不动", async () => {
    await withFixture(async (db, pool) => {
      const before = await rows(pool);
      await expect(rollbackLangToLanguage(db)).rejects.toThrow(/来源记录/);
      expect(await rows(pool)).toEqual(before);
    });
  });

  it("更新中途失败不留下来源或已应用台账；去除测试约束后可完整往返", async () => {
    await withFixture(async (db, pool) => {
      const registered = BUILTIN_MIGRATIONS.find((m) => m.version === LANG_TO_LANGUAGE_VERSION)!;
      const before = await rows(pool);
      await pool.query("ALTER TABLE site_facets ADD CONSTRAINT fixture_block CHECK (site_id <> 's-old' OR facet_key <> 'language')");
      await expect(runVersionedMigrations(db, { migrations: [registered] })).rejects.toThrow(/fixture_block/);
      expect(await rows(pool)).toEqual(before);
      expect(await getAppliedMigrations(db)).not.toContain(registered.version);
      expect((await pool.query("SELECT to_regclass('_site_facets_lang_v2_provenance') AS name")).rows[0]?.name).toBeNull();
      await pool.query("ALTER TABLE site_facets DROP CONSTRAINT fixture_block");
      expect((await runVersionedMigrations(db, { migrations: [registered] })).applied).toEqual([registered.version]);
      expect(await rollbackMigration(db, registered.version)).toEqual({ changed: 2 });
      expect(await getAppliedMigrations(db)).not.toContain(registered.version);
      expect(await rows(pool)).toEqual(before);
    });
  });

  it("普通数据库写存在时立即拒绝迁移，且替换同键后仍不能逆迁", async () => {
    await withFixture(async (db, pool) => {
      const writer = await pool.connect();
      try {
        await writer.query("BEGIN");
        await writer.query("LOCK TABLE site_facets IN ROW EXCLUSIVE MODE");
        await expect(migrateLangToLanguage(db)).rejects.toMatchObject({ code: "55P03" });
      } finally {
        try { await writer.query("ROLLBACK"); }
        finally { writer.release(); }
      }
      expect((await migrateLangToLanguage(db)).changed).toBe(2);
      await pool.query("DELETE FROM site_facets WHERE site_id='s-old' AND facet_key='language' AND facet_value='zh'");
      await pool.query("INSERT INTO site_facets VALUES ('s-old','language','zh')");
      const before = await rows(pool);
      await expect(rollbackLangToLanguage(db)).rejects.toThrow(/已变动/);
      expect(await rows(pool)).toEqual(before);
    });
  });

});
