import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { SearchEngine } from "../src/search.ts";

/**
 * W106 / W127：LinUCB 冷启动回放。
 * ① 反馈逐事件落库 events（kind=search_feedback，带 identity/query/site_id）；
 * ② (identity, query, site_id) 复合索引让回放查询走 seek；
 * ③ 显式 await replayFeedbackEvents(identity) 从零起点重建模型，predictArmWeights 非均匀；
 * ④ 接线守卫：无显式 identity 不落库；无实例级身份字段可注入；回放不覆盖已学习模型。
 *
 * 注意：本机制当前未在 apps/api 接线（context.ts/telemetry.ts 未传 identity、未触发回放）。
 * 本文件测的是 store 侧能力与其安全守卫，不冒充生产已生效。
 */
describe("W106/W127 LinUCB 冷启动回放", () => {
  let db: Db;
  let repo: Repository;
  const identity = "user-replay-1";
  const otherIdentity = "user-replay-2";
  const query = "图谱图谱图谱图谱";

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
  });

  afterAll(async () => {
    await db.close();
  });

  it("3 条反馈逐事件落库 events（kind=search_feedback）", async () => {
    const search = new SearchEngine({ db, repo, fts: null, vectors: null });
    for (let i = 0; i < 3; i++) {
      const ok = await search.persistFeedbackEvent("fts", query, 2.0, identity, `site-${i}`, "click");
      expect(ok).toBe(true);
    }
    const rows = await repo.raw(
      "SELECT kind, identity, query, site_id, meta FROM events WHERE identity = ? AND kind = ?",
      [identity, "search_feedback"],
    );
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.query === query)).toBe(true);
  });

  it("回放查询命中 events_identity_query_site_idx（EXPLAIN QUERY PLAN 原文）", async () => {
    const plan = await repo.raw(
      "EXPLAIN QUERY PLAN SELECT site_id, meta FROM events WHERE identity = ? AND query = ? AND site_id = ?",
      [identity, query, "site-0"],
    );
    const detail = plan.map((r) => String(r.detail ?? "")).join(" | ");
    // eslint-disable-next-line no-console
    console.log("[W106 EXPLAIN QUERY PLAN]", detail);
    expect(detail).toContain("events_identity_query_site_idx");
  });

  it("显式 replayFeedbackEvents 后 feedbackCount 0→3 且 predictArmWeights 非均匀", async () => {
    const before = new SearchEngine({ db, repo, fts: null, vectors: null });
    const wBefore = before.getLinUCBStatus(query).predictedWeights;

    const cold = new SearchEngine({ db, repo, fts: null, vectors: null });
    // 生产未接线：initLinUCB 不得自动回放，模型保持零起点
    await cold.initLinUCB();
    expect(cold.getLinUCBTelemetry().feedbackCount).toBe(0);

    // 调用方显式为特定身份回放
    const replayed = await cold.replayFeedbackEvents(identity);
    expect(replayed).toBe(3);
    const status = cold.getLinUCBStatus(query);
    expect(status.feedbackCount).toBe(3);

    const wAfter = status.predictedWeights;
    expect(wAfter.fts).toBeGreaterThan(wBefore.fts);
    expect(wAfter.fts).not.toBe(wAfter.pinyin);
    // eslint-disable-next-line no-console
    console.log("[W106 weights] before fts=", wBefore.fts, "after fts=", wAfter.fts, "after pinyin=", wAfter.pinyin);
  });

  it("接线守卫：recordFeedback 未传 identity 时 repo.recordEvent 一次都不调用", async () => {
    const recordEvent = vi.fn(async () => true);
    const fakeRepo = {
      getSystemState: async () => null,
      setSystemState: async () => {},
      recordEvent,
    };
    const search = new SearchEngine({ db, repo: fakeRepo as never, fts: null, vectors: null });
    search.recordFeedback("fts", query, { reward: 2.0 });
    search.recordFeedback("fts", query, { reward: 2.0, interactionType: "click" });
    // fire-and-forget 也应在微任务后仍不触发落库
    await Promise.resolve();
    expect(recordEvent).not.toHaveBeenCalled();
  });

  it("接线守卫：显式传 identity 才落库（证明身份必须由调用方逐请求给出）", async () => {
    const recordEvent = vi.fn(async () => true);
    const fakeRepo = {
      getSystemState: async () => null,
      setSystemState: async () => {},
      recordEvent,
    };
    const search = new SearchEngine({ db, repo: fakeRepo as never, fts: null, vectors: null });
    search.recordFeedback("fts", query, { reward: 2.0, identity });
    await Promise.resolve();
    await Promise.resolve();
    expect(recordEvent).toHaveBeenCalledTimes(1);
    expect(recordEvent.mock.calls[0]?.[1]).toMatchObject({ identity, query });
  });

  it("串号守卫：A 的反馈只按 A 身份落库，回放 A 不会带入 B 的事件", async () => {
    await new SearchEngine({ db, repo, fts: null, vectors: null })
      .persistFeedbackEvent("pinyin", query, 2.0, otherIdentity, "other-site", "click");
    const aRows = await repo.raw(
      "SELECT identity FROM events WHERE kind = ? AND query = ? AND identity = ?",
      ["search_feedback", query, identity],
    );
    const bRows = await repo.raw(
      "SELECT identity FROM events WHERE kind = ? AND query = ? AND identity = ?",
      ["search_feedback", query, otherIdentity],
    );
    expect(aRows).toHaveLength(3); // 前面 3 条 A
    expect(bRows).toHaveLength(1);  // 1 条 B，身份隔离
    expect(aRows.every((r) => r.identity === identity)).toBe(true);
    expect(bRows.every((r) => r.identity === otherIdentity)).toBe(true);
  });

  it("覆盖守卫：模型已有学习态时回放被拒绝，不把某用户偏好灌进全局模型", async () => {
    const search = new SearchEngine({ db, repo, fts: null, vectors: null });
    search.recordFeedback("exact", query, { reward: 2.0 }); // feedbackCount -> 1，模型已学习
    expect(search.getLinUCBTelemetry().feedbackCount).toBe(1);
    const replayed = await search.replayFeedbackEvents(identity);
    expect(replayed).toBe(0); // 守卫：已学习模型拒绝回放
    expect(search.getLinUCBTelemetry().feedbackCount).toBe(1); // 未被污染
  });
});
