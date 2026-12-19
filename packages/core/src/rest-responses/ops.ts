import { z } from "zod";

/* ------------------------------------------------------------------ *
 * 运维/存储管理面回执
 * ------------------------------------------------------------------ */

export const MaintenanceStatusResponse = z.looseObject({
  ok: z.boolean(),
  dialect: z.enum(["sqlite", "pg"]),
  integrity: z.string(),
  dbSizeBytes: z.number().nullable(),
  pageCount: z.number().optional(),
  pageSize: z.number().optional(),
  freePages: z.number().optional(),
  tableCounts: z.record(z.string(), z.number()),
});

export const MaintenanceActionResult = z.looseObject({
  ok: z.boolean(),
  tookMs: z.number(),
  message: z.string().optional(),
  skipped: z.boolean().optional(),
  logSize: z.number().optional(),
});

/**
 * GET /api/admin/maintenance/backups：定时全量备份状态（清单 + 现场 sha256 复核）。
 * 与 BackupStatus（scheduled-backup.task.ts）同形：verified 是请求时实算的，
 * 不是登记时的一次性结论；logicalEnabled/sink 如实申报双产出与 S3 sink 配置态
 * （sink.partial=true 表示半配置，备份将如实失败）；backups[].kind/logical* 只在
 * 双产出或 pre-restore 留底时出现，counts 是逻辑包体检出的类目/站点数。
 */
export const AdminMaintenanceBackupsResponse = z.looseObject({
  dir: z.string(),
  dialect: z.enum(["sqlite", "pg"]),
  effectiveIntervalMs: z.number(),
  keepDaily: z.number().int(),
  keepWeekly: z.number().int(),
  logicalEnabled: z.boolean(),
  sink: z.looseObject({
    type: z.enum(["local", "s3"]),
    configured: z.boolean(),
    partial: z.boolean(),
  }),
  backups: z.array(
    z.looseObject({
      file: z.string(),
      createdAt: z.number(),
      sizeBytes: z.number(),
      sha256: z.string(),
      integrity: z.string(),
      sites: z.number().int().optional(),
      kind: z.enum(["scheduled", "pre-restore"]).optional(),
      verified: z.boolean(),
      verifyReason: z.string().optional(),
      logicalFile: z.string().optional(),
      logicalVerified: z.boolean().optional(),
      logicalReason: z.string().optional(),
      counts: z.looseObject({ categories: z.number().int(), sites: z.number().int() }).optional(),
    }),
  ),
  lastBackupAt: z.number().nullable(),
  warnings: z.array(z.string()),
});

/**
 * POST /api/admin/maintenance/backups/restore：物理恢复暂存回执。
 * 与 StagedRestore（scheduled-backup.task.ts）同形：暂存成功恒为
 * staged/restartRequired 双 true，换文件在下次启动开库前执行；
 * sites 是目标快照体检出的站点数（体检未给出时缺省）。
 */
export const BackupRestoreStageResponse = z.object({
  staged: z.literal(true),
  restartRequired: z.literal(true),
  sourceFile: z.string(),
  safetyFile: z.string(),
  sha256: z.string(),
  sites: z.number().int().optional(),
});

/* ------------------------------------------------------------------ *
 * 链接巡检后台（A10）：坏站清单与可见性处置回执
 * ------------------------------------------------------------------ */

export const LinkHealthItem = z.looseObject({
  siteId: z.string(),
  title: z.string(),
  url: z.string(),
  categoryId: z.string(),
  status: z.string(),
  enabled: z.boolean(),
  consecutiveFailures: z.number(),
  lastCheckedAt: z.number().nullable(),
  httpStatus: z.number().nullable(),
  error: z.string().nullable(),
  errorKind: z.string(),
});

export const LinkHealthOverviewResponse = z.looseObject({
  ok: z.boolean(),
  summary: z.looseObject({
    totalSites: z.number(),
    checkedSites: z.number(),
    uncheckedSites: z.number(),
    coveragePct: z.number().nullable(),
    brokenCount: z.number(),
    failingCount: z.number(),
    failThreshold: z.number(),
    lastPatrolAt: z.number().nullable(),
  }),
  items: z.array(LinkHealthItem),
});

