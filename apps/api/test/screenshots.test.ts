/**
 * 站点截图管线（U-5）API 测试。
 *
 * 硬约束：
 *  - 上传真图（验收过）→ 落盘 + 写 screenshotKey + 资产可公开读回；
 *  - 超限/坏图 → 422，不落盘、不写 key、不登记成功；
 *  - 失败登记 → 只写登记表，screenshotKey 保持 null（真实占位）；
 *  - 删除 → key 清空、资产 404、登记行删除；
 *  - 任务：假采集器成功写 key、失败登记；未配置 CDP 时诚实跳过。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import {
  ScreenshotValidationError,
  parseJpegSize,
  validateScreenshotJpeg,
} from "../src/screenshots.ts";
import { handleScreenshotCapture } from "../src/jobs/tasks/screenshot-capture.task.ts";
import {
  ScreenshotDueResponse,
  ScreenshotFailureResponse,
  ScreenshotStatsResponse,
  ScreenshotUploadResponse,
} from "@navhub/core";

const BOOTSTRAP = "test-bootstrap-screenshots-0123456789abcdef";
const FIXTURES = join(import.meta.dirname, "fixtures");
const goodJpeg = readFileSync(join(FIXTURES, "screenshot-640x400.jpg"));
const oversizeJpeg = readFileSync(join(FIXTURES, "screenshot-oversize.jpg"));
const tinyJpeg = readFileSync(join(FIXTURES, "screenshot-tiny.jpg"));

const base = {
  mode: "lite" as const,
  embedding: {
    model: "Xenova/bge-small-zh-v1.5",
    endpoint: "https://hf-mirror.com",
    dtype: "q8",
    dim: 512,
    enabled: false,
  },
  llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
  fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
  corsOrigins: ["*"],
};

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
const adminHeaders = { authorization: "Bearer " + BOOTSTRAP };

async function seedSite(id: string): Promise<void> {
  await ctx.repo.createSiteWithId({
    id,
    url: `https://${id}.example.com/`,
    title: `站点 ${id}`,
    categoryId: "cat-1",
    status: "active",
  });
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-screenshots-"));
  ctx = await createContext(
    loadConfig({
      ...base,
      sqlitePath: join(dir, "shots.db"),
      screenshotDir: join(dir, "screenshots"),
      identitySecret: "test-secret-screenshots-0123456789",
      authRequired: true,
      bootstrapToken: BOOTSTRAP,
    }),
  );
  app = await buildServer(ctx);
  await ctx.repo.createCategory({ id: "cat-1", title: "测试分类" });
  await seedSite("shot-ok");
  await seedSite("shot-fail");
  await seedSite("shot-task");
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("截图验收 validateScreenshotJpeg", () => {
  it("真 JPEG 640×400 通过并报真实尺寸", () => {
    const info = validateScreenshotJpeg(goodJpeg);
    expect(info).toEqual({ width: 640, height: 400, bytes: goodJpeg.length });
    expect(parseJpegSize(goodJpeg)).toEqual({ width: 640, height: 400 });
  });

  it("超限图拒绝（too_large）", () => {
    expect(() => validateScreenshotJpeg(oversizeJpeg)).toThrowError(ScreenshotValidationError);
    try {
      validateScreenshotJpeg(oversizeJpeg);
    } catch (err) {
      expect((err as ScreenshotValidationError).code).toBe("too_large");
    }
  });

  it("截断假图拒绝（truncated）：只有帧头声明尺寸、无扫描数据", () => {
    // SOI + SOF0（640×400）共 21 字节：旧验收只看帧头会放行，落盘后还会删掉旧真图
    const headerOnly = Buffer.from([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x90, 0x02, 0x80,
      0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
    ]);
    expect(parseJpegSize(headerOnly)).toEqual({ width: 640, height: 400 });
    try {
      validateScreenshotJpeg(headerOnly);
      expect.unreachable();
    } catch (err) {
      expect((err as ScreenshotValidationError).code).toBe("truncated");
    }
    // 有 SOS 但缺 EOI（采集截断）同样拒绝
    const noEoi = goodJpeg.subarray(0, goodJpeg.length - 2);
    try {
      validateScreenshotJpeg(Buffer.from(noEoi));
      expect.unreachable();
    } catch (err) {
      expect((err as ScreenshotValidationError).code).toBe("truncated");
    }
  });

  it("过小图拒绝（bad_size）；非 JPEG 拒绝（not_jpeg）", () => {
    try {
      validateScreenshotJpeg(tinyJpeg);
      expect.unreachable();
    } catch (err) {
      expect((err as ScreenshotValidationError).code).toBe("bad_size");
    }
    try {
      validateScreenshotJpeg(Buffer.from("not an image"));
      expect.unreachable();
    } catch (err) {
      expect((err as ScreenshotValidationError).code).toBe("not_jpeg");
    }
  });
});

describe("截图路由", () => {
  it("上传真图 → 写 key → 资产公开读回同一字节；stats/due 同步", async () => {
    const up = await app.inject({
      method: "POST",
      url: "/api/admin/sites/shot-ok/screenshot",
      headers: adminHeaders,
      payload: { imageBase64: goodJpeg.toString("base64") },
    });
    expect(up.statusCode).toBe(200);
    const body = up.json() as { screenshotKey: string; bytes: number; width: number; height: number };
    expect(ScreenshotUploadResponse.safeParse(body).success).toBe(true);
    expect(body.screenshotKey).toMatch(/^\/api\/hub\/assets\/screenshots\/shot-ok-[0-9a-f]{8}\.jpg$/);
    expect(body.width).toBe(640);
    expect(body.height).toBe(400);

    const site = await ctx.repo.getSite("shot-ok");
    expect(site?.screenshotKey).toBe(body.screenshotKey);

    // 浏览器侧经 web /api/hub 代理转发到中枢 /api/assets/...；本测试直打中枢，剥掉代理前缀
    const asset = await app.inject({ method: "GET", url: body.screenshotKey.replace("/api/hub", "/api") });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers["content-type"]).toContain("image/jpeg");
    expect(Buffer.from(asset.rawPayload).equals(goodJpeg)).toBe(true);

    const stats = await app.inject({ method: "GET", url: "/api/admin/screenshots/stats", headers: adminHeaders });
    expect(ScreenshotStatsResponse.safeParse(stats.json()).success).toBe(true);
    expect(stats.json()).toMatchObject({ activeSites: 3, withScreenshot: 1, captureOk: 1 });
  });

  it("超限图上传 → 422 且不写 key、不登记成功", async () => {
    const up = await app.inject({
      method: "POST",
      url: "/api/admin/sites/shot-fail/screenshot",
      headers: adminHeaders,
      payload: { imageBase64: oversizeJpeg.toString("base64") },
    });
    expect(up.statusCode).toBe(422);
    const site = await ctx.repo.getSite("shot-fail");
    expect(site?.screenshotKey ?? null).toBeNull();
    expect(await ctx.repo.getScreenshotCapture("shot-fail")).toBeNull();
  });

  it("失败登记 → 只写登记表，key 保持 null；due 退避后才再出现", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/sites/shot-fail/screenshot/failure",
      headers: adminHeaders,
      payload: { error: "navigate: ERR_CONNECTION_RESET" },
    });
    expect(res.statusCode).toBe(200);
    expect(ScreenshotFailureResponse.safeParse(res.json()).success).toBe(true);
    expect(res.json()).toMatchObject({ ok: true, failures: 1, attempts: 1 });
    const site = await ctx.repo.getSite("shot-fail");
    expect(site?.screenshotKey ?? null).toBeNull();

    const due = await app.inject({ method: "GET", url: "/api/admin/screenshots/due?limit=50", headers: adminHeaders });
    expect(ScreenshotDueResponse.safeParse(due.json()).success).toBe(true);
    const dueBody = due.json() as { items: Array<{ id: string }> };
    expect(dueBody.items.map((i) => i.id)).toContain("shot-task");
    expect(dueBody.items.map((i) => i.id)).not.toContain("shot-fail");
    expect(dueBody.items.map((i) => i.id)).not.toContain("shot-ok");
  });

  it("资产不存在 404；路径穿越不读盘外文件", async () => {
    const missing = await app.inject({ method: "GET", url: "/api/hub/assets/screenshots/nope-12345678.jpg" });
    expect(missing.statusCode).toBe(404);
    const traversal = await app.inject({ method: "GET", url: "/api/hub/assets/screenshots/..%2Fshots.db" });
    expect(traversal.statusCode).toBe(404);
    // 收容断言（CodeQL 184）：编码变体与点段一律按不存在处理
    for (const evil of ["%2e%2e%2fshots.db", "a..jpg", "..%5Cshots.db", "%2Fetc%2Fpasswd"]) {
      const res = await app.inject({ method: "GET", url: `/api/hub/assets/screenshots/${evil}` });
      expect(res.statusCode, evil).toBe(404);
    }
  });

  it("删除截图 → key 清空、资产 404、登记行删除", async () => {
    const site = await ctx.repo.getSite("shot-ok");
    const key = site!.screenshotKey!;
    const del = await app.inject({ method: "DELETE", url: "/api/admin/sites/shot-ok/screenshot", headers: adminHeaders });
    expect(del.statusCode).toBe(200);
    expect((await ctx.repo.getSite("shot-ok"))?.screenshotKey ?? null).toBeNull();
    expect(await ctx.repo.getScreenshotCapture("shot-ok")).toBeNull();
    const asset = await app.inject({ method: "GET", url: key.replace("/api/hub", "/api") });
    expect(asset.statusCode).toBe(404);
  });

  it("无管理员凭据的写请求被拒", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/sites/shot-task/screenshot",
      payload: { imageBase64: goodJpeg.toString("base64") },
    });
    expect([401, 403]).toContain(res.statusCode);
    expect((await ctx.repo.getSite("shot-task"))?.screenshotKey ?? null).toBeNull();
  });
});

describe("screenshot_capture 任务", () => {
  const fakeRun = { shouldStop: () => false } as never;

  it("未配置 CDP 时诚实跳过（不写任何 key）", async () => {
    const result = await handleScreenshotCapture(ctx, {}, fakeRun, async () => {
      throw new Error("不应被调用");
    });
    expect(result).toEqual({ captured: 0, failed: 0, skipped: true });
  });

  it("配置 CDP 后：采集成功写 key、失败只登记", async () => {
    ctx.config.screenshotCdpUrl = "http://127.0.0.1:9";
    try {
      const result = await handleScreenshotCapture(ctx, { limit: 10 }, fakeRun, async ({ url }) => {
        if (url.includes("shot-task")) {
          return { buffer: goodJpeg, bytes: goodJpeg.length, width: 640, height: 400, finalUrl: url };
        }
        throw new Error("navigate: ERR_NAME_NOT_RESOLVED");
      });
      expect(result.captured).toBeGreaterThanOrEqual(1);
      const site = await ctx.repo.getSite("shot-task");
      expect(site?.screenshotKey).toMatch(/^\/api\/hub\/assets\/screenshots\/shot-task-[0-9a-f]{8}\.jpg$/);
      const asset = await app.inject({ method: "GET", url: site!.screenshotKey!.replace("/api/hub", "/api") });
      expect(asset.statusCode).toBe(200);
    } finally {
      ctx.config.screenshotCdpUrl = null;
    }
  });
});
