/**
 * 插件 URL 体检的异步任务路由（自 plugin-audit.ts 搬移，巨石棘轮 delta 归零）。
 *
 * 五条路由：POST /api/plugins/url-health/jobs 入队、GET /:id 查状态、
 * POST /:id/cancel、POST /:id/retry、GET 列表。任务落在 jobs 表
 * （kind=plugin_audit，P14-B），由 JobRunner 执行；入队/重试后 nudge
 * 本进程 Runner 立即消费，取消时对本地执行体发中止信号。
 *
 * 错误子码口径（与 plugin-audit.ts 的 PLUGIN_NOT_FOUND 同属 B8 分码）：
 *   - URL_HEALTH_JOB_NOT_FOUND：任务 id 查不到，或所属插件缺失/不可见
 *     （A-1 口径：不泄漏任务存在性，文案里也不带 slug）；
 *   - JOB_NOT_CANCELLABLE / JOB_NOT_RETRYABLE：任务存在但状态不允许
 *     取消/重试（409）。
 */
import type { FastifyInstance } from "fastify";
import type { AppContext } from "../context.ts";
import { getAuditQueue } from "../audit-queue-service.ts";
import { nudgeActiveJobRunner } from "../jobs/active-runner.ts";
import { requestJobAbort } from "../jobs.ts";
import { sendError } from "../error-envelope.ts";
import { safeDecodeParam } from "./shared.ts";
import { isPluginVisibleToCaller } from "./plugin-presentation.ts";

const URL_HEALTH_JOB_NOT_FOUND = "URL_HEALTH_JOB_NOT_FOUND"
const JOB_NOT_CANCELLABLE = "JOB_NOT_CANCELLABLE"
const JOB_NOT_RETRYABLE = "JOB_NOT_RETRYABLE"

/** 任务列表分页：默认页大小 20（与旧实现硬截 20 条对齐），单页最多 100 条 */
const URL_HEALTH_JOBS_DEFAULT_LIMIT = 20
const URL_HEALTH_JOBS_MAX_LIMIT = 100

/** page/limit 分页：page 从 1 开始；非法值钳制为默认值，不 400（与 parsePagination 同口径） */
function parseJobsPage(query: unknown): { page: number; limit: number } {
  const q = (query && typeof query === "object" ? query : {}) as Record<string, unknown>
  const rawPage = Number(q.page)
  const page = Number.isFinite(rawPage) ? Math.max(1, Math.trunc(rawPage)) : 1
  const rawLimit = Number(q.limit)
  const limit =
    Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(URL_HEALTH_JOBS_MAX_LIMIT, Math.trunc(rawLimit))
      : URL_HEALTH_JOBS_DEFAULT_LIMIT
  return { page, limit }
}

/**
 * 注册 url-health 任务路由。maxSample 是单次体检抽样上限（与同步体检
 * 路由共用同一上限，由 plugin-audit.ts 传入单源）。
 */
