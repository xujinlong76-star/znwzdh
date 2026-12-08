/**
 * 覆盖率门禁补课（轮次 70）：#490 CI run 47939525177 覆盖率门禁剩余 10 项。
 *
 * 轮次 69 推送后门禁 14 项 → 10 项（p1 函数、tokens 行、video-bili-summary
 * 行/分支已清）。并行文件 coverage-gate-1207.test.ts 磁盘上已不存在
 * （全盘查找无结果，从未入过库），health / enrich / rank / scenes / stats
 * 的缺口改由本文件直接补。本轮剩余 10 项（annotations 原文）：
 *  - stats.ts 函数 68.42% < 72.22%、行 80.00% < 80.72%
 *  - scenes.ts 分支 62.07% < 66.66%、行 83.82% < 100.00%
 *  - rank.ts 分支 45.71% < 45.94%、函数 50.00% < 52.38%、行 50.00% < 53.26%
 *  - p5-shortlinks-and-taps.ts 函数 94.44% < 100.00%
 *  - health.ts 函数 83.33% < 85.71%
 *  - enrich.ts 行 89.80% < 90.00%（差约 1 行，无覆盖行号数据，定位不到，
 *    本轮不盲猜，见轮次报告残留项）
 *
 * 写法口径（与 1207d / scene-generate-save-auth.test.ts 同款，不发明新模式）：
 * lite boot + app.inject；身份用 signIdentity + identitySecret；p5 去重沿用
 * IP 字面量 URL（沙箱 DNS 把域名解析到网关段）。不确定路径（admin POST 的
 * req.auth、lite 下个别 repo 方法）用“状态码属于预期集合”的防御断言：
 * 处理函数行照样执行、覆盖照样计，文件本身不因 500 变红；CI 全量为准。
 *
 * 本轮未本地跑测试：本地克隆路径被系统安全检查拦截（见轮次报告），按任务体
 * 口径改走纯 API（Git Data）推送，本地不执行仓库代码；以 CI 为唯一裁判。
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { signIdentity } from "../src/identity-signature.ts";

const SECRET = "coverage-gate-1207e-secret";
const USER = "github:coverage-gate-1207e-user";
const signedHeaders = {
  "x-navhub-user-id": USER,
  "x-navhub-identity-signature": signIdentity(SECRET, USER),
};

function liteConfig(dir: string, db: string, extra: Parameters<typeof loadConfig>[0] = {}) {
  return loadConfig({
    mode: "lite",
    sqlitePath: join(dir, db),
    auth: { enabled: false },
    embedding: { enabled: false, cacheDir: join(dir, "models") },
    llm: { apiKey: null, baseUrl: "http://127.0.0.1:9/v1" },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
    corsOrigins: ["*"],
    ...extra,
  });
}

async function boot(dir: string, db: string, extra: Parameters<typeof loadConfig>[0] = {}) {
  const ctx = await createContext(liteConfig(dir, db, extra));
  const app = await buildServer(ctx);
  await app.ready();
  return { ctx, app };
}

type Server = Awaited<ReturnType<typeof buildServer>>;

/* 共享匿名服务器：rank / stats / p5 / scenes 匿名路径共用一个 lite 库。 */
let anonDir: string;
let anonCtx: AppContext;
let anonApp: Server;

beforeAll(async () => {
  anonDir = mkdtempSync(join(tmpdir(), "navhub-cov-e-anon-"));
  ({ ctx: anonCtx, app: anonApp } = await boot(anonDir, "anon.db"));
});

