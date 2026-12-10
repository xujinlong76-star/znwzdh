/**
 * P0-4 真实路径验收：Wayback 自愈只认真快照。
 *
 * 三条真实使用路径（经路由实测，Availability API 以受控桩应答——
 * archive.org 的真实应答形状照搬官方 Availability API 文档）：
 *  1. 有可用快照 → heal 覆写 URL 为快照地址、置 active、审计落库；
 *     再次 heal 幂等（不套第二层归档、不重复审计）。
 *  2. 无快照 → heal 与 admin apply(wayback) 都不改库，返回
 *     healed:false + reason:"no_snapshot" + saveUrl。
 *  3. apply(replacement) 目标实测死亡 → 拒绝写入（422），站点原样。
 *  4. 快照捕获状态为 404（站点死后被归档的错误页）→ 不算可用快照。
 *
 * 守卫在修复前代码上必须红：旧 heal 无条件覆写通配快照 URL 并置
 * active，旧 apply 直接写请求体里的 targetUrl。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

// mock 卫生（mock-hygiene 守卫）：跨模块 vi.mock 后必须重置模块注册表，防污染后续文件
afterAll(() => { vi.resetModules(); });

/** Availability API 应答桩：按目标 URL 返回不同快照情形 */
const availabilityByUrl = new Map<string, unknown>();

vi.mock("@navhub/ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@navhub/ai")>();
  return {
    ...actual,
    guardedFetch: async (url: string, opts?: unknown) => {
      if (url.startsWith("https://archive.org/wayback/available")) {
        const target = decodeURIComponent(new URL(url).searchParams.get("url") ?? "");
        const payload = availabilityByUrl.get(target) ?? { archived_snapshots: {} };
        return { status: 200, body: JSON.stringify(payload), headers: {}, finalUrl: url };
      }
      return (actual.guardedFetch as (u: string, o?: unknown) => Promise<unknown>)(url, opts);
    },
  };
});

/** 平替探活桩：dead.example 判死，其余 verified（探活分类本身有独立守卫） */
vi.mock("../src/candidate-probe.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/candidate-probe.ts")>();
  return {
    ...actual,
    probeCandidateUrl: async (url: string) =>
      url.includes("dead.example")
        ? { grade: "dead", ok: false, status: 404, latencyMs: 1, reason: "测试桩：目标 404" }
        : { grade: "verified", ok: true, status: 200, latencyMs: 1, reason: "测试桩：目标可达" },
  };
});

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let categoryId: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-wayback-heal-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "heal.db"),
    embedding: { enabled: false },
  });
  ctx = await createContext(config);
  app = await buildServer(ctx);
  await app.ready();
  const cat = await ctx.repo.createCategory({ title: "自愈测试类目" });
  categoryId = cat.id;
});

afterAll(async () => {
  await app?.close();
  await ctx?.close();
  rmSync(dir, { recursive: true, force: true });
});

async function seedBrokenSite(suffix: string, url: string) {
  return ctx.repo.createSite({
    title: `失效站点-${suffix}`,
    url,
    categoryId,
    status: "broken",
  });
}

async function auditRows(action: string, target: string) {
  return (await ctx.db.sqlite!
    .prepare("SELECT action, target, diff FROM audit_logs WHERE action = ? AND target = ?")
    .all(action, target)) as Array<{ action: string; target: string; diff: string }>;
}

