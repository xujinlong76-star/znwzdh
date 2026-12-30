import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { scanDatabaseQuality } from "./check-site-metadata-quality.mjs";

/**
 * --fix 未修复项 fail-closed 守卫：
 * 整条描述都是串台文案时清洗后为空串，--fix 不写空串是对的，
 * 但未修复项必须回流 unresolvedCount 与 CLI 退出码，
 * 不能 exit 0 假成功让脏描述被当已止血放行。
 */

const dirs = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeDb(rows) {
  const dir = mkdtempSync(join(tmpdir(), "site-meta-quality-"));
  dirs.push(dir);
  const dbPath = join(dir, "navhub.db");
  const db = new DatabaseSync(dbPath);
  db.exec(
    "CREATE TABLE sites (id TEXT PRIMARY KEY, title TEXT, url TEXT, description TEXT, status TEXT, enabled INTEGER, deleted_at INTEGER, updated_at INTEGER)",
  );
  const insert = db.prepare(
    "INSERT INTO sites (id, title, url, description, status, enabled, deleted_at, updated_at) VALUES (?, ?, ?, ?, 'active', 1, NULL, 0)",
  );
  for (const r of rows) insert.run(r.id, r.title, r.url, r.description);
  db.close();
  return dbPath;
}

const WHOLE_LEAK = {
  id: "s1",
  title: "ChatGPT",
  url: "https://chatgpt.com",
  description: "SuperGrok 高级版每月 30 美元。",
};
const PARTIAL_LEAK = {
  id: "s2",
  title: "ChatGPT",
  url: "https://chatgpt.com",
  description: "OpenAI 的对话式 AI 助手。SuperGrok 高级版每月 30 美元。",
};

describe("check-site-metadata-quality --fix unresolved", () => {
  it("整条串台清洗后为空串：unresolved=1 且不写空串", () => {
    const dbPath = makeDb([WHOLE_LEAK]);
    const report = scanDatabaseQuality(dbPath, { fix: true });
    expect(report.findingCount).toBe(1);
    expect(report.fixedCount).toBe(0);
    expect(report.unresolvedCount).toBe(1);
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const row = db.prepare("SELECT description FROM sites WHERE id='s1'").get();
    db.close();
    expect(row.description).toBe(WHOLE_LEAK.description);
  });

  it("部分串台可清洗：fixed=1 unresolved=0", () => {
    const dbPath = makeDb([PARTIAL_LEAK]);
    const report = scanDatabaseQuality(dbPath, { fix: true });
    expect(report.fixedCount).toBe(1);
    expect(report.unresolvedCount).toBe(0);
  });

  it("CLI --fix 有未修复项时退出码非 0", () => {
    const dbPath = makeDb([WHOLE_LEAK]);
    const res = spawnSync(
      process.execPath,
      ["scripts/check-site-metadata-quality.mjs", "--fix", "--db", dbPath],
      { cwd: process.cwd(), encoding: "utf8" },
    );
    expect(res.stdout).toContain("unresolved=1");
    expect(res.status).toBe(1);
  });

  it("CLI --fix 全部修复时退出码 0", () => {
    const dbPath = makeDb([PARTIAL_LEAK]);
    const res = spawnSync(
      process.execPath,
      ["scripts/check-site-metadata-quality.mjs", "--fix", "--db", dbPath],
      { cwd: process.cwd(), encoding: "utf8" },
    );
    expect(res.stdout).toContain("unresolved=0");
    expect(res.status).toBe(0);
  });
});
