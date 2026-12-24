/**
 * B8 回归：url-health 任务列表分页（page/limit + total）与 404 分码。
 *
 * 基底缺口（R12，02a6e737 实测）：
 *   - GET /api/plugins/url-health/jobs 无分页参数，一律返回可见任务前 20 条；
 *   - 未知任务 / 未知插件 / 已删插件的 404 全是同一文案同一码
 *    （任务端点 `{ ok: false, error: "not_found" }`，插件端点 shared.ts
 *     notFound 的 `{ error: <人话>, code: "NOT_FOUND" }`）。
 *
 * 本文件断言修复后的契约（统一错误包络：error 与 code 同一份机器码）：
 *   - 列表：?page=&limit=，回 page/limit/total/totalPages/hasMore；
 *     空页与越界页返回 []（200），limit 上限 100、非法值钳制为默认值；
 *   - 404：未知任务 URL_HEALTH_JOB_NOT_FOUND，未知插件 PLUGIN_NOT_FOUND，
 *     已完成取消 409 JOB_NOT_CANCELLABLE，不可重试 409 JOB_NOT_RETRYABLE；
 *   - 掩码：任务所属插件缺失时详情仍为 URL_HEALTH_JOB_NOT_FOUND（A-1 口径，
 *     不泄漏任务存在性），不分码到 PLUGIN_NOT_FOUND。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateAndCleanPluginManifest } from "@navhub/core";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

const SECRET = "b8-jobs-pagination-test-secret";
const BOOTSTRAP = "b8-boot-secret-please-rotate";
const ADMIN_STATIC = "b8-admin-static-please-rotate";

const PUBLISHED_SLUG = "b8-published-pack";
const GHOST_SLUG = "b8-ghost-pack";
const JOB_URLS = [
  "https://b8-published-0.example.com/x",
  "https://b8-published-1.example.com/x",
  "https://b8-published-2.example.com/x",
  "https://b8-published-3.example.com/x",
  "https://b8-published-4.example.com/x",
] as const;

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let rwToken = "";
const publishedJobIds: string[] = [];
let ghostJobId = "";

function sitePackManifest(name: string, urls: string[]) {
  const raw = {
    manifestVersion: 1,
    kind: "site-pack",
    name,
    description: "B8 分页与分码回归测试用网址包",
    version: "1.0.0",
    tags: ["测试"],
    payload: {
      categories: [{ title: "插件测试类目" }],
      sites: urls.map((url, i) => ({ url, title: `测试站点 ${i}`, category: "插件测试类目" })),
    },
  };
  const validated = validateAndCleanPluginManifest(raw as never);
  if (!validated.ok) throw new Error(`测试清单不合法：${validated.errors.join("; ")}`);
  return validated.manifest;
}

const rwGet = (url: string) =>
  app.inject({ method: "GET", url, headers: { authorization: `Bearer ${rwToken}` } });
const rwPost = (url: string, payload: unknown) =>
  app.inject({ method: "POST", url, payload, headers: { authorization: `Bearer ${rwToken}` } });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-plugin-url-health-b8-"));
  // 任务队列落盘位置：默认是仓库 data/audit-jobs.json，本文件改走临时目录，
  // 避免与其他测试文件共享任务记录（队列按进程缓存，写在建服务之前才生效）。
  process.env.NAVHUB_AUDIT_QUEUE_PATH = join(dir, "audit-jobs.json");
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "b8.db"),
    authRequired: true,
    bootstrapToken: BOOTSTRAP,
    adminToken: ADMIN_STATIC,
    identitySecret: SECRET,
    embedding: { enabled: false },
  } as never);
  ctx = await createContext(config);
  app = await buildServer(ctx);
  await app.ready();

  const rwMinted = await app.inject({
    method: "POST",
    url: "/api/tokens",
    payload: { name: "b8-rw", scopes: "read,write" },
    headers: { authorization: `Bearer ${BOOTSTRAP}` },
  });
  expect(rwMinted.statusCode).toBe(201);
  rwToken = rwMinted.json().token as string;

  await ctx.repo.createPlugin(
    {
      manifest: sitePackManifest("B8 已上架包", [...JOB_URLS]),
      slug: PUBLISHED_SLUG,
      status: "published",
      source: "seed",
      author: "B8 作者",
      ownerIdentity: "b8-owner",
    },
    { actor: "test", actorKind: "system" },
  );

  // 5 个已上架包任务（URL 各不相同，避免幂等去重合并成一个）。
  for (const url of JOB_URLS) {
    const enqueued = await rwPost("/api/plugins/url-health/jobs", { slug: PUBLISHED_SLUG, urls: [url] });
    expect(enqueued.statusCode).toBe(202);
    publishedJobIds.push(enqueued.json().id as string);
  }
  // 幽灵任务：所属插件根本不存在，供详情掩码分支用（列表里会被过滤掉）。
  // 第 33 轮 F5：enqueue API 已验插件存在且可见，幽灵 slug 经 API 入队
  // 按「插件不存在」404（下方断言）；幽灵任务仍可由「入队后插件被删」或
  // 历史数据产生，故夹具改走队列层直建，详情掩码断言语义不变。
  const ghostViaApi = await rwPost("/api/plugins/url-health/jobs", {
    slug: GHOST_SLUG,
    urls: ["https://b8-ghost.example.com/x"],
  });
  expect(ghostViaApi.statusCode).toBe(404);
  const { getAuditQueue } = await import("../src/audit-queue-service.ts");
  const ghost = await getAuditQueue(ctx.repo).enqueue({
    slug: GHOST_SLUG,
    urls: ["https://b8-ghost.example.com/x"],
  });
  ghostJobId = ghost.id;

  // 把 5 个已上架任务跑完（探活 example.com 即败，但整条 URL 探完即 finish → done），
  // 供「已完成取消 / 不可重试」的 409 分码用。P14-B 后体检任务落在 jobs 表，
  // 直接认领并调执行体跑完，不依赖 POST 的异步触发。
  const { PLUGIN_AUDIT_KIND, runPluginAuditJob } = await import("../src/audit-queue-service.ts");
  for (let i = 0; i < 20; i++) {
    const claimed = await ctx.repo.claimNextJob({ kinds: [PLUGIN_AUDIT_KIND] });
    if (!claimed) break;
    await runPluginAuditJob(ctx.repo, {
      jobId: claimed.id,
      runToken: claimed.runToken,
      shouldStop: () => false,
    }, claimed.payload);
    await ctx.repo.completeJob(claimed.id, null, { runToken: claimed.runToken });
  }
}, 120_000);

afterAll(async () => {
  // 等后台 worker 落盘停稳再删临时目录（与 A-1 文件同理：删早了 save 会抛未处理异常）。
  const { getAuditQueue } = await import("../src/audit-queue-service.ts");
  const queue = getAuditQueue(ctx.repo);
  const deadline = Date.now() + 60_000;
  for (;;) {
    const jobs = await queue.list();
    if (!jobs.some((j) => j.state === "running")) break;
    if (Date.now() > deadline) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  await new Promise((r) => setTimeout(r, 500));
  await app?.close();
  await ctx?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("B8：url-health 任务列表分页", () => {
  it("默认页：total 只计可见任务（幽灵任务不占名额），回 page/limit/total/totalPages/hasMore", async () => {
    const res = await rwGet("/api/plugins/url-health/jobs");
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      ok: boolean;
      items: Array<{ id: string; slug: string }>;
      page: number;
      limit: number;
      total: number;
      totalPages: number;
      hasMore: boolean;
    };
    expect(body.ok).toBe(true);
    expect(body.total).toBe(5);
    expect(body.page).toBe(1);
    expect(body.limit).toBe(20);
    expect(body.totalPages).toBe(1);
    expect(body.hasMore).toBe(false);
    expect(body.items).toHaveLength(5);
    expect(body.items.map((i) => i.slug)).toEqual(expect.arrayContaining([PUBLISHED_SLUG]));
    expect(body.items.some((i) => i.slug === GHOST_SLUG)).toBe(false);
    expect(new Set(body.items.map((i) => i.id))).toEqual(new Set(publishedJobIds));
  });

  it("翻页：page=2&limit=2 取中间页，page=3 取尾页 1 条，三页合起来恰好是全部 5 个任务", async () => {
    const seen = new Set<string>();
    for (const [page, expectedLen, expectedHasMore] of [
      [1, 2, true],
      [2, 2, true],
      [3, 1, false],
    ] as const) {
      const res = await rwGet(`/api/plugins/url-health/jobs?page=${page}&limit=2`);
      expect(res.statusCode).toBe(200);
      const body = res.json() as {
        items: Array<{ id: string }>;
        page: number;
        limit: number;
        total: number;
        totalPages: number;
        hasMore: boolean;
      };
      expect(body.page).toBe(page);
      expect(body.limit).toBe(2);
      expect(body.total).toBe(5);
      expect(body.totalPages).toBe(3);
      expect(body.hasMore).toBe(expectedHasMore);
      expect(body.items).toHaveLength(expectedLen);
      for (const item of body.items) seen.add(item.id);
    }
    expect(seen).toEqual(new Set(publishedJobIds));
  });

  it("空页：越界页返回 []（200），不 400；total 仍为 5", async () => {
    const res = await rwGet("/api/plugins/url-health/jobs?page=99&limit=2");
    expect(res.statusCode).toBe(200);
    const body = res.json() as { items: unknown[]; page: number; total: number; totalPages: number; hasMore: boolean };
    expect(body.items).toEqual([]);
    expect(body.page).toBe(99);
    expect(body.total).toBe(5);
    expect(body.totalPages).toBe(3);
    expect(body.hasMore).toBe(false);
  });

  it("limit 上限：limit=200 钳制为 100；非法 page/limit 钳制为默认值（不 400）", async () => {
    const clamped = await rwGet("/api/plugins/url-health/jobs?limit=200");
    expect(clamped.statusCode).toBe(200);
    const clampedBody = clamped.json() as { limit: number; items: unknown[]; total: number };
    expect(clampedBody.limit).toBe(100);
    expect(clampedBody.items).toHaveLength(5);
    expect(clampedBody.total).toBe(5);

    const invalid = await rwGet("/api/plugins/url-health/jobs?page=0&limit=0");
    expect(invalid.statusCode).toBe(200);
    const invalidBody = invalid.json() as { page: number; limit: number; items: unknown[] };
    expect(invalidBody.page).toBe(1);
    expect(invalidBody.limit).toBe(20);
    expect(invalidBody.items).toHaveLength(5);

    const nonNumeric = await rwGet("/api/plugins/url-health/jobs?page=abc&limit=xyz");
    expect(nonNumeric.statusCode).toBe(200);
    const nonNumericBody = nonNumeric.json() as { page: number; limit: number };
    expect(nonNumericBody.page).toBe(1);
    expect(nonNumericBody.limit).toBe(20);
  });
});

describe("B8：url-health 404 分码", () => {
  it("未知任务：详情 404 码为 URL_HEALTH_JOB_NOT_FOUND（error 与 code 同码，带 requestId）", async () => {
    const res = await rwGet("/api/plugins/url-health/jobs/b8-no-such-job");
    expect(res.statusCode).toBe(404);
    const body = res.json() as { ok: boolean; error: string; code: string; message: string; requestId?: string };
    expect(body.ok).toBe(false);
    expect(body.code).toBe("URL_HEALTH_JOB_NOT_FOUND");
    expect(body.error).toBe("URL_HEALTH_JOB_NOT_FOUND");
    expect(body.message).toBe("任务不存在");
    expect(typeof body.requestId).toBe("string");
  });

  it("未知插件：:slug/health、:slug/url-health、:slug/url-health/history 均为 PLUGIN_NOT_FOUND", async () => {
    for (const path of ["health", "url-health", "url-health/history"]) {
      const res = await rwGet(`/api/plugins/b8-no-such-plugin/${path}`);
      expect(res.statusCode).toBe(404);
      const body = res.json() as { ok: boolean; error: string; code: string; message: string };
      expect(body.ok).toBe(false);
      expect(body.code).toBe("PLUGIN_NOT_FOUND");
      expect(body.error).toBe("PLUGIN_NOT_FOUND");
      expect(body.message).toContain("b8-no-such-plugin");
    }
  });

  it("掩码：任务存在但所属插件已删（幽灵任务），详情仍为 URL_HEALTH_JOB_NOT_FOUND，不泄漏插件状态", async () => {
    const res = await rwGet(`/api/plugins/url-health/jobs/${ghostJobId}`);
    expect(res.statusCode).toBe(404);
    const body = res.json() as { error: string; code: string; message: string };
    expect(body.code).toBe("URL_HEALTH_JOB_NOT_FOUND");
    expect(body.error).toBe("URL_HEALTH_JOB_NOT_FOUND");
    expect(body.message).not.toContain(GHOST_SLUG);
  });

  it("取消/重试未知任务：404 码为 URL_HEALTH_JOB_NOT_FOUND", async () => {
    const cancel = await rwPost("/api/plugins/url-health/jobs/b8-no-such-job/cancel", {});
    expect(cancel.statusCode).toBe(404);
    expect((cancel.json() as { code: string }).code).toBe("URL_HEALTH_JOB_NOT_FOUND");
    const retry = await rwPost("/api/plugins/url-health/jobs/b8-no-such-job/retry", {});
    expect(retry.statusCode).toBe(404);
    expect((retry.json() as { code: string }).code).toBe("URL_HEALTH_JOB_NOT_FOUND");
  });

  it("已完成任务：取消 409 JOB_NOT_CANCELLABLE，重试 409 JOB_NOT_RETRYABLE", async () => {
    // beforeAll 已尝试把 5 个任务跑完；个别任务仍可能停在 pending——这里轮询补跑，
    // 直到至少一个任务 done（超过 30 秒仍无 done 说明执行体出问题，测试应失败）。
    const { getAuditQueue, PLUGIN_AUDIT_KIND, runPluginAuditJob } = await import("../src/audit-queue-service.ts");
    const queue = getAuditQueue(ctx.repo);
    let done: { id: string } | undefined;
    const deadline = Date.now() + 30_000;
    for (;;) {
      const jobs = await queue.list();
      done = jobs.find((j) => j.slug === PUBLISHED_SLUG && j.state === "done");
      if (done || Date.now() > deadline) break;
      const claimed = await ctx.repo.claimNextJob({ kinds: [PLUGIN_AUDIT_KIND] });
      if (claimed) {
        await runPluginAuditJob(ctx.repo, {
          jobId: claimed.id,
          runToken: claimed.runToken,
          shouldStop: () => false,
        }, claimed.payload);
        await ctx.repo.completeJob(claimed.id, null, { runToken: claimed.runToken });
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    expect(done).toBeDefined();
    const doneId = done!.id;

    const cancel = await rwPost(`/api/plugins/url-health/jobs/${doneId}/cancel`, {});
    expect(cancel.statusCode).toBe(409);
    const cancelBody = cancel.json() as { ok: boolean; error: string; code: string };
    expect(cancelBody.ok).toBe(false);
    expect(cancelBody.code).toBe("JOB_NOT_CANCELLABLE");
    expect(cancelBody.error).toBe("JOB_NOT_CANCELLABLE");

    const retry = await rwPost(`/api/plugins/url-health/jobs/${doneId}/retry`, {});
    expect(retry.statusCode).toBe(409);
    const retryBody = retry.json() as { ok: boolean; error: string; code: string };
    expect(retryBody.ok).toBe(false);
    expect(retryBody.code).toBe("JOB_NOT_RETRYABLE");
    expect(retryBody.error).toBe("JOB_NOT_RETRYABLE");
  }, 60_000);

  it("取消/重试仍可用：直接入队的新任务取消 200，再重试 200 回到 pending", async () => {
    // 直接入队不经过 POST，不触发 worker，任务稳定停在 pending，可断言取消成功。
    const { getAuditQueue } = await import("../src/audit-queue-service.ts");
    const queue = getAuditQueue(ctx.repo);
    const fresh = await queue.enqueue({ slug: PUBLISHED_SLUG, urls: ["https://b8-fresh.example.com/x"] });
    expect(fresh.state).toBe("pending");

    const cancel = await rwPost(`/api/plugins/url-health/jobs/${fresh.id}/cancel`, {});
    expect(cancel.statusCode).toBe(200);
    expect((cancel.json() as { state: string }).state).toBe("canceled");

    const retry = await rwPost(`/api/plugins/url-health/jobs/${fresh.id}/retry`, {});
    expect(retry.statusCode).toBe(200);
    expect((retry.json() as { state: string }).state).toBe("pending");
  }, 60_000);
});