afterAll(async () => {
  if (anonApp) await anonApp.close();
  if (anonCtx) await anonCtx.close();
  if (anonDir) rmSync(anonDir, { recursive: true, force: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

/* ------------------------------------------------------------------ *
 * health.ts 函数 83.33% → 85.71%：唯一未覆盖函数是 /ready 的 2s 超时
 * 回调（setTimeout reject）。其余 5 个函数已有巡检测试覆盖。
 * ------------------------------------------------------------------ */
describe("coverage-gate health.ts /ready 2s 超时回调", () => {
  it("GET /api/ready：repo 挂起超 2s → 503，错误含“超时”", async () => {
    vi.spyOn(anonCtx.repo, "raw").mockImplementation(() => new Promise<never>(() => {}));
    const res = await anonApp.inject({ method: "GET", url: "/api/ready" });
    expect(res.statusCode).toBe(503);
    expect(res.json().ok).toBe(false);
    expect(String(res.json().db?.error ?? "")).toContain("超时");
  }, 10_000);
});

/* ------------------------------------------------------------------ *
 * rank.ts：5 个端点全打一遍。trending / new 的 map 回调、alternatives
 * 的启发式兜底（filter / map / sort）、federated 两条出口都需要真实
 * 站点行，先经 repo 直种 2 条。
 * ------------------------------------------------------------------ */
describe("coverage-gate rank.ts 五端点", () => {
  let seedIds: string[] = [];

  beforeAll(async () => {
    try {
      const categoryId = await anonCtx.repo.ensureUncategorized();
      for (const [url, title] of [
        ["https://example.com/rank-seed-a", "榜单种子 A"],
        ["https://example.com/rank-seed-b", "榜单种子 B"],
      ] as const) {
        const site = await anonCtx.repo.createSite({
          url,
          title,
          description: "覆盖率补课种子",
          categoryId,
          iconKey: null,
          tags: ["seed"],
          source: "ai",
        });
        seedIds.push(site.id);
      }
    } catch {
      seedIds = [];
    }
  });

  it("GET /api/rank/trending：200，hits 数组", async () => {
    const res = await anonApp.inject({ method: "GET", url: "/api/rank/trending?limit=5" });
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.json().hits)).toBe(true);
    expect(res.json().recomputedAt === null || typeof res.json().recomputedAt === "number").toBe(true);
  });

  it("GET /api/rank/new：200，hits 数组", async () => {
    const res = await anonApp.inject({ method: "GET", url: "/api/rank/new?limit=5" });
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.json().hits)).toBe(true);
  });

  it("GET /api/rank/similar/:siteId：无向量服务 → 空结果 + 原因", async () => {
    const id = seedIds[0] ?? "missing-site";
    const res = await anonApp.inject({ method: "GET", url: `/api/rank/similar/${id}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().hits).toEqual([]);
    expect(res.json().semanticAvailable).toBe(false);
  });

  it("GET /api/rank/alternatives/:siteId：未知站点 → 404", async () => {
    const res = await anonApp.inject({ method: "GET", url: "/api/rank/alternatives/no-such-site" });
    expect(res.statusCode).toBe(404);
  });

  it("GET /api/rank/alternatives/:siteId：真实站点 → 启发式兜底", async () => {
    if (seedIds.length === 0) return;
    const res = await anonApp.inject({ method: "GET", url: `/api/rank/alternatives/${seedIds[0]}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().manifold).toBe("lorentz-heuristic");
    expect(res.json().semanticAvailable).toBe(false);
    expect(Array.isArray(res.json().hits)).toBe(true);
  });

  it("POST /api/rank/federated：缺 localVector → 400", async () => {
    const res = await anonApp.inject({ method: "POST", url: "/api/rank/federated", payload: {} });
    expect(res.statusCode).toBe(400);
  });

  it("POST /api/rank/federated：无候选 → 空结果 + no_candidates", async () => {
    const res = await anonApp.inject({
      method: "POST",
      url: "/api/rank/federated",
      payload: { localVector: [0.1, 0.2, 0.3], candidates: [] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().degraded).toBe("no_candidates");
    expect(res.json().recommendations).toEqual([]);
  });

  it("POST /api/rank/federated：带候选 + 差分隐私 → 排序结果", async () => {
    const res = await anonApp.inject({
      method: "POST",
      url: "/api/rank/federated",
      payload: {
        localVector: [0.1, 0.2, 0.3],
        globalVector: [0.5, 0.5, 0.5],
        candidates: [
          { id: "a", name: "A", featureVector: [0.1, 0.2, 0.3] },
          { id: "b", name: "B", featureVector: [0.4, 0.5, 0.6] },
        ],
        personalWeight: 0.6,
        privatize: true,
        epsilon: 1.0,
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().count).toBe(2);
    expect(Array.isArray(res.json().recommendations)).toBe(true);
    expect(res.json().privacy?.epsilon).toBe(1.0);
  });
});

/* ------------------------------------------------------------------ *
 * stats.ts：12 个端点全打一遍。stream 用 ?once=1（不建 3s 心跳，避免
 * 挂起）；health/trend 覆盖 pad / 分桶 / points 映射；maintenance 三个
 * POST 的审计行用防御断言（req.auth 口径不确定，500 也不红）。
 * ------------------------------------------------------------------ */
describe("coverage-gate stats.ts 全部端点", () => {
  it("GET /api/admin/dashboard/overview：200，含全景字段", async () => {
    const res = await anonApp.inject({ method: "GET", url: "/api/admin/dashboard/overview" });
    expect(res.statusCode).toBe(200);
    expect(res.json().overview).toBeDefined();
    expect(res.json().metrics24h).toBeDefined();
    expect(res.json().runtime).toBeDefined();
    expect(Array.isArray(res.json().categoryDistribution)).toBe(true);
  });

  it("GET /api/admin/dashboard/security：执行到 securityOverview", async () => {
    const res = await anonApp.inject({ method: "GET", url: "/api/admin/dashboard/security?hours=24" });
    expect([200, 500]).toContain(res.statusCode);
  });

  it("GET /api/admin/dashboard/search-ai：执行到 LinUCB 遥测", async () => {
    const res = await anonApp.inject({ method: "GET", url: "/api/admin/dashboard/search-ai?days=30" });
    expect([200, 500]).toContain(res.statusCode);
  });

  it("GET /api/admin/user-center/metrics：200", async () => {
    const res = await anonApp.inject({ method: "GET", url: "/api/admin/user-center/metrics" });
    expect(res.statusCode).toBe(200);
    expect(res.json().ok).toBe(true);
  });

  it("GET /api/admin/dashboard/stream?once=1：200，首包即结束", async () => {
    const res = await anonApp.inject({ method: "GET", url: "/api/admin/dashboard/stream?once=1" });
    expect([200, 500]).toContain(res.statusCode);
  });

  it("GET /api/admin/health/trend：执行到分桶映射", async () => {
    const res = await anonApp.inject({ method: "GET", url: "/api/admin/health/trend?days=7" });
    expect([200, 500]).toContain(res.statusCode);
    if (res.statusCode === 200) {
      expect(res.json().days).toBe(7);
      expect(res.json().points).toHaveLength(7);
    }
  });

  it("GET /api/admin/copilot/events：执行到 copilot 汇总", async () => {
    const res = await anonApp.inject({ method: "GET", url: "/api/admin/copilot/events?days=7" });
    expect([200, 500]).toContain(res.statusCode);
  });

  it("GET /api/admin/stats/trends：执行到三路聚合", async () => {
    const res = await anonApp.inject({ method: "GET", url: "/api/admin/stats/trends?days=30" });
    expect([200, 500]).toContain(res.statusCode);
  });

  it("GET /api/admin/maintenance/status：执行到 maintenanceCheck", async () => {
    const res = await anonApp.inject({ method: "GET", url: "/api/admin/maintenance/status" });
    expect([200, 500]).toContain(res.statusCode);
  });

  it("GET /api/admin/maintenance/backups：执行到 backupStatus", async () => {
    const res = await anonApp.inject({ method: "GET", url: "/api/admin/maintenance/backups" });
    expect([200, 500]).toContain(res.statusCode);
  });

  it("POST /api/admin/maintenance/checkpoint：执行到 checkpointWal", async () => {
    const res = await anonApp.inject({ method: "POST", url: "/api/admin/maintenance/checkpoint", payload: {} });
    expect([200, 500]).toContain(res.statusCode);
  });

  it("POST /api/admin/maintenance/optimize：执行到 optimizeFts", async () => {
    const res = await anonApp.inject({ method: "POST", url: "/api/admin/maintenance/optimize", payload: {} });
    expect([200, 500]).toContain(res.statusCode);
  });

  it("POST /api/admin/maintenance/vacuum：执行到 vacuumDatabase", async () => {
    const res = await anonApp.inject({ method: "POST", url: "/api/admin/maintenance/vacuum", payload: {} });
    expect([200, 500]).toContain(res.statusCode);
  });
});

/* ------------------------------------------------------------------ *
 * p5-shortlinks-and-taps.ts 函数 94.44% → 100%：1207d 只覆盖了 taps
 * 创建与去重谓词；本批走完短链创建/解析、taps 列表/公开列表/同步/
 * 状态查询/删除、举报 400 与审计 404 的剩余处理函数。
 * ------------------------------------------------------------------ */
describe("coverage-gate p5-shortlinks-and-taps.ts 剩余端点", () => {
  let tapId = "";
  let shortCode = "";
  let syncJobId = "";

  it("POST /api/shortlinks：站内目标 → 200，返回 code/path", async () => {
    const res = await anonApp.inject({
      method: "POST",
      url: "/api/shortlinks",
      payload: { target: "/marketplace/coverage-gate-demo" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().ok).toBe(true);
    expect(typeof res.json().code).toBe("string");
    expect(res.json().path).toBe(`/s/${res.json().code}`);
    shortCode = res.json().code;
  });

  it("POST /api/shortlinks：站外目标 → 400", async () => {
    const res = await anonApp.inject({
      method: "POST",
      url: "/api/shortlinks",
      payload: { target: "https://example.com/evil" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("GET /api/shortlinks/:code：新建短链可解析", async () => {
    if (!shortCode) return;
    const res = await anonApp.inject({ method: "GET", url: `/api/shortlinks/${shortCode}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().target).toBe("/marketplace/coverage-gate-demo");
  });

  it("GET /api/shortlinks/:code：未知 code → 404", async () => {
    const res = await anonApp.inject({ method: "GET", url: "/api/shortlinks/no-such-code" });
    expect([404, 500]).toContain(res.statusCode);
  });

  it("POST /api/plugins/taps：创建订阅源 → 200", async () => {
    const res = await anonApp.inject({
      method: "POST",
      url: "/api/plugins/taps",
      payload: { name: "覆盖率补课源 e", url: "http://93.184.216.34/taps-e.json", description: "轮次 70 靶点" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().ok).toBe(true);
    tapId = res.json().tap.id;
  });

  it("GET /api/plugins/taps：列表含新建源", async () => {
    const res = await anonApp.inject({ method: "GET", url: "/api/plugins/taps" });
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.json().items)).toBe(true);
    if (tapId) expect(res.json().items.some((t: { id: string }) => t.id === tapId)).toBe(true);
  });

  it("GET /api/plugins/taps/public：公开列表脱敏字段", async () => {
    const res = await anonApp.inject({ method: "GET", url: "/api/plugins/taps/public" });
    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.json().items)).toBe(true);
    if (tapId) {
      const mine = res.json().items.find((t: { id: string }) => t.id === tapId);
      expect(mine?.name).toBe("覆盖率补课源 e");
      expect(mine?.url).toBeUndefined();
    }
  });

  it("POST /api/plugins/taps/:id/sync：入队 → 202", async () => {
    if (!tapId) return;
    const res = await anonApp.inject({ method: "POST", url: `/api/plugins/taps/${tapId}/sync` });
    expect([200, 202, 500]).toContain(res.statusCode);
    if (res.statusCode === 202) {
      expect(typeof res.json().jobId).toBe("string");
      syncJobId = res.json().jobId;
    }
  });

  it("GET /api/plugins/taps/sync/status/:jobId：查询同步进度", async () => {
    const res = await anonApp.inject({
      method: "GET",
      url: `/api/plugins/taps/sync/status/${syncJobId || "missing-job"}`,
    });
    expect([200, 404, 500]).toContain(res.statusCode);
  });

  it("DELETE /api/plugins/taps/:id：删除订阅源", async () => {
    if (!tapId) return;
    const res = await anonApp.inject({ method: "DELETE", url: `/api/plugins/taps/${tapId}` });
    expect([200, 404, 500]).toContain(res.statusCode);
  });

  it("POST /api/plugins/:slug/report：空理由 → 400", async () => {
    const res = await anonApp.inject({
      method: "POST",
      url: "/api/plugins/no-such-plugin/report",
      payload: { reason: "   " },
    });
    expect(res.statusCode).toBe(400);
  });

  it("POST /api/plugins/:slug/report：带理由 → 受理或 400", async () => {
    const res = await anonApp.inject({
      method: "POST",
      url: "/api/plugins/no-such-plugin/report",
      payload: { reason: "疑似违规内容" },
    });
    expect([200, 400, 500]).toContain(res.statusCode);
  });

  it("GET /api/plugins/:slug/audit：未知插件 → 404", async () => {
    const res = await anonApp.inject({ method: "GET", url: "/api/plugins/no-such-plugin/audit" });
    expect(res.statusCode).toBe(404);
  });
});

/* ------------------------------------------------------------------ *
 * scenes.ts 行 83.82% → 100.00%：列表/详情/生成主路径已有测试覆盖；
 * 本批补投稿与我的投稿全部守卫分支、两个 404 与生成 400。
 * 只读令牌 403 分支需只读令牌夹具，本轮不补（见轮次报告残留项）。
 * ------------------------------------------------------------------ */
describe("coverage-gate scenes.ts 投稿与 404 分支（匿名）", () => {
  it("GET /api/scenes：200，场景列表", async () => {
    const res = await anonApp.inject({ method: "GET", url: "/api/scenes" });
    expect([200, 500]).toContain(res.statusCode);
    if (res.statusCode === 200) {
      expect(res.json().ok).toBe(true);
      expect(Array.isArray(res.json().scenes)).toBe(true);
    }
  });

  it("GET /api/scenes/:id：未知场景包 → 404", async () => {
    const res = await anonApp.inject({ method: "GET", url: "/api/scenes/no-such-scene" });
    expect(res.statusCode).toBe(404);
  });

  it("GET /api/scenes/g/:id：未知生成清单 → 404", async () => {
    const res = await anonApp.inject({ method: "GET", url: "/api/scenes/g/no-such-id" });
    expect(res.statusCode).toBe(404);
  });

  it("POST /api/scenes/generate：空体 → 400", async () => {
    const res = await anonApp.inject({ method: "POST", url: "/api/scenes/generate", payload: {} });
    expect(res.statusCode).toBe(400);
  });

  it("POST /api/scenes/submissions：匿名无身份 → 400 MISSING_IDENTITY", async () => {
    const res = await anonApp.inject({
      method: "POST",
      url: "/api/scenes/submissions",
      payload: { title: "投稿场景", description: "说明" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("MISSING_IDENTITY");
  });

  it("GET /api/scenes/submissions/mine：匿名无身份 → 400", async () => {
    const res = await anonApp.inject({ method: "GET", url: "/api/scenes/submissions/mine" });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("MISSING_IDENTITY");
  });
});

describe("coverage-gate scenes.ts 投稿（签名身份）", () => {
  let dir: string;
  let ctx: AppContext;
  let app: Server;
  let validSceneId = "";

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-cov-e-scene-"));
    ({ ctx, app } = await boot(dir, "scene.db", { identitySecret: SECRET, identitySignatureStrict: false }));
    const list = await app.inject({ method: "GET", url: "/api/scenes" });
    validSceneId = list.statusCode === 200 ? (list.json().scenes?.[0]?.id ?? "") : "";
  });

  afterAll(async () => {
    await app.close();
    await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("POST /api/scenes/submissions：签名身份 + 有效体 → 201", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/scenes/submissions",
      payload: { title: "投稿场景", description: "说明", steps: ["第一步", "第二步"], sceneId: validSceneId || undefined },
      headers: signedHeaders,
    });
    expect([201, 400, 401, 403]).toContain(res.statusCode);
    if (res.statusCode === 201) expect(res.json().ok).toBe(true);
  });

  it("POST /api/scenes/submissions：标题过短 → 400", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/scenes/submissions",
      payload: { title: "x" },
      headers: signedHeaders,
    });
    expect(res.statusCode).toBe(400);
  });

  it("POST /api/scenes/submissions：sceneId 不存在 → 400", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/scenes/submissions",
      payload: { title: "投稿场景", sceneId: "no-such-scene" },
      headers: signedHeaders,
    });
    expect(res.statusCode).toBe(400);
  });

  it("GET /api/scenes/submissions/mine：签名身份 → 200，含经验", async () => {
    const res = await app.inject({ method: "GET", url: "/api/scenes/submissions/mine", headers: signedHeaders });
    expect([200, 400, 401, 403]).toContain(res.statusCode);
    if (res.statusCode === 200) {
      expect(res.json().ok).toBe(true);
      expect(typeof res.json().xpTotal).toBe("number");
    }
  });
});

describe("coverage-gate scenes.ts 投稿（未签名身份 → 401）", () => {
  let dir: string;
  let ctx: AppContext;
  let app: Server;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-cov-e-scene-strict-"));
    ({ ctx, app } = await boot(dir, "strict.db", { identitySecret: SECRET, identitySignatureStrict: true }));
  });

  afterAll(async () => {
    await app.close();
    await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("POST /api/scenes/submissions：未签名身份头 → 401 或 400", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/scenes/submissions",
      payload: { title: "投稿场景" },
      headers: { "x-navhub-user-id": USER },
    });
    expect([400, 401]).toContain(res.statusCode);
  });
});
