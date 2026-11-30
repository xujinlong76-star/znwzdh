/**
 * 视频采集任务（video_harvest，W4-05）。
 *
 * 归属（二选一已裁决：接进 JobKind）：
 *  - 调度归中枢：`DEFAULT_CRON_SCHEDULES` 每 6 小时一轮（与此前 GitHub Actions
 *    `video-harvest.yml` 的每 6 小时定时同频），`JobRunner.startCronTimer`
 *    到点入队；重试归中枢：`MAX_JOB_ATTEMPTS = 3` 指数退避（jobs.ts），
 *    409 撞锁（`harvest_in_progress`）同样走重试；
 *  - 执行仍在 web 端：采集实现、租约、写库全在 web 侧
 *   （`apps/web-overlay/src/lib/video-harvest-service.ts` 与
 *    `/api/cron/video-harvest`），api 不复制第二份采集逻辑；
 *    本任务只做「带密钥触发 + 结果记事件流」。
 *
 * 触发收敛（唯一自动触发 = 本 kind 的排期）：
 *  - `.github/workflows/video-harvest.yml` 的 schedule 已停用，只留
 *    workflow_dispatch 手动兜底；Vercel Cron / 宿主机 crontab 不再是触发方。
 *  - 前置：`NAVHUB_WEB_ORIGIN`（未设时退 `NAVHUB_SITE_URL`，与 workflow 同名）
 *    + `CRON_SECRET`（web 端 `requireCronSecret` 只认 `Authorization: Bearer`）。
 *    缺失时抛错走任务重试，不静默跳过——否则「采集停了」只会在缺档里被发现。
 *  - 部署前提：api 须以 `NAVHUB_JOBS_ENABLED != 0` 长期运行（main.ts 默认开启，
 *    单实例锁保证多副本只有一个在跑）；只跑 web、不跑 api 的部署没有本任务的调度。
 *
 * 手动触发：POST /api/jobs { "kind": "video_harvest", "payload": {} }
 * （scope write；payload 可选 dryRun / categoryId / mode，与 cron 路由同口径）。
 * 跑完后查事件流：events 表 kind='video_harvest' 的最新一行 meta 即本轮报告。
 */

import type { AppContext } from "../../context.ts";

/** 事件流里的 kind：与任务 kind 同名，方便按 kind 查最近一轮报告。 */
export const VIDEO_HARVEST_EVENT_KIND = "video_harvest";

/** 单轮触发超时：与 GitHub Actions 旧触发器的 --max-time 540s 同档，须小于任务预算 600s。 */
export const VIDEO_HARVEST_TRIGGER_TIMEOUT_MS = 540_000;

export interface VideoHarvestPayload {
  dryRun?: boolean;
  categoryId?: string;
  mode?: "hybrid" | "policy" | "autonomous";
}

export interface VideoHarvestTriggerDeps {
  fetchImpl?: typeof fetch;
  webOrigin?: string;
  cronSecret?: string;
  timeoutMs?: number;
}

export interface VideoHarvestSummary {
  httpStatus: number;
  mode: string;
  dryRun: boolean;
  added: number;
  replaced: number;
  degradedCount: number;
  indexNowSubmitted: number;
}

/**
 * 触发端点与密钥的来源（纯函数，便于单测）：
 * webOrigin 优先 `NAVHUB_WEB_ORIGIN`，退 `NAVHUB_SITE_URL`（与旧 workflow 同名）；
 * 密钥只认 `CRON_SECRET`（web 端 `requireCronSecret` 同款 fail-closed：未配即 503）。
 * 缺任一项即抛错——任务失败进重试与告警，而不是静默跳过。
 */
export function resolveVideoHarvestTrigger(deps: VideoHarvestTriggerDeps = {}): {
  webOrigin: string;
  cronSecret: string;
} {
  const webOrigin = (deps.webOrigin ?? process.env.NAVHUB_WEB_ORIGIN ?? process.env.NAVHUB_SITE_URL ?? "").trim();
  if (!webOrigin) {
    throw new Error(
      "[video-harvest] 未配置 web 端地址：请设置 NAVHUB_WEB_ORIGIN（或 NAVHUB_SITE_URL），任务无法触发采集",
    );
  }
  const cronSecret = (deps.cronSecret ?? process.env.CRON_SECRET ?? "").trim();
  if (!cronSecret) {
    throw new Error("[video-harvest] 未配置 CRON_SECRET：web 端 cron 路由会 fail-closed 返回 503，任务无法触发采集");
  }
  return { webOrigin, cronSecret };
}

/**
 * 触发一轮采集：POST web 端 `/api/cron/video-harvest`（与旧 workflow 同款调用）。
 * 非 200 即抛错走 JobRunner 重试；409 撞锁同样抛错（`harvest_in_progress`，可重试）。
 * 成功时只取报告里的计数进事件流，不把整份报告写库。
 */
export async function triggerVideoHarvest(
  payload: VideoHarvestPayload = {},
  deps: VideoHarvestTriggerDeps = {},
): Promise<VideoHarvestSummary> {
  const { webOrigin, cronSecret } = resolveVideoHarvestTrigger(deps);
  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.timeoutMs ?? VIDEO_HARVEST_TRIGGER_TIMEOUT_MS;
  const query = new URLSearchParams();
  if (payload.dryRun === true) query.set("dryRun", "true");
  if (payload.categoryId) query.set("categoryId", payload.categoryId);
  if (payload.mode) query.set("mode", payload.mode);
  const qs = query.toString();
  const url = `${webOrigin.replace(/\/+$/, "")}/api/cron/video-harvest${qs ? `?${qs}` : ""}`;
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${cronSecret}`, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Error(`[video-harvest] 触发采集失败（${url}）：${error instanceof Error ? error.message : String(error)}`);
  }
  if (res.status !== 200) {
    throw new Error(`[video-harvest] 采集端点返回 HTTP ${res.status}（期望 200），本轮走任务重试`);
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new Error("[video-harvest] 采集端点返回了非 JSON 响应，无法确认本轮结果，本轮走任务重试");
  }
  const report = (body as { report?: Record<string, unknown> } | null)?.report ?? {};
  const degraded = report["degradedKeywords"];
  return {
    httpStatus: res.status,
    mode: typeof (body as { mode?: unknown }).mode === "string" ? (body as { mode: string }).mode : (payload.mode ?? "hybrid"),
    dryRun: (body as { dryRun?: unknown }).dryRun === true,
    added: typeof report["totalAddedCount"] === "number" ? report["totalAddedCount"] : 0,
    replaced: typeof report["totalReplacedCount"] === "number" ? report["totalReplacedCount"] : 0,
    degradedCount: Array.isArray(degraded) ? degraded.length : 0,
    indexNowSubmitted:
      typeof (body as { indexNowSubmitted?: unknown }).indexNowSubmitted === "number"
        ? (body as { indexNowSubmitted: number }).indexNowSubmitted
        : 0,
  };
}

export async function handleVideoHarvest(
  ctx: AppContext,
  payload: VideoHarvestPayload = {},
  deps: VideoHarvestTriggerDeps = {},
): Promise<void> {
  const summary = await triggerVideoHarvest(payload, deps);
  await ctx.repo
    .recordEvent(VIDEO_HARVEST_EVENT_KIND, {
      meta: {
        mode: summary.mode,
        dryRun: summary.dryRun,
        added: summary.added,
        replaced: summary.replaced,
        degraded: summary.degradedCount,
        indexNowSubmitted: summary.indexNowSubmitted,
      },
    })
    .catch(() => {
      // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
    });
}
