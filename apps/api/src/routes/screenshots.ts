/**
 * 站点截图资产与采集管理路由（U-5）。
 *
 * 读面（公开）：GET /api/assets/screenshots/:file —— 与图标代理同口径的
 * 强缓存 + CSP sandbox + nosniff；文件名含内容哈希，换图必换名。
 * 写面（admin）：批量 worker 与站内任务共用的采集回写口——
 *   GET    /api/admin/screenshots/due          到期清单（采集入口）
 *   GET    /api/admin/screenshots/stats        覆盖统计
 *   POST   /api/admin/sites/:id/screenshot     上传真图（验收过才落盘写 key）
 *   POST   /api/admin/sites/:id/screenshot/failure  登记失败（不写 key）
 *   DELETE /api/admin/sites/:id/screenshot     清除截图（key+文件+登记）
 *
 * 上传走 JSON base64（单图上限 120KB → base64 约 160KB，远低于 body 上限），
 * 免去 multipart 解析面；验收失败回 422 且不落盘、不写 key、不登记成功。
 */
import type { FastifyPluginAsync } from "fastify";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { AppContext } from "../context.ts";
import {
  ScreenshotValidationError,
  deleteScreenshotAsset,
  readScreenshotAsset,
  screenshotFileNameFromKey,
  storeScreenshotAsset,
  validateScreenshotJpeg,
} from "../screenshots.ts";
import { badRequest, notFound } from "./shared.ts";

const ASSET_CSP_HEADER = "default-src 'none'; sandbox";

const UploadBody = z.object({
  // 上限只防滥用（约 1MB 原图）；真正的 120KB 体积验收在 validateScreenshotJpeg，
  // 超限图要走到 422 too_large 精确报错，而不是被参数校验吞成 400。
  imageBase64: z.string().min(1).max(1_400_000),
});

const FailureBody = z.object({
  error: z.string().min(1).max(500),
});

const DueQuery = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(50),
});

export const screenshotRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;
  const dir = ctx.config.screenshotDir;

  app.get(
    "/api/assets/screenshots/:file",
    { config: { scope: "public", rateLimit: { max: 600, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const file = (req.params as { file?: string }).file ?? "";
      const buf = await readScreenshotAsset(dir, file);
      if (!buf) return notFound(reply, "截图不存在");
      const etag = `W/"${createHash("md5").update(buf).digest("hex")}"`;
      if (req.headers["if-none-match"] === etag) {
        return reply
          .code(304)
          .header("Cache-Control", "public, max-age=604800, stale-while-revalidate=86400")
          .header("ETag", etag)
          .send();
      }
      return reply
        .header("Content-Type", "image/jpeg")
        .header("Cache-Control", "public, max-age=604800, stale-while-revalidate=86400")
        .header("Content-Security-Policy", ASSET_CSP_HEADER)
        .header("X-Content-Type-Options", "nosniff")
        .header("ETag", etag)
        .send(buf);
    },
  );

  app.get("/api/admin/screenshots/due", { config: { scope: "admin" } }, async (req, reply) => {
    const parsed = DueQuery.safeParse(req.query ?? {});
    if (!parsed.success) return badRequest(reply, "limit 无效", parsed.error.issues);
    const [items, stats] = await Promise.all([
      ctx.repo.listScreenshotDueSites({ limit: parsed.data.limit }),
      ctx.repo.screenshotStats(),
    ]);
    return { items, stats };
  });

  app.get("/api/admin/screenshots/stats", { config: { scope: "admin" } }, async () => {
    return ctx.repo.screenshotStats();
  });

  app.post("/api/admin/sites/:id/screenshot", { config: { scope: "admin" } }, async (req, reply) => {
    const id = (req.params as { id?: string }).id ?? "";
    const parsed = UploadBody.safeParse(req.body ?? {});
    if (!parsed.success) return badRequest(reply, "截图上传参数无效", parsed.error.issues);
    const site = await ctx.repo.getSite(id);
    if (!site) return notFound(reply, "站点不存在");

    let info;
    let buf: Buffer;
    try {
      buf = Buffer.from(parsed.data.imageBase64, "base64");
      info = validateScreenshotJpeg(buf);
    } catch (err) {
      if (err instanceof ScreenshotValidationError) {
        return reply.code(422).send({ ok: false, error: err.code, code: err.code, message: err.message });
      }
      throw err;
    }

    const previousFile = screenshotFileNameFromKey(site.screenshotKey ?? null);
    const { assetKey, fileName } = await storeScreenshotAsset(dir, id, buf);
    await ctx.repo.updateSite(id, { screenshotKey: assetKey });
    await ctx.repo.recordScreenshotSuccess(id, {
      assetKey,
      bytes: info.bytes,
      width: info.width,
      height: info.height,
    });
    if (previousFile && previousFile !== fileName) {
      await deleteScreenshotAsset(dir, previousFile);
    }
    return { ok: true, screenshotKey: assetKey, bytes: info.bytes, width: info.width, height: info.height };
  });

  app.post("/api/admin/sites/:id/screenshot/failure", { config: { scope: "admin" } }, async (req, reply) => {
    const id = (req.params as { id?: string }).id ?? "";
    const parsed = FailureBody.safeParse(req.body ?? {});
    if (!parsed.success) return badRequest(reply, "失败登记参数无效", parsed.error.issues);
    const site = await ctx.repo.getSite(id);
    if (!site) return notFound(reply, "站点不存在");
    await ctx.repo.recordScreenshotFailure(id, { error: parsed.data.error });
    const capture = await ctx.repo.getScreenshotCapture(id);
    return { ok: true, failures: capture?.failures ?? 0, attempts: capture?.attempts ?? 0 };
  });

  app.delete("/api/admin/sites/:id/screenshot", { config: { scope: "admin" } }, async (req, reply) => {
    const id = (req.params as { id?: string }).id ?? "";
    const site = await ctx.repo.getSite(id);
    if (!site) return notFound(reply, "站点不存在");
    const file = screenshotFileNameFromKey(site.screenshotKey ?? null);
    await ctx.repo.updateSite(id, { screenshotKey: null });
    await ctx.repo.deleteScreenshotCapture(id);
    if (file) await deleteScreenshotAsset(dir, file);
    return { ok: true };
  });
};
