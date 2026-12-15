/**
 * LLM 用量采集与统一执行网关适配器。
 *
 * 目标：
 *  1. 所有向大模型的真实调用（Copilot 对话、工作台生成、元数据富化、连通性探测、健康巡检）
 *     统一在此记录真实延迟、Token 用量与成功/失败状态；
 *  2. 杜绝任何前端观测大盘数据伪造，确保每一条展示在面板上的记录都有源可溯；
 *  3. 兼容备用模型池自动轮换（Fallback Rotation）。
 */
import {
  chatCompletion,
  chatStream,
  isRetryableLlmCode,
  LlmError,
  RetryBudget,
  type ChatMessage,
  type ChatOptions,
  type ChatResult,
  type LlmConfig,
  type LlmProvider,
  type LlmStreamEvent,
} from "@navhub/ai";
import { createHash } from "node:crypto";
import type { AppContext } from "./context.ts";
import { llmProviderReady, type ResolvedLlm } from "./llm-config.ts";
import { resolveLlmPrice } from "./llm-prices.ts";
import { defaultLlmBreaker, providerBreakerKey, type LlmCircuitBreaker } from "./llm-breaker.ts";
import { reserveLlmQuota, settleLlmQuota, type LlmQuotaHold } from "./llm-quota.ts";

export interface CallLlmOptions {
  scenario: "copilot" | "ai_chat" | "canvas" | "health_audit" | "config_test" | "enrich" | "ask_collection" | string;
  identity?: string | null | undefined;
  messages: ChatMessage[];
  temperature?: number | undefined;
  maxTokens?: number | undefined;
  json?: boolean | undefined;
  tools?: unknown[];
  toolChoice?: unknown;
  thinking?: boolean | undefined;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  /** 单次调用的超时时间（毫秒），未指定时使用 provider.timeoutMs */
  timeoutMs?: number;
  /**
   * 端到端截止时间点（`Date.now()` 毫秒）。含备用池轮换在内的全部尝试
   * 共享这一个预算；耗尽即失败，见 packages/ai/src/deadline.ts 的说明。
   */
  deadlineAt?: number | undefined;
  /**
   * 备用池轮换退避的接缝（默认真实等待 + `Math.random` 抖动）。
   * 与 `fetchImpl` 同类的注入点，供守卫测试断言等待行为而不测墙钟。
   */
  backoff?: Partial<LlmBackoffHooks>;
  /** 可选覆盖熔断器（null 表示显式跳过熔断，默认使用 defaultLlmBreaker） */
  breaker?: LlmCircuitBreaker | null;
  /**
   * 轮换预算（默认进程级共享的那只）。
   *
   * 之所以留注入点：它是「过去 windowMs 内重试/成功比」的滑动窗口，判定结果取决于
   * 时序与别的用例留下的事件——同一文件里的多个轮换用例会互相抢同一份配额
   * （实测第 6 次轮换被判「不可重试」，红的是测试顺序而不是代码）。生产路径不传。
   */
  retryBudget?: RetryBudget;
  /**
   * 响应缓存接缝（默认进程级共享的那只，见 LlmResponseCache）。
   *
   * 与 retryBudget 同理留注入点：缓存是跨调用状态，守卫测试必须能给每条用例
   * 一只干净的缓存断言「命中/失效」，否则用例间互相串结果。传 null 显式禁用。
   * 未传且注入了 fetchImpl（opts 或 ctx 配置）时默认禁用——假上游的守卫测试
   * 靠调用计数断言轮换行为，缓存命中会让计数静默变少、把真回归盖住；
   * 生产路径不注入 fetchImpl，缓存照常启用。
   */
  responseCache?: LlmResponseCache | null;
  /**
   * 只查缓存、不打上游：命中返回，未命中抛 LlmError("quota")。
   *
   * 给额度闸门已拒绝的路由用：额度到顶时真实调用被禁，但缓存命中是
   * 零花费的免费答案，不该跟着一起被降级掉。路由在 quota blocked 时
   * 以 cacheOnly 再试一次，命中就正常服务，未命中维持原降级。
   */
  cacheOnly?: boolean;
}

/**
 * 响应缓存策略：只给「同输入必同义输出」的幂等高频场景开缓存。
 *
 * scope 逐场景论证（用户域数据不跨用户串缓存）：
 *  - shared：输入是公共内容（公开视频资料、公开网页抓取文本），输出只由
 *    输入决定；键含 provider baseUrl+model，用户自带 BYOK 模型与系统模型
 *    天然分键，不会把 A 的模型结果喂给 B。
 *  - identity：输入含用户自拟文本（找站需求、场景描述、配方目标），
 *    按 identity 分键（匿名共用 "anon" 桶——匿名没有用户域数据可串）。
 *
 * TTL 取 10–30 分钟：够吃掉重复点击/重试/批量重跑的重复花费，
 * 又不至于让目录变更（候选站、页面内容）长时间喂旧结果。
 */
export interface LlmResponseCachePolicy {
  ttlMs: number;
  scope: "shared" | "identity";
}

