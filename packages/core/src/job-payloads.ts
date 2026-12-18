/**
 * 每类任务的 payload 契约。
 *
 * 为什么需要一张按 kind 分派的 schema：
 * `RunJobInput.payload` 是 `Record<string, unknown>`，任何拼写错误都会被静默忽略
 * （例如把 `olderThanDays` 写成 `olderThan`，purge_trash 会按默认 30 天照常执行）。
 * 对只读巡检这没关系；对 data_retention / purge_trash / backup_restore 这类
 * **会真删数据或恢复数据**的任务，「参数没生效但任务显示成功」是最危险的失败形态。
 *
 * 设计边界：
 *  - 只做声明式校验，不在这里执行任何 I/O；
 *  - 未知字段直接拒绝（.strict()），因为拼错字段名就是要挡住的场景；
 *  - 枚举与 `apps/api/src/jobs.ts` 的 JobKind 必须一一对应，
 *    由 `apps/api/test/job-payload-schema.test.ts` 的奇偶校验钉住。
 */
import { z } from "zod";

const SiteId = z.string().min(1).max(200);

export const JobPayloadSchemas = {
  health_check: z
    .object({
      siteId: SiteId.optional(),
      limit: z.number().int().min(1).max(5000).optional(),
    })
    .strict(),

  refetch_metadata: z
    .object({
      siteId: SiteId,
      llm: z.boolean().optional(),
    })
    .strict(),

  recompute_rank: z.object({}).strict(),

  reindex: z
    .object({
      siteId: SiteId.optional(),
      siteIds: z.array(SiteId).min(1).max(5000).optional(),
      targets: z.array(z.enum(["sites", "plugins"])).min(1).optional(),
      vectors: z.boolean().optional(),
    })
    .strict(),

  site_self_healing: z
    .object({
      siteId: SiteId.optional(),
      // sweep=true 时不带 siteId：每日兜底扫 broken 且无活跃提案的站点逐站入队
      sweep: z.boolean().optional(),
    })
    .strict()
    .refine((v) => Boolean(v.siteId) || v.sweep === true, {
      message: "site_self_healing 需要 siteId 或 sweep=true",
    }),

  token_audit: z
    .object({
      expiringDays: z.number().int().min(1).max(365).optional(),
      dormantDays: z.number().int().min(1).max(3650).optional(),
    })
    .strict(),

  purge_trash: z
    .object({
      olderThanDays: z.number().int().min(1).max(3650).optional(),
    })
    .strict(),

  taxonomy_audit: z
    .object({
      dryRun: z.boolean().optional(),
      siteLimit: z.number().int().min(1).max(20_000).optional(),
    })
    .strict(),

  data_retention: z
    .object({
      mode: z.enum(["cleanup", "rollup"]).optional(),
      apply: z.boolean().optional(),
      // 灰度范围：与 apps/api/src/jobs.ts 的 DataRetentionPayload.applyScope 同口径。
      // 缺省 = 全预演；telemetry = 仅副作用真删（主阶段仍 dry-run）；all = 显式全量。
      applyScope: z.enum(["telemetry", "all"]).optional(),
      maxDays: z.number().int().min(1).max(3650).optional(),
      maxGroups: z.number().int().min(1).max(1_000_000).optional(),
      maxScan: z.number().int().min(1).max(10_000_000).optional(),
      telemetryDays: z.number().int().min(1).max(3650).optional(),
    })
    .strict(),

  plugin_governance: z.object({}).strict(),

  plugin_url_health: z.object({}).strict(),

  plugin_seed_sync: z.object({}).strict(),

  plugin_tap_sync: z
    .object({
      tapId: z.string().min(1).max(200),
    })
    .strict(),

  user_data_audit: z.object({}).strict(),

  backup_restore: z
    .object({
      stagingPath: z.string().min(1).max(4096),
    })
    .strict(),

  scheduled_backup: z
    .object({
      // 备份目录覆盖：缺省走 NAVHUB_BACKUP_DIR → 库文件同目录 backups/
      dir: z.string().min(1).max(4096).optional(),
      keepDaily: z.number().int().min(0).max(365).optional(),
      keepWeekly: z.number().int().min(0).max(260).optional(),
      // 双产出逻辑冷备开关（P1-5 线C）：缺省走 NAVHUB_BACKUP_LOGICAL
      logical: z.boolean().optional(),
    })
    .strict(),

  hotlist_refresh: z.object({}).strict(),

  daily_brief: z.object({}).strict(),
  drama_update_check: z.object({}).strict(),
  drama_calendar_refresh: z.object({}).strict(),
  drama_rankings_refresh: z.object({}).strict(),
  drama_unified_refresh: z.object({}).strict(),

  mcp_audit_reconciliation: z
    .object({
      windowStart: z.number().int().min(0).optional(),
      windowEnd: z.number().int().min(0).optional(),
    })
    .strict(),

  // CTR 先验聚合无参数：窗口/半衰期是口径常量（store/search-ctr.ts），不开放调参
  search_ctr_aggregate: z.object({}).strict(),

  /**
   * 插件包 URL 体检（P14-B）：正常入队走 POST /api/plugins/url-health/jobs
   * （带 dedupe_key 去重）；这里的 schema 只为奇偶校验与手动入队兜底——
   * results/progress/attempt 是 handler 的续跑状态，手动入队可省略，
   * handler 会按空进度归一化。手动入队不去重（管理端专属面，已知取舍）。
   */
  plugin_audit: z
    .object({
      slug: z.string().min(1).max(200),
      urls: z.array(z.string().min(1).max(4096)).min(1).max(200),
      results: z
        .array(z.object({ kind: z.string().min(1), status: z.number().int().optional() }).strict().nullable())
        .optional(),
      progress: z
        .object({
          cursor: z.number().int().min(0),
          total: z.number().int().min(0),
          ok: z.number().int().min(0),
          blocked: z.number().int().min(0),
          suspicious: z.number().int().min(0),
          broken: z.number().int().min(0),
        })
        .strict()
        .optional(),
      attempt: z.number().int().min(0).optional(),
      idempotencyKey: z.string().min(1).max(128).optional(),
    })
    .strict(),

  favorite_ask_backfill: z
    .object({
      userId: z.string().min(1).max(256),
    })
    .strict(),

  /**
   * 采集执行器（P1-2 线A）：空 payload = 小时 tick（扫到期源 + 消费队列）。
   * sourceId 单源触发；maxTasks/maxSources 钳制单轮规模。
   * stats 是 handler 的进度落盘（updateJobPayloadProgress 写回），
   * 手动入队可省略；数值口径见 crawl-fetch.task.ts 的 CrawlFetchStats。
   */
  crawl_fetch: z
    .object({
      sourceId: z.string().min(1).max(200).optional(),
      maxTasks: z.number().int().min(1).max(10_000).optional(),
      maxSources: z.number().int().min(1).max(100).optional(),
      stats: z
        .record(z.string(), z.union([z.number(), z.boolean(), z.string()]))
        .optional(),
    })
    .strict(),

  screenshot_capture: z
    .object({
      siteId: SiteId.optional(),
      limit: z.number().int().min(1).max(5000).optional(),
    })
    .strict(),

  /** 订阅源每日增量同步（P14-C2）：无参数，遍历全部启用源逐个同步 */
  tap_sync: z.object({}).strict(),
  // 采集候选 AI 审核（shadow：只标注不放行）；批大小由审核策略决定，payload 不带参数
  crawl_moderate: z.object({}).strict(),
  // F2-01 收敛：crawl_sources 只保留手动排空存量任务，无参数
  crawl_sources: z.object({}).strict(),
} as const;

export type JobPayloadKind = keyof typeof JobPayloadSchemas;

export const JOB_PAYLOAD_KINDS = Object.keys(JobPayloadSchemas) as JobPayloadKind[];

export type JobPayloadValidation =
  | { ok: true; payload: Record<string, unknown> }
  | { ok: false; issues: z.ZodIssue[] };

/**
 * 校验并归一化入队参数。
 *
 * 返回归一化后的对象而不是原始输入：可选字段缺省时不出现在 payload 里，
 * 任务的默认值逻辑（`payload.limit ?? 50` 等）因此保持唯一来源。
 */
export function validateJobPayload(
  kind: string,
  payload: Record<string, unknown> | undefined,
): JobPayloadValidation {
  const schema = (JobPayloadSchemas as Record<string, z.ZodType>)[kind];
  if (!schema) {
    return {
      ok: false,
      issues: [
        {
          code: "custom",
          path: ["kind"],
          message: `未知任务类型: ${kind}`,
        } as z.ZodIssue,
      ],
    };
  }
  const parsed = schema.safeParse(payload ?? {});
  if (!parsed.success) return { ok: false, issues: parsed.error.issues };
  return { ok: true, payload: parsed.data as Record<string, unknown> };
}
