/**
 * 任务域工具：入队 / 查询后台任务。
 * run_job 需要 admin（会触发全站扫描）；list_jobs 只需 read。
 */
import { validateJobPayload } from "@navhub/core";
import { ListJobsInput, RunJobInput, requireScope, type ToolContext } from "../tools.ts";
import { fail, ok, type Handler, type HandlerDeps } from "./shared.ts";

function safeParseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export const jobHandlers = {
// 入队后台任务：需 admin 权限；先校验任务参数，入队后审计并返回 jobId。
  async run_job(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    const { ctx } = deps;
    // run_job 需要 admin：它会触发全站扫描（健康巡检/重算/重建索引）
    requireScope(tc, "admin");
    const input = RunJobInput.parse(args ?? {});
    const payload = validateJobPayload(input.kind, input.payload);
    if (!payload.ok) {
      return fail("任务参数无效: " + payload.issues.map((issue) => `${issue.path.join(".") || "payload"}: ${issue.message}`).join("; "));
    }
    // plugin_audit 只有一个合法入队口（第 34 轮 R1）：专用面服务端组装
    // payload（防 results/progress 伪造）+ 逐包可见性门禁 + 幂等去重；
    // MCP 通用入队与 REST 通用面同口径拒绝并指路。
    if (input.kind === "plugin_audit") {
      return fail("插件体检任务请走 POST /api/plugins/url-health/jobs（带逐包可见性门禁与去重），MCP 通用入队不受理 plugin_audit");
    }
    const jobId = await ctx.repo.enqueueJob(input.kind, payload.payload);
    await ctx.repo.audit({ actor: tc.actor, actorKind: "mcp", action: "job.enqueue", target: jobId, diff: { kind: input.kind, payload: payload.payload } });
    return ok({ queued: true, jobId, kind: input.kind, note: "任务已入队，Runner 会在 30 秒内执行。用 list_jobs 工具（或 GET /api/jobs）查询执行状态。" });
  },

  /**
   * 查询任务队列。
   *
   * run_job 的返回里写着「查询执行状态」，此前那是唯一提示、且指向 REST 端点 ——
   * 对只接 MCP 的 Agent 来说够不着：它拿到 jobId 却没有任何办法确认任务跑没跑、为什么失败。
   * 这里补上同一能力的工具入口（只读，按创建时间倒序）。
   */
  async list_jobs(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    const { ctx } = deps;
    requireScope(tc, "read");
    const input = ListJobsInput.parse(args ?? {});
    const jobs = await ctx.repo.listJobs(input.status, input.limit);
    // plugin_audit 任务按逐包可见性过滤（第 34 轮 R1，与 REST 通用面
    // 同口径）：已上架包全可见；未上架仅作者（个人令牌 ownerIdentity）
    // 或 admin 可见；其余（含包缺失）不下发，免得 read 令牌借 MCP
    // 枚举未上架包的完整 URL 清单。
    const auditSlugs = [
      ...new Set(
        jobs
          .filter((j) => j.kind === "plugin_audit")
          .map((j) => {
            const p = typeof j.payload === "string" ? safeParseJson(j.payload) : j.payload;
            return p && typeof p === "object" && typeof (p as { slug?: unknown }).slug === "string"
              ? (p as { slug: string }).slug
              : "";
          })
          .filter(Boolean),
      ),
    ];
    const auditPlugins =
      auditSlugs.length > 0
        ? new Map((await ctx.repo.getPluginsBySlugs(auditSlugs)).map((p) => [p.slug, p]))
        : new Map();
    const visible = jobs.filter((j) => {
      if (j.kind !== "plugin_audit") return true;
      const p = typeof j.payload === "string" ? safeParseJson(j.payload) : j.payload;
      const slug =
        p && typeof p === "object" && typeof (p as { slug?: unknown }).slug === "string"
          ? (p as { slug: string }).slug
          : "";
      const plugin = slug ? auditPlugins.get(slug) : undefined;
      if (!plugin) return false;
      if (plugin.status === "published") return true;
      if (tc.has("admin")) return true;
      return Boolean(tc.ownerIdentity && plugin.ownerIdentity && tc.ownerIdentity === plugin.ownerIdentity);
    });
    return ok({ count: visible.length, jobs: visible });
  },
} satisfies Record<string, Handler>;