describe("P0-4 Wayback 自愈只认真快照", () => {
  it("有可用快照：heal 覆写为快照地址、置 active、审计落库；二次 heal 幂等", async () => {
    const deadUrl = "https://heal-ok.example/old-page";
    const snapshotUrl = "http://web.archive.org/web/20230101000000/https://heal-ok.example/old-page";
    availabilityByUrl.set(deadUrl, {
      archived_snapshots: {
        closest: { available: true, url: snapshotUrl, timestamp: "20230101000000", status: "200" },
      },
    });
    const site = await seedBrokenSite("ok", deadUrl);

    const res = await app.inject({ method: "POST", url: `/api/sites/${site.id}/wayback/heal`, payload: {} });
    expect(res.statusCode, res.payload).toBe(200);
    const body = res.json();
    expect(body.healed).toBe(true);
    expect(body.recoveryUrl).toBe(snapshotUrl);

    const after = await ctx.repo.getSite(site.id);
    expect(after?.url).toBe(snapshotUrl);
    expect(after?.status).toBe("active");
    expect(await auditRows("site.wayback_heal", site.id)).toHaveLength(1);

    // 幂等：URL 已是快照地址，重复 heal 不套层、不重复审计
    const again = await app.inject({ method: "POST", url: `/api/sites/${site.id}/wayback/heal`, payload: {} });
    expect(again.statusCode).toBe(200);
    expect(again.json().alreadyHealed).toBe(true);
    const after2 = await ctx.repo.getSite(site.id);
    expect(after2?.url).toBe(snapshotUrl);
    expect(await auditRows("site.wayback_heal", site.id)).toHaveLength(1);
  });

  it("无快照：heal 不改 URL、不置 active、不写审计，返回 saveUrl", async () => {
    const deadUrl = "https://heal-none.example/gone";
    availabilityByUrl.set(deadUrl, { archived_snapshots: {} });
    const site = await seedBrokenSite("none", deadUrl);

    const res = await app.inject({ method: "POST", url: `/api/sites/${site.id}/wayback/heal`, payload: {} });
    expect(res.statusCode, res.payload).toBe(200);
    const body = res.json();
    expect(body.healed).toBe(false);
    expect(body.reason).toBe("no_snapshot");
    expect(body.saveUrl).toContain("web.archive.org/save");
    expect(body.recoveryUrl).toBe("");

    const after = await ctx.repo.getSite(site.id);
    expect(after?.url).toBe(deadUrl);
    expect(after?.status).toBe("broken");
    expect(await auditRows("site.wayback_heal", site.id)).toHaveLength(0);
  });

  it("快照捕获状态 404（死后归档的错误页）：不算可用快照", async () => {
    const deadUrl = "https://heal-404cap.example/page";
    availabilityByUrl.set(deadUrl, {
      archived_snapshots: {
        closest: {
          available: true,
          url: "http://web.archive.org/web/20240101000000/https://heal-404cap.example/page",
          timestamp: "20240101000000",
          status: "404",
        },
      },
    });
    const site = await seedBrokenSite("cap404", deadUrl);

    const res = await app.inject({ method: "POST", url: `/api/sites/${site.id}/wayback/heal`, payload: {} });
    expect(res.statusCode).toBe(200);
    expect(res.json().healed).toBe(false);
    const after = await ctx.repo.getSite(site.id);
    expect(after?.url).toBe(deadUrl);
    expect(after?.status).toBe("broken");
  });

  it("admin apply(wayback) 无快照不改库；有快照写服务端实查的快照地址", async () => {
    const deadUrl = "https://apply-wayback.example/dead";
    availabilityByUrl.set(deadUrl, { archived_snapshots: {} });
    const site = await seedBrokenSite("applywb", deadUrl);

    // 客户端传通配链接也不算数：服务端实查无快照 → 不写
    const miss = await app.inject({
      method: "POST",
      url: "/api/admin/audit/apply",
      payload: {
        siteId: site.id,
        action: "wayback",
        targetUrl: "https://web.archive.org/web/https://apply-wayback.example/dead",
      },
    });
    expect(miss.statusCode, miss.payload).toBe(200);
    expect(miss.json().healed).toBe(false);
    expect(miss.json().reason).toBe("no_snapshot");
    expect((await ctx.repo.getSite(site.id))?.url).toBe(deadUrl);

    const snapshotUrl = "http://web.archive.org/web/20220615000000/https://apply-wayback.example/dead";
    availabilityByUrl.set(deadUrl, {
      archived_snapshots: {
        closest: { available: true, url: snapshotUrl, timestamp: "20220615000000", status: "200" },
      },
    });
    const hit = await app.inject({
      method: "POST",
      url: "/api/admin/audit/apply",
      payload: { siteId: site.id, action: "wayback" },
    });
    expect(hit.statusCode, hit.payload).toBe(200);
    expect(hit.json().healed).toBe(true);
    expect(hit.json().verification).toMatchObject({ kind: "wayback_snapshot", timestamp: "20220615000000" });
    const after = await ctx.repo.getSite(site.id);
    expect(after?.url).toBe(snapshotUrl);
    expect(after?.status).toBe("active");
  });

  it("admin apply(replacement) 目标实测死亡：422 拒绝写入，站点原样", async () => {
    const site = await seedBrokenSite("applydead", "https://apply-dead.example/old");
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/audit/apply",
      payload: {
        siteId: site.id,
        action: "replacement",
        targetUrl: "https://dead.example/also-gone",
        targetTitle: "另一个死链",
      },
    });
    expect(res.statusCode, res.payload).toBe(422);
    expect(res.json().reason).toBe("target_dead");
    const after = await ctx.repo.getSite(site.id);
    expect(after?.url).toBe("https://apply-dead.example/old");
    expect(after?.status).toBe("broken");
  });
});
