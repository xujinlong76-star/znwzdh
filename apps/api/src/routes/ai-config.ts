/**
 * AI 模型配置路由（管理端系统级 + 用户级个人配置）。
 *
 * - 管理端：读/写/重置系统默认模型 + 连通性测试（scope: admin）
 * - 用户端：读/写/删除个人模型 + 连通性测试（按身份隔离，不暴露他人配置）
 *
 * 密钥任何情况下都不回显明文；写操作失败时只透出可读原因，不抛出内部堆栈。
 */
import type { FastifyPluginAsync, FastifyReply } from "fastify";
import { LlmError, parseLlmJsonObject, type ChatMessage } from "@navhub/ai";
import { callLlm, INTERACTIVE_LLM_BUDGET_MS } from "../llm-usage.ts";
import { z } from "zod";
import {
  LlmProviderInputSchema,
  SystemLlmConfigInputSchema,
  deleteUserLlmConfig,
  getLlmCostUnitPriceRmb,
  getSystemLlmConfigView,
  getUserLlmConfigView,
  llmProviderReady,
  resetSystemLlmConfig,
  resolveLlm,
  rotateSystemLlmKey,
  saveSystemLlmConfig,
  saveUserLlmConfig,
  testLlmProvider,
} from "../llm-config.ts";
import {
  validatePluginManifestWithCatalog,
  summarizePluginManifest,
  BUILTIN_WIDGET_CATALOG,
  WIDGET_TYPE_NAMES,
  validateCanvasWidgets,
} from "@navhub/core";
import { canvasQualitySummary } from "@navhub/store";
import { identityTrusted, requestIdentityOf, unauthorized, forbidden, resolveCanonicalIdentity, userDomainWriteAllowed } from "./shared.ts";
import { replyQuotaBlocked, reserveLlmQuota, settleLlmQuota } from "../llm-quota.ts";
import type { AppContext } from "../context.ts";
import { sendError } from "../error-envelope.ts";
import { parseModelJson } from "../model-json.ts";