export function registerPluginAuditJobRoutes(app: FastifyInstance, ctx: AppContext, maxSample: number): void {
  app.post(
    /**
     * 异步体检任务：批量净网这类长任务不再绑在请求生命周期上。
     *
     * URL 列表由调用方给定（调用方本来就知道包里有啥），服务端只负责排队与执行；
     * 任务落在 jobs 表（kind=plugin_audit，P14-B），进程重启后从 cursor 继续，已测过的不会重测。
     */
    "/api/plugins/url-health/jobs",
    { config: { scope: "write", rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const body = (request.body ?? {}) as { slug?: unknown; urls?: unknown }
      const slug = typeof body.slug === "string" ? body.slug.trim() : ""
      const urls = Array.isArray(body.urls) ? body.urls.filter((u): u is string => typeof u === "string") : []
      if (!slug) return reply.code(400).send({ ok: false, error: "bad_request", message: "缺少 slug" })
      if (urls.length === 0) return reply.code(400).send({ ok: false, error: "bad_request", message: "urls 不能为空" })
      if (urls.length > maxSample) {
        return reply.code(400).send({ ok: false, error: "too_many_urls", message: `一次最多 ${maxSample} 条` })
      }
      // 可见性门禁（第 33 轮 F5，与 GET 详情同口径）：插件不存在或对调用方
      // 不可见（未上架且非作者/管理员）一律按「插件不存在」404，不泄漏存在性；
      // 不给不存在的 slug 排任务，免得任务行变成孤儿且列表侧恒不可见。
      const plugin = await ctx.repo.getPluginBySlug(slug)
      if (!plugin || !isPluginVisibleToCaller(ctx, request, plugin)) {
        return reply.code(404).send({ ok: false, error: "plugin_not_found", message: "插件不存在" })
      }
      const queue = getAuditQueue(ctx.repo)
      const job = await queue.enqueue({ slug, urls })
      // 不 await：任务由 JobRunner 在后台跑，客户端靠 GET /jobs/:id 轮询进度；
      // nudge 让 Runner 立即消费，不必等下一轮 tick
      nudgeActiveJobRunner()
      return reply.code(202).send({
        ok: true,
        id: job.id,
        slug: job.slug,
        state: job.state,
        total: job.progress.total,
        // true 表示命中在途任务：客户端拿到的仍是同一个 id，不必重复轮询逻辑
        deduplicated: job.deduplicated === true,
      })
    },
  )

  app.get(
    "/api/plugins/url-health/jobs/:id",
    { config: { scope: "read", rateLimit: { max: 120, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const params = request.params as { id?: string }
      const id = params.id ? safeDecodeParam(params.id) : ""
      if (!id) return reply.code(400).send({ ok: false, error: "bad_request", message: "缺少任务 id" })
      const queue = getAuditQueue(ctx.repo)
      const job = await queue.get(id)
      if (!job) return sendError(reply, 404, URL_HEALTH_JOB_NOT_FOUND, "任务不存在")
      // 可见性门禁（A-1 口径）：任务记录含完整 URL 清单，所属包未上架时仅作者/
      // 管理员可读；其余一律按「任务不存在」404，不泄漏 slug 与存在性。
      // 不用 denyNonPublishedPlugin：它的 404 文案带 slug，调用方只知道任务 id。
      // 插件缺失也落在这里：调用方只知道任务 id，分码到 PLUGIN_NOT_FOUND 会
      // 泄漏「该任务存在且其插件已删」，故刻意保持与未知任务同一码。
      const plugin = await ctx.repo.getPluginBySlug(job.slug)
      if (!plugin || !isPluginVisibleToCaller(ctx, request, plugin)) {
        return sendError(reply, 404, URL_HEALTH_JOB_NOT_FOUND, "任务不存在")
      }
      return { ok: true, job }
    },
  )

  app.post(
    "/api/plugins/url-health/jobs/:id/cancel",
    { config: { scope: "write", rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const params = request.params as { id?: string }
      const id = params.id ? safeDecodeParam(params.id) : ""
      const queue = getAuditQueue(ctx.repo)
      if (!id) return sendError(reply, 404, URL_HEALTH_JOB_NOT_FOUND, "任务不存在")
      const existing = await queue.get(id)
      if (!existing) return sendError(reply, 404, URL_HEALTH_JOB_NOT_FOUND, "任务不存在")
      // 可见性门禁（第 33 轮 F5，与 GET 详情同口径）：所属包对调用方不可见时
      // 按「任务不存在」404，持 write 凭据者也不能取消他人包的任务。
      const plugin = await ctx.repo.getPluginBySlug(existing.slug)
      if (!plugin || !isPluginVisibleToCaller(ctx, request, plugin)) {
        return sendError(reply, 404, URL_HEALTH_JOB_NOT_FOUND, "任务不存在")
      }
      if (existing.state === "done") {
        return sendError(reply, 409, JOB_NOT_CANCELLABLE, "任务已完成，不可取消")
      }
      const job = await queue.cancel(id)
      // 竞态：get 与 cancel 之间任务刚好跑完 → cancel 返回 null，按已完成处理。
      if (!job) return sendError(reply, 409, JOB_NOT_CANCELLABLE, "任务已完成，不可取消")
      // 任务可能正由本进程的 Runner 执行：库状态已标 cancelling，再中止本地执行体
      // 让它在下一批边界停手（别的实例在跑时靠心跳发现 cancelling 自行停手）
      requestJobAbort(job.id, "cancelled")
      return { ok: true, id: job.id, state: job.state }
    },
  )

  app.post(
    "/api/plugins/url-health/jobs/:id/retry",
    { config: { scope: "write", rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const params = request.params as { id?: string }
      const id = params.id ? safeDecodeParam(params.id) : ""
      const queue = getAuditQueue(ctx.repo)
      if (!id) return sendError(reply, 404, URL_HEALTH_JOB_NOT_FOUND, "任务不存在")
      const existing = await queue.get(id)
      if (!existing) return sendError(reply, 404, URL_HEALTH_JOB_NOT_FOUND, "任务不存在")
      // 可见性门禁（第 33 轮 F5，与 GET 详情同口径）：所属包对调用方不可见时
      // 按「任务不存在」404，持 write 凭据者也不能重试他人包的任务。
      const plugin = await ctx.repo.getPluginBySlug(existing.slug)
      if (!plugin || !isPluginVisibleToCaller(ctx, request, plugin)) {
        return sendError(reply, 404, URL_HEALTH_JOB_NOT_FOUND, "任务不存在")
      }
      const job = await queue.retry(id)
      if (!job) return sendError(reply, 409, JOB_NOT_RETRYABLE, "任务不可重试（已完成或超过轮次上限）")
      // 重试后立刻拉起消费（退避到期后认领），避免等下一次 tick
      nudgeActiveJobRunner()
      return { ok: true, id: job.id, state: job.state, cursor: job.progress.cursor }
    },
  )

  app.get(
    "/api/plugins/url-health/jobs",
    { config: { scope: "read", rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (request) => {
      const { page, limit } = parseJobsPage(request.query)
      const queue = getAuditQueue(ctx.repo)
      const jobs = await queue.list()
      // 可见性过滤（A-1 口径，与 url-health/summary 同口径）：只留调用方可见的
      // 包的任务；缺失/未上架包的任务按「不存在」处理，不泄漏存在性。
      // 先过滤再分页，免得不可见任务占掉可见任务的名额；total 只计可见任务。
      // P1-4A：批量取插件建 Map，消除逐任务 getPluginBySlug 的 N+1
      const pluginsBySlug = new Map(
        (await ctx.repo.getPluginsBySlugs(jobs.map((j) => j.slug))).map((p) => [p.slug, p]),
      )
      const visible: typeof jobs = []
      for (const j of jobs) {
        const plugin = pluginsBySlug.get(j.slug)
        if (plugin && isPluginVisibleToCaller(ctx, request, plugin)) visible.push(j)
      }
      const total = visible.length
      const totalPages = Math.max(1, Math.ceil(total / limit))
      const start = (page - 1) * limit
      // 越界页返回空 items（200），不 400：客户端翻到尾页之后无需特殊处理。
      const pageItems = visible.slice(start, start + limit)
      // 列表只回摘要：results 可能与 urls 同长（200 条），列出来会把响应撑大
      return {
        ok: true,
        items: pageItems.map((j) => ({
          id: j.id,
          slug: j.slug,
          state: j.state,
          progress: j.progress,
          createdAt: j.createdAt,
          updatedAt: j.updatedAt,
          attempt: j.attempt,
          // 退避到期时间：面板据此显示「将于 HH:mm 重试」，否则用户只看到 pending 干等
          nextRunAt: j.nextRunAt ?? null,
          ...(j.error ? { error: j.error } : {}),
        })),
        page,
        limit,
        total,
        totalPages,
        hasMore: start + pageItems.length < total,
      }
    },
  )
}
