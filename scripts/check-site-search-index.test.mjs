import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  collectSearchIndexCoverage,
  searchIndexVerdict,
} from "./check-site-search-index.mjs";

/**
 * 空库假绿守卫：零活跃站点时 missing=0，旧版仍报「覆盖率 100% PASS」，
 * 空库/指错库会被当验收通过放行。没有分母就没有覆盖率，必须 FAIL。
 * 纯空白索引列（空格/制表）与空串一样等于没索引，一并计缺失。
 */

function makeDb(rows) {
  const db = new DatabaseSync(":memory:");
  db.exec(
    "CREATE TABLE sites (id TEXT PRIMARY KEY, enabled INTEGER, deleted_at INTEGER, fts_tokens TEXT, pinyin_full TEXT, pinyin_initials TEXT)",
  );
  const insert = db.prepare(
    "INSERT INTO sites (id, enabled, deleted_at, fts_tokens, pinyin_full, pinyin_initials) VALUES (?, ?, ?, ?, ?, ?)",
  );
  for (const r of rows) {
    insert.run(r.id, r.enabled ?? 1, r.deletedAt ?? null, r.fts ?? "tok", r.full ?? "quan", r.initials ?? "q");
  }
  return db;
}

describe("check-site-search-index 空库/空白假绿", () => {
  it("零活跃站点：判 empty FAIL，不报 100%", () => {
    const coverage = collectSearchIndexCoverage(makeDb([]));
    expect(coverage).toEqual({ activeSites: 0, missingActiveSites: 0, sampleIds: [] });
    expect(searchIndexVerdict(coverage)).toEqual({ ok: false, reason: "empty" });
  });

  it("只有停用/已删站点同样算零活跃", () => {
    const coverage = collectSearchIndexCoverage(
      makeDb([
        { id: "off", enabled: 0, fts: "" },
        { id: "gone", deletedAt: 1, fts: null },
      ]),
    );
    expect(coverage.activeSites).toBe(0);
    expect(searchIndexVerdict(coverage).ok).toBe(false);
  });

  it("纯空白索引列计缺失并给出样本 id", () => {
    const coverage = collectSearchIndexCoverage(
      makeDb([
        { id: "ok" },
        { id: "spaces", fts: "   " },
        { id: "tab", initials: "\t\n" },
      ]),
    );
    expect(coverage.activeSites).toBe(3);
    expect(coverage.missingActiveSites).toBe(2);
    expect(coverage.sampleIds).toEqual(["spaces", "tab"]);
    expect(searchIndexVerdict(coverage)).toEqual({ ok: false, reason: "missing" });
  });

  it("活跃站点索引齐全才 PASS", () => {
    const coverage = collectSearchIndexCoverage(makeDb([{ id: "a" }, { id: "b" }]));
    expect(coverage).toEqual({ activeSites: 2, missingActiveSites: 0, sampleIds: [] });
    expect(searchIndexVerdict(coverage)).toEqual({ ok: true, reason: "pass" });
  });
});
