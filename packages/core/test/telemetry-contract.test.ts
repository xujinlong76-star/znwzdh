/**
 * telemetry 请求体契约（ADR-0010 阶段 A 样板）。
 *
 * 钉三件事：
 *  1. 事件字典与迁移前 telemetry.ts 路由内的定义逐字一致（搬位置不改语义）；
 *  2. TelemetryEventBody / TelemetryVitalsBody 的接受/拒绝边界与迁移前一致
 *     （有界字段、枚举、幂等键字符集）；
 *  3. REST_SCHEMA_BINDINGS 已绑定两个 telemetry 端点（OpenAPI requestBody
 *     从同一份 schema 生成，不再退回通用 object）。
 */
import { describe, expect, it } from "vitest";
import {
  EVENT_KINDS,
  EVENT_OUTCOMES,
  REST_SCHEMA_BINDINGS,
  TelemetryEventBody,
  TelemetryVitalsBody,
  VITAL_NAMES,
} from "../src/index.ts";

describe("事件字典：与迁移前逐字一致", () => {
  it("EVENT_KINDS 精确等于迁移前白名单（顺序与内容都钉）", () => {
    expect([...EVENT_KINDS]).toEqual([
      "click", "favorite", "unfavorite", "impression", "dismiss",
      "plugin_view", "plugin_install_click", "plugin_uninstall_click", "plugin_rollback_click", "plugin_share",
      "vault_status", "vault_sync", "vault_pull", "vault_delete",
      "diy_appearance_click", "diy_open_click", "diy_shortcut_e",
      "settings_handoff",
      "click_delivery",
      "first_visit_navigation",
      // 2026-12-16 战略落地线4：场景工作流漏斗四类（字典扩容，顺序钉死）
      "scene_start", "scene_step_done", "scene_outbound", "scene_favorite",
      // 2026-12-21 场景完成漏斗中间两步（字典扩容，顺序钉死）
      "scene_tool_select", "scene_compare_view",
      // 2026-12-16 战略轮次9：ai-find 漏斗分母（字典扩容，顺序钉死）
      "ai_find_query",
    ]);
  });

  it("EVENT_OUTCOMES / VITAL_NAMES 精确等于迁移前词表", () => {
    expect([...EVENT_OUTCOMES]).toEqual([
      "success", "failed", "conflict", "empty", "deleted", "absent", "no_identity",
    ]);
    expect([...VITAL_NAMES]).toEqual(["LCP", "INP", "CLS", "TTFB", "FCP"]);
  });
});

describe("TelemetryEventBody：接受面", () => {
  it("每个 kind 的最小合法体都被接受", () => {
    for (const kind of EVENT_KINDS) {
      expect(TelemetryEventBody.safeParse({ kind }).success, kind).toBe(true);
    }
  });

  it("满字段合法体被接受且字段原样保留", () => {
    const body = {
      kind: "click",
      siteId: "site-1",
      query: "考研",
      categoryId: "cat-1",
      channel: "fts",
      position: 3,
      dwellSeconds: 12.5,
      interactionType: "click",
      source: "search",
      outcome: "success",
      code: "ok",
      userId: "user-1",
      anonId: "anon-1",
      eventId: "evt_ABC-123",
      sessionId: "sess_ABC-123",
      clientCreatedAt: 1_700_000_000_000,
    };
    const parsed = TelemetryEventBody.safeParse(body);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data).toEqual(body);
  });
});