/**
 * ask_collection（问问我的收藏）刻意不在此表登记（P1-1 线A 1a 缓存策略登记）：
 * 它走 callLlmStream 流式路径，流式调用不查响应缓存（CallLlmStreamOptions
 * 已在类型层剔除 responseCache）；且输入含用户收藏候选块与备注，是强用户域
 * 数据。若将来给它开缓存，必须 identity 分键（scope: "identity"）且候选块
 * 哈希进键——候选块在 system 消息里，llmResponseCacheKey 的 messages 哈希
 * 天然覆盖，但开缓存前须有测试证明「收藏变更后不喂旧答案、不同用户不串」。
 * 此登记由 llm-response-cache.test.ts 的守卫锁定：ask_collection 出现在此表
 * 即红，防无意间给流式场景开缓存。
 */
export const LLM_RESPONSE_CACHE_POLICIES: Record<string, LlmResponseCachePolicy> = {
  // 候选站随目录变化，TTL 取下限；需求文本是用户自拟 → identity 分键
  ai_find: { ttlMs: 10 * 60_000, scope: "identity" },
  // 输入是公开视频的简介/章节/字幕 → 公共输入共享
  video_summary: { ttlMs: 30 * 60_000, scope: "shared" },
  // 输入是用户一句话场景描述 → identity 分键（场景层另有 10 分钟缓存，这里兜底）
  scene_generate: { ttlMs: 30 * 60_000, scope: "identity" },
  // 输入是公开网页抓取文本（标题/描述）→ 公共输入共享；页面改版由 TTL 兜底
  enrich: { ttlMs: 15 * 60_000, scope: "shared" },
  job_enrich: { ttlMs: 15 * 60_000, scope: "shared" },
  // 目标场景是用户自拟文本 → identity 分键
  recipe_scaffold: { ttlMs: 30 * 60_000, scope: "identity" },
};

export interface LlmResponseCacheStats {
  hits: number;
  misses: number;
  sets: number;
  evictions: number;
}

/**
 * LLM 响应缓存（进程内）。
 *
 * 为什么进程内而不是落库：缓存的价值是省重复上游花费，命中率打折不影响
 * 正确性；落库要多一张无界增长表 + 清理任务，收益不抵。多副本时各实例
 * 独立缓存，语义不变。
 *
 * 只存成功结果；容量封顶 FIFO 淘汰（与 scene-generate 的场景缓存同口径），
 * 过期条目在 get 时惰性删除。
 */
export class LlmResponseCache {
  private readonly entries = new Map<string, { expiresAt: number; result: ChatResult }>();
  /**
   * 在途请求合并（single-flight）：同一键的并发未命中只打一次上游，
   * 其余等领队结果。批量富化/重试风暴下没有它，缓存会在最需要它的
   * 时刻被并发未命中打穿。领队失败时等待者各自回落到自己的执行路径。
   */
  readonly inflight = new Map<string, Promise<ChatResult>>();
  readonly stats: LlmResponseCacheStats = { hits: 0, misses: 0, sets: 0, evictions: 0 };
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(opts: { maxEntries?: number; now?: () => number } = {}) {
    this.maxEntries = opts.maxEntries ?? 500;
    this.now = opts.now ?? Date.now;
  }

  get size(): number {
    return this.entries.size;
  }

  get(key: string): ChatResult | null {
    const hit = this.entries.get(key);
    if (!hit) {
      this.stats.misses += 1;
      return null;
    }
    if (this.now() >= hit.expiresAt) {
      this.entries.delete(key);
      this.stats.misses += 1;
      return null;
    }
    this.stats.hits += 1;
    // 深拷贝返回：调用方可能改结果对象，缓存里的那份不能被连带改掉
    return structuredClone(hit.result);
  }

  set(key: string, result: ChatResult, ttlMs: number): void {
    this.entries.set(key, { expiresAt: this.now() + ttlMs, result: structuredClone(result) });
    this.stats.sets += 1;
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (typeof oldest !== "string") break;
      this.entries.delete(oldest);
      this.stats.evictions += 1;
    }
  }

  clear(): void {
    this.entries.clear();
  }
}

/** 进程级共享响应缓存（生产路径默认） */
export const llmResponseCache = new LlmResponseCache();

/**
 * 缓存键：场景 + 应答模型身份（baseUrl+model）+ 全部影响输出的入参哈希。
 *
 * messages 进哈希而不是明文：键只用于相等判定，明文进键等于把用户文本
 * 复制一份常驻内存日志面。thinking 取「实际将下发」口径（调用点显式值
 * 优先，否则 provider 默认）——两种 thinking 的输出不是一回事，不能串。
 */
