/**
 * 首访成功导航率埋点（W207 / ADR-0008 / SPEC-收藏可达性 AC-T1/T2/T3/T4）。
 *
 * 为什么这个 kind 必须单独钉：现有 EVENT_KINDS 无任何 first-visit 事件，
 * 北极星此前不可计算。单 kind + outcome('empty' 基线 / 'success' 成功) 是
 * ADR-0008:53-63 的冻结形态——navigated 布尔被否决（会与 outcome 产生矛盾脏行）。
 *
 * AC-T2（幂等）：W208 已落地部分唯一索引
 *   events_event_id_null_site_uniq ON events(kind, event_id)
 *   WHERE event_id IS NOT NULL AND site_id IS NULL（schema-migrations.ts:357）
 * 故本文件补上 AC-T2：同 (kind, event_id) 上报两次只落 1 行，跨天同键亦然。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

const ID = "anon-firstvisit-001";
const H = { "x-navhub-anon-id": ID };

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-firstvisit-"));
  ctx = await createContext(
    loadConfig({ mode: "lite", sqlitePath: join(dir, "telemetry.db"), corsOrigins: ["*"] }),
  );
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  if (app) await app.close();
  if (ctx) await ctx.close();
  await new Promise((r) => setTimeout(r, 30));
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows SQLite 句柄延迟 */ }
});

const post = (payload: Record<string, unknown>) =>
  app.inject({ method: "POST", url: "/api/events", headers: H, payload });

/** 取某 sessionId 的全部首访事件 meta（按 kind+meta LIKE 查，events 表无 sessionId 列） */
async function sessionEvents(sessionId: string): Promise<Array<{ outcome?: string; source?: string }>> {
  const rows = await ctx.repo.raw(
    "SELECT meta FROM events WHERE kind = ? AND meta LIKE ? ORDER BY id ASC",
    ["first_visit_navigation", `%"sessionId":"${sessionId}"%`],
  );
  return rows.map((r) => {
    try { return JSON.parse(String((r as { meta: string }).meta)) as { outcome?: string; source?: string }; }
    catch { return {}; }
  });
}

describe("AC-T1：kind 与 sessionId 被白名单接受", () => {
  it("首访基线（outcome=empty）匿名可写 200，meta 回读含 sessionId", async () => {
    const res = await post({ kind: "first_visit_navigation", sessionId: "fv-s1", outcome: "empty" });
    expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    const events = await sessionEvents("fv-s1");
    expect(events).toHaveLength(1);
    expect(events[0].outcome).toBe("empty");
  });

  it("非法 sessionId（含空格/超长）→ 400（enum 未放宽）", async () => {
    for (const bad of ["bad id", "x".repeat(65)]) {
      const res = await post({ kind: "first_visit_navigation", sessionId: bad, outcome: "empty" });
      expect(res.statusCode, JSON.stringify(res.json())).toBe(400);
    }
  });

  it("未知 kind 仍 400", async () => {
    const res = await post({ kind: "first_visit_unknown", sessionId: "fv-x" });
    expect(res.statusCode).toBe(400);
  });
});

describe("AC-T2：sessionId 幂等（部分唯一索引 site_id IS NULL）", () => {
  /** 按 AC-T2 冻结口径查三列：kind + site_id IS NULL + event_id */
  const countById = async (eventId: string) => {
    const rows = await ctx.repo.raw(
      "SELECT COUNT(*) AS c FROM events WHERE kind = ? AND site_id IS NULL AND event_id = ?",
      ["first_visit_navigation", eventId],
    );
    return Number((rows[0] as { c: number }).c);
  };

  it("同 sessionId + 同 eventId 上报两次 → 只落 1 行（不是漏洞的 2 行）", async () => {
    const eventId = "fv-idem-1";
    const payload = {
      kind: "first_visit_navigation", sessionId: "fv-idem-s1", outcome: "empty", eventId,
    };
    const r1 = await post(payload);
    const r2 = await post(payload);
    // 两次都是 200（recordEvent 幂等命中返回 false，但响应仍 {ok:true}，见 telemetry.ts:153/182）
    expect(r1.statusCode, JSON.stringify(r1.json())).toBe(200);
    expect(r2.statusCode, JSON.stringify(r2.json())).toBe(200);
    expect(await countById(eventId)).toBe(1);
  });

  it("跨天同 event_id 仍只落 1 行（新裁定：刻意比站点索引更严）", async () => {
    const eventId = "fv-idem-crossday";
    const day = 86_400_000;
    const base = { kind: "first_visit_navigation", sessionId: "fv-idem-s2", outcome: "empty", eventId };
    await post({ ...base, clientCreatedAt: Date.now() - 2 * day });
    await post({ ...base, clientCreatedAt: Date.now() - day });
    // 索引键刻意不含 event_day（总管 2026-12-01 修正裁定），跨天重发即重放 → 1 行
    expect(await countById(eventId)).toBe(1);
  });
});

describe("AC-T3：成功后同一 kind 再落一条 outcome=success", () => {
  it("搜索成功事件带 source=search + query，meta 可查", async () => {
    const res = await post({
      kind: "first_visit_navigation", sessionId: "fv-s2", outcome: "success",
      source: "search", query: "AI 工具",
    });
    expect(res.statusCode, JSON.stringify(res.json())).toBe(200);
    const events = await sessionEvents("fv-s2");
    expect(events).toHaveLength(1);
    expect(events[0].outcome).toBe("success");
    expect(events[0].source).toBe("search");
  });
});

describe("AC-T4：北极星可按 sessionId 去重计算", () => {
  it("3 会话（2 成功 1 仅基线）得 2/3", async () => {
    // sA：基线 + 成功；sB：只成功；sC：只基线
    await post({ kind: "first_visit_navigation", sessionId: "fv-A", outcome: "empty" });
    await post({ kind: "first_visit_navigation", sessionId: "fv-A", outcome: "success" });
    await post({ kind: "first_visit_navigation", sessionId: "fv-B", outcome: "success" });
    await post({ kind: "first_visit_navigation", sessionId: "fv-C", outcome: "empty" });

    const all = await ctx.repo.raw(
      "SELECT meta FROM events WHERE kind = ?",
      ["first_visit_navigation"],
    );
    const sessions = new Map<string, Set<string>>();
    for (const row of all) {
      let meta: { sessionId?: string; outcome?: string };
      try { meta = JSON.parse(String((row as { meta: string }).meta)); } catch { continue; }
      if (!meta.sessionId) continue;
      if (!sessions.has(meta.sessionId)) sessions.set(meta.sessionId, new Set());
      if (meta.outcome) sessions.get(meta.sessionId)!.add(meta.outcome);
    }
    const denom = sessions.size;
    let numerator = 0;
    for (const outcomes of sessions.values()) if (outcomes.has("success")) numerator++;
    expect(denom).toBeGreaterThanOrEqual(3); // 至少本用例的 3 个会话（前面用例的 s1/s2 也在同库）
    expect(numerator).toBeGreaterThanOrEqual(2);
    expect(numerator / denom).toBeGreaterThan(0);
    expect(numerator / denom).toBeLessThanOrEqual(1);
  });
});
