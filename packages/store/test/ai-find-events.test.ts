/**
 * AI 找站漏斗读侧（战略轮次9）：ai_find_query 分母 + click/source=ai_find
 * 分子折成查询量、mode 分布与有效工具发现。钉住：ETD 按身份×站点去重、
 * 非 ai_find 来源 click 不混入、脏 meta 不崩、空库比率为 null。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { aiFindEventSummary } from "../src/index.ts";

let db: Db;
let repo: Repository;

beforeEach(async () => {
  db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
  repo = new Repository(db);
});

afterEach(async () => {
  await db.close();
});

describe("aiFindEventSummary 找站漏斗", () => {
  it("空库比率为 null，不编造百分比", async () => {
    const s = await aiFindEventSummary(repo, 7);
    expect(s.queries).toBe(0);
    expect(s.outboundClicks).toBe(0);
    expect(s.clicksPerQuery).toBeNull();
    expect(s.etdPerQuery).toBeNull();
  });

  it("分母按 outcome/code 分桶，分子只认 source=ai_find 且 ETD 去重", async () => {
    await repo.recordEvent("ai_find_query", { meta: { outcome: "success", code: "ai", identity: "u1" } });
    await repo.recordEvent("ai_find_query", { meta: { outcome: "success", code: "local", identity: "u2" } });
    await repo.recordEvent("ai_find_query", { meta: { outcome: "empty", code: "none" } });
    await repo.recordEvent("ai_find_query", { meta: { outcome: "failed" } });
    // u1 同站点两次只算一次发现；u2 另一站 +1；无身份逐条 +1
    await repo.recordEvent("click", { siteId: "site-a", meta: { source: "ai_find", identity: "u1" } });
    await repo.recordEvent("click", { siteId: "site-a", meta: { source: "ai_find", identity: "u1" } });
    await repo.recordEvent("click", { siteId: "site-b", meta: { source: "ai_find", identity: "u2" } });
    await repo.recordEvent("click", { siteId: "site-c", meta: { source: "ai_find" } });
    // 非找站来源与脏行不混入
    await repo.recordEvent("click", { siteId: "site-a", meta: { source: "search", identity: "u1" } });
    await repo.recordEvent("click", { siteId: "site-a", meta: { source: "copilot_citation", identity: "u1" } });
    await repo.run(
      "INSERT INTO events (kind, meta, created_at) VALUES ('ai_find_query', '{broken', ?)",
      [Date.now()],
    );

    const s = await aiFindEventSummary(repo, 7);
    expect(s.queries).toBe(5);
    expect(s.queriesWithResults).toBe(2);
    expect(s.queriesEmpty).toBe(1);
    expect(s.queriesFailed).toBe(1);
    expect(s.byMode).toEqual({ ai: 1, local: 1, none: 1, unknown: 2 });
    expect(s.outboundClicks).toBe(4);
    expect(s.effectiveToolDiscoveries).toBe(3);
    expect(s.clicksPerQuery).toBe(0.8);
    expect(s.etdPerQuery).toBe(0.6);
  });
});