export const LinkHealthVisibilityResponse = z.looseObject({
  ok: z.boolean(),
  updated: z.number(),
  results: z.array(
    z.looseObject({
      siteId: z.string(),
      ok: z.boolean(),
      enabled: z.boolean().optional(),
      reason: z.string().optional(),
    }),
  ),
});

export const StorageWriteResponse = z.looseObject({
  ok: z.literal(true),
  note: z.string(),
  version: z.number().optional(),
});

export const StorageDeleteResponse = z.object({
  ok: z.literal(true),
  path: z.string(),
});

// R11 正规入口 POST /api/site/asset：服务端复验后自算 sha256 拼名，url/name 以此为准
export const SiteAssetUploadResponse = z.object({
  // ok 为现行成功字段；success 双写兼容旧客户端（废弃，下一大版本移除）
  ok: z.literal(true),
  success: z.literal(true),
  url: z.string(),
  name: z.string(),
  bytes: z.number(),
  mime: z.string(),
  kind: z.string(),
  sha256: z.string(),
  width: z.number().nullable(),
  height: z.number().nullable(),
});

const StorageAssetPayload = z.looseObject({
  references: z.array(z.string()),
  kind: z.string(),
  createdAt: z.number(),
  mime: z.string().nullable(),
  sha256: z.string().nullable(),
  width: z.number().nullable(),
  height: z.number().nullable(),
  path: z.string(),
  name: z.string(),
  bytes: z.number(),
  updatedAt: z.number(),
});

export const StorageAssetListResponse = z.object({
  assets: z.array(StorageAssetPayload),
  limit: z.number().int(),
});

/** POST /api/admin/audit/scan：自治巡检报告 */
export const SiteAuditScanResponse = z.looseObject({
  ok: z.literal(true),
  scanned: z.number().int(),
  summary: z.looseObject({
    scannedAt: z.number(),
    totalSites: z.number().int(),
    activeCount: z.number().int(),
    brokenCount: z.number().int(),
    healthScore: z.number().nullable(),
    issues: z.array(z.looseObject({ siteId: z.string(), url: z.string(), title: z.string() })),
  }),
});

/** POST /api/admin/audit/apply：采纳自愈建议 */
export const SiteAuditApplyResponse = z.looseObject({
  ok: z.literal(true),
  action: z.enum(["wayback", "replacement", "dismiss"]),
  siteId: z.string(),
});

/* ------------------------------------------------------------------ *
 * 管理台运维可视化（#988）：健康拓扑与任务流水线只读聚合
 * ------------------------------------------------------------------ */

const VisualExternalState = z.looseObject({
  state: z.enum(["ok", "issue", "unknown"]),
  note: z.string(),
  latencyMs: z.number().nullable(),
  errorRate: z.number().nullable(),
});

/** GET /api/admin/visual/health：DB/热榜/采集/AI 最近样本聚合，不含账号与载荷 */
export const AdminVisualHealthResponse = z.looseObject({
  sampledAt: z.number(),
  engine: z.enum(["SQLite", "PostgreSQL"]),
  db: VisualExternalState,
  hot: VisualExternalState,
  crawl: VisualExternalState,
  ai: VisualExternalState,
  audit: z
    .looseObject({
      totalLive: z.number(),
      activeCount: z.number(),
      brokenCount: z.number(),
      lastPatrolAt: z.number().nullable(),
    })
    .nullable(),
});

/** GET /api/admin/visual/jobs：队列状态泳道、真实耗时与失败下钻（站内路径） */
export const AdminVisualJobsResponse = z.looseObject({
  sampledAt: z.number(),
  sample: z.looseObject({ jobs: z.number(), crawl: z.number().nullable() }),
  capped: z.boolean(),
  groups: z.array(
    z.looseObject({
      key: z.string(),
      label: z.string(),
      queued: z.number(),
      running: z.number(),
      succeeded: z.number(),
      failed: z.number(),
    }),
  ),
  durations: z.array(z.looseObject({ group: z.string(), ms: z.number() })),
  failures: z.array(z.looseObject({ label: z.string(), href: z.string() })),
});
