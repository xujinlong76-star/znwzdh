/** PG suite entry guards: fail closed on missing DB and prebuild migrations serially. */
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { openDb } from "../src/driver.ts";
import { BUILTIN_MIGRATIONS, expectedMigrationChecksum, getMigrationLedger, runVersionedMigrations } from "../src/migrations/schema-migrations.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const STORE_TEST_DIR = resolve(ROOT, "packages/store/test");
const connectionString = process.env.NAVHUB_TEST_DATABASE_URL;

describe("PG 套件入口：不允许静默跳过", () => {
  it("未设置 NAVHUB_TEST_DATABASE_URL 时退出码为 1 并说明原因", () => {
    const env = { ...process.env };
    delete env.NAVHUB_TEST_DATABASE_URL;
    const res = spawnSync(process.execPath, ["scripts/run-pg-suite.mjs"], {
      cwd: ROOT,
      env,
      encoding: "utf8",
    });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("NAVHUB_TEST_DATABASE_URL");
  });

  it("package.json 注册了 test:pg:suite，CI 使用该入口", () => {
    const pkg = JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts["test:pg:suite"]).toContain("run-pg-suite.mjs");
    const ci = readFileSync(resolve(ROOT, ".github/workflows/ci.yml"), "utf8");
    expect(ci).toContain("pnpm test:pg:suite");
  });

  it("入口串行跑套件文件（共享同一 PG 库，pg-dialect 全表清理与并行文件竞态）", () => {
    const entry = readFileSync(resolve(ROOT, "scripts/run-pg-suite.mjs"), "utf8");
    expect(entry).toContain("--no-file-parallelism");
  });
  it("每个 e2e 套件都登记在入口清单里，且清单里没有已删除的文件", () => {
    const entry = readFileSync(resolve(ROOT, "scripts/run-pg-suite.mjs"), "utf8");
    const onDisk = readdirSync(STORE_TEST_DIR)
      .filter((f) => f.endsWith(".e2e.test.ts"))
      .sort();
    const listed = [...entry.matchAll(/"([^"]*\.e2e\.test\.ts)"/g)].map((m) => m[1]!.split("/").pop()!).sort();
    expect(onDisk.length).toBeGreaterThan(0);
    expect(listed).toEqual(onDisk);
  });
  it.skipIf(!connectionString)("prebuilds migrations in Vitest transform and remains idempotent", async () => {
    const db = await openDb({ dialect: "pg", databaseUrl: connectionString! });
    try {
      const ledger = await getMigrationLedger(db);
      const byVersion = new Map(ledger.map((row) => [row.version, row]));
      expect(byVersion.size).toBe(ledger.length);
      for (const migration of BUILTIN_MIGRATIONS) {
        expect(byVersion.get(migration.version)).toMatchObject({ name: migration.name, checksum: expectedMigrationChecksum(migration) });
      }
      const secondPass = await runVersionedMigrations(db);
      expect(secondPass).toMatchObject({ applied: [], deferred: [] });
      expect(secondPass.skipped.length).toBeGreaterThanOrEqual(BUILTIN_MIGRATIONS.length);
    } finally { await db.close(); }
  }, 60_000);
});