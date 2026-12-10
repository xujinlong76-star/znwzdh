/**
 * W208 · PG 真库验证：site_id IS NULL 事件的部分唯一索引。
 *
 * 未设置 NAVHUB_TEST_DATABASE_URL 时整体 skip（不误伤本机），CI 由 test-postgres 作业
 * 的 postgres service 注入连接串（ci.yml:176）。本文件必须登记进 scripts/run-pg-suite.mjs
 * 的入口清单，否则本地 skip、CI 也不跑（伪绿）。
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../../../apps/api/src/config.ts";
import { createContext, type AppContext } from "../../../apps/api/src/context.ts";

const DATABASE_URL = process.env.NAVHUB_TEST_DATABASE_URL;

let ctx: AppContext | null = null;
try {
  if (DATABASE_URL) {
    ctx = await createContext(loadConfig({
      mode: "standard",
      databaseUrl: DATABASE_URL,
      embedding: { model: "x", endpoint: "https://hf-mirror.com", dtype: "q8", cacheDir: "./data/models", dim: 512, enabled: false },
      llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 3000 },
      fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubPgNullSiteTest/0.1" },
      corsOrigins: ["*"],
    }));
  }
} catch {
  ctx = null;
}

afterAll(async () => {
  await ctx?.close();
});

describe.skipIf(!ctx)("PG：site_id IS NULL 事件幂等唯一索引", () => {
  // 每轮唯一事件键：套件共用同一 PG 库，固定键会让上一轮残留/并行清理的
  // 时序渗进断言；唯一键把本文件的行与任何残留隔离（键形态仍过 EVENT_ID_RE）。
  const eventId = `pg-null-${randomUUID().slice(0, 8)}`;

  beforeAll(async () => {
    if (!ctx) return;
    const pg = (ctx.repo.db as { pg: { query(sql: string, params?: unknown[]): Promise<unknown> } }).pg;
    // 直接 pg.query 不走 repo.raw 的 toPgSql 转换，占位符必须是 PG 的 $1
    await pg.query("DELETE FROM events WHERE event_id = $1", [eventId]);
  });

  it("版本迁移在 PG 上建出 events_event_id_null_site_uniq", async () => {
    const pg = (ctx!.repo.db as { pg: { query(sql: string): Promise<{ rows: unknown[] }> } }).pg;
    const res = await pg.query(
      "SELECT indexname FROM pg_indexes WHERE tablename = 'events' AND indexname = 'events_event_id_null_site_uniq'",
    );
    expect(res.rows).toHaveLength(1);
    // pg_indexes 也列无效索引：再钉 indisvalid/indisunique，排除「索引在册
    // 但不生效」时第二投假绿/假红的歧义（PR #582 定性时需区分的候选根因）。
    const validity = await pg.query(
      "SELECT i.indisvalid, i.indisunique FROM pg_index i " +
        "JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = 'events_event_id_null_site_uniq'",
    ) as { rows: Array<{ indisvalid: boolean; indisunique: boolean }> };
    expect(validity.rows).toHaveLength(1);
    expect(validity.rows[0]?.indisvalid).toBe(true);
    expect(validity.rows[0]?.indisunique).toBe(true);
  });

  it("同 (kind,event_id,event_day)、site_id NULL 第二投被唯一索引拦为幂等命中", async () => {
    const repo = ctx!.repo;
    expect(await repo.recordEvent("vitals", { eventId, meta: { cpu: 1 } })).toBe(true);
    expect(await repo.recordEvent("vitals", { eventId, meta: { cpu: 1 } })).toBe(false);
    const rows = await repo.raw(
      "SELECT COUNT(*) AS c FROM events WHERE kind = 'vitals' AND event_id = ? AND site_id IS NULL",
      [eventId],
    );
    expect(Number(rows[0]?.c ?? 0)).toBe(1);
  });

  it("不同 site_id 的同键仍可各插一行（旧索引语义不回退）", async () => {
    const repo = ctx!.repo;
    expect(await repo.recordEvent("click", { siteId: "pg-null-site-a", eventId })).toBe(true);
    expect(await repo.recordEvent("click", { siteId: "pg-null-site-b", eventId })).toBe(true);
  });

  it("EXPLAIN（会话级关闭顺序扫描，检查后 RESET）验证 NULL-site 查询走索引", async () => {
    const pg = (ctx!.repo.db as { pg: { query(sql: string): Promise<{ rows: Array<{ "QUERY PLAN": string }> }> } }).pg;
    await pg.query("SET enable_seqscan = off");
    try {
      const res = await pg.query(
        "EXPLAIN (FORMAT TEXT) SELECT id FROM events WHERE kind = 'vitals' AND event_id = '" + eventId + "' AND site_id IS NULL",
      );
      const plan = res.rows.map((r) => r["QUERY PLAN"]).join("\n");
      // eslint-disable-next-line no-console
      console.log("[W208 PG EXPLAIN]\n" + plan);
      // 旧 events_event_id_uniq 也覆盖 (kind, site_id, event_id)，规划器可能选它；
      // 关键是绝不能 Seq Scan，且新索引存在（上一条断言）+ 唯一行为生效（第二条断言）。
      expect(plan).not.toContain("Seq Scan on events");
      expect(plan).toMatch(/Index (Only )?Scan using events_event_id_(null_site_uniq|uniq)/);
    } finally {
      await pg.query("RESET enable_seqscan");
    }
  });
});