describe("TelemetryEventBody：拒绝面（与迁移前同口径）", () => {
  it("未知 kind / outcome / channel 被拒", () => {
    expect(TelemetryEventBody.safeParse({ kind: "bogus" }).success).toBe(false);
    expect(TelemetryEventBody.safeParse({ kind: "click", outcome: "bogus" }).success).toBe(false);
    expect(TelemetryEventBody.safeParse({ kind: "click", channel: "bogus" }).success).toBe(false);
    expect(TelemetryEventBody.safeParse({ kind: "click", source: "bogus" }).success).toBe(false);
    expect(TelemetryEventBody.safeParse({ kind: "click", interactionType: "bogus" }).success).toBe(false);
  });

  it("缺 kind 被拒", () => {
    expect(TelemetryEventBody.safeParse({}).success).toBe(false);
    expect(TelemetryEventBody.safeParse({ siteId: "site-1" }).success).toBe(false);
  });

  it("有界字段超界被拒（长度/数值/字符集）", () => {
    expect(TelemetryEventBody.safeParse({ kind: "click", siteId: "x".repeat(129) }).success).toBe(false);
    expect(TelemetryEventBody.safeParse({ kind: "click", query: "x".repeat(513) }).success).toBe(false);
    expect(TelemetryEventBody.safeParse({ kind: "click", code: "x".repeat(33) }).success).toBe(false);
    expect(TelemetryEventBody.safeParse({ kind: "click", pluginSlug: "x".repeat(81) }).success).toBe(false);
    expect(TelemetryEventBody.safeParse({ kind: "click", position: 0 }).success).toBe(false);
    expect(TelemetryEventBody.safeParse({ kind: "click", position: 201 }).success).toBe(false);
    expect(TelemetryEventBody.safeParse({ kind: "click", position: 1.5 }).success).toBe(false);
    expect(TelemetryEventBody.safeParse({ kind: "click", dwellSeconds: -1 }).success).toBe(false);
    expect(TelemetryEventBody.safeParse({ kind: "click", dwellSeconds: 3601 }).success).toBe(false);
    expect(TelemetryEventBody.safeParse({ kind: "click", eventId: "bad id!" }).success).toBe(false);
    expect(TelemetryEventBody.safeParse({ kind: "click", eventId: "x".repeat(65) }).success).toBe(false);
    expect(TelemetryEventBody.safeParse({ kind: "click", sessionId: "bad id!" }).success).toBe(false);
    expect(TelemetryEventBody.safeParse({ kind: "click", clientCreatedAt: 0 }).success).toBe(false);
    expect(TelemetryEventBody.safeParse({ kind: "click", clientCreatedAt: -5 }).success).toBe(false);
  });

  it("边界内侧值被接受（上限本身合法）", () => {
    expect(TelemetryEventBody.safeParse({ kind: "click", siteId: "x".repeat(128) }).success).toBe(true);
    expect(TelemetryEventBody.safeParse({ kind: "click", code: "x".repeat(32) }).success).toBe(true);
    expect(TelemetryEventBody.safeParse({ kind: "click", position: 200 }).success).toBe(true);
    expect(TelemetryEventBody.safeParse({ kind: "click", dwellSeconds: 3600 }).success).toBe(true);
  });
});

describe("TelemetryVitalsBody", () => {
  it("合法体被接受，未知指标名/超界值被拒", () => {
    expect(TelemetryVitalsBody.safeParse({ name: "LCP", value: 1234 }).success).toBe(true);
    expect(TelemetryVitalsBody.safeParse({ name: "CLS", value: 0.05, rating: "good", path: "/" }).success).toBe(true);
    expect(TelemetryVitalsBody.safeParse({ name: "BOGUS", value: 1 }).success).toBe(false);
    expect(TelemetryVitalsBody.safeParse({ name: "LCP", value: -1 }).success).toBe(false);
    expect(TelemetryVitalsBody.safeParse({ name: "LCP", value: 600_001 }).success).toBe(false);
    expect(TelemetryVitalsBody.safeParse({ name: "LCP", value: Number.NaN }).success).toBe(false);
    expect(TelemetryVitalsBody.safeParse({ name: "LCP", value: 1, rating: "bogus" }).success).toBe(false);
  });
});

describe("REST 绑定：telemetry 端点已绑契约", () => {
  it("POST /api/events 与 POST /api/vitals 绑定到同一份 schema 本体", () => {
    expect(REST_SCHEMA_BINDINGS["POST /api/events"]).toEqual({ schema: TelemetryEventBody, in: "body" });
    expect(REST_SCHEMA_BINDINGS["POST /api/vitals"]).toEqual({ schema: TelemetryVitalsBody, in: "body" });
  });
});
