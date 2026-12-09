import { z } from "zod";

export const AdminAiPricesResponse = z.looseObject({
  prices: z.array(
    z.looseObject({
      model: z.string(),
      /** 输入价（¥/1K tokens） */
      promptPer1kRmb: z.number(),
      /** 输出价（¥/1K tokens） */
      completionPer1kRmb: z.number(),
      updatedAt: z.number(),
    }),
  ),
  /** 旧版单一价（¥/1K，输入输出同价）：单价簿没命中的模型才回落到它；无回落值时为 null */
  legacyUnitPriceRmb: z.number().nullable(),
});

/** 快讯单条结构（W355） */
export const NewsItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  summary: z.string(),
  sourceUrl: z.string().nullable(),
  publishedAt: z.number(),
  tags: z.array(z.string()),
  status: z.enum(["pending", "approved", "rejected"]),
  derivedFrom: z.string().nullable(),
  siteIds: z.array(z.string()),
});

export const NewsListResponse = z.object({
  ok: z.literal(true),
  degraded: z.string().nullable(),
  total: z.number().int().nonnegative(),
  items: z.array(NewsItemSchema),
});

export const NewsDetailResponse = z.object({
  ok: z.literal(true),
  item: NewsItemSchema,
});

export const NewsCreateResponse = z.object({
  ok: z.literal(true),
  item: NewsItemSchema,
});

export const NewsReviewResponse = z.object({
  ok: z.literal(true),
  item: NewsItemSchema.nullable(),
  note: z.string().optional(),
});

/**
 * better-auth 会话读取（GET /api/auth-nh/session，DS1204-B9 补绑）：
 * 已登录返回 {session, user}，未登录走 401 错误包络（不在本契约内）。
 * 字段由 better-auth 决定，只钉死前端消费的核心字段，其余 loose 透传。
 */
export const AuthSessionResponse = z.looseObject({
  session: z.looseObject({
    id: z.string(),
    userId: z.string(),
    expiresAt: z.string(),
  }),
  user: z.looseObject({
    id: z.string(),
    name: z.string(),
    email: z.string(),
    emailVerified: z.boolean(),
  }),
});

export const ScreenshotUploadResponse = z.looseObject({
  ok: z.literal(true),
  screenshotKey: z.string(),
  bytes: z.number(),
  width: z.number(),
  height: z.number(),
});

export const ScreenshotFailureResponse = z.looseObject({
  ok: z.literal(true),
  failures: z.number(),
  attempts: z.number(),
});

export const ScreenshotStatsResponse = z.looseObject({
  activeSites: z.number(),
  withScreenshot: z.number(),
  captureOk: z.number(),
  captureFailed: z.number(),
  dueNow: z.number(),
});

export const ScreenshotDueResponse = z.looseObject({
  items: z.array(
    z.looseObject({
      id: z.string(),
      url: z.string(),
      title: z.string(),
      attempts: z.number(),
      failures: z.number(),
      refresh: z.boolean(),
    }),
  ),
  stats: ScreenshotStatsResponse,
});

/**
 * GET /api/sites/{id}/decision：详情页决策数据（五件套 + 热度信号）。
 * 全部真实数据：价格=facets.pricing 受控词（未标注回 null）、
 * 名次=分类内与公开列表同序、收藏量=真实计数、趋势=health_checks
 * 历史（不足 3 次回 null）。null 都是「无数据明说」，不是故障。
 */
export const SiteDecisionResponse = z.looseObject({
  pricing: z
    .looseObject({ value: z.string(), label: z.string() })
    .nullable(),
  categoryRank: z
    .looseObject({
      rank: z.number().int(),
      total: z.number().int(),
      percentile: z.number().nullable(),
    })
    .nullable(),
  favoritesCount: z.number().int(),
  health: z.looseObject({
    ok: z.boolean().nullable(),
    httpStatus: z.number().int().nullable(),
    latencyMs: z.number().nullable(),
    lastCheckedAt: z.number().nullable(),
    checks: z.number().int(),
    okRate: z.number().nullable(),
    trend: z.enum(["stable", "flaky", "down"]).nullable(),
  }),
  screenshotKey: z.string().nullable(),
  visitCount: z.number().int(),
});

/**
 * POST /api/sites/decision-batch：批量卡片信号（首页/分类卡回填）。
 * 每站只含卡面三信号（价格/名次分位/健康趋势），口径与单站 decision
 * 逐字一致；不可见/不存在的 id 不在 signals 里出现。
 */
export const SiteCardSignal = z.looseObject({
  pricing: z
    .looseObject({ value: z.string(), label: z.string() })
    .nullable(),
  categoryRank: z
    .looseObject({
      rank: z.number().int(),
      total: z.number().int(),
      percentile: z.number().nullable(),
    })
    .nullable(),
  health: z.looseObject({
    ok: z.boolean().nullable(),
    lastCheckedAt: z.number().nullable(),
    checks: z.number().int(),
    okRate: z.number().nullable(),
    trend: z.enum(["stable", "flaky", "down"]).nullable(),
  }),
});