export function llmResponseCacheKey(input: {
  scenario: string;
  provider: LlmProvider;
  opts: CallLlmOptions;
  policy: LlmResponseCachePolicy;
}): string {
  const { scenario, provider, opts, policy } = input;
  const canonical = JSON.stringify({
    v: 1,
    scenario,
    baseUrl: provider.baseUrl,
    model: provider.model,
    // jsonMode 决定 response_format 是否下发，输出分布随之不同，必须进键
    jsonMode: provider.jsonMode ?? null,
    thinking: opts.thinking ?? provider.thinking ?? true,
    temperature: opts.temperature ?? null,
    maxTokens: opts.maxTokens ?? null,
    json: opts.json ?? false,
    // 内容只做首尾空白规范化：内部空白可能承载语义（代码/格式），不动；
    // 首尾空白是用户输入的偶然差异，归一后命中率提升且不改变答案语义。
    // system 全文进键 = 提示词版本天然进键；检索类场景的候选块进键 =
    // 数据版本天然进键（目录变了键就变），不需要额外的版本字段。
    messages: opts.messages.map((m) => ({
      role: m.role,
      content: typeof m.content === "string" ? m.content.trim() : m.content,
    })),
    identity: policy.scope === "identity" ? (opts.identity ?? "anon") : undefined,
  });
  return "llm-resp:" + createHash("sha256").update(canonical).digest("hex");
}

/**
 * 交互式对话（copilot / ai_chat）的默认总预算。
 *
 * 深度思考单次请求可跑到 60s，备用池还能再轮换两家：不设总闸门时最坏等待
 * 是「3 个 provider × 60s」，用户早已离开而中枢仍在计费。120s 取「还愿意等」
 * 与「主模型失败后备用池仍有整整一个单调用窗口」的交点。
 */
export const INTERACTIVE_LLM_BUDGET_MS = 120_000;

/**
 * 备用池重试预算（进程级）。
 *
 * 一个请求打几个 provider 由「这一刻整体健不健康」决定，而不是由单个请求决定：
 * 上游大面积故障时，若每个请求都把整池试完，重试会把一次故障放大成雪崩。
 * 窗口内重试占比超过阈值即停止轮换，让请求快速失败。
 */
const fallbackRetryBudget = new RetryBudget({ ratio: 0.2, minRetries: 5, windowMs: 10_000, maxRetries: 50 });

/** 本地退避：首家用 500ms 量级，每失败一家翻倍，单次封顶 10s（备用池最多 3 家） */
const LLM_BACKOFF_BASE_MS = 500;
const LLM_BACKOFF_MAX_MS = 10_000;
/** 等待之后至少要给下一次请求留出的余量；放不下就不值得再等 */
const LLM_RETRY_MIN_HEADROOM_MS = 1_000;

export interface LlmRetryPlan {
  /** 是否继续轮换下一个候选 */
  proceed: boolean;
  /** 继续之前需要等待的毫秒数；proceed=false 时恒为 0 */
  waitMs: number;
  /** 等待值的来源：服务端建议 / 本地指数退避 / 决定不再重试 */
  source: "server" | "backoff" | "stop";
}

/**
 * 轮换备用池之前的等待决策。
 *
 * 三条判据按优先级：
 *  1. 服务端给了 `retryAfterMs` 就按它等。比服务端允许的时间更早重试不会成功，
 *     且失败请求同样计入配额（越打越糟）；建议值超出本进程能承受的封顶时
 *     **不缩短后照打**，而是放弃轮换——把 90s 压成 10s 再发一次，只是用一次
 *     注定失败的请求换一点虚假进度。
 *  2. 没下发头时按指数退避 + 抖动（抖动取值区间为 `[0.5×上限, 上限]`）。轮换是
 *     进程级行为，没有抖动时同一时刻的成千个请求会齐步走进同一家备用网关。
 *  3. 端到端预算优先于以上两条：等待吃的是用户等待时间，剩余预算连一次带余量
 *     的请求都放不下时，等下去只会把失败推迟到用户已经离开之后。
 */
export function planLlmRetryWait(input: {
  retryAfterMs?: number | undefined;
  /** 本次请求内已失败的候选数（从 1 开始） */
  failures: number;
  deadlineAt?: number | undefined;
  now?: number;
  random?: () => number;
}): LlmRetryPlan {
  const random = input.random ?? Math.random;
  const remaining = input.deadlineAt === undefined ? Number.POSITIVE_INFINITY : input.deadlineAt - (input.now ?? Date.now());
  const serverMs =
    typeof input.retryAfterMs === "number" && Number.isFinite(input.retryAfterMs) && input.retryAfterMs >= 0
      ? Math.round(input.retryAfterMs)
      : undefined;

  let waitMs: number;
  if (serverMs !== undefined) {
    if (serverMs > LLM_BACKOFF_MAX_MS) return { proceed: false, waitMs: 0, source: "stop" };
    waitMs = serverMs;
  } else {
    const attempt = Math.max(1, Math.floor(input.failures));
    const ceiling = Math.min(LLM_BACKOFF_BASE_MS * 2 ** (attempt - 1), LLM_BACKOFF_MAX_MS);
    waitMs = Math.round(ceiling * (0.5 + random() * 0.5));
  }

  if (Number.isFinite(remaining) && remaining <= waitMs + LLM_RETRY_MIN_HEADROOM_MS) {
    return { proceed: false, waitMs: 0, source: "stop" };
  }
  return { proceed: true, waitMs, source: serverMs !== undefined ? "server" : "backoff" };
}

/**
 * 可中断的等待。signal 已中断或等待期间中断时返回 false。
 *
 * 监听器在正常醒来时主动移除：这是常驻进程，每次重试挂一个不清理的 abort
 * 监听器会随请求数线性泄漏。
 */
