/**
 * 场景工作流漏斗读侧（战略落地线4）：scene_* 四类事件折成启动/完成/
 * 出站/收藏与有效工具发现 ETD。钉住：ETD 按身份×场景×站点去重、
 * 无身份逐条计、脏 meta 不崩、空库比率为 null 不编造。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { sceneEventSummary } from "../src/index.ts";

let db: Db;
let repo: Repository;

beforeEach(async () => {
  db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
  repo = new Repository(db);
});

afterEach(async () => {
  await db.close();
});

describe("sceneEventSummary 场景漏斗与 ETD", () => {
  it("空库比率为 null，不编造百分比", async () => {
    const s = await sceneEventSummary(repo, 7);
    expect(s.starts).toBe(0);
    expect(s.effectiveToolDiscoveries).toBe(0);
    expect(s.toolSelects).toBe(0);
    expect(s.compareViews).toBe(0);
    expect(s.completionFunnel.map((x) => x.rateOfStart)).toEqual([null, null, null, null]);
    expect(s.stepDonePerStart).toBeNull();
    expect(s.etdPerStart).toBeNull();
    expect(s.byScene).toEqual([]);
  });

  it("ETD 去重：同身份同场景同站反复出站只算一次发现", async () => {
    await repo.recordEvent("scene_start", { meta: { sceneId: "edit-video", identity: "u1" } });
    await repo.recordEvent("scene_start", { meta: { sceneId: "edit-video", identity: "u2" } });
    await repo.recordEvent("scene_step_done", { meta: { sceneId: "edit-video", stepIndex: 0, identity: "u1" } });
    await repo.recordEvent("scene_step_done", { meta: { sceneId: "edit-video", stepIndex: 2, identity: "u1" } });
    // u1 同站出站两次 + 收藏一次：ETD 只算 1
    await repo.recordEvent("scene_outbound", { siteId: "site-a", meta: { sceneId: "edit-video", stepIndex: 2, identity: "u1" } });
    await repo.recordEvent("scene_outbound", { siteId: "site-a", meta: { sceneId: "edit-video", stepIndex: 2, identity: "u1" } });
    await repo.recordEvent("scene_favorite", { meta: { sceneId: "edit-video", identity: "u1" } });
    // u2 出站另一站：ETD +1；无身份出站逐条计 +1
    await repo.recordEvent("scene_outbound", { siteId: "site-b", meta: { sceneId: "edit-video", stepIndex: 0, identity: "u2" } });
    await repo.recordEvent("scene_outbound", { siteId: "site-c", meta: { sceneId: "edit-video", stepIndex: 1 } });
    // 脏 meta 行不崩、其它 kind 不混入
    await repo.run(
      "INSERT INTO events (kind, meta, created_at) VALUES ('scene_start', '{broken', ?)",
      [Date.now()],
    );
    await repo.recordEvent("click", { siteId: "site-a", meta: { sceneId: "edit-video" } });

    const s = await sceneEventSummary(repo, 7);
    expect(s.starts).toBe(3);
    expect(s.stepDone).toBe(2);
    expect(s.outbound).toBe(4);
    expect(s.favorites).toBe(1);
    // u1|edit-video|site-a、u1|edit-video|(无站收藏)、u2|edit-video|site-b、无身份 1 条
    expect(s.effectiveToolDiscoveries).toBe(4);
    expect(s.stepFunnel).toEqual([
      { stepIndex: 0, count: 1 },
      { stepIndex: 2, count: 1 },
    ]);
    const top = s.byScene.find((x) => x.sceneId === "edit-video");
    expect(top?.starts).toBe(2);
    expect(top?.effectiveToolDiscoveries).toBe(4);
  });

  it("完成漏斗四步按顺序记录：进入→选工具→看平替→完成发现", async () => {
    const meta = { sceneId: "edit-video", identity: "u1" };
    await repo.recordEvent("scene_start", { meta });
    await repo.recordEvent("scene_start", { meta: { sceneId: "edit-video", identity: "u2" } });
    await repo.recordEvent("scene_tool_select", { siteId: "site-a", meta: { ...meta, stepIndex: 0 } });
    await repo.recordEvent("scene_compare_view", { meta: { ...meta, code: "similar" } });
    await repo.recordEvent("scene_outbound", { siteId: "site-a", meta: { ...meta, stepIndex: 0 } });
    const s = await sceneEventSummary(repo, 7);
    expect(s.toolSelects).toBe(1);
    expect(s.compareViews).toBe(1);
    expect(s.completionFunnel).toEqual([
      { stage: "enter", count: 2, rateOfStart: 1, dropFromPrev: null },
      { stage: "select_tool", count: 1, rateOfStart: 0.5, dropFromPrev: 0.5 },
      { stage: "compare", count: 1, rateOfStart: 0.5, dropFromPrev: 0 },
      { stage: "complete", count: 1, rateOfStart: 0.5, dropFromPrev: 0 },
    ]);
    const top = s.byScene.find((x) => x.sceneId === "edit-video");
    expect(top?.toolSelects).toBe(1);
    expect(top?.compareViews).toBe(1);
    expect(top?.completionRate).toBe(0.5);
  });
});
