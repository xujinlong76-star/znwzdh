/**
 * export-news-items 导出工具测试（2026-12-14 部署断层拆雷）。
 *
 * 钉住：存量库两表全量导出（行数/校验和/导出记录三件套）、表不存在幂等
 * 成功记 0 行、重跑校验和稳定、坏参数与缺库明确抛错（CLI 转非零退出）。
 * PG 方言与 SQLite 共用同一 payload/记录口径，此处以 SQLite 实测；
 * PG 路径只差取数层（to_regclass + information_schema），无 PG 环境不测。
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseArgs,
  payloadChecksum,
  runExport,
  verifyExportFile,
} from "./export-news-items.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const storeRequire = createRequire(path.join(ROOT, "packages/store/package.json"));

function makeDb(dir, { withTables = true } = {}) {
  const Database = storeRequire("better-sqlite3");
  const dbPath = path.join(dir, "test.db");
  const db = new Database(dbPath);
  if (withTables) {
    db.exec(`
      CREATE TABLE news_items (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, published_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE TABLE exam_follows (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, exam_id TEXT NOT NULL,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      INSERT INTO news_items VALUES ('n2', '第二条', 2, 2, 2), ('n1', '第一条', 1, 1, 1);
      INSERT INTO exam_follows VALUES ('e1', 'user-1', 'guokao', 1, 1);
    `);
  }
  db.close();
  return dbPath;
}

describe("export-news-items", () => {
  it("存量库：两表全量导出 + 校验和 + 导出记录落盘", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "navhub-export-news-"));
    try {
      const dbPath = makeDb(dir);
      const out = path.join(dir, "exports");
      const result = await runExport({ db: dbPath, out, env: {} });

      expect(result.dialect).toBe("sqlite");
      expect(result.tables.news_items.rowCount).toBe(2);
      expect(result.tables.exam_follows.rowCount).toBe(1);
      // 按 id 排序，导出内容确定
      expect(result.tables.news_items.rows.map((r) => r.id)).toEqual(["n1", "n2"]);

      expect(existsSync(result.file)).toBe(true);
      expect(existsSync(`${result.file}.sha256`)).toBe(true);
      const { payload, sha256 } = verifyExportFile(result.file, result.sha256);
      expect(payload.checksum).toBe(payloadChecksum(payload.tables));

      const record = JSON.parse(readFileSync(result.recordPath, "utf8"));
      expect(record.kind).toBe("news-items-export-record");
      expect(record.sha256).toBe(sha256);
      expect(record.tables.news_items).toEqual({ exists: true, rowCount: 2 });
      expect(record.tables.exam_follows).toEqual({ exists: true, rowCount: 1 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("表不存在（新库/已删表）：幂等成功，记 exists=false / 0 行", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "navhub-export-news-"));
    try {
      const dbPath = makeDb(dir, { withTables: false });
      const result = await runExport({ db: dbPath, out: path.join(dir, "exports"), env: {} });
      expect(result.tables.news_items).toMatchObject({ exists: false, rowCount: 0 });
      expect(result.tables.exam_follows).toMatchObject({ exists: false, rowCount: 0 });
      const record = JSON.parse(readFileSync(result.recordPath, "utf8"));
      expect(record.tables.news_items.rowCount).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("重跑幂等：同数据载荷校验和一致", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "navhub-export-news-"));
    try {
      const dbPath = makeDb(dir);
      const out = path.join(dir, "exports");
      const first = await runExport({ db: dbPath, out, env: {} });
      const second = await runExport({ db: dbPath, out, env: {} });
      expect(second.checksum).toBe(first.checksum);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("缺库与未知参数明确抛错（CLI 转非零退出）", async () => {
    await expect(
      runExport({ db: "/nonexistent/navhub-missing.db", out: "/tmp", env: {} }),
    ).rejects.toThrow("数据库不存在");
    expect(() => parseArgs(["node", "x", "--bogus"])).toThrow("未知参数");
  });
});
