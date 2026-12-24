/**
 * MCP get_alternatives 平替门槛守卫（167 ISSUE3 / 240 / 256 残余，2026-12-24 第261线）。
 *
 * 先红后绿：旧 discovery.ts 副本只剔 status=broken，巡检 dead 档目标
 * （连续失败>=2 + 404/410/451/5xx、status 仍 active）照样被推荐；
 * 向量兜底（B 级）与启发式（C 级）无分级标注、无 healthGate /
 * carryoverUsable，stale/未巡检/疑似反爬目标也冒充可用。
 *
 * 口径与 rank 端点单源（@navhub/core alternative-gate 纯函数）：
 * - B 只宣称「同类替代」、C 只宣称「同类站点」，永不冒充 A/对标平替；
 * - broken 或巡检 dead 档一律剔除；bot-blocked 永不进 dead（判定前置），
 *   BOT_BLOCKED+5xx+连续>=2 归 suspect-bot 保留但 usableClaim=false；
 * - usableClaim 仅 status=active ∧ fresh（0<=age<=7天，拒未来戳）∧ ok；
 * - carryoverUsable 仅当至少一条返回目标 usableClaim。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashSiteId } from "@navhub/store";
import { createContext, loadConfig, type AppContext } from "@navhub/api";
import { createHandlers } from "../src/handlers.ts";
import type { McpScope, ToolContext } from "../src/tools.ts";

const DAY = 24 * 60 * 60 * 1000;
const READONLY: ToolContext = {
  actor: "mcp:readonly",
  scopes: ["read"],
  has: (s: McpScope) => s === "read",
};

let dir: string;
let ctx: AppContext;
let handlers: ReturnType<typeof createHandlers>;
const ids: Record<string, string> = {};

function vec(dim: number, hot: Record<number, number>): Float32Array {
  const v = new Float32Array(dim);
  for (const [i, x] of Object.entries(hot)) v[Number(i)] = x;
  return v;
}

async function health(id: string, httpStatus: number, ok: boolean, error: string | null = null) {
  await ctx.repo.updateSiteHealth(id, {
    httpStatus,
    ok,
    latencyMs: 120,
    redirectTo: null,
    error,
    markBroken: false,
    currentStatus: "active",
  });
}

function payload(res: { content: Array<{ text: string }> }): any {
  return JSON.parse(res.content.map((c) => c.text).join(""));
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-mcp-alt-gate-"));
  ctx = await createContext(
    loadConfig({
      mode: "lite",
      sqlitePath: join(dir, "mcp.db"),
      embedding: { model: "none", endpoint: "", dtype: "q8", dim: 512, enabled: false },
      fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
      corsOrigins: ["*"],
    }),
  );
  (ctx as { embedding: unknown }).embedding = { stub: true };
  handlers = createHandlers(ctx);

  const categoryId = await ctx.repo.ensureUncategorized();
  const mk = async (slug: string, title: string) => {
    const s = await ctx.repo.createSite({
      url: `https://${slug}.example.com`,
      title,
      description: `${title} 描述`,
      categoryId,
      tags: ["工具"],
    });
    ids[slug] = s.id;
    return s;
  };

  await mk("target", "失效目标站");
  await mk("plain", "无向量目标站");
  await mk("fresh", "新鲜可用平替");
  await mk("dead404", "巡检已失效平替");
  await mk("dead5xx", "连续5xx平替");
  await mk("broken", "已标记失效平替");
  await mk("bot", "疑似反爬平替");
  await mk("stale", "过期巡检平替");
  await mk("unchecked", "未巡检平替");
  await mk("suspect", "单次404平替");
  await mk("pendingfresh", "待审新鲜平替");
  await mk("archivedfresh", "归档新鲜平替");
  await mk("futurefresh", "未来时间戳平替");
  await mk("bot5xx", "反爬5xx平替");

  await health(ids.fresh!, 200, true);
  await health(ids.dead404!, 404, false);
  await health(ids.dead404!, 404, false);
  await health(ids.dead5xx!, 503, false);
  await health(ids.dead5xx!, 503, false);
  await ctx.repo.updateSite(ids.broken!, { status: "broken" });
  await health(ids.bot!, 403, false, "BOT_BLOCKED: 两层探活均被拒，需浏览器层复核");
  await health(ids.stale!, 200, true);
  await ctx.repo.run("UPDATE sites SET last_checked_at = ? WHERE id = ?", [Date.now() - 8 * DAY, ids.stale]);
  await health(ids.suspect!, 404, false);
  await health(ids.pendingfresh!, 200, true);
  await ctx.repo.updateSite(ids.pendingfresh!, { status: "pending" });
  await health(ids.archivedfresh!, 200, true);
  await ctx.repo.updateSite(ids.archivedfresh!, { status: "archived" });
  await health(ids.futurefresh!, 200, true);
  await ctx.repo.run("UPDATE sites SET last_checked_at = ? WHERE id = ?", [Date.now() + DAY, ids.futurefresh]);
  await health(ids.bot5xx!, 503, false, "BOT_BLOCKED: 两层探活均被拒，需浏览器层复核");
  await health(ids.bot5xx!, 503, false, "BOT_BLOCKED: 两层探活均被拒，需浏览器层复核");
  await ctx.repo.run("UPDATE sites SET consecutive_failures = 2 WHERE id = ?", [ids.bot5xx]);
  // unchecked：不写任何巡检记录

  const dim = ctx.vectors.dim;
  const slugs = ["target", "fresh", "dead404", "dead5xx", "broken", "bot", "stale", "unchecked", "suspect", "pendingfresh", "archivedfresh", "futurefresh", "bot5xx"];
  const vectors = slugs.map((slug, i) => ({
    siteId: ids[slug]!,
    vector: vec(dim, { 0: 1 - i * 0.01, 1: 0.2 }),
  }));
  for (const v of vectors) await ctx.repo.saveEmbedding(v.siteId, "none", v.vector);
  await ctx.vectors.upsert(vectors.map((v) => ({ key: hashSiteId(v.siteId), siteId: v.siteId, vector: v.vector })));
});

afterAll(async () => {
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

type Hit = {
  site: { id: string };
  tier?: string;
  claimLabel?: string;
  healthGate?: { state: string; usableClaim: boolean; lastCheckedAt: number | null };
};

describe("MCP get_alternatives 平替门槛（与 rank 端点单源）", () => {
  it("B 向量兜底：broken 与巡检 dead 档目标一律剔除，单次疑似不误剔", async () => {
    const body = payload(await handlers.get_alternatives({ idOrUrl: ids.target, limit: 20 }, READONLY));
    const hitIds = (body.alternatives as Hit[]).map((h) => h.site.id);
    expect(hitIds).not.toContain(ids.broken);
    expect(hitIds).not.toContain(ids.dead404);
    expect(hitIds).not.toContain(ids.dead5xx);
    expect(hitIds).toContain(ids.fresh);
    expect(hitIds).toContain(ids.suspect);
  });

  it("B 级不冒充 A：tier=B、只宣称同类替代、永不出现对标平替", async () => {
    const body = payload(await handlers.get_alternatives({ idOrUrl: ids.target, limit: 20 }, READONLY));
    expect(body.semanticAvailable).toBe(true);
    expect(body.alternatives.length).toBeGreaterThan(0);
    for (const h of body.alternatives as Hit[]) {
      expect(h.tier).toBe("B");
      expect(h.claimLabel).toBe("同类替代");
    }
    expect(JSON.stringify(body)).not.toContain("对标平替");
    expect(body.carryoverUsable).toBe(true);
  });

  it("usableClaim 仅 active+fresh+ok：bot/bot5xx/stale/未巡检/疑似/pending/archived/未来戳皆 false 且不剔除", async () => {
    const body = payload(await handlers.get_alternatives({ idOrUrl: ids.target, limit: 20 }, READONLY));
    const byId = new Map((body.alternatives as Hit[]).map((h) => [h.site.id, h]));
    expect(byId.get(ids.fresh!)?.healthGate).toMatchObject({ state: "fresh-accessible", usableClaim: true });
    expect(byId.get(ids.bot!)?.healthGate).toMatchObject({ state: "suspect-bot", usableClaim: false });
    // bot-blocked 永不进 dead：BOT_BLOCKED+503+连续>=2 保留为 suspect-bot
    expect(byId.get(ids.bot5xx!)?.healthGate).toMatchObject({ state: "suspect-bot", usableClaim: false });
    expect(byId.get(ids.stale!)?.healthGate).toMatchObject({ state: "stale", usableClaim: false });
    expect(byId.get(ids.unchecked!)?.healthGate).toMatchObject({ state: "unchecked", usableClaim: false });
    expect(byId.get(ids.suspect!)?.healthGate).toMatchObject({ state: "suspect", usableClaim: false });
    expect(byId.get(ids.pendingfresh!)?.healthGate?.usableClaim).toBe(false);
    expect(byId.get(ids.pendingfresh!)?.healthGate?.state).not.toBe("fresh-accessible");
    expect(byId.get(ids.archivedfresh!)?.healthGate?.usableClaim).toBe(false);
    expect(byId.get(ids.futurefresh!)?.healthGate?.usableClaim).toBe(false);
    expect(byId.get(ids.futurefresh!)?.healthGate?.state).not.toBe("fresh-accessible");
  });

  it("C 启发式兜底：tier=C 只宣称同类站点，dead/broken 同样剔除", async () => {
    const body = payload(await handlers.get_alternatives({ idOrUrl: ids.plain, limit: 20 }, READONLY));
    expect(body.semanticAvailable).toBe(false);
    const hitIds = (body.alternatives as Hit[]).map((h) => h.site.id);
    expect(hitIds).not.toContain(ids.broken);
    expect(hitIds).not.toContain(ids.dead404);
    expect(hitIds).not.toContain(ids.dead5xx);
    expect(body.alternatives.length).toBeGreaterThan(0);
    for (const h of body.alternatives as Hit[]) {
      expect(h.tier).toBe("C");
      expect(h.claimLabel).toBe("同类站点");
      expect(h.healthGate).toBeDefined();
    }
  });

  it("无 fresh 目标时 carryoverUsable=false，不冒充仍可正常使用", async () => {
    await ctx.repo.run("UPDATE sites SET last_checked_at = ? WHERE id = ?", [Date.now() - 8 * DAY, ids.fresh]);
    const body = payload(await handlers.get_alternatives({ idOrUrl: ids.target, limit: 20 }, READONLY));
    await ctx.repo.run("UPDATE sites SET last_checked_at = ? WHERE id = ?", [Date.now(), ids.fresh]);
    expect(body.alternatives.length).toBeGreaterThan(0);
    expect(body.carryoverUsable).toBe(false);
    for (const h of body.alternatives as Hit[]) expect(h.healthGate?.usableClaim).toBe(false);
  });
});