export const SiteDecisionBatchResponse = z.looseObject({
  signals: z.record(z.string(), SiteCardSignal),
});

export const ImportHealthProbeResultPayload = z.looseObject({
  id: z.string(),
  url: z.string(),
  state: z.enum([
    "accessible",
    "dead",
    "suspect-bot",
    "suspect-parked",
    "suspect-soft404",
    "suspect-thin",
    "anomaly",
    "unchecked",
  ]),
  httpStatus: z.number().nullable(),
  latencyMs: z.number().nullable(),
  checkedAt: z.number().nullable(),
  reason: z.string(),
});

export const ImportHealthProbeResponse = z.looseObject({
  ok: z.boolean(),
  received: z.number(),
  probed: z.number(),
  privateSkipped: z.number(),
  results: z.array(ImportHealthProbeResultPayload),
  summary: z.looseObject({
    received: z.number(),
    probed: z.number(),
    privateSkipped: z.number(),
    accessible: z.number(),
    dead: z.number(),
    suspect: z.number(),
    bot: z.number(),
    unchecked: z.number(),
  }),
});

/**
 * POST /api/vault/import-sync：导入 E2EE 加密信封同步成功回执。
 * 409 冲突回执不走本契约（ErrorResponse + current/conflictSnapshotId，见路由）。
 */
export const ImportVaultSyncResponse = z.looseObject({
  ok: z.literal(true),
  revision: z.number().int().describe("保存后的新 revision（后端强制 +1）"),
  updatedAt: z.number().int(),
  envelopeVersion: z.number().int().describe("信封版本（v2 = 2），与同步 revision 是两回事"),
});

export const ImportVaultEnvelopeSchema = z.looseObject({
  version: z.literal(2),
  cipherTextBase64: z.string(),
  ivHex: z.string(),
  itemCount: z.number().int(),
  updatedAt: z.number().int(),
  dekAlg: z.literal("AES-256-GCM"),
  kdf: z.object({
    name: z.literal("PBKDF2"),
    hash: z.literal("SHA-256"),
    iterations: z.number().int(),
  }),
  wrappedDek: z.object({
    password: z.object({
      saltHex: z.string(),
      ivHex: z.string(),
      cipherTextBase64: z.string(),
    }),
    recovery: z.object({
      saltHex: z.string(),
      ivHex: z.string(),
      cipherTextBase64: z.string(),
    }),
  }),
});

/**
 * GET /api/vault/import-sync：拉取当前导入信封成功回执。
 * 无信封/已墓碑不走本契约（404 + code IMPORT_VAULT_CLEARED，见路由）。
 */
export const ImportVaultSyncGetResponse = z.looseObject({
  ok: z.literal(true),
  envelope: ImportVaultEnvelopeSchema.describe("当前导入信封（EncryptedVaultEnvelope v2 全量 JSON）"),
  revision: z.number().int().describe("同步 revision（后端乐观并发计数，与信封版本是两回事）"),
  envelopeVersion: z.number().int().describe("信封版本（v2 = 2）"),
  updatedAt: z.number().int(),
});

/** 场景生成（POST /api/scenes/generate）：AI 生成或本地降级生成的场景包。 */
export const SceneGenerateResponse = z.looseObject({
  ok: z.literal(true),
  mode: z.enum(["ai", "local"]),
  degraded: z.enum(["unconfigured", "quota", "error"]).nullable(),
  scene: z.looseObject({
    id: z.string(),
    title: z.string(),
    description: z.string(),
    intro: z.string(),
    steps: z.array(
      z.looseObject({
        label: z.string(),
        queries: z.array(z.string()),
        sites: z.array(
          z.looseObject({
            siteId: z.string(),
            title: z.string(),
            url: z.string(),
            description: z.string().nullable(),
            categoryId: z.string(),
            reason: z.string(),
          }),
        ),
      }),
    ),
    siteCount: z.number(),
    updatedAt: z.number().nullable(),
    generated: z.literal(true),
  }),
  notice: z.string(),
});

/** 场景投稿单条形状（创建回执与「我的投稿」共用）。 */
export const SceneSubmissionPayload = z.looseObject({
  id: z.string(),
  identity: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  steps: z.array(z.string()),
  sceneId: z.string().nullable(),
  status: z.string(),
  xpAwarded: z.number(),
  createdAt: z.number(),
});

/** 场景投稿创建（POST /api/scenes/submissions）。 */
export const SceneSubmissionCreateResponse = z.looseObject({
  ok: z.literal(true),
  submission: SceneSubmissionPayload,
  xp: z.looseObject({
    awarded: z.number(),
    total: z.number(),
  }),
});

/** 我的场景投稿（GET /api/scenes/submissions/mine）。 */
export const SceneSubmissionsMineResponse = z.looseObject({
  ok: z.literal(true),
  identity: z.string(),
  items: z.array(SceneSubmissionPayload),
  xpTotal: z.number(),
});
