/**
 * purge-test-plugins.mjs 守卫：删库脚本必须 fail-closed。
 *  1. --db=路径 必须真正指向该库（曾被静默忽略、--apply 删默认库）；
 *  2. 未知参数 / --db 缺值 / --db 重复 → exit 2 且不删任何行；
 *  3. --help 只打印用法，不打开数据库；
 *  4. plugin_embeddings 孤儿行（plugins 已删）也要计数并清理，不谎报完成。
 */
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../purge-test-plugins.mjs", import.meta.url));

function makeDb({ orphanEmbedding = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "purge-test-plugins-"));
  const dbPath = join(dir, "test.db");
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE plugins (id TEXT, slug TEXT, kind TEXT, status TEXT);
    CREATE TABLE sites (id TEXT, url TEXT, title TEXT, source TEXT, category_id TEXT);
    CREATE TABLE categories (id TEXT, title TEXT);
    CREATE TABLE plugin_installs (plugin_id TEXT);
    CREATE TABLE plugin_stars (plugin_id TEXT);
    CREATE TABLE plugin_reviews (plugin_id TEXT);
    CREATE TABLE plugin_versions (plugin_id TEXT);
    CREATE TABLE plugin_embeddings (slug TEXT);
    CREATE TABLE site_tags (site_id TEXT);
    CREATE TABLE embeddings (site_id TEXT);
  `);
  if (!orphanEmbedding) {
    db.prepare("INSERT INTO plugins VALUES ('p1','e2e-demo','tool','active')").run();
    db.prepare("INSERT INTO plugins VALUES ('p2','real-tool','tool','active')").run();
  }
  db.prepare("INSERT INTO plugin_embeddings VALUES ('e2e-demo')").run();
  db.prepare("INSERT INTO plugin_embeddings VALUES ('real-tool')").run();
  db.close();
  return dbPath;
}

function run(args, cwd) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", cwd });
}

function countRows(dbPath, table) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const n = db.prepare(`SELECT count(*) n FROM ${table}`).get().n;
  db.close();
  return n;
}

describe("purge-test-plugins fail-closed", () => {
  it("--db=路径 真正指向该库并只删测试残留", () => {
    const dbPath = makeDb();
    const r = run([`--db=${dbPath}`, "--apply"]);
    expect(r.status).toBe(0);
    expect(countRows(dbPath, "plugins")).toBe(1);
    expect(countRows(dbPath, "plugin_embeddings")).toBe(1);
  });

  it("未知参数 exit 2 且不删行", () => {
    const dbPath = makeDb();
    const r = run(["--db", dbPath, "--apply", "--bogus"]);
    expect(r.status).toBe(2);
    expect(countRows(dbPath, "plugins")).toBe(2);
  });

  it("--db 缺值 exit 2，不回落默认库", () => {
    const r = run(["--apply", "--db"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("--db 缺少路径值");
  });

  it("--db 值是另一个 flag 时 exit 2", () => {
    const r = run(["--db", "--apply"]);
    expect(r.status).toBe(2);
  });

  it("--help 只打印用法 exit 0", () => {
    const r = run(["--help"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("用法");
  });

  it("孤儿 plugin_embeddings 也被计数并清理", () => {
    const dbPath = makeDb({ orphanEmbedding: true });
    const dry = run(["--db", dbPath]);
    expect(dry.status).toBe(0);
    expect(dry.stdout).toContain('"plugin_embeddings": 1');
    const r = run(["--db", dbPath, "--apply"]);
    expect(r.status).toBe(0);
    expect(countRows(dbPath, "plugin_embeddings")).toBe(1);
  });
});