export async function sleepAbortable(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (ms <= 0) return !signal?.aborted;
  if (signal?.aborted) return false;
  return await new Promise<boolean>((resolve) => {
    // 中断时清定时器并返回 false
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** 等待实现与抖动源的可注入接缝：守卫测试据此断言「等了、等了多久」而不测墙钟 */
export interface LlmBackoffHooks {
  sleep: (ms: number, signal?: AbortSignal) => Promise<boolean>;
  random: () => number;
}

/**
 * 封装带用量记录的模型调用
 */
export async function callLlm(
  ctx: AppContext,
  resolved: ResolvedLlm,
  opts: CallLlmOptions,
): Promise<ChatResult> {
  const baseChatOpts: Omit<ChatOptions, "thinking"> = {
    messages: opts.messages,
    temperature: opts.temperature,
    maxTokens: opts.maxTokens,
    json: opts.json,
    tools: opts.tools,
    toolChoice: opts.toolChoice,
    signal: opts.signal,
    deadlineAt: opts.deadlineAt,
    fetchImpl: opts.fetchImpl ?? ctx.config.llm.fetchImpl,
  };

  const candidates: Array<{ provider: LlmProvider; source: string }> = [
    { provider: resolved.provider, source: resolved.source },
    ...resolved.fallbacks.map((fb) => ({ provider: fb, source: "fallback" })),
  ];
  const backoff: LlmBackoffHooks = {
    sleep: opts.backoff?.sleep ?? sleepAbortable,
    random: opts.backoff?.random ?? Math.random,
  };
  const budget = opts.retryBudget ?? fallbackRetryBudget;
  // 候选级供应商健康熔断（本地 Phase B）：主模型开路时直达健康备用池，
  // 半开只放单探针；与响应缓存/单飞正交——缓存命中在进轮换前已返回。
  const breaker = opts.breaker === undefined ? defaultLlmBreaker : opts.breaker;
  const readyTotal = candidates.filter((c) => llmProviderReady(c.provider)).length;
  let skippedByCircuit = 0;
  let readySeen = 0;
  // 用户自带模型失败后落到系统备用池时，系统侧额度要单独预留/结算，
  // 不能让系统池的真实花费挂在用户额度名下（本地 Phase B 记账口径）。
  let fallbackSystemHold: LlmQuotaHold | null = null;

  /**
   * 响应缓存（策略见 LLM_RESPONSE_CACHE_POLICIES）。启用条件：
   * 场景在白名单、无 tools（工具调用带副作用语义，不缓存）、主模型就绪
   * （键按主模型算；主模型未就绪时真实应答来自备用池，键会算错，宁可不查）。
   * 命中仍记一行用量（source=cache、token 0）：大盘要能看见「这次没花钱
   * 是因为缓存」，而不是把命中伪装成一次真实模型调用。
   */
  const cachePolicy = Object.hasOwn(LLM_RESPONSE_CACHE_POLICIES, opts.scenario) ? LLM_RESPONSE_CACHE_POLICIES[opts.scenario] : undefined;
  const cache =
    opts.responseCache !== undefined
      ? opts.responseCache
      : opts.fetchImpl || ctx.config.llm.fetchImpl
        ? null
        : llmResponseCache;
  const cacheKey =
    cache && cachePolicy && !opts.tools?.length && !opts.toolChoice && !opts.signal?.aborted && llmProviderReady(resolved.provider)
      ? llmResponseCacheKey({ scenario: opts.scenario, provider: resolved.provider, opts, policy: cachePolicy })
      : null;
  // 缓存命中（含 single-flight 合并命中）的统一记账与返回
  const serveFromCache = async (hit: ChatResult, startedAt: number): Promise<ChatResult> => {
    const latencyMs = Date.now() - startedAt;
    await ctx.repo.recordLlmUsage({
      scenario: opts.scenario,
      source: "cache",
      model: hit.model || resolved.provider.model,
      identity: opts.identity,
      promptTokens: 0,
      completionTokens: 0,
      latencyMs,
      ok: true,
      thinking: hit.thinkingApplied ?? (opts.thinking ?? resolved.provider.thinking ?? true),
      price: await resolveLlmPrice(ctx, hit.model || resolved.provider.model),
    });
    return { ...structuredClone(hit), latencyMs };
  };

  /**
   * single-flight 领队登记：本调用若成为领队，成功/失败都要结算这只 deferred
   * 并清理 inflight 槽位（见下方成功与失败出口）。deferred 预挂空 catch，
   * 没有等待者时领队失败也不能变成未处理拒绝。
   */
  let leaderResolve: ((res: ChatResult) => void) | null = null;
  let leaderReject: ((err: unknown) => void) | null = null;
  let leaderPromise: Promise<ChatResult> | null = null;

  if (cache && cacheKey) {
    const lookupStartedAt = Date.now();
    const hit = cache.get(cacheKey);
    if (hit) return serveFromCache(hit, lookupStartedAt);

    const existing = cache.inflight.get(cacheKey);
    if (existing) {
      // 等领队：与自己的 deadline/signal 竞速，超时或被取消就回落到自己的执行路径
      const shared = await awaitCacheLeader(existing, opts);
      if (shared) return serveFromCache(shared, lookupStartedAt);
      if (cache.inflight.get(cacheKey) === existing) cache.inflight.delete(cacheKey);
    }

    if (opts.cacheOnly) {
      throw new LlmError("quota", "额度受限且响应缓存未命中");
    }

    const deferred = deferredPromise<ChatResult>();
    leaderResolve = deferred.resolve;
    leaderReject = deferred.reject;
    leaderPromise = deferred.promise;
    cache.inflight.set(cacheKey, deferred.promise);
  } else if (opts.cacheOnly) {
    // cacheOnly 却没有可用缓存键（场景未启用/主模型未就绪/缓存被接缝禁用）：
    // 同样不许打上游，按额度拒绝处理
    throw new LlmError("quota", "额度受限且响应缓存未命中");
  }

  let lastError: unknown = null;
  let failures = 0;
  let candidateIndex = -1;
  try {
  for (const { provider, source } of candidates) {
    candidateIndex += 1;
    /**
     * 总预算耗尽 ⇒ 不再发起任何请求。闸门放在最前：备用池轮换是「用户等待时间的乘法」，
     * 前一次慢调用把预算烧完后，再打下一个 provider 只会把失败推迟到用户已经离开之后。
     */
    if (opts.deadlineAt !== undefined && Date.now() >= opts.deadlineAt) {
      lastError ??= new LlmError("timeout", "模型调用已超出总预算");
      break;
    }
    // 无密钥但显式放行内网的本地网关（Ollama 等）同样可调用
    if (!llmProviderReady(provider)) continue;
    readySeen += 1;
    const bKey = providerBreakerKey(provider);
    let halfOpenProbe = false;
    if (breaker) {
      const acq = breaker.tryAcquire(bKey);
      if (!acq.allowed) {
        skippedByCircuit += 1;
        continue;
      }
      halfOpenProbe = acq.halfOpenProbe;
    }
    if (resolved.source === "user" && source === "fallback" && !fallbackSystemHold) {
      const sysQuota = await reserveLlmQuota(ctx, opts.identity ?? null, { source: "system" });
      if (!sysQuota.ok) {
        if (halfOpenProbe && breaker) breaker.releaseProbe(bKey);
        lastError = new LlmError("rate_limit", "系统备用模型池额度已用尽", 429);
        break;
      }
      fallbackSystemHold = sysQuota.hold;
    }
    /**
     * 换下一家之前先等（决策见 planLlmRetryWait）。等待放在轮次开头而不是失败的
     * catch 里：最后一家失败之后已经没有候选可打，在那里等待等于让用户白等。
     */
    if (failures > 0) {
      const plan = planLlmRetryWait({
        retryAfterMs: lastError instanceof LlmError ? lastError.retryAfterMs : undefined,
        failures,
        deadlineAt: opts.deadlineAt,
        random: backoff.random,
      });
      if (!plan.proceed) break;
      /**
       * 等待期间用户按下「停止」⇒ 立刻停，与上面 aborted 分支同一口径：
       * 不打下一家，也不再多记一行失败用量。
       */
      if (!(await backoff.sleep(plan.waitMs, opts.signal))) break;
    }
    // 分跳预算切片（本地 Phase B）：后面还有就绪候选时，本跳最多吃剩余预算的 65%，
    // 防主模型挂起把总预算烧光、备用池连一次请求都发不出。
    const remainingAfter = readyTotal - readySeen;
    let hopDeadlineAt = opts.deadlineAt;
    if (opts.deadlineAt !== undefined && remainingAfter > 0) {
      const rem = opts.deadlineAt - Date.now();
      if (rem > 4_000) {
        hopDeadlineAt = Date.now() + Math.max(3_000, Math.floor(rem * 0.65));
      }
    }
    // 深度思考：调用点显式指定优先，否则用该 provider 的配置默认值（产品默认开）
    const thinking = opts.thinking ?? provider.thinking ?? true;
    const chatOpts: ChatOptions = { ...baseChatOpts, deadlineAt: hopDeadlineAt, thinking };
    const effectiveProvider: LlmProvider = opts.timeoutMs
      ? { ...provider, timeoutMs: Math.max(provider.timeoutMs ?? 20_000, opts.timeoutMs) }
      : provider;
    const startedAt = Date.now();
    try {
      const res = await chatCompletion(effectiveProvider, chatOpts);
      const latencyMs = res.latencyMs || (Date.now() - startedAt);
      budget.recordSuccess();
      if (breaker) breaker.recordSuccess(bKey);

      await ctx.repo.recordLlmUsage({
        scenario: opts.scenario,
        source,
        model: res.model || provider.model,
        identity: opts.identity,
        promptTokens: res.usage?.promptTokens,
        completionTokens: res.usage?.completionTokens,
        latencyMs,
        ok: true,
        // 端点拒收思维链参数时会去参重试；记账必须按「实际下发」而不是「请求了」，
        // 否则大盘的「思考调用数」把没思考的调用也算进去了。
        thinking: res.thinkingApplied ?? thinking,
        // 单价快照按「实际应答的模型」取：备用池换过家时，主模型的价格不适用
        price: await resolveLlmPrice(ctx, res.model || provider.model),
      });

      // 只缓存主模型的应答：键按主模型算，备用池的结果存进去等于冒充主模型。
      // single-flight 等待者拿同一份结果（备用应答也是真实答案），只是不落缓存。
      if (cache && cacheKey && cachePolicy && candidateIndex === 0) {
        cache.set(cacheKey, res, cachePolicy.ttlMs);
      }
      if (cache && cacheKey && leaderResolve) {
        leaderResolve(res);
        // 只删自己登记的那只槽位：等待者超时回落时可能已登记新领队，
        // 旧领队迟到成功不能把新槽位误删（至多让第三个调用少合并一次，
        // 但槽位所有权要明确，避免并发下合并关系被悄悄打散）。
        if (cache.inflight.get(cacheKey) === leaderPromise) cache.inflight.delete(cacheKey);
      }

      return res;
    } catch (err) {
      lastError = err;
      /**
       * 调用方已经取消 ⇒ 立刻停：
       * ① 不再打备用模型池（此前会接着最多 3 个 provider、每个再等 60 秒，
       *    用户按下「停止」之后中枢还在花钱）；
       * ② 不写 ok:false 的用量行——取消不是模型坏，记进来会把
       *    「用户等太久放弃」算进大盘失败率，让真实故障被稀释。
       */
      if (opts.signal?.aborted) {
        if (halfOpenProbe && breaker) breaker.releaseProbe(bKey);
        break;
      }
      /**
       * 上游网关把「取消」当 200 正常回答返回（content = 用户已取消）时，
       * 这里会收到 code=cancelled。它不是模型故障：
       * ① 不打备用池——再打一次只会再拿到一条取消提示或重复回答；
       * ② 不写 ok:false 的用量行——取消不是失败，记进来会稀释真实故障率。
       */
      if (err instanceof LlmError && err.code === "cancelled") {
        if (halfOpenProbe && breaker) breaker.releaseProbe(bKey);
        break;
      }
      const latencyMs = Date.now() - startedAt;
      const errorCode = err instanceof LlmError ? err.code : "unknown";
      if (breaker) {
        if (isRetryableLlmCode(errorCode, err instanceof LlmError ? err.status : undefined)) {
          breaker.recordFailure(bKey, err instanceof Error ? err.message : String(err));
        } else if (halfOpenProbe) {
          breaker.releaseProbe(bKey);
        }
      }

      await ctx.repo.recordLlmUsage({
        scenario: opts.scenario,
        source,
        model: provider.model,
        identity: opts.identity,
        latencyMs,
        ok: false,
        errorCode,
        thinking,
        price: await resolveLlmPrice(ctx, provider.model),
      });
      /**
       * 换 provider 只对「这家现在不行」有意义，且必须过预算闸门：
       *  - 鉴权/配置/坏响应/取消换谁都一样，继续打只是给用户加等待、给大盘加失败行；
       *  - 预算耗尽意味着池子整体不健康（重试占比过高），再轮换是放大故障而不是吸收故障。
       */
      if (!isRetryableLlmCode(errorCode, err instanceof LlmError ? err.status : undefined)) break;
      if (!budget.canRetry()) break;
      budget.recordRetry();
      // 这里只记「决定再打一家」；实际等待在下一轮开头做，见上面的 planLlmRetryWait
      failures += 1;
    }
  }
  } finally {
    if (fallbackSystemHold) await settleLlmQuota(ctx, fallbackSystemHold);
  }

  const finalError =
    lastError ??
    (skippedByCircuit > 0 && skippedByCircuit === readyTotal
      ? new LlmError("circuit_open" as never, "所有可用模型均处于熔断冷却中，请稍后重试", 503)
      : new LlmError("config", "当前未配置有效的模型 API 密钥"));
  if (cache && cacheKey && leaderReject) {
    leaderReject(finalError);
    if (cache.inflight.get(cacheKey) === leaderPromise) cache.inflight.delete(cacheKey);
  }
  throw finalError;
}

/** 可手动结算的 Promise（single-flight 领队用）；预挂空 catch 防无等待者时未处理拒绝 */
function deferredPromise<T>(): { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void } {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  promise.catch(() => { /* 预挂拒绝处理器，防止 single-flight 无等待者时产生未处理 rejection；原始 promise 仍供实际等待者观察。 */ });
  return { promise, resolve, reject };
}

/**
 * 等待 single-flight 领队结果：领队成功回结果；领队失败、自己的 deadline
 * 到期或 signal 取消都回 null（调用方回落到自己的执行路径，不把领队的
 * 失败直接当成自己的失败——领队可能只是它自己的预算先耗尽）。
 */
async function awaitCacheLeader(
  leader: Promise<ChatResult>,
  opts: CallLlmOptions,
): Promise<ChatResult | null> {
  const settled = leader.then(
    (res) => ({ res }),
    () => null,
  );
  const waitMs = opts.deadlineAt !== undefined ? opts.deadlineAt - Date.now() : Number.POSITIVE_INFINITY;
  if (waitMs <= 0) return null;
  if (!Number.isFinite(waitMs) && !opts.signal) {
    const r = await settled;
    return r?.res ?? null;
  }
  const timeout = sleepAbortable(Number.isFinite(waitMs) ? waitMs : 2_147_483_647, opts.signal).then(() => null);
  const r = await Promise.race([settled, timeout]);
  return r?.res ?? null;
}

/**
 * 流式调用的选项：与 callLlm 同一套预算/身份/取消语义。
 * JSON 模式没有流式等价物（结构化生成必须看到完整文本才能校验），故不接收。
 */
export type CallLlmStreamOptions = Omit<CallLlmOptions, "json" | "tools" | "toolChoice" | "responseCache" | "cacheOnly">;

/**
 * 流式版 callLlm：用量、预算、轮换、取消四条语义与非流式对齐。
 *
 * 轮换只允许发生在「第一个正文分块之前」：一旦有字节发给用户，再换一家模型
 * 只会让界面出现两段拼接的回答；此时失败按该跳失败记账并原样抛出，由路由层
 * 决定是降级兜底还是报错。
 *
 * 取消（客户端 abort / 上游取消哨兵）不写 llm_usage：与非流式同口径，
 * 取消不是模型坏，记进失败率会把真实故障稀释掉。
 */
export async function* callLlmStream(
  ctx: AppContext,
  resolved: ResolvedLlm,
  opts: CallLlmStreamOptions,
): AsyncGenerator<LlmStreamEvent, void, unknown> {
  const baseChatOpts: Omit<ChatOptions, "thinking"> = {
    messages: opts.messages,
    temperature: opts.temperature,
    maxTokens: opts.maxTokens,
    signal: opts.signal,
    deadlineAt: opts.deadlineAt,
    fetchImpl: opts.fetchImpl ?? ctx.config.llm.fetchImpl,
  };

  const candidates: Array<{ provider: LlmProvider; source: string }> = [
    { provider: resolved.provider, source: resolved.source },
    ...resolved.fallbacks.map((fb) => ({ provider: fb, source: "fallback" })),
  ];
  /**
   * 全候选不可用前置快判：一个候选都跑不了时直接按 config 失败，不进轮换循环。
   * 与循环尾部的终局错误同一口径，只是把「逐个跳过再抛错」提前成入口判定；
   * 路由层据此在 reserveLlmQuota 之前就能跳过配额预留（见 ask/copilot 的
   * llmProviderReadyAny 快判），全候选不可用时零配额 DB 写。
   */
  if (!candidates.some(({ provider }) => llmProviderReady(provider))) {
    throw new LlmError("config", "当前未配置有效的模型 API 密钥");
  }
  const backoff: LlmBackoffHooks = {
    sleep: opts.backoff?.sleep ?? sleepAbortable,
    random: opts.backoff?.random ?? Math.random,
  };
  const budget = opts.retryBudget ?? fallbackRetryBudget;
  const breaker = opts.breaker === undefined ? defaultLlmBreaker : opts.breaker;
  const readyTotal = candidates.filter((c) => llmProviderReady(c.provider)).length;
  let skippedByCircuit = 0;
  let readySeen = 0;
  let fallbackSystemHold: LlmQuotaHold | null = null;

  let lastError: unknown = null;
  let failures = 0;
  try {
  for (const { provider, source } of candidates) {
    if (opts.deadlineAt !== undefined && Date.now() >= opts.deadlineAt) {
      lastError ??= new LlmError("timeout", "模型流式调用已超出总预算");
      break;
    }
    if (!llmProviderReady(provider)) continue;
    readySeen += 1;
    const bKey = providerBreakerKey(provider);
    let halfOpenProbe = false;
    if (breaker) {
      const acq = breaker.tryAcquire(bKey);
      if (!acq.allowed) {
        skippedByCircuit += 1;
        continue;
      }
      halfOpenProbe = acq.halfOpenProbe;
    }
    if (resolved.source === "user" && source === "fallback" && !fallbackSystemHold) {
      const sysQuota = await reserveLlmQuota(ctx, opts.identity ?? null, { source: "system" });
      if (!sysQuota.ok) {
        if (halfOpenProbe && breaker) breaker.releaseProbe(bKey);
        lastError = new LlmError("rate_limit", "系统备用模型池额度已用尽", 429);
        break;
      }
      fallbackSystemHold = sysQuota.hold;
    }
    /** 与非流式同一套等待决策（见 callLlm）；此时还没有字节出门，等待可被「停止」打断 */
    if (failures > 0) {
      const plan = planLlmRetryWait({
        retryAfterMs: lastError instanceof LlmError ? lastError.retryAfterMs : undefined,
        failures,
        deadlineAt: opts.deadlineAt,
        random: backoff.random,
      });
      if (!plan.proceed) break;
      if (!(await backoff.sleep(plan.waitMs, opts.signal))) break;
    }
    const remainingAfter = readyTotal - readySeen;
    let hopDeadlineAt = opts.deadlineAt;
    if (opts.deadlineAt !== undefined && remainingAfter > 0) {
      const rem = opts.deadlineAt - Date.now();
      if (rem > 4_000) {
        hopDeadlineAt = Date.now() + Math.max(3_000, Math.floor(rem * 0.65));
      }
    }
    const thinking = opts.thinking ?? provider.thinking ?? true;
    const chatOpts: ChatOptions = { ...baseChatOpts, deadlineAt: hopDeadlineAt, thinking };
    const effectiveProvider: LlmProvider = opts.timeoutMs
      ? { ...provider, timeoutMs: Math.max(provider.timeoutMs ?? 20_000, opts.timeoutMs) }
      : provider;
    const startedAt = Date.now();
    let emitted = false;
    try {
      for await (const event of chatStream(effectiveProvider, chatOpts)) {
        // reasoning 也算「已经开流」：思考链已经推给用户，此时换模型会把
        // 两家模型的推理过程拼成一段，比失败更糟
        if (event.type === "delta" || event.type === "reasoning") emitted = true;
        if (event.type === "end") {
          budget.recordSuccess();
          if (breaker) breaker.recordSuccess(bKey);
          await ctx.repo.recordLlmUsage({
            scenario: opts.scenario,
            source,
            model: event.model || provider.model,
            identity: opts.identity,
            promptTokens: event.usage?.promptTokens,
            completionTokens: event.usage?.completionTokens,
            latencyMs: Date.now() - startedAt,
            ok: true,
            // 网关按「实际是否下发思维链参数」回报，不用请求值冒充
            thinking: event.thinkingApplied,
            price: await resolveLlmPrice(ctx, event.model || provider.model),
          });
        }
        yield event;
      }
      return;
    } catch (err) {
      lastError = err;
      // 客户端取消 / 上游取消：不打备用池、不写失败用量（与非流式同口径）
      if (opts.signal?.aborted) {
        if (halfOpenProbe && breaker) breaker.releaseProbe(bKey);
        throw err;
      }
      if (err instanceof LlmError && err.code === "cancelled") {
        if (halfOpenProbe && breaker) breaker.releaseProbe(bKey);
        throw err;
      }
      const latencyMs = Date.now() - startedAt;
      const errorCode = err instanceof LlmError ? err.code : "unknown";
      if (breaker) {
        if (isRetryableLlmCode(errorCode, err instanceof LlmError ? err.status : undefined)) {
          breaker.recordFailure(bKey, err instanceof Error ? err.message : String(err));
        } else if (halfOpenProbe) {
          breaker.releaseProbe(bKey);
        }
      }
      await ctx.repo.recordLlmUsage({
        scenario: opts.scenario,
        source,
        model: provider.model,
        identity: opts.identity,
        latencyMs,
        ok: false,
        errorCode,
        thinking,
        price: await resolveLlmPrice(ctx, provider.model),
      });
      // 已经把内容发出去再换模型 = 两段回答拼接，只能原样失败
      if (emitted) throw err;
      if (!isRetryableLlmCode(errorCode, err instanceof LlmError ? err.status : undefined)) throw err;
      if (!budget.canRetry()) throw err;
      budget.recordRetry();
      failures += 1;
    }
  }
  } finally {
    if (fallbackSystemHold) await settleLlmQuota(ctx, fallbackSystemHold);
  }

  if (lastError) throw lastError;
  if (skippedByCircuit > 0 && skippedByCircuit === readyTotal) {
    throw new LlmError("circuit_open" as never, "所有可用模型均处于熔断冷却中，请稍后重试", 503);
  }
  throw new LlmError("config", "当前未配置有效的模型 API 密钥");
}

/**
 * enrichUrl 的 llmCall 注入适配器：把富化调用收口到 callLlm 治理层。
 *
 * enrichUrl 传来的 provider 参数刻意忽略——轮换由网关按 resolved 的完整
 * 备用池驱动（RetryBudget + 退避 + deadline 共享预算），enrichUrl 外层
 * 不再逐家重试（见 packages/ai enrich.ts 的 llmCall 语义）。用量、思考
 * 记账、响应缓存都由网关负责，调用方不再传 onLlmCall（两边都记会让
 * 同一调用在大盘上出现两次，旧回调还是 fire-and-forget、失败静默丢账）。
 */
export function createEnrichLlmCall(
  ctx: AppContext,
  resolved: ResolvedLlm,
  identity?: string | null,
  scenario = "enrich",
  opts: { cacheOnly?: boolean; responseCache?: LlmResponseCache | null } = {},
): (provider: LlmConfig, opts: ChatOptions) => Promise<ChatResult> {
  return (_provider, chatOpts) =>
    callLlm(ctx, resolved, {
      scenario,
      identity,
      messages: chatOpts.messages,
      temperature: chatOpts.temperature,
      maxTokens: chatOpts.maxTokens,
      json: chatOpts.json,
      thinking: chatOpts.thinking,
      signal: chatOpts.signal,
      deadlineAt: chatOpts.deadlineAt,
      fetchImpl: chatOpts.fetchImpl,
      responseCache: opts.responseCache,
      // 额度到顶时路由以 cacheOnly 注入：缓存命中照常富化，未命中抛 quota
      // 错误被 enrichUrl 捕获后降级启发式（免费答案不陪额度一起被降级）
      cacheOnly: opts.cacheOnly,
    });

}