// 注册 AI 配置路由：系统 / 用户 LLM 配置、价格、画布生成等（admin 与用户域）
export const aiConfigRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  /**
   * 统一把 SSRF/配置类失败转成 400（其余异常交给全局兜底）。
   * 「受保护网段」拦截单独翻译成人话并给出自救路径（A7）：校验本身不动，
   * 只改报错文案——用户看到底层原文只会以为是本站坏了。
   * scope=system（管理端）：可勾选表单开关或设环境变量放行；
   * scope=user（个人配置）：写死不允许内网，只能改用公网地址。
   */
  function replyLlmError(
    reply: FastifyReply,
    err: unknown,
    scope: "system" | "user" = "system",
  ): ReturnType<typeof sendError> {
    if (err instanceof LlmError) {
      if (err.code === "ssrf" && (err.message.includes("受保护网段") || err.message.includes("受保护地址"))) {
        const hint =
          scope === "user"
            ? "个人配置出于安全原因不支持内网/受保护网段的接口地址，只能填写公网可访问的地址（例如 https://api.example.com/v1）。如需连接本地模型，请联系站点管理员在系统配置中开启。"
            : "这个地址解析到了内网/受保护网段，默认被安全策略拦截（防 SSRF）。如果这是你自己的本地模型服务（如 Ollama），请在配置表单勾选「允许内网接口地址（本地 Ollama 等）」后重试，或在服务端设置环境变量 NAVHUB_LLM_ALLOW_PRIVATE=true。";
        return sendError(reply, 400, err.code, `${hint}（原始信息：${err.message}）`);
      }
      return sendError(reply, 400, err.code, err.message);
    }
    throw err;
  }

  /* ------------------------------ 管理端 ------------------------------ */

  app.get("/api/admin/ai/config", { config: { scope: "admin" } }, async () => {
    const config = await getSystemLlmConfigView(ctx);
    const resolved = await resolveLlm(ctx);
    return {
      config,
      effective: {
        source: resolved.source,
        model: resolved.provider.model,
        hasApiKey: Boolean(resolved.provider.apiKey),
      },
    };
  });

  app.put("/api/admin/ai/config", { config: { scope: "admin" } }, async (req, reply) => {
    const body = SystemLlmConfigInputSchema.safeParse(req.body ?? {});
    if (!body.success) {
      return sendError(reply, 400, undefined, "参数无效", body.error.issues);
    }
    try {
      const config = await saveSystemLlmConfig(ctx, body.data, req.auth.actor, req.ip);
      return { config };
    } catch (err) {
      return replyLlmError(reply, err);
    }
  });

  app.post("/api/admin/ai/config/reset", { config: { scope: "admin" } }, async (req) => {
    const config = await resetSystemLlmConfig(ctx, req.auth.actor, req.ip);
    return { config };
  });

  /**
   * 轮换系统模型密钥（M19）：只换密钥，不动其它配置。
   *
   * 密钥泄露/交接后必须能换钥而不改模型与端点；此前只能整表重填（baseUrl 与
   * model 都是必填），换钥顺带改了配置还容易把超时、思考开关等字段写回默认值。
   * fallbackId 指定备用池条目时只轮换那一条的密钥。
   */
  app.post(
    "/api/admin/ai/config/rotate-key",
    { config: { scope: "admin", rateLimit: { max: 5, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const body = z
        .object({
          apiKey: z.string().trim().min(1).max(512),
          fallbackId: z.string().max(64).optional(),
        })
        .safeParse(req.body ?? {});
      if (!body.success) {
        return sendError(reply, 400, undefined, "参数无效", body.error.issues);
      }
      try {
        const config = await rotateSystemLlmKey(ctx, body.data, req.auth.actor, req.ip);
        return { config };
      } catch (err) {
        return replyLlmError(reply, err);
      }
    },
  );

  app.post(
    "/api/admin/ai/config/test",
    { config: { scope: "admin", rateLimit: { max: 5, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const body = SystemLlmConfigInputSchema.safeParse(req.body ?? {});
      if (!body.success) {
        return sendError(reply, 400, undefined, "参数无效", body.error.issues);
      }
      try {
        // identity=null；testLlmProvider 不再回退任何已存密钥（凭据外带 P0 修复）
        const result = await testLlmProvider(ctx, body.data, null);
        return { result };
      } catch (err) {
        return replyLlmError(reply, err);
      }
    },
  );

  /* ---------------------- AI 效能与 Token 遥测大盘 ---------------------- */

  app.get("/api/admin/ai/observability", { config: { scope: "admin" } }, async (req) => {
    const q = (req.query ?? {}) as Record<string, string>;
    const windowDays = q.window === "7d" ? 7 : q.window === "30d" ? 30 : 1;
    // 区间上界取查询开始的那一瞬间：聚合要扫全表，若不固定 until，请求返回前新落库的
    // 调用会只进总额、不进任何时间分桶，大盘尾部凭空少一段。
    const now = Date.now();
    const since = now - windowDays * 24 * 3600 * 1000;

    const agg = await ctx.repo.aggregateLlmUsage({ since, until: now });
    const recent = await ctx.repo.listRecentLlmUsage(20);

    const SCENARIO_NAMES: Record<string, string> = {
      ai_chat: "AI Web Copilot 对话",
      copilot: "智能导航伴侣对话",
      ai_canvas_generate: "自然语言工作台规划生成",
      canvas: "自然语言工作台规划生成",
      ai_config_test: "模型连通性探测",
      plugin_generate: "AI 插件工坊生成",
      plugin_audit: "插件合规审理",
      enrich: "站点智能元数据富化",
      health_audit: "站点自治健康巡检",
      job_enrich: "后台元数据批量刷新",
    };

    const byScenario = agg.byScenario.map((sc) => ({
      scenario: sc.scenario,
      name: (Object.hasOwn(SCENARIO_NAMES, sc.scenario) ? SCENARIO_NAMES[sc.scenario] : undefined) || sc.scenario,
      count: sc.count,
      tokens: sc.tokens,
      avgLatencyMs: sc.avgLatencyMs,
      errorCalls: sc.errorCalls,
      // 分场景成本：快照缺失的场景是 null，不是 0
      costRmb: sc.costRmb,
      pricedCalls: sc.pricedCalls,
    }));

    const hourlyTrend = agg.hourly.map((h) => ({
      time: `${String(h.hour).padStart(2, "0")}:00`,
      calls: h.calls,
      tokens: h.tokens,
      latencyMs: h.avgLatencyMs,
    }));

    const recentLogs = recent.map((r) => ({
      id: `ai-log-${r.id}`,
      timestamp: r.createdAt,
      scenario: r.scenario,
      model: r.model,
      source: r.source,
      latencyMs: r.latencyMs,
      tokens: r.promptTokens + r.completionTokens,
      promptTokens: r.promptTokens,
      completionTokens: r.completionTokens,
      status: r.ok ? ("success" as const) : ("error" as const),
      error: r.errorCode || undefined,
      thinking: r.thinking,
    }));

    const resolved = await resolveLlm(ctx);
    // 单价必须由运维者显式给出（管理端配置优先，其次环境变量）：以前这里硬编码
    // 0.001 元/1K token，既不是任何厂商的报价，也不区分 prompt/completion，
    // 等于在运维面板上放假账。
    const unitPrice = await getLlmCostUnitPriceRmb(ctx);
    /**
     * 成本两档口径：
     *   - snapshot：调用时按「分模型单价簿」快照折算的真实合计（首选）；
     *   - legacy：没有快照时，用旧版单一价 × 全部 token 的近似估算（兼容既有部署，
     *     不区分输入输出，只可作为量级参考）。
     * 两档都没有就是 null——UI 显示「未配置」，绝不折算成 ¥0。
     */
    const legacyCostRmb =
      unitPrice > 0 ? Number(((agg.totalTokens / 1000) * unitPrice).toFixed(4)) : null;
    const estimatedCostRmb =
      agg.totalCostRmb !== null ? Number(agg.totalCostRmb.toFixed(4)) : legacyCostRmb;
    const costSource: "snapshot" | "legacy" | "none" =
      agg.totalCostRmb !== null ? "snapshot" : legacyCostRmb !== null ? "legacy" : "none";
    // 画布生成质量（首过率）：来自 canvas_generate 事件，与成本同窗口
    const canvasQuality = await canvasQualitySummary(ctx.repo, windowDays);

    // 额度闸门：三档里只有「无身份合池」与「运维 key」能整体计量，
    // 单身份档是按人分别限的，聚合出一个总数没有意义 → used 留 null。
    const quotaSince = now - 24 * 3600 * 1000;
    const [systemPool, anonymousPool] = await Promise.all([
      ctx.repo.sumLlmUsage({ since: quotaSince, excludeUserSource: true }),
      ctx.repo.sumLlmUsage({ since: quotaSince, identity: null }),
    ]);
    const qc = ctx.config.llmQuota;

    return {
      window: `${windowDays}d`,
      hasData: agg.totalCalls > 0,
      totalCalls: agg.totalCalls,
      successCalls: agg.successCalls,
      errorCalls: agg.errorCalls,
      // 零调用时成功率/延迟无意义记 null，不显 0%/0ms
      successRate: agg.successRate ?? null,
      avgLatencyMs: agg.avgLatencyMs ?? null,
      p95LatencyMs: agg.p95LatencyMs ?? null,
      totalTokens: agg.totalTokens,
      promptTokens: agg.promptTokens,
      completionTokens: agg.completionTokens,
      thinkingCalls: agg.thinkingCalls,
      estimatedCostRmb,
      costUnitPriceRmb: unitPrice > 0 ? unitPrice : null,
      costSource,
      /** 成本覆盖率：有多少调用带单价快照、覆盖了多少 token。分母为 0 时 rate=null */
      costCoverage: {
        totalCalls: agg.totalCalls,
        pricedCalls: agg.pricedCalls,
        unpricedCalls: agg.unpricedCalls,
        totalTokens: agg.totalTokens,
        pricedTokens: agg.pricedTokens,
      },
      canvasQuality,
      activeModel: resolved.provider.model?.trim() || null,
      quota: {
        windowHours: 24,
        identity: {
          calls: { limit: qc.identityDailyCalls, used: null },
          tokens: { limit: qc.identityDailyTokens, used: null },
        },
        anonymous: {
          calls: { limit: qc.anonymousDailyCalls, used: anonymousPool.calls },
          tokens: { limit: qc.anonymousDailyTokens, used: anonymousPool.tokens },
        },
        system: {
          calls: { limit: qc.systemDailyCalls, used: systemPool.calls },
          tokens: { limit: qc.systemDailyTokens, used: systemPool.tokens },
        },
      },
      byScenario,
      byModel: agg.byModel,
      hourlyTrend,
      /**
       * 按本地自然日 × 模型分桶：日堆叠柱 + 累计花费线的数据源。
       * costRmb 为 null 表示当天没有带价快照的调用——「未知」不折成 0。
       */
      dailyTrend: agg.daily.map((d) => ({
        day: d.day,
        calls: d.calls,
        tokens: d.tokens,
        errorCalls: d.errorCalls,
        costRmb: d.costRmb,
        pricedCalls: d.pricedCalls,
        models: d.byModel,
      })),
      /** 明细样本被截断时日柱与窗口合计对不上，界面必须如实标注 */
      truncated: agg.truncated,
      recentLogs,
    };
  });

  /* ---------------------- 分模型单价簿（成本折算的唯一真源） ---------------------- */

  const PriceBookBody = z.object({
    items: z
      .array(
        z.object({
          model: z.string().trim().min(1, "模型名不能为空").max(120, "模型名最长 120 字符"),
          promptPer1kRmb: z.number().finite().min(0).max(10_000),
          completionPer1kRmb: z.number().finite().min(0).max(10_000),
        }),
      )
      .max(200, "单价簿最多 200 个模型"),
  });

  app.get("/api/admin/ai/prices", { config: { scope: "admin" } }, async () => {
    const [prices, legacy] = await Promise.all([
      ctx.repo.listLlmModelPrices(),
      getLlmCostUnitPriceRmb(ctx),
    ]);
    return {
      prices,
      /** 旧版单一价（¥/1K，输入输出同价）：单价簿没命中的模型才回落到它 */
      legacyUnitPriceRmb: legacy > 0 ? legacy : null,
    };
  });

  app.put("/api/admin/ai/prices", { config: { scope: "admin" } }, async (req, reply) => {
    const body = PriceBookBody.safeParse(req.body ?? {});
    if (!body.success) {
      return sendError(reply, 400, undefined, "参数无效", body.error.issues);
    }
    // 保存前先规范化（trim + 去重后者胜），审计与实际落库看到同一份清单
    const normalized = new Map<string, { model: string; promptPer1kRmb: number; completionPer1kRmb: number }>();
    for (const item of body.data.items) {
      normalized.set(item.model.trim(), {
        model: item.model.trim(),
        promptPer1kRmb: item.promptPer1kRmb,
        completionPer1kRmb: item.completionPer1kRmb,
      });
    }
    const items = [...normalized.values()];
    const saved = await ctx.repo.replaceLlmModelPrices(items);
    await ctx.repo.audit({
      actor: req.auth.actor,
      action: "ai.prices.update",
      target: "llm_model_prices",
      // 审计只记规模与模型名，价格本身不是敏感信息但全量快照会快速膨胀
      diff: { count: saved, models: items.slice(0, 50).map((i) => i.model) },
      ip: req.ip,
    });
    return { prices: await ctx.repo.listLlmModelPrices() };
  });

  /* ------------------------------ 用户端 ------------------------------ */

  app.get("/api/user/ai/config", { config: { scope: "public" } }, async (req, reply) => {
    const identity = requestIdentityOf(req as never);
    if (!identity) {
      return sendError(reply, 400, undefined, "缺少 userId 或 anonId");
    }
    if (!identityTrusted(ctx, req as never)) return unauthorized(reply, "需要 Bearer token");
    return { config: await getUserLlmConfigView(ctx, identity) };
  });

  app.put("/api/user/ai/config", { config: { scope: "public" } }, async (req, reply) => {
    const identity = requestIdentityOf(req as never);
    if (!identity) {
      return sendError(reply, 400, undefined, "缺少 userId 或 anonId");
    }
    if (!identityTrusted(ctx, req as never)) return unauthorized(reply, "需要 Bearer token");
    if (!userDomainWriteAllowed(req as never, "write")) return forbidden(reply, "当前令牌为只读，无法保存个人 AI 配置");

    const body = LlmProviderInputSchema.safeParse(req.body ?? {});
    if (!body.success) {
      return sendError(reply, 400, undefined, "参数无效", body.error.issues);
    }
    try {
      const config = await saveUserLlmConfig(ctx, identity, body.data, req.ip);
      return { config };
    } catch (err) {
      return replyLlmError(reply, err, "user");
    }
  });

  app.delete("/api/user/ai/config", { config: { scope: "public" } }, async (req, reply) => {
    const identity = requestIdentityOf(req as never);
    if (!identity) {
      return sendError(reply, 400, undefined, "缺少 userId 或 anonId");
    }
    if (!identityTrusted(ctx, req as never)) return unauthorized(reply, "需要 Bearer token");
    if (!userDomainWriteAllowed(req as never, "write")) return forbidden(reply, "当前令牌为只读，无法删除个人 AI 配置");
    const config = await deleteUserLlmConfig(ctx, identity, req.ip);
    return { config };
  });

  app.post(
    "/api/user/ai/config/test",
    { config: { scope: "public", rateLimit: { max: 5, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const identity = requestIdentityOf(req as never);
      if (!identity) {
        return sendError(reply, 400, undefined, "缺少 userId 或 anonId");
      }
      if (!identityTrusted(ctx, req as never)) return unauthorized(reply, "需要 Bearer token");

      const body = LlmProviderInputSchema.safeParse(req.body ?? {});
      if (!body.success) {
        return sendError(reply, 400, undefined, "参数无效", body.error.issues);
      }
      try {
        const result = await testLlmProvider(ctx, { ...body.data, allowPrivateNetwork: false }, identity);
        return { result };
      } catch (err) {
        return replyLlmError(reply, err, "user");
      }
    },
  );

  /* ---------------------------- 个人试聊 ---------------------------- */

  /**
   * 个人 AI 对话：按解析链选用模型（个人 → 系统 → 环境），主模型失败自动走备用池。
   * 只接受 user/assistant 消息（不允许客户端注入 system 指令），限流 10 次/分钟。
   */
  const ChatBody = z.object({
    messages: z
      .array(
        z.object({
          role: z.enum(["user", "assistant"]),
          content: z.string().min(1).max(8000),
        }),
      )
      .min(1)
      .max(20),
    maxTokens: z.number().int().min(16).max(1024).optional(),
    thinking: z.boolean().optional(),
    context: z
      .object({
        activeTab: z.string().max(100).optional(),
        categories: z.array(z.string().max(100)).max(30).optional(),
      })
      .optional(),
  });

  app.post(
    "/api/user/ai/chat",
    { config: { scope: "public", rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const identity = requestIdentityOf(req as never);
      if (!identity) {
        return sendError(reply, 400, undefined, "缺少 userId 或 anonId");
      }
      if (!identityTrusted(ctx, req as never)) return unauthorized(reply, "需要 Bearer token");
      if (!userDomainWriteAllowed(req as never, "write")) return forbidden(reply, "当前令牌为只读，无法调用个人 AI 对话");

      const body = ChatBody.safeParse(req.body ?? {});
      if (!body.success) {
        return sendError(reply, 400, undefined, "参数无效", body.error.issues);
      }

      // 额度闸门放在 resolveLlm 之后：这时才确定「花的是谁的 key」。
      // 用户自带 key 的调用不该占运维者预算，预留侧的 source 必须与用量侧
      // （recordLlmUsage 写的 resolved.source）同口径，否则系统档会被凭空吃紧。
      const resolved = await resolveLlm(ctx, identity);
      if (!llmProviderReady(resolved.provider)) {
        return sendError(reply, 400, "config", "尚未配置可用的模型密钥");
      }

      const quota = await reserveLlmQuota(ctx, identity, { source: resolved.source });
      if (!quota.ok) return replyQuotaBlocked(reply, quota.error);

      // 组装消息：安全注入系统角色指引（客户端无法伪造 system 角色）
      const systemPromptParts = [
        "你是一名高效的个人生产力与导航专家（山羊胡 Web Copilot）。你的任务是协助用户管理收藏、规划工作台、推荐优质技术工具与回答日常问题。",
        "请使用条理清晰、友好且专业的中文回答，重要链接和工具名称请加粗或使用 Markdown 格式。",
      ];
      if (body.data.context?.categories?.length) {
        systemPromptParts.push(
          `用户现有的导航分类包含：${body.data.context.categories
            .slice(0, 15)
            .map((c) => c.replace(/[\r\n]/g, " "))
            .join("、")}`,
        );
      }
      if (body.data.context?.activeTab) {
        systemPromptParts.push(
          `用户当前所在界面为：${body.data.context.activeTab.replace(/[\r\n]/g, " ")}`,
        );
      }

      const messages = [
        { role: "system" as const, content: systemPromptParts.join("\n") },
        ...body.data.messages,
      ];

      try {
        const result = await callLlm(ctx, resolved, {
          scenario: "ai_chat",
          identity,
          messages,
          maxTokens: body.data.maxTokens ?? 512,
          thinking: body.data.thinking,
          // 交互式对话与 copilot 同一口径：含备用池轮换在内的总等待有上限
          deadlineAt: Date.now() + INTERACTIVE_LLM_BUDGET_MS,
        });

        return {
          reply: result.content,
          reasoningContent: result.reasoningContent,
          model: result.model,
          source: resolved.source,
          usage: result.usage,
          latencyMs: result.latencyMs,
        };
      } catch (err) {
        const lastError = err instanceof LlmError ? err : null;
        return sendError(reply, 502, lastError?.code ?? "network", "模型调用失败", err instanceof Error ? err.message : "未知错误");
      } finally {
        // 无论成功、模型报错还是超时，本次预留都在此交还；不结算就要等 TTL 才放开，
        // 而那段时间恰好是并发判定要用的（异常路径漏结算 = 闸门自己掐住自己的额度）。
        await settleLlmQuota(ctx, quota.hold);
      }
    },
  );

  /* ---------------------------- AI 画布规划生成 ---------------------------- */

  const CanvasGenerateBody = z.object({
    prompt: z.string().min(1).max(500),
    categories: z.array(z.string().max(100)).max(30).optional(),
  });

  /**
   * 合法模块类型、每类型的跨度上下限、每类型的 config 字段形态，全部由 core 的模块目录派生
   * （提示词与校验共用同一份目录，见 validateCanvasWidgets）。
   *
   * 此前这里手写了一份 14 项清单，其中 6 项（clock / notes / metrics / trending /
   * weather / iframe）是早已改名的旧标识，而前端真正认识的 trending-radar、
   * markdown-notes、system-metrics、weather-clock、iframe-embed、clock-pomodoro、
   * live-api、declarative-widget 全部缺失。模型按提示词里的旧名输出后，
   * 卡片会被静默丢掉——用户只看到「AI 生成的排版比规划的少几张」，没有任何错误线索。
   * 现在非法类型与每一处被改动的字段都进 issues 台账，由前端如实展示。
   */
  function widgetCatalogPromptLines(): string[] {
    return Object.values(BUILTIN_WIDGET_CATALOG).map((meta) => {
      const span = `建议 colSpan ${meta.minColSpan}~${meta.maxColSpan}、rowSpan ${meta.minRowSpan}~${meta.maxRowSpan}`;
      const schema = meta.configSchema ?? [];
      if (schema.length === 0) {
        return `  - ${meta.type}：${meta.title}。${meta.description}${span}，无需配置（config 传 {}）。`;
      }
      const config = schema
        .map((item) => `${item.key}（${item.label}${item.description ? `：${item.description}` : ""}）`)
        .join("；");
      return `  - ${meta.type}：${meta.title}。${meta.description}${span}，配置字段 ${config}。`;
    });
  }

  /**
   * 调用大模型并解析 JSON 对象：
   * 1. 先用容错解析器提取并修复常见格式瑕疵（`<think>` 块、未闭合代码块、注释、尾随逗号、字符串内换行等）；
   * 2. 若仍失败（如完整 prose 或严重截断），自动以 `temperature: 0`、`thinking: false` 重试一次，
   *    并在兜底阶段尝试截断补全，最大限度避免「模型返回的 JSON 解析失败」。
   */
  async function callLlmAndParseJson(
    resolved: Awaited<ReturnType<typeof resolveLlm>>,
    opts: {
      scenario: "canvas" | "plugin_generate";
      identity: string;
      messages: ChatMessage[];
      maxTokens: number;
      temperature: number;
      thinking?: boolean;
      timeoutMs: number;
    },
  ): Promise<{ parsed: Record<string, any>; result: Awaited<ReturnType<typeof callLlm>> }> {
    let firstResult: Awaited<ReturnType<typeof callLlm>>;
    try {
      firstResult = await callLlm(ctx, resolved, {
        scenario: opts.scenario,
        identity: opts.identity,
        messages: opts.messages,
        maxTokens: opts.maxTokens,
        temperature: opts.temperature,
        json: true,
        thinking: opts.thinking,
        timeoutMs: opts.timeoutMs,
      });
    } catch (err) {
      // 深度思考开启但首轮超时时，自动降级为关闭思考的极速重试一次，避免长推理卡死整次生成
      if (opts.thinking === true && err instanceof LlmError && err.code === "timeout") {
        const fastResult = await callLlm(ctx, resolved, {
          scenario: opts.scenario,
          identity: opts.identity,
          messages: opts.messages,
          maxTokens: Math.max(opts.maxTokens, 4096),
          temperature: 0,
          json: true,
          thinking: false,
          timeoutMs: 45_000,
        });
        const fastParsed = parseLlmJsonObject(fastResult.content, { allowTruncatedRepair: true });
        if (fastParsed) {
          return { parsed: fastParsed, result: fastResult };
        }
        throw new LlmError("invalid_response", "模型返回的 JSON 解析失败", 200, fastResult.content.trim().slice(0, 400));
      }
      throw err;
    }

    const firstParsed = parseLlmJsonObject(firstResult.content, { allowTruncatedRepair: false });
    if (firstParsed) {
      return { parsed: firstParsed, result: firstResult };
    }

    // 二次纠偏重试：关闭 thinking 防止推理段耗尽 token 或混入标签，温度归零并强调纯 JSON 输出
    let retryResult: Awaited<ReturnType<typeof callLlm>> | null = null;
    try {
      retryResult = await callLlm(ctx, resolved, {
        scenario: opts.scenario,
        identity: opts.identity,
        messages: [
          ...opts.messages,
          {
            role: "user",
            content:
              "你上一次返回的内容未能解析为合法 JSON 对象。请不要输出任何思考过程、解释文字或注释，仅输出单个严格合法的 JSON 对象（直接以 { 开头，以 } 结尾），并保持描述精炼以避免输出截断。",
          },
        ],
        maxTokens: Math.max(opts.maxTokens, 4096),
        temperature: 0,
        json: true,
        thinking: false,
        timeoutMs: 45_000,
      });

      const retryParsed = parseLlmJsonObject(retryResult.content, { allowTruncatedRepair: true });
      if (retryParsed) {
        return { parsed: retryParsed, result: retryResult };
      }
    } catch {
      // 重试网络/超时异常时，尝试用截断修复兜底首次输出，若仍不行再报错
    }

    const rescuedFirst = parseLlmJsonObject(firstResult.content, { allowTruncatedRepair: true });
    if (rescuedFirst) {
      return { parsed: rescuedFirst, result: firstResult };
    }

    const preview = (retryResult?.content || firstResult.content || "").trim().slice(0, 400);
    throw new LlmError("invalid_response", "模型返回的 JSON 解析失败", 200, preview);
  }

  app.post(
    "/api/user/ai/canvas/generate",
    { config: { scope: "public", rateLimit: { max: 5, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const identity = requestIdentityOf(req as never);
      if (!identity) {
        return sendError(reply, 400, undefined, "缺少 userId 或 anonId");
      }
      if (!identityTrusted(ctx, req as never)) return unauthorized(reply, "需要 Bearer token");
      if (!userDomainWriteAllowed(req as never, "write")) return forbidden(reply, "当前令牌为只读，无法生成画布");

      const body = CanvasGenerateBody.safeParse(req.body ?? {});
      if (!body.success) {
        return sendError(reply, 400, undefined, "参数无效", body.error.issues);
      }

      // 额度闸门放在 resolveLlm 之后：这时才确定「花的是谁的 key」。
      // 用户自带 key 的调用不该占运维者预算，预留侧的 source 必须与用量侧
      // （recordLlmUsage 写的 resolved.source）同口径，否则系统档会被凭空吃紧。
      const resolved = await resolveLlm(ctx, identity);
      if (!llmProviderReady(resolved.provider)) {
        return sendError(reply, 400, "config", "尚未配置可用的模型密钥");
      }

      const quota = await reserveLlmQuota(ctx, identity, { source: resolved.source });
      if (!quota.ok) return replyQuotaBlocked(reply, quota.error);

      // 获取系统或用户已知分类辅助规划
      let knownCategories = body.data.categories ?? [];
      if (knownCategories.length === 0) {
        try {
          const list = await ctx.repo.listCategories();
          const hasChild = new Set(list.map((c) => c.parentId).filter((id): id is string => Boolean(id)));
          // 站点只挂叶子类目：给模型推荐根类目等于推荐一张恒为 0 的空卡。
          // 卡片按 slug → id → 唯一标题解析，slug 是跨环境最稳的标识。
          knownCategories = list
            .filter((c) => c.enabled !== false && !hasChild.has(c.id))
            .map((c) => (typeof c.slug === "string" && c.slug.trim() ? c.slug.trim() : c.id))
            .slice(0, 40);
        } catch {
          // 尽力而为
        }
      }

      const systemPrompt = [
        "你是一名顶级个人工作台与生产力仪表盘架构师。",
        "用户希望根据自然语言需求规划一个「模块化工作台画布（Modular Canvas）」。",
        "工作台采用 12 列栅格系统（桌面端），每行宽度总和应尽量配比为 12 或填满视窗。",
        "支持的微组件类型（type）清单如下，type 必须逐字取自下划线标识，不要自创或翻译：",
        ...widgetCatalogPromptLines(),
        "",
        knownCategories.length > 0
          ? `custom-category 卡片的 config.categoryId 请从以下中枢类目标识中挑选（均为叶子类目，留空则自动选站点最多的类目）：${knownCategories.join("、")}`
          : "custom-category 卡片的 config.categoryId 留空即可，卡片会自动选中枢里存活站点最多的叶子类目。",
        "",
        "只规划上面清单里真实存在的类型；一张卡片需要外部输入（如 RSS 地址、GitHub 账号、内嵌网址）而用户没给时，" +
          "仍要输出该卡片，但把对应 config 字段留空字符串——卡片会明确提示用户如何配置，不会展示示例数据。",
        "",
        "请严格输出 JSON 格式（不要包含任何多余文字或注释），结构如下：",
        "{",
        '  "title": "工作台看板名称",',
        '  "description": "设计理念与适用人群简述",',
        '  "rationale": "排版规划与组件搭配理由",',
        '  "widgets": [',
        "    {",
        '      "type": "组件类型（必须在上列合法类型中）",',
        '      "customTitle": "自定义标题",',
        '      "colSpan": 4,',
        '      "rowSpan": 2,',
        '      "config": {}',
        "    }",
        "  ]",
        "}",
      ]
        .filter(Boolean)
        .join("\n");

      const messages = [
        { role: "system" as const, content: systemPrompt },
        { role: "user" as const, content: `请为我规划专属工作台：${body.data.prompt}` },
      ];

      try {
        const { parsed, result } = await callLlmAndParseJson(resolved, {
          scenario: "canvas",
          identity,
          messages,
          maxTokens: 2048,
          temperature: 0.3,
          timeoutMs: 45_000,
        });

        const title = typeof parsed.title === "string" && parsed.title.trim() ? parsed.title.trim() : "AI 规划工作台";
        const description = typeof parsed.description === "string" ? parsed.description.trim() : "";
        const rationale = typeof parsed.rationale === "string" ? parsed.rationale.trim() : "";
        const now = Date.now();

        /**
         * 逐类型校验交给 core：合法类型、跨度上下限、config 字段形态都由模块目录派生，
         * 每一处改动记进 issues。此前这里只夹跨度、只丢非法类型，改动对用户不可见，
         * 「模型规划了 8 张、画布上只剩 5 张」没有任何解释。
         */
        const validation = validateCanvasWidgets(parsed, { idPrefix: `ai-widget-${now}` });

        const layout = {
          version: 1,
          updatedAt: now,
          title,
          description,
          rationale,
          widgets: validation.widgets,
        };

        /**
         * 画布生成质量事件（首过率的唯一数据源）。
         * 只记维度：计划/存活/丢弃的卡片数、issue 数与是否保底；
         * 不记用户提示词，也不记身份——质量读数不该顺带新增一个原文存储。
         */
        const planned = Array.isArray((parsed as { widgets?: unknown }).widgets)
          ? (parsed as { widgets: unknown[] }).widgets.length
          : 0;
        // 保底布局时 validation.widgets 是系统卡片，不是模型计划的存活项：
        // 计划里的每一张都被丢弃了，不能按「planned - 保底卡片数」记成 0。
        const dropped = validation.usedFallback ? planned : Math.max(0, planned - validation.widgets.length);
        void ctx.repo
          .recordEvent("canvas_generate", {
            meta: {
              model: result.model,
              planned,
              widgets: validation.widgets.length,
              dropped,
              issues: validation.issues.length,
              fallback: validation.usedFallback,
            },
          })
          .catch(() => {
            // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
          });

        return {
          ok: true,
          layout,
          droppedTypes: validation.droppedTypes,
          // 保底布局必须让调用方知道：它不是「模型规划的结果」
          fallbackUsed: validation.usedFallback,
          canvasIssues: validation.issues.slice(0, 20),
          canvasIssueTotal: validation.issues.length,
          model: result.model,
          usage: result.usage,
          latencyMs: result.latencyMs,
        };
      } catch (err) {
        const lastError = err instanceof LlmError ? err : null;
        return sendError(reply, 502, lastError?.code ?? "network", "生成工作台画布失败", err instanceof Error ? err.message : "未知错误");
      } finally {
        await settleLlmQuota(ctx, quota.hold);
      }
    },
  );

  /* ---------------------- AI 自然语言插件生成 ---------------------- */

  const PluginGenerateBody = z.object({
    prompt: z.string().min(2, "需求描述至少2个字符").max(1000, "需求描述最多1000字符"),
    kind: z.enum(["auto", "site-pack", "workspace-preset", "theme", "search-pack", "bundle"]).default("auto"),
    thinking: z.boolean().optional(),
    existingManifest: z.record(z.string(), z.unknown()).optional(),
    changelogNote: z.string().optional(),
  });

  app.post(
    "/api/user/ai/plugin/generate",
    { config: { scope: "public", rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const rawIdentity = requestIdentityOf(req as never);
      if (!rawIdentity) {
        return sendError(reply, 400, undefined, "缺少 userId 或 anonId");
      }
      if (!identityTrusted(ctx, req as never)) return unauthorized(reply, "需要 Bearer token");
      if (!userDomainWriteAllowed(req as never, "write")) return forbidden(reply, "当前令牌为只读，无法生成插件");
      const identity = await resolveCanonicalIdentity(ctx, rawIdentity);

      const body = PluginGenerateBody.safeParse(req.body ?? {});
      if (!body.success) {
        return sendError(reply, 400, undefined, "参数无效", body.error.issues);
      }

      // 额度闸门放在 resolveLlm 之后：这时才确定「花的是谁的 key」。
      // 用户自带 key 的调用不该占运维者预算，预留侧的 source 必须与用量侧
      // （recordLlmUsage 写的 resolved.source）同口径，否则系统档会被凭空吃紧。
      const resolved = await resolveLlm(ctx, identity);
      if (!llmProviderReady(resolved.provider)) {
        return sendError(reply, 400, "config", "尚未配置可用的模型密钥");
      }

      const quota = await reserveLlmQuota(ctx, identity, { source: resolved.source });
      if (!quota.ok) return replyQuotaBlocked(reply, quota.error);

      // 获取系统已知分类与精选站点辅助规划
      let knownCategories: string[] = [];
      let sampleSites: string[] = [];
      try {
        const [cats, sites] = await Promise.all([
          ctx.repo.listCategories().catch(() => []),
          ctx.repo.listSites({ limit: 30, status: "active" }).catch(() => []),
        ]);
        knownCategories = cats.map((c) => c.title).slice(0, 15);
        sampleSites = sites.slice(0, 15).map((s) => `${s.title} (${s.url})`);
      } catch {
        // 容错降级
      }

      const isIncremental = Boolean(body.data.existingManifest);

      const systemPrompt = [
        "你是一名顶级导航生态架构师与插件设计师。",
        isIncremental
          ? "【增量修饰微调模式】：用户提供了一份已有的插件清单 (existingManifest)，本次任务是在保持该清单合理结构的基础上，根据用户的修改指令进行针对性增量修改或扩充（例如添加新站点、修改主题强调色、调整版本号、修改名称描述等）。"
          : "【全新插件规划模式】：用户希望根据自然语言需求规划并生成一份 100% 声明式的山羊胡插件清单 (PluginManifest)。",
        `目标插件类型 (kind)：${body.data.kind === "auto" ? "由你根据用户意图判断最合适的类型（site-pack / theme / search-pack / workspace-preset / bundle），并在 manifest.kind 中指定" : body.data.kind}`,
        "",
        "【山羊胡声明式规范约束】：",
        "1. 顶级结构必须为：",
        "{",
        '  "rationale": "简要设计理念与规划理由（1-2句话）",',
        '  "manifest": {',
        '    "manifestVersion": 1,',
        '    "kind": "site-pack" | "workspace-preset" | "theme" | "search-pack" | "bundle",',
        '    "name": "插件名称（简明扼要，≤40字符）",',
        '    "description": "插件详细描述（≤200字符）",',
        '    "icon": "Emoji 或小图标（如 🌐 / ⚡ / 🎨 / 🚀 / 🛠️）",',
        '    "author": "作者昵称",',
        '    "version": "1.0.0",',
        '    "license": "MIT",',
        '    "tags": ["标签1", "标签2"],',
        '    "payload": { ... }',
        "  }",
        "}",
        "2. 各类型 payload 规范（根据 manifest.kind 选择）：",
        "  - site-pack: { categories?: [{ title, description? }], sites: [{ url: '必须为有效的 https:// 绝对地址', title: '站点名称', description: '功能描述（简明，≤30字）', category: '所属分类', tags: ['标签'] }] }，站点数量精选 5~8 个核心站点。",
        "  - theme: { accent?: 'violet' | 'emerald' | 'amber' | 'rose', tokens?: { '--radius': '0.75rem', '--primary': '262 83% 58%' } }",
        "  - search-pack: { engines: [{ name: '引擎名称', prefix: '!前缀（如 !gh、!npm，必须以!开头）', searchUrl: '必须包含 {q} 占位符的有效 https 链接，例如 https://github.com/search?q={q}', icon: '图标', description: '描述' }] }",
        `  - workspace-preset: { boards: [{ name: '看板名称', widgets: [{ type: '模块标识，只能逐字取这些真实类型之一：${WIDGET_TYPE_NAMES.join(" / ")}', customTitle: '自定义标题', colSpan: 4, rowSpan: 2, config: {} }] }] }`,
        "    工作台模块的 config 字段：写外部输入型模块（rss-feed 要 feedUrl、github-heatmap 要 username、iframe-embed 要 url、live-api 要 apiUrl、custom-category 要 categoryId、hyperbolic-radar 要 site）时，用户没给值就留空字符串——卡片会明确提示怎么配置；其他模块 config 传 {} 即可。",
        "  - bundle: { items: [{ slug: '已有插件slug', kind: 'site-pack'|'search-pack'|'theme' }] }",
        "",
        knownCategories.length > 0 ? `全站已有分类参考：${knownCategories.join("、")}` : "",
        sampleSites.length > 0 ? `优质站点参考：${sampleSites.join("，")}` : "",
        "",
        "输出格式要求：精炼各站点描述与设计理由，直接输出单个严格合法的 JSON 对象（不要包含 <think>、注释、尾随逗号或任何多余文字）。",
      ]
        .filter(Boolean)
        .join("\n");

      const userContent = isIncremental
        ? `已有插件清单如下：\n\`\`\`json\n${JSON.stringify(body.data.existingManifest, null, 2)}\n\`\`\`\n\n请根据以下指令进行增量微调：${body.data.prompt}`
        : `请为我规划生成插件：${body.data.prompt}`;

      const messages = [
        { role: "system" as const, content: systemPrompt },
        { role: "user" as const, content: userContent },
      ];

      try {
        const { parsed, result } = await callLlmAndParseJson(resolved, {
          scenario: "plugin_generate",
          identity,
          messages,
          maxTokens: 4096,
          temperature: 0.3,
          thinking: body.data.thinking,
          timeoutMs: body.data.thinking ? 90_000 : 45_000,
        });

        const rawManifest =
          parsed.manifest && typeof parsed.manifest === "object" ? parsed.manifest : parsed;

        // 基础自愈与默认字段修补
        rawManifest.manifestVersion = 1;
        if (typeof rawManifest.name !== "string" || !rawManifest.name.trim()) {
          rawManifest.name = "AI 创意插件";
        }
        if (typeof rawManifest.version !== "string" || !/^\d+\.\d+\.\d+/.test(rawManifest.version)) {
          rawManifest.version = "1.0.0";
        }
        if (typeof rawManifest.description !== "string" || !rawManifest.description.trim()) {
          rawManifest.description = "由 AI 规划生成的山羊胡声明式插件";
        }
        if (typeof rawManifest.author !== "string" || !rawManifest.author.trim()) {
          rawManifest.author = identity !== "anonymous" ? identity : "山羊胡创作者";
        }
        if (typeof rawManifest.license !== "string" || !rawManifest.license.trim()) {
          rawManifest.license = "MIT";
        }

        // 针对 site-pack URL 自动修补协议
        if (rawManifest.kind === "site-pack" && rawManifest.payload?.sites && Array.isArray(rawManifest.payload.sites)) {
          for (const s of rawManifest.payload.sites) {
            if (s && typeof s.url === "string") {
              const u = s.url.trim();
              if (!u.startsWith("http://") && !u.startsWith("https://")) {
                s.url = `https://${u}`;
              }
            }
          }
        }

        // 针对 search-pack 自动修补 {q} 与前缀 !
        if (rawManifest.kind === "search-pack" && rawManifest.payload?.engines && Array.isArray(rawManifest.payload.engines)) {
          for (let idx = 0; idx < rawManifest.payload.engines.length; idx++) {
            const e = rawManifest.payload.engines[idx];
            if (e && typeof e === "object") {
              if (typeof e.prefix === "string" && !e.prefix.startsWith("!")) {
                e.prefix = `!${e.prefix.replace(/[^a-zA-Z0-9_-]/g, "") || `s${idx + 1}`}`;
              }
              if (typeof e.searchUrl === "string" && !e.searchUrl.includes("{q}")) {
                e.searchUrl = e.searchUrl.includes("?") ? `${e.searchUrl}&q={q}` : `${e.searchUrl}?q={q}`;
              }
            }
          }
        }

        const validated = validatePluginManifestWithCatalog(rawManifest);
        if (!validated.ok) {
          return {
            ...sendError(
              reply,
              400,
              undefined,
              "插件清单校验失败",
              validated.errors,
            ),
            success: false,
            manifest: rawManifest,
            rationale: parsed.rationale || "模型生成的内容格式存在偏差，请重试或微调提示词",
          };
        }

        const summary = summarizePluginManifest(validated.manifest);
        return {
          ok: true,
          success: true,
          manifest: validated.manifest,
          summary,
          rationale: parsed.rationale || "根据您的提示词规划生成",
          reasoningContent: result.reasoningContent,
          model: result.model,
          usage: result.usage,
          latencyMs: result.latencyMs,
        };
      } catch (err) {
        const lastError = err instanceof LlmError ? err : null;
        const detailMsg = lastError?.message || (err instanceof Error ? err.message : "未知错误");
        return sendError(reply, 502, lastError?.code ?? "network", `AI 生成插件失败：${detailMsg}`, detailMsg);
      } finally {
        await settleLlmQuota(ctx, quota.hold);
      }
    },
  );
};
