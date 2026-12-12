/**
 * 站点自治巡检与无感自愈 API 测试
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

/**
 * P0-4 同型修复后 apply(wayback) 由服务端实查 Availability API，
 * 只认真有可用快照时才写入快照地址（客户端传的通配链接不再算证据）。
 * 本文件测巡检/采纳的整体链路，故把 Availability 应答钉为「有快照」，
 * 应答形状照搬官方 Availability API；无快照不改库由 wayback-heal.test.ts 覆盖。
 */
vi.mock("@navhub/ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@navhub/ai")>();
  return {
    ...actual,
    guardedFetch: async (url: string, opts?: unknown) => {
      if (url.startsWith("https://archive.org/wayback/available")) {
        // 只有 old-dead-repo 有真快照；其余站点无快照 → 走平替/归档提案路径
        // Availability 查询串里带目标 URL，按参数解析比对主机，不做子串判断
        if (new URL(new URL(url).searchParams.get("url") ?? "", "https://invalid.example").hostname !== "old-dead-repo-2026.org") {
          return { status: 200, body: JSON.stringify({ archived_snapshots: {} }), headers: {}, finalUrl: url };
        }
        return {
          status: 200,
          body: JSON.stringify({
            archived_snapshots: {
              closest: {
                available: true,
                url: "http://web.archive.org/web/20260101000000/https://old-dead-repo-2026.org/tools",
                timestamp: "20260101000000",
                status: "200",
              },
            },
          }),
          headers: {},
          finalUrl: url,
        };
      }
      return (actual.guardedFetch as (u: string, o?: unknown) => Promise<unknown>)(url, opts);
    },
  };
});

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let testBrokenSiteId: string;
let testCategoryId: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-health-audit-api-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "health-audit.db"),
    embedding: { enabled: false, cacheDir: join(dir, "models") },
    fetch: {
      timeoutMs: 2000,
      maxBytes: 262144,
      maxRedirects: 2,
      allowPrivateNetworks: false,
      userAgent: "NavHubTest/0.1",
    },
    corsOrigins: ["*"],
  });
  ctx = await createContext(config);
  app = await buildServer(ctx);

  const cat = await ctx.repo.createCategory({ title: "开发工具" });
  testCategoryId = cat.id;

  // 创建两个正常站点
  await ctx.repo.createSite({
    title: "GitHub",
    url: "https://github.com",
    categoryId: testCategoryId,
    status: "active",
    tags: ["git", "code"],
  });
  await ctx.repo.createSite({
    title: "GitLab",
    url: "https://gitlab.com",
    categoryId: testCategoryId,
    status: "active",
    tags: ["git", "ci"],
  });

  // 创建一个失效站点
  const broken = await ctx.repo.createSite({
    title: "Old Dead Repo",
    url: "https://old-dead-repo-2026.org/tools",
    categoryId: testCategoryId,
    status: "broken",
    tags: ["git", "archive"],
  });
  testBrokenSiteId = broken.id;
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("站点自治巡检与无感自愈 API (/api/admin/audit/*)", () => {
  it("GET /api/admin/audit/report 返回全站健康评分与异常站点自愈提案", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/admin/audit/report",
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.summary).toBeDefined();
    expect(body.summary.totalSites).toBe(3);
    expect(body.summary.activeCount).toBe(2);
    expect(body.summary.brokenCount).toBe(1);
    expect(body.summary.healthScore).toBe(67);
    expect(Array.isArray(body.summary.issues)).toBe(true);
    expect(body.summary.issues.length).toBe(1);

    const issue = body.summary.issues[0];
    expect(issue.siteId).toBe(testBrokenSiteId);
    // P1-2 线C 新行为（断言按新行为改写）：提案落库生成，report 不再现算
    // 通配 wayback URL。直接造的 broken 站尚无提案 → 占位 issue：
    // waybackRecoveryUrl 缺省、autoResolvable=false、总数如实上报；
    // 真快照提案由 scan 当场生成后在下一用例断言。
    expect(issue.waybackRecoveryUrl).toBeUndefined();
    expect(issue.proposalId).toBeUndefined();
    expect(issue.autoResolvable).toBe(false);
    expect(body.summary.issuesTotal).toBe(1);
    expect(body.summary.issuesTruncated).toBe(false);
    expect(issue.recommendedAction).toBeDefined();
  });

  it("POST /api/admin/audit/scan 触发即时巡检并生成审计记录", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/audit/scan",
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.scanned).toBe(3);
    expect(body.summary.brokenCount).toBe(1);
    // scan 当场生成落库提案（Availability 桩返回真快照）→ wayback 提案带真证据
    expect(body.generated).toBe(1);
    const issue = body.summary.issues[0];
    expect(issue.proposalKind).toBe("wayback");
    expect(issue.waybackRecoveryUrl).toContain("web.archive.org/web/20260101000000/");
    expect(issue.waybackRecoveryUrl).not.toContain("/web/*/");
    expect(issue.proposalEvidence.snapshotTimestamp).toBe("20260101000000");
    // F2：平替档位结构化透传，不再折进 reason 文案（wayback 提案无平替，此处仅防回归；
    // 真正的档位断言在下方无快照站点用例，那里 alternatives 必非空）
    for (const alt of issue.suggestedReplacements ?? []) {
      expect(alt.reason).not.toContain("实测档位");
      expect(alt.grade === undefined || typeof alt.grade === "string").toBe(true);
    }
  });

  it("无快照失效站的平替候选带结构化档位（grade 不折进 reason）", async () => {
    const noSnap = await ctx.repo.createSite({
      title: "No Snapshot Repo",
      url: "https://no-snapshot-repo-2026.org/tools",
      categoryId: testCategoryId,
      status: "broken",
      tags: ["git", "code"],
    });
    const res = await app.inject({ method: "POST", url: "/api/admin/audit/scan" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    const issue = (body.summary.issues as Array<Record<string, unknown>>).find((i) => i.siteId === noSnap.id);
    expect(issue).toBeDefined();
    // 无真快照 → replacement 或 archive 提案；同分类 peers 必被逐个实测并写入 alternatives
    const alts = (issue?.suggestedReplacements ?? []) as Array<{ reason: string; grade?: string; probeReason?: string }>;
    expect(alts.length).toBeGreaterThan(0);
    for (const alt of alts) {
      expect(alt.reason).not.toContain("实测档位");
      expect(typeof alt.grade).toBe("string");
      expect((alt.grade as string).length).toBeGreaterThan(0);
    }
  });

  it("POST /api/admin/audit/apply 参数校验拦截", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/audit/apply",
      payload: { siteId: "" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().ok).toBe(false);
  });

  it("POST /api/admin/audit/apply 执行 Wayback 快照采纳自愈", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/audit/apply",
      payload: {
        siteId: testBrokenSiteId,
        action: "wayback",
        targetUrl: "https://web.archive.org/web/2026/https://old-dead-repo-2026.org/tools",
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    // P0-4：写入的是服务端实查到的快照地址，并带验证证据
    expect(body.healed).toBe(true);
    expect(body.verification).toMatchObject({ kind: "wayback_snapshot", timestamp: "20260101000000" });
    expect(body.site.status).toBe("active");
    expect(body.site.url).toContain("web.archive.org");

    // 验证更新已落库
    const updated = await ctx.repo.getSite(testBrokenSiteId);
    expect(updated?.status).toBe("active");
    expect(updated?.url).toContain("web.archive.org");
  });

  // 显式超时：这条要真跑一遍「候选平替探活」（推荐前必须实测，见 candidate-probe），
  // 单跑约 3.9s、机器满载 5.1s——落在默认 5s 边界上会随机红。红的是耗时不是逻辑，
  // 判据是先放大超时复跑：全绿即超时问题，别去改根本没坏的业务代码。
  it("POST /api/sites/:id/recommend-alternative 生成智能平替推荐", async () => {
    const res = await app.inject({
      method: "POST",
      url: `/api/sites/${testBrokenSiteId}/recommend-alternative`,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(Array.isArray(body.recommendations)).toBe(true);
    expect(body.recommendations.length).toBeGreaterThan(0);
    expect(body.recommendations[0].title).toBeDefined();
    expect(body.recommendations[0].url).toBeDefined();
  }, 30_000);
});
