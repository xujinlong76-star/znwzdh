/**
 * 站点截图采集任务（screenshot_capture，U-5）。
 *
 * 职责：按到期口径（store.listScreenshotDueSites）逐站截首屏图，
 * 成功落盘资产 + 写 sites.screenshot_key + 登记；失败只登记
 * （退避重试），绝不写假 key。详情槽因此逐步从「暂无截图」
 * 变成真图，无图站保持真实占位。
 *
 * 采集需要真实浏览器：本任务连 config.screenshotCdpUrl 指向的
 * CDP 端点（电脑恢复后由常驻 Chrome 提供）。未配置端点时诚实
 * 跳过整轮（记日志、任务正常结束）——批量首采走
 * scripts/screenshot-capture.mjs（自带拉起浏览器），不假报完成。
 *
 * 节奏：每天一轮、每轮最多 100 站（DEFAULT_CRON_SCHEDULES）。
 * 6,689 站首采约 67 轮补齐；90 天 TTL 稳态约 74 站/天，100 的
 * 配额留有余量给失败重试。
 */
import type { AppContext } from "../../context.ts";
import type { JobRunHandle } from "../../jobs.ts";
import { captureSiteScreenshot, type CaptureResult } from "../../screenshot-capture.ts";
import {
  deleteScreenshotAsset,
  screenshotFileNameFromKey,
  storeScreenshotAsset,
} from "../../screenshots.ts";

export interface ScreenshotCapturePayload {
  siteId?: string;
  limit?: number;
}

export type ScreenshotCapturer = (input: {
  cdpUrl: string;
  url: string;
  allowPrivate: boolean;
}) => Promise<CaptureResult>;

const DEFAULT_LIMIT = 100;
const CONCURRENCY = 2;

export async function handleScreenshotCapture(
  ctx: AppContext,
  payload: ScreenshotCapturePayload,
  run: JobRunHandle,
  capturer: ScreenshotCapturer = (input) =>
    captureSiteScreenshot({ cdpUrl: input.cdpUrl, url: input.url, allowPrivate: input.allowPrivate }),
): Promise<{ captured: number; failed: number; skipped: boolean }> {
  const cdpUrl = ctx.config.screenshotCdpUrl;
  if (!cdpUrl) {
    console.info("[screenshot_capture] 未配置 NAVHUB_SCREENSHOT_CDP_URL，本轮跳过（批量采集走 scripts/screenshot-capture.mjs）");
    return { captured: 0, failed: 0, skipped: true };
  }
  const dir = ctx.config.screenshotDir;
  const allowPrivate = ctx.config.screenshotAllowPrivate;

  let targets: Array<{ id: string; url: string }>;
  if (payload.siteId) {
    const site = await ctx.repo.getSite(payload.siteId);
    targets = site && site.status === "active" ? [{ id: site.id, url: site.url }] : [];
  } else {
    const due = await ctx.repo.listScreenshotDueSites({ limit: payload.limit ?? DEFAULT_LIMIT });
    targets = due.map((d) => ({ id: d.id, url: d.url }));
  }

  let captured = 0;
  let failed = 0;
  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (cursor < targets.length) {
      if (run.shouldStop()) return;
      const target = targets[cursor++]!;
      try {
        const shot = await capturer({ cdpUrl, url: target.url, allowPrivate });
        const site = await ctx.repo.getSite(target.id);
        const previousFile = screenshotFileNameFromKey(site?.screenshotKey ?? null);
        const { assetKey, fileName } = await storeScreenshotAsset(dir, target.id, shot.buffer);
        await ctx.repo.updateSite(target.id, { screenshotKey: assetKey });
        await ctx.repo.recordScreenshotSuccess(target.id, {
          assetKey,
          bytes: shot.bytes,
          width: shot.width,
          height: shot.height,
        });
        if (previousFile && previousFile !== fileName) {
          await deleteScreenshotAsset(dir, previousFile);
        }
        captured += 1;
      } catch (err) {
        failed += 1;
        const message = err instanceof Error ? err.message : String(err);
        await ctx.repo.recordScreenshotFailure(target.id, { error: message }).catch(() => {
          // 登记失败也不能让整轮崩：原错误已计入 failed，登记异常只影响退避精度
        });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, targets.length) }, () => worker()));
  console.info(`[screenshot_capture] 本轮完成：成功 ${captured}，失败 ${failed}，目标 ${targets.length}`);
  return { captured, failed, skipped: false };
}
