/**
 * LLM 配置治理：解析链、加密存储、掩码视图与连通性测试。
 *
 * 解析优先级（高 → 低）：
 *   ① 用户级配置（user_llm_configs.identity）
 *   ② 系统级配置（system_states: ai.llm.config.v1，密钥加密）
 *   ③ 环境变量（NAVHUB_LLM_*）
 *   ④ 无内置默认：未配置时返回空 provider（name/baseUrl/model 为空串、无密钥），
 *      调用方据 llmProviderReady 降级为本地。2026-11-18 起不再内置任何厂商默认
 *      （此前为 Agnes，已按用户决定彻底移除）。
 *
 * 安全约定：
 *   - 密钥只以加密信封落库（AES-256-GCM，口令 = NAVHUB_SECRETS_KEY || SESSION_SECRET）；
 *   - 任何读接口只返回掩码；审计只记「是否变更」不记值；
 *   - baseUrl 属服务端可控请求面，写入前做 SSRF 校验（用户级强制禁私网）。
 */
import { randomBytes } from "node:crypto";
import {
  LlmError,
  assertLlmEndpoint,
  chatCompletion,
  maskApiKey,
  resolveRequestTimeout,
  type JsonMode,
  type LlmConfig,
  type LlmProvider,
} from "@navhub/ai";
import {
  decryptGenericPayload,
  encryptGenericPayload,
  type EncryptedPayloadEnvelope,
} from "@navhub/core";
import { z } from "zod";
import type { AppConfig } from "./config.ts";
import type { AppContext } from "./context.ts";
// 循环 import 是安全的：两边都只导出函数声明（提升），且互调用发生在请求期而非模块求值期
import { resolveLlmPrice } from "./llm-prices.ts";

/** system_states 中的配置键（带版本号，便于未来结构演进） */
export const SYSTEM_LLM_CONFIG_KEY = "ai.llm.config.v1";
const SECRET_TYPE = "llm-api-key";

/* ------------------------------------------------------------------ *
 * 输入契约
 * ------------------------------------------------------------------ */

export const LlmProviderInputSchema = z.object({
  enabled: z.boolean().optional(),
  name: z.string().trim().min(1).max(60).optional(),
  baseUrl: z.string().trim().url().max(300),
  model: z.string().trim().min(1).max(120),
  /** 省略 = 保持原密钥；空串 = 清除；非空 = 覆盖 */
  apiKey: z.string().max(512).optional(),
  timeoutMs: z.number().int().min(1000).max(120_000).optional(),
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: z.number().int().min(1).max(65_536).optional(),
  jsonMode: z.enum(["auto", "response_format", "prompt"]).optional(),
  /** 深度思考开关；省略时继承上层（系统级默认开） */
  thinking: z.boolean().optional(),
});
export type LlmProviderInput = z.infer<typeof LlmProviderInputSchema>;

/** 备用模型输入：id 用于保留已存密钥；省略 apiKey 表示沿用同 id 的旧密钥 */
export const LlmFallbackInputSchema = LlmProviderInputSchema.extend({
  id: z.string().max(64).optional(),
  allowPrivateNetwork: z.boolean().optional(),
});
export type LlmFallbackInput = z.infer<typeof LlmFallbackInputSchema>;

export const SystemLlmConfigInputSchema = LlmProviderInputSchema.extend({
  /** 仅系统级可设：允许内网端点（本地 Ollama） */
  allowPrivateNetwork: z.boolean().optional(),
  /**
   * 仅系统级可设：观测大盘折算花费用的单价（¥/1K token）。
   * 0/省略 = 未配置，大盘据此写「未配置单价」而不是报一个凭空捏的 ¥ 数。
   */
  costPer1kTokensRmb: z.number().min(0).max(1000).optional(),
  /** 备用模型池：主模型失败/超时后按顺序尝试（最多 3 个） */
  fallbacks: z.array(LlmFallbackInputSchema).max(3).optional(),
});
export type SystemLlmConfigInput = z.infer<typeof SystemLlmConfigInputSchema>;

/* ------------------------------------------------------------------ *
 * 存储形态
 * ------------------------------------------------------------------ */

interface StoredLlmFallback {
  id: string;
  enabled: boolean;
  name: string;
  baseUrl: string;
  model: string;
  apiKeyEnc: EncryptedPayloadEnvelope | null;
  timeoutMs: number;
  /** timeoutMs 是否由管理端显式提交（或来自 NAVHUB_LLM_TIMEOUT_MS）；false = 该值是内置默认 */
  timeoutMsExplicit: boolean;
  temperature: number;
  maxTokens: number;
  jsonMode: JsonMode;
  allowPrivateNetwork: boolean;
  /** 备用池这一跳是否下发思维链；省略时按产品默认「开」 */
  thinking?: boolean | undefined;
}

interface StoredLlmProvider {
  enabled: boolean;
  name: string;
  baseUrl: string;
  model: string;
  apiKeyEnc: EncryptedPayloadEnvelope | null;
  timeoutMs: number;
  /** 同 LlmFallback.timeoutMsExplicit：只有显式提交过才允许「思考态不放宽」 */
  timeoutMsExplicit: boolean;
  temperature: number;
  maxTokens: number;
  jsonMode: JsonMode;
  allowPrivateNetwork: boolean;
  /** 深度思考；旧配置没有该字段时按「开」处理（产品默认） */
  thinking?: boolean | undefined;
  /** 观测大盘折算花费的单价（¥/1K token）；未设则回退环境变量 */
  costPer1kTokensRmb?: number | undefined;
  /** 备用模型池（仅系统级配置使用） */
  fallbacks: StoredLlmFallback[];
  updatedAt: number;
  updatedBy: string | null;
}

const StoredLlmFallbackSchema = z.object({
  id: z.string(),
  enabled: z.boolean().default(true),
  name: z.string().default("备用模型"),
  baseUrl: z.string(),
  model: z.string(),
  apiKeyEnc: z.unknown().nullable().optional(),
  timeoutMs: z.number().default(20_000),
  timeoutMsExplicit: z.boolean().default(false),
  temperature: z.number().default(0.2),
  maxTokens: z.number().default(1024),
  jsonMode: z.enum(["auto", "response_format", "prompt"]).default("auto"),
  allowPrivateNetwork: z.boolean().default(false),
  // 读侧一定要声明：zod 的 object 会剥掉未声明的键，漏一行等于「配置存进去了但永远读不出来」
  thinking: z.boolean().optional(),
});

const StoredLlmProviderSchema = z.object({
  enabled: z.boolean().default(true),
  // 无内置默认：旧记录缺字段时补空串（=未配置），不许再补任何厂商默认值
  name: z.string().default(""),
  baseUrl: z.string().default(""),
  model: z.string().default(""),
  apiKeyEnc: z.unknown().nullable().optional(),
  timeoutMs: z.number().default(20_000),
  // 同 thinking：读侧不声明就等于「管理端填过但永远读不出来」。
  // 默认 false —— 旧库里的记录没人显式填过超时，仍按思考态放宽处理。
  timeoutMsExplicit: z.boolean().default(false),
  temperature: z.number().default(0.2),
  maxTokens: z.number().default(1024),
  jsonMode: z.enum(["auto", "response_format", "prompt"]).default("auto"),
  allowPrivateNetwork: z.boolean().default(false),
  // 同上：管理端「深度思考 = 关」落库后必须在读取时活着回来，
  // 否则 thinking 永远是 undefined → 下游按产品默认「开」处理，
  // 表现为关不掉、超时被抬到 60s、大盘的「思考调用数」恒等于总调用数。
  thinking: z.boolean().optional(),
  costPer1kTokensRmb: z.number().min(0).max(1000).optional(),
  fallbacks: z.array(StoredLlmFallbackSchema).default([]),
  updatedAt: z.number().default(0),
  updatedBy: z.string().nullable().optional(),
});

// 密钥加密口令：优先管理端密钥，未配时用会话密钥
function secretPassphrase(config: AppConfig): string {
  return config.llm.secretsKey || config.sessionSecret;
}

/**
 * 部署方是否显式设定过 LLM 超时（NAVHUB_LLM_TIMEOUT_MS）。
 *
 * 判据必须和 config.ts 的 `num()` 一致：变量存在、非空且能解析成有限数才算「填过」，
 * 写成 `NAVHUB_LLM_TIMEOUT_MS=abc` 时 num() 会退回 20000，这里也必须退回「没填过」，
 * 否则一个坏掉的赋值会把思考态的放宽关掉，表现得像管理员主动要求 20s。
 *
 * 还要比一次 `config.llm.timeoutMs`：`loadConfig(overrides)` 允许测试/嵌入式装配覆盖，
 * 此时环境变量里的数字并没有真正生效，只有落进 config 的那个数字才算「部署方设的」。
 * 之所以直接读 process.env 而不是扩展 AppConfig：超时是否显式属于「解析链」的事实，
 * 只有这一个消费者，加字段要把整条 config 契约牵动一遍。
 */
function envLlmTimeoutConfigured(config: AppConfig): boolean {
  const raw = process.env.NAVHUB_LLM_TIMEOUT_MS;
  if (raw === undefined || raw === "") return false;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed === config.llm.timeoutMs;
}

// 环境变量层默认配置：管理端未存配置时的兜底值
function envDefaults(config: AppConfig): Omit<StoredLlmProvider, "apiKeyEnc" | "updatedAt" | "updatedBy"> {
  return {
    enabled: true,
    name: config.llm.name || "",
    baseUrl: config.llm.baseUrl || "",
    model: config.llm.model || "",
    timeoutMs: config.llm.timeoutMs,
    timeoutMsExplicit: envLlmTimeoutConfigured(config),
    temperature: config.llm.temperature,
    maxTokens: config.llm.maxTokens,
    jsonMode: config.llm.jsonMode,
    allowPrivateNetwork: config.llm.allowPrivateNetwork,
    // 管理端没显式填过单价时，用环境变量的单价兜底；两者都没配就是 0 = 未配置
    costPer1kTokensRmb: config.costPer1kTokensRmb,
    fallbacks: [],
  };
}

// 存储的 provider 转运行期 provider：补默认 thinking 与显式超时标志
function toProvider(stored: StoredLlmProvider, apiKey: string | null, allowPrivateNetwork: boolean): LlmProvider {
  return {
    name: stored.name,
    baseUrl: stored.baseUrl,
    model: stored.model,
    apiKey,
    timeoutMs: stored.timeoutMs,
    timeoutMsExplicit: stored.timeoutMsExplicit === true,
    temperature: stored.temperature,
    maxTokens: stored.maxTokens,
    jsonMode: stored.jsonMode,
    allowPrivateNetwork,
    // 旧配置没有 thinking 字段 → 按产品默认「开」处理
    thinking: stored.thinking ?? true,
  };
}

// 备用池条目转运行期 provider：thinking 省略时由调用点按默认处理
function fallbackToProvider(fb: StoredLlmFallback, apiKey: string): LlmProvider {
  return {
    name: fb.name,
    baseUrl: fb.baseUrl,
    model: fb.model,
    apiKey,
    timeoutMs: fb.timeoutMs,
    timeoutMsExplicit: fb.timeoutMsExplicit === true,
    temperature: fb.temperature,
    maxTokens: fb.maxTokens,
    jsonMode: fb.jsonMode,
    allowPrivateNetwork: fb.allowPrivateNetwork,
    // 省略时由调用点按产品默认「开」处理；显式关掉必须能关掉
    thinking: fb.thinking,
  };
}

// 加密 API 密钥明文，返回加密信封
async function sealKey(ctx: AppContext, plain: string): Promise<EncryptedPayloadEnvelope> {
  return encryptGenericPayload(plain, secretPassphrase(ctx.config), SECRET_TYPE);
}

// 解密 API 密钥：信封为空、口令轮换或密文损坏时返回 null，不抛错
async function openKey(ctx: AppContext, envelope: EncryptedPayloadEnvelope | null): Promise<string | null> {
  if (!envelope) return null;
  try {
    const value = await decryptGenericPayload<string>(envelope, secretPassphrase(ctx.config));
    return typeof value === "string" && value.trim() ? value : null;
  } catch {
    // 口令轮换或密文损坏：按「无密钥」处理，管理端可重新填写
    return null;
  }
}

// 读管理端保存的系统级 LLM 配置：校验失败返回 null
async function readStoredSystem(ctx: AppContext): Promise<StoredLlmProvider | null> {
  const raw = await ctx.repo.getSystemState<unknown>(SYSTEM_LLM_CONFIG_KEY);
  if (!raw || typeof raw !== "object") return null;
  const parsed = StoredLlmProviderSchema.safeParse(raw);
  if (!parsed.success) return null;
  return {
    ...envDefaults(ctx.config),
    ...parsed.data,
    apiKeyEnc: (parsed.data.apiKeyEnc ?? null) as EncryptedPayloadEnvelope | null,
    fallbacks: parsed.data.fallbacks.map((fb) => ({
      ...fb,
      apiKeyEnc: (fb.apiKeyEnc ?? null) as EncryptedPayloadEnvelope | null,
    })),
    updatedBy: parsed.data.updatedBy ?? null,
  };
}

// 读用户级 LLM 配置：校验失败返回 null；个人配置不存备用池、禁私网
async function readStoredUser(ctx: AppContext, identity: string): Promise<StoredLlmProvider | null> {
  const row = await ctx.repo.getUserLlmConfig(identity);
  if (!row) return null;
  const parsed = StoredLlmProviderSchema.safeParse(row.provider);
  if (!parsed.success) return null;
  return {
    ...envDefaults(ctx.config),
    ...parsed.data,
    allowPrivateNetwork: false,
    apiKeyEnc: (parsed.data.apiKeyEnc ?? null) as EncryptedPayloadEnvelope | null,
    // 个人配置不存备用池：统一复用系统级备用模型（安全网）
    fallbacks: [],
    updatedAt: parsed.data.updatedAt ?? row.updatedAt,
    updatedBy: parsed.data.updatedBy ?? null,
  };
}

/* ------------------------------------------------------------------ *
 * 解析链
 * ------------------------------------------------------------------ */

/**
 * 观测大盘折算花费用的单价（¥/1K token）。
 *
 * 口径：管理端显式填的值 > 环境变量 NAVHUB_LLM_COST_PER_1K_TOKENS > 0。
 * 返回 0 代表「没配」——调用方必须据此回 null，而不是按某个默认报价折算：
 * 任何写死的单价都会让运维面板上的 ¥ 数变成假账。
 */
export async function getLlmCostUnitPriceRmb(ctx: AppContext): Promise<number> {
  const stored = await readStoredSystem(ctx);
  // stored 为 null（管理端从没存过配置）时 readStoredSystem 不会兜底环境变量，这里补上
  const value = stored?.costPer1kTokensRmb ?? ctx.config.costPer1kTokensRmb;
  return typeof value === "number" && value > 0 ? value : 0;
}

export type LlmSource = "user" | "system" | "env" | "default";

export interface ResolvedLlm {
  provider: LlmProvider;
  /** 备用模型池（主模型失败/超时后按顺序尝试），无则为空数组 */
  fallbacks: LlmProvider[];
  source: LlmSource;
}

/**
 * resolveLlm 的 30s 进程内缓存（M18）。
 *
 * 每次调用要读两次库（系统配置 + 用户配置）再解密一次密钥；Copilot、画布、
 * 插件生成、富化等热点路径每个请求都调 1~2 次，全是重复劳动。
 * 缓存按身份分桶（无身份 = 系统级桶），TTL 30s：配置写路径
 * （save/reset 系统级、save/delete 用户级）会立即失效对应 ctx 的全部桶，
 * 所以管理端改配置后最长 30s 生效、通常立刻生效；TTL 只是兜底，不是「改完等 30 秒」。
 *
 * 缓存按 ctx 分桶（WeakMap）：测试里常有 `{ ...ctx, config: envConfig }` 这种
 * 「同库不同配置」的派生 ctx，解析结果依赖 ctx.config（环境变量兜底层），
 * 模块级单桶会在这里串味。生产只有一个 ctx，分桶没有额外成本。
 *
 * 缓存键里除了身份，还带一份环境层指纹（见 envLlmFingerprint）：
 * 解析结果依赖 ctx.config.llm，但它不在任何写函数的失效路径上——
 * 测试与嵌入式装配会直接改写 ctx.config.llm（如「拔掉 apiKey 模拟未配置模型」），
 * 若键里没有它，改完 30s 内仍读到旧快照：审计会拿着已不存在的模型继续出分，
 * 「未配置模型必须 pending_review」这类用例就是这么红的。指纹进键后，
 * 这类改写天然打散缓存，无需调用方记得调 invalidateLlmCache。
 * （库里那半仍靠写路径失效；直接 repo.setSystemState 绕过写函数的，
 * 调用方必须在写后调 invalidateLlmCache(ctx)，见 llm-timeout-explicit.test.ts。）
 *
 * 返回的是缓存对象本身：调用方只读不改（callLlm / enrichLlmOf / 视图层都只读），
 * 与 ctx.config 的共享方式一致。
 */
const LLM_CACHE_TTL_MS = 30_000;
const resolveLlmCaches = new WeakMap<AppContext, Map<string, { at: number; value: ResolvedLlm }>>();

/** 短哈希（FNV-1a 32 位）：只用于「值变没变」的指纹，不做安全用途。 */
function shortHash(value: string | null | undefined): string {
  if (value == null || value === "") return "-";
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

/**
 * 环境层指纹：resolveLlmUncached 读到的全部 ctx.config 侧输入。
 *
 * apiKey / secretsKey 只进哈希不进明文：缓存键是常驻内存的字符串，
 * 不能让轮换掉的旧密钥躺在里面。其它字段都是非敏感的配置值，直接拼。
 * NAVHUB_LLM_TIMEOUT_MS 也要进：timeoutMsExplicit 的判定读它。
 */
function envLlmFingerprint(config: AppConfig): string {
  const llm = config.llm;
  return [
    llm.name,
    llm.baseUrl,
    llm.model,
    shortHash(llm.apiKey),
    String(llm.timeoutMs),
    String(llm.temperature),
    String(llm.maxTokens),
    llm.jsonMode,
    llm.allowPrivateNetwork ? "private" : "public",
    llm.thinking ? "thinking" : "no-thinking",
    shortHash(llm.secretsKey),
    process.env.NAVHUB_LLM_TIMEOUT_MS ?? "",
  ].join("|");
}

// 取某上下文的解析缓存桶，不存在时新建
function resolveLlmCacheOf(ctx: AppContext): Map<string, { at: number; value: ResolvedLlm }> {
  let cache = resolveLlmCaches.get(ctx);
  if (!cache) {
    cache = new Map();
    resolveLlmCaches.set(ctx, cache);
  }
  return cache;
}

/**
 * 清空某上下文的 LLM 解析缓存。
 * @param ctx 应用上下文
 */
export function invalidateLlmCache(ctx: AppContext): void {
  resolveLlmCaches.get(ctx)?.clear();
}

/** 解出可用的备用 provider（跳过停用项与无密钥项） */
async function resolveFallbacks(ctx: AppContext, stored: StoredLlmProvider | null): Promise<LlmProvider[]> {
  if (!stored || !stored.enabled) return [];
  const out: LlmProvider[] = [];
  for (const fb of stored.fallbacks) {
    if (!fb.enabled) continue;
    const key = await openKey(ctx, fb.apiKeyEnc);
    if (!key) continue;
    out.push(fallbackToProvider(fb, key));
  }
  return out;
}

/**
 * 解析「本次请求该用哪个模型」。
 *
 * - 用户配置需同时满足「存在 + enabled + 能解出密钥」，否则回退系统层；
 * - 系统层 enabled=false 视为「管理端显式关闭」：返回无密钥 provider，
 *   调用方据此跳过 LLM（不会被环境变量意外复活）；
 * - 无身份（任务队列等）直接走系统层；
 * - 备用池始终取系统级配置（个人配置失败时也能兜底）。
 */
export async function resolveLlm(ctx: AppContext, identity?: string | null): Promise<ResolvedLlm> {
  const cache = resolveLlmCacheOf(ctx);
  // 键 = 身份 + 环境层指纹：ctx.config.llm 被直接改写时旧桶自然失效
  // （见上面缓存注释；只按身份分桶会在「拔掉 apiKey」后继续返回旧模型）。
  const cacheKey = (identity ?? "") + "\n" + envLlmFingerprint(ctx.config);
  const cached = cache.get(cacheKey);
  if (cached && Date.now() - cached.at < LLM_CACHE_TTL_MS) {
    return cached.value;
  }
  const resolved = await resolveLlmUncached(ctx, identity);
  cache.set(cacheKey, { at: Date.now(), value: resolved });
  return resolved;
}

/**
 * 无缓存解析本次请求该用哪个模型：用户配置优先，系统关闭即停用，无配置回退环境变量。
 * @param ctx 应用上下文
 * @param identity 用户身份，可为空
 * @returns 解析出的 provider、备用池与来源
 */
async function resolveLlmUncached(ctx: AppContext, identity?: string | null): Promise<ResolvedLlm> {
  const system = await readStoredSystem(ctx);
  const systemFallbacks = await resolveFallbacks(ctx, system);

  if (identity) {
    const user = await readStoredUser(ctx, identity);
    if (user && user.enabled) {
      const userKey = await openKey(ctx, user.apiKeyEnc);
      if (userKey) return { provider: toProvider(user, userKey, false), fallbacks: systemFallbacks, source: "user" };
    }
  }

  if (system) {
    if (!system.enabled) {
      return {
        // 显式关闭：不只清空密钥，也撤销「放行内网」。否则免密钥的本地网关
        // 仍会被判定为可用（llmProviderReady 只看 allowPrivateNetwork），
        // 等于绕过管理端的关闭开关。
        provider: toProvider(system, null, false),
        fallbacks: [],
        source: "system",
      };
    }
    const key = (await openKey(ctx, system.apiKeyEnc)) ?? ctx.config.llm.apiKey;
    return { provider: toProvider(system, key, system.allowPrivateNetwork), fallbacks: systemFallbacks, source: "system" };
  }

  const env: LlmProvider = {
    name: ctx.config.llm.name,
    baseUrl: ctx.config.llm.baseUrl,
    model: ctx.config.llm.model,
    apiKey: ctx.config.llm.apiKey,
    timeoutMs: ctx.config.llm.timeoutMs,
    timeoutMsExplicit: envLlmTimeoutConfigured(ctx.config),
    temperature: ctx.config.llm.temperature,
    maxTokens: ctx.config.llm.maxTokens,
    jsonMode: ctx.config.llm.jsonMode,
    allowPrivateNetwork: ctx.config.llm.allowPrivateNetwork,
    thinking: ctx.config.llm.thinking,
  };
  return { provider: env, fallbacks: [], source: env.apiKey ? "env" : "default" };
}

/**
 * 转成富化模块使用的 LlmConfig（含备用池）。
 * 放在这里而不是调用点重复拼装：类型收敛 + 默认值只有一处。
 */
export function enrichLlmOf(resolved: ResolvedLlm): LlmConfig {
  const base: LlmConfig = {
    baseUrl: resolved.provider.baseUrl,
    apiKey: resolved.provider.apiKey ?? null,
    model: resolved.provider.model,
    timeoutMs: resolved.provider.timeoutMs ?? 20_000,
    timeoutMsExplicit: resolved.provider.timeoutMsExplicit === true,
    jsonMode: resolved.provider.jsonMode,
    allowPrivateNetwork: resolved.provider.allowPrivateNetwork,
    thinking: resolved.provider.thinking ?? true,
    fallbacks: resolved.fallbacks.map((fb) => ({
      baseUrl: fb.baseUrl,
      apiKey: fb.apiKey ?? null,
      model: fb.model,
      timeoutMs: fb.timeoutMs ?? 20_000,
      timeoutMsExplicit: fb.timeoutMsExplicit === true,
      jsonMode: fb.jsonMode,
      allowPrivateNetwork: fb.allowPrivateNetwork,
    })),
  };
  return base;
}

/** 配置变更后刷新能力位（/api/health、metrics、启动日志共用） */
export async function refreshLlmCapability(ctx: AppContext): Promise<void> {
  try {
    const { provider } = await resolveLlm(ctx);
    ctx.capabilities.llm = llmProviderReady(provider);
  } catch {
    ctx.capabilities.llm = false;
  }
}

/**
 * provider 是否可用于真实调用。
 *
 * 不能只看 `apiKey`：本地 Ollama 等自托管网关不需要密钥，配置页预设也明确写着
 * 「可留空」。是否放行由 `allowPrivateNetwork` 控制 —— 它只能由管理员在系统级
 * 配置里开启（用户级配置强制为 false），因此不存在匿名用户借空密钥访问内网的路径。
 */
export function llmProviderReady(
  provider: { apiKey?: string | null; allowPrivateNetwork?: boolean | undefined } | null | undefined,
): boolean {
  if (!provider) return false;
  return Boolean(provider.apiKey) || provider.allowPrivateNetwork === true;
}

/**
 * 任一候选可用即视为「模型能跑」。
 *
 * 只看主模型会把「主模型没配密钥、备用池可用」误判成未配置：路由据此回
 * `degraded=unconfigured` 的 JSON 降级，用户永远走不到本来能工作的备用模型。
 * 轮换语义在 `callLlmStream` 里：可用候选按序尝试，不可用的直接跳过。
 */
export function llmProviderReadyAny(
  resolved: Pick<ResolvedLlm, "provider" | "fallbacks"> | null | undefined,
): boolean {
  if (!resolved) return false;
  return llmProviderReady(resolved.provider) || resolved.fallbacks.some((fb) => llmProviderReady(fb));
}

/* ------------------------------------------------------------------ *
 * 视图（掩码）
 * ------------------------------------------------------------------ */

export interface LlmFallbackView {
  id: string;
  enabled: boolean;
  name: string;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  apiKeyMasked: string;
  timeoutMs: number;
  /** timeoutMs 是否显式配置过（见 LlmProvider.timeoutMsExplicit） */
  timeoutMsExplicit: boolean;
  /** 思考态请求真正生效的超时：未显式配置时会被内置下限抬到 60s */
  thinkingTimeoutMsEffective: number;
  temperature: number;
  maxTokens: number;
  jsonMode: JsonMode;
  allowPrivateNetwork: boolean;
}

export interface LlmConfigView {
  configured: boolean;
  source: "db" | "env" | "default";
  enabled: boolean;
  name: string;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  apiKeyMasked: string;
  timeoutMs: number;
  /** timeoutMs 是否显式配置过；false = 该值来自内置默认，思考态请求会被抬到 60s */
  timeoutMsExplicit: boolean;
  /** 思考态（思维链确实下发时）真正生效的超时，与 llm.ts 的 resolveRequestTimeout 同一口径 */
  thinkingTimeoutMsEffective: number;
  temperature: number;
  maxTokens: number;
  jsonMode: JsonMode;
  allowPrivateNetwork: boolean;
  /** 深度思考（默认开；可在配置页关闭） */
  thinking: boolean;
  /** 观测大盘折算花费的单价（¥/1K token）；0 = 未配置 */
  costPer1kTokensRmb: number;
  /** 备用模型池（仅系统级；密钥只回显掩码） */
  fallbacks: LlmFallbackView[];
  updatedAt: number | null;
  updatedBy: string | null;
  /** 最终生效的模型信息与来源 */
  effective: { source: "system" | "env" | "default"; name: string; model: string; baseUrl: string };
}

// 把存储的 provider 转管理端视图：密钥只给掩码，thinking 缺省按开处理
function viewOf(stored: StoredLlmProvider, key: string | null, source: "db" | "env" | "default", effective?: LlmConfigView["effective"]): LlmConfigView {
  return {
    configured: Boolean(key),
    source,
    enabled: stored.enabled,
    name: stored.name,
    baseUrl: stored.baseUrl,
    model: stored.model,
    hasApiKey: Boolean(key),
    apiKeyMasked: maskApiKey(key),
    timeoutMs: stored.timeoutMs,
    timeoutMsExplicit: stored.timeoutMsExplicit === true,
    thinkingTimeoutMsEffective: resolveRequestTimeout(
      { timeoutMs: stored.timeoutMs, timeoutMsExplicit: stored.timeoutMsExplicit === true },
      stored.thinking ?? true,
    ),
    temperature: stored.temperature,
    maxTokens: stored.maxTokens,
    jsonMode: stored.jsonMode,
    allowPrivateNetwork: stored.allowPrivateNetwork,
    thinking: stored.thinking ?? true,
    costPer1kTokensRmb: stored.costPer1kTokensRmb ?? 0,
    fallbacks: [],
    updatedAt: stored.updatedAt || null,
    updatedBy: stored.updatedBy,
    effective: effective ?? {
      source: source === "db" ? "system" : source,
      name: stored.name,
      model: stored.model,
      baseUrl: stored.baseUrl,
    },
  };
}

/**
 * 取系统级 LLM 配置视图：已存配置优先，否则按环境变量 / 默认值展示。
 * @param ctx 应用上下文
 * @returns 配置视图
 */
export async function getSystemLlmConfigView(ctx: AppContext): Promise<LlmConfigView> {
  const resolved = await resolveLlm(ctx);
  const effective: LlmConfigView["effective"] = {
    source: resolved.source === "user" ? "system" : (resolved.source as "system" | "env" | "default"),
    name: resolved.provider.name || "",
    model: resolved.provider.model,
    baseUrl: resolved.provider.baseUrl,
  };
  const stored = await readStoredSystem(ctx);
  if (stored) {
    const key = (await openKey(ctx, stored.apiKeyEnc)) ?? ctx.config.llm.apiKey;
    const fallbacks: LlmFallbackView[] = [];
    for (const fb of stored.fallbacks) {
      const fbKey = await openKey(ctx, fb.apiKeyEnc);
      fallbacks.push({
        id: fb.id,
        enabled: fb.enabled,
        name: fb.name,
        baseUrl: fb.baseUrl,
        model: fb.model,
        hasApiKey: Boolean(fbKey),
        apiKeyMasked: maskApiKey(fbKey),
        timeoutMs: fb.timeoutMs,
        timeoutMsExplicit: fb.timeoutMsExplicit === true,
        thinkingTimeoutMsEffective: resolveRequestTimeout(
          { timeoutMs: fb.timeoutMs, timeoutMsExplicit: fb.timeoutMsExplicit === true },
          fb.thinking ?? true,
        ),
        temperature: fb.temperature,
        maxTokens: fb.maxTokens,
        jsonMode: fb.jsonMode,
        allowPrivateNetwork: fb.allowPrivateNetwork,
      });
    }
    return { ...viewOf(stored, key, "db", effective), fallbacks, effective };
  }
  const envKey = ctx.config.llm.apiKey;
  const defaults: StoredLlmProvider = {
    ...envDefaults(ctx.config),
    apiKeyEnc: null,
    updatedAt: 0,
    updatedBy: null,
  };
  return { ...viewOf(defaults, envKey, envKey ? "env" : "default", effective), effective };
}

/* ------------------------------------------------------------------ *
 * 写入（系统级）
 * ------------------------------------------------------------------ */

export async function saveSystemLlmConfig(
  ctx: AppContext,
  input: SystemLlmConfigInput,
  actor: string,
  ip?: string,
  actorKind = "admin",
): Promise<LlmConfigView> {
  const existing = await readStoredSystem(ctx);
  const base: StoredLlmProvider = existing ?? {
    ...envDefaults(ctx.config),
    apiKeyEnc: null,
    updatedAt: 0,
    updatedBy: null,
  };

  // 有效安全开关：本次显式值 > 既有配置 > 环境默认；SSRF 校验必须用它
  const allowPrivate = typeof input.allowPrivateNetwork === "boolean" ? input.allowPrivateNetwork : base.allowPrivateNetwork;
  await assertLlmEndpoint(input.baseUrl, allowPrivate); // 抛 LlmError -> 路由层转 400

  let apiKeyEnc = base.apiKeyEnc;
  const rawKey = typeof input.apiKey === "string" ? input.apiKey.trim() : undefined;
  if (rawKey !== undefined) {
    apiKeyEnc = rawKey === "" ? null : await sealKey(ctx, rawKey);
  }

  // 备用池：整表替换；未给 apiKey 的条目按 id 沿用旧密文
  const existingById = new Map((existing?.fallbacks ?? []).map((fb) => [fb.id, fb]));
  let fallbacks = existing?.fallbacks ?? [];
  if (input.fallbacks !== undefined) {
    const next: StoredLlmFallback[] = [];
    for (const fb of input.fallbacks) {
      const prev = fb.id ? existingById.get(fb.id) : undefined;
      const fbAllowPrivate =
        typeof fb.allowPrivateNetwork === "boolean" ? fb.allowPrivateNetwork : prev?.allowPrivateNetwork ?? allowPrivate;
      await assertLlmEndpoint(fb.baseUrl, fbAllowPrivate); // 抛 LlmError -> 路由层转 400

      let fbKeyEnc = prev?.apiKeyEnc ?? null;
      const fbRawKey = typeof fb.apiKey === "string" ? fb.apiKey.trim() : undefined;
      if (fbRawKey !== undefined) {
        fbKeyEnc = fbRawKey === "" ? null : await sealKey(ctx, fbRawKey);
      }

      next.push({
        id: fb.id ?? "fb-" + randomBytes(6).toString("hex"),
        enabled: fb.enabled ?? true,
        name: fb.name ?? prev?.name ?? "备用模型",
        baseUrl: fb.baseUrl,
        model: fb.model,
        apiKeyEnc: fbKeyEnc,
        timeoutMs: fb.timeoutMs ?? prev?.timeoutMs ?? 20_000,
        // 本次显式填了超时 = 这一跳锁定该值；省略 = 沿用旧条目的显式性（与 apiKey 同的「不填不改」语义）
        timeoutMsExplicit: fb.timeoutMs !== undefined ? true : (prev?.timeoutMsExplicit ?? false),
        temperature: fb.temperature ?? prev?.temperature ?? 0.2,
        maxTokens: fb.maxTokens ?? prev?.maxTokens ?? 1024,
        jsonMode: fb.jsonMode ?? prev?.jsonMode ?? "auto",
        allowPrivateNetwork: fbAllowPrivate,
        // 省略 = 沿用该条既有的思考开关（与 apiKey 同的「不填不改」语义）
        thinking: fb.thinking ?? prev?.thinking,
      });
    }
    fallbacks = next;
  }

  const stored: StoredLlmProvider = {
    enabled: input.enabled ?? base.enabled,
    name: input.name ?? base.name,
    baseUrl: input.baseUrl,
    model: input.model,
    apiKeyEnc,
    timeoutMs: input.timeoutMs ?? base.timeoutMs,
    // 只有本次真的提交了 timeoutMs 才判为「显式」；省略时沿用既有判定（无既有条目则是环境变量说了算），
    // 不能让「管理端从没填过、值是 envDefaults 兜出来的 20000」被读成「管理员要求 20 秒」。
    timeoutMsExplicit: input.timeoutMs !== undefined ? true : base.timeoutMsExplicit,
    temperature: input.temperature ?? base.temperature,
    maxTokens: input.maxTokens ?? base.maxTokens,
    jsonMode: input.jsonMode ?? base.jsonMode,
    // 产品默认开；显式关掉才落 false
    thinking: input.thinking ?? base.thinking ?? true,
    // 显式填 0 = 清除单价（大盘回到「未配置」），省略 = 沿用原值
    costPer1kTokensRmb: input.costPer1kTokensRmb ?? base.costPer1kTokensRmb ?? 0,
    allowPrivateNetwork: allowPrivate,
    fallbacks,
    updatedAt: Date.now(),
    updatedBy: actor,
  };

  await ctx.repo.withTransaction(async () => {
    await ctx.repo.setSystemState(SYSTEM_LLM_CONFIG_KEY, stored);
    await ctx.repo.auditStrict({
      actor, actorKind, action: "llm.config.set", target: SYSTEM_LLM_CONFIG_KEY,
      diff: {
        model: stored.model, baseUrl: stored.baseUrl, enabled: stored.enabled,
        allowPrivateNetwork: stored.allowPrivateNetwork, fallbackCount: stored.fallbacks.length,
        apiKeyChanged: rawKey !== undefined,
      },
      ip,
    });
  });
  invalidateLlmCache(ctx);
  await refreshLlmCapability(ctx);
  return getSystemLlmConfigView(ctx);
}

/**
 * 重置系统级 LLM 配置：删库里配置、清缓存、记审计并刷新能力位。
 * @param ctx 应用上下文
 * @param actor 操作者
 * @param ip 来源 IP
 * @returns 重置后的配置视图
 */
export async function resetSystemLlmConfig(ctx: AppContext, actor: string, ip?: string, actorKind = "admin"): Promise<LlmConfigView> {
  await ctx.repo.withTransaction(async () => {
    await ctx.repo.deleteSystemState(SYSTEM_LLM_CONFIG_KEY);
    await ctx.repo.auditStrict({ actor, actorKind, action: "llm.config.reset", target: SYSTEM_LLM_CONFIG_KEY, ip });
  });
  invalidateLlmCache(ctx);
  await refreshLlmCapability(ctx);
  return getSystemLlmConfigView(ctx);
}

/* ------------------------------------------------------------------ *
 * 密钥轮换（M19）
 * ------------------------------------------------------------------ */

export interface RotateLlmKeyInput {
  /** 新密钥明文（调用方显式提供；只进加密信封，不落日志、不回显） */
  apiKey: string;
  /** 备用池条目 id；省略 = 轮换主模型密钥 */
  fallbackId?: string | undefined;
}

/**
 * 轮换已存密钥：旧密文直接替换，不保留旧密钥。
 *
 * 只换密钥，不动 baseUrl / model / 超时等其它字段（轮换不是改配置）。
 * 没有已存系统配置时拒绝：DB 里没有可轮换的密文，调用方应先走保存接口建配置。
 * 轮换后立即失效 resolveLlm 缓存并刷新能力位，否则 30s 内仍用旧密钥建连。
 */
export async function rotateSystemLlmKey(
  ctx: AppContext,
  input: RotateLlmKeyInput,
  actor: string,
  ip?: string,
  actorKind = "admin",
): Promise<LlmConfigView> {
  const apiKey = input.apiKey.trim();
  if (!apiKey) {
    throw new LlmError("config", "请提供新密钥");
  }
  const stored = await readStoredSystem(ctx);
  if (!stored) {
    throw new LlmError("config", "尚未保存系统模型配置，请先保存配置再轮换密钥");
  }
  const sealed = await sealKey(ctx, apiKey);
  let target = "main";
  if (input.fallbackId) {
    const fb = stored.fallbacks.find((f) => f.id === input.fallbackId);
    if (!fb) {
      throw new LlmError("config", "备用模型不存在：" + input.fallbackId);
    }
    fb.apiKeyEnc = sealed;
    target = "fallback:" + fb.id;
  } else {
    stored.apiKeyEnc = sealed;
  }
  stored.updatedAt = Date.now();
  stored.updatedBy = actor;
  await ctx.repo.withTransaction(async () => {
    await ctx.repo.setSystemState(SYSTEM_LLM_CONFIG_KEY, stored);
    await ctx.repo.auditStrict({
      actor, actorKind, action: "llm.config.key_rotated",
      target: SYSTEM_LLM_CONFIG_KEY, diff: { target, model: stored.model }, ip,
    });
  });
  invalidateLlmCache(ctx);
  await refreshLlmCapability(ctx);
  return getSystemLlmConfigView(ctx);
}

/* ------------------------------------------------------------------ *
 * 用户级
 * ------------------------------------------------------------------ */

export interface UserLlmConfigView {
  configured: boolean;
  enabled: boolean;
  name: string;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  apiKeyMasked: string;
  timeoutMs: number;
  /** timeoutMs 是否显式配置过；false = 该值来自上层默认，思考态请求会被抬到 60s */
  timeoutMsExplicit: boolean;
  /** 思考态（思维链确实下发时）真正生效的超时，与 llm.ts 的 resolveRequestTimeout 同一口径 */
  thinkingTimeoutMsEffective: number;
  temperature: number;
  maxTokens: number;
  jsonMode: JsonMode;
  thinking: boolean;
  updatedAt: number | null;
  /** 系统默认摘要（不含地址与密钥），供「跟随系统」提示 */
  system: { source: "db" | "env" | "default"; name: string; model: string };
  /** 最终生效的模型信息与来源 */
  effective: { source: "user" | "system" | "env" | "default"; name: string; model: string; baseUrl: string };
}

// 系统默认摘要（不含地址与密钥）：已存配置按 db，否则按环境变量 / 默认值
async function systemSummary(ctx: AppContext): Promise<UserLlmConfigView["system"]> {
  const stored = await readStoredSystem(ctx);
  if (stored) return { source: "db", name: stored.name, model: stored.model };
  return {
    source: ctx.config.llm.apiKey ? "env" : "default",
    name: ctx.config.llm.name,
    model: ctx.config.llm.model,
  };
}

/**
 * 取用户级 LLM 配置视图：含个人配置、系统摘要与最终生效模型。
 * @param ctx 应用上下文
 * @param identity 用户身份
 * @returns 用户配置视图
 */
export async function getUserLlmConfigView(ctx: AppContext, identity: string): Promise<UserLlmConfigView> {
  const stored = await readStoredUser(ctx, identity);
  const system = await systemSummary(ctx);
  const resolved = await resolveLlm(ctx, identity);
  const effective: UserLlmConfigView["effective"] = {
    source: resolved.source,
    name: resolved.provider.name || "",
    model: resolved.provider.model,
    baseUrl: resolved.provider.baseUrl,
  };
  if (!stored) {
    return {
      configured: false,
      enabled: false,
      name: "",
      baseUrl: "",
      model: "",
      hasApiKey: false,
      apiKeyMasked: "",
      timeoutMs: ctx.config.llm.timeoutMs,
      timeoutMsExplicit: envLlmTimeoutConfigured(ctx.config),
      thinkingTimeoutMsEffective: resolveRequestTimeout(
        { timeoutMs: ctx.config.llm.timeoutMs, timeoutMsExplicit: envLlmTimeoutConfigured(ctx.config) },
        ctx.config.llm.thinking,
      ),
      temperature: ctx.config.llm.temperature,
      maxTokens: ctx.config.llm.maxTokens,
      jsonMode: ctx.config.llm.jsonMode,
      thinking: ctx.config.llm.thinking,
      updatedAt: null,
      system,
      effective,
    };
  }
  const key = await openKey(ctx, stored.apiKeyEnc);
  return {
    configured: Boolean(key),
    enabled: stored.enabled,
    name: stored.name,
    baseUrl: stored.baseUrl,
    model: stored.model,
    hasApiKey: Boolean(key),
    apiKeyMasked: maskApiKey(key),
    timeoutMs: stored.timeoutMs,
    timeoutMsExplicit: stored.timeoutMsExplicit === true,
    thinkingTimeoutMsEffective: resolveRequestTimeout(
      { timeoutMs: stored.timeoutMs, timeoutMsExplicit: stored.timeoutMsExplicit === true },
      stored.thinking ?? true,
    ),
    temperature: stored.temperature,
    maxTokens: stored.maxTokens,
    jsonMode: stored.jsonMode,
    thinking: stored.thinking ?? true,
    updatedAt: stored.updatedAt || null,
    system,
    effective,
  };
}

/**
 * 保存用户级 LLM 配置：禁私网端点，无密钥拒绝保存，保存后清缓存并记审计。
 * @param ctx 应用上下文
 * @param identity 用户身份
 * @param input 待保存的 provider 输入
 * @param ip 来源 IP
 * @returns 保存后的用户配置视图
 */
export async function saveUserLlmConfig(
  ctx: AppContext,
  identity: string,
  input: LlmProviderInput,
  ip?: string,
): Promise<UserLlmConfigView> {
  // 用户级一律禁私网：个人自定义端点不能成为探测内网的跳板
  await assertLlmEndpoint(input.baseUrl, false);

  const existing = await readStoredUser(ctx, identity);
  let apiKeyEnc = existing?.apiKeyEnc ?? null;
  const rawKey = typeof input.apiKey === "string" ? input.apiKey.trim() : undefined;
  if (rawKey !== undefined) {
    apiKeyEnc = rawKey === "" ? null : await sealKey(ctx, rawKey);
  }

  const stored: StoredLlmProvider = {
    enabled: input.enabled ?? true,
    name: input.name ?? existing?.name ?? "自定义模型",
    baseUrl: input.baseUrl,
    model: input.model,
    apiKeyEnc,
    timeoutMs: input.timeoutMs ?? existing?.timeoutMs ?? ctx.config.llm.timeoutMs,
    // 个人配置同理：本次提交才算显式；沿用既有显式性，旧记录一律 false（保持当前线上行为）
    timeoutMsExplicit: input.timeoutMs !== undefined ? true : (existing?.timeoutMsExplicit ?? false),
    temperature: input.temperature ?? existing?.temperature ?? ctx.config.llm.temperature,
    maxTokens: input.maxTokens ?? existing?.maxTokens ?? ctx.config.llm.maxTokens,
    jsonMode: input.jsonMode ?? existing?.jsonMode ?? ctx.config.llm.jsonMode,
    thinking: input.thinking ?? existing?.thinking ?? ctx.config.llm.thinking,
    allowPrivateNetwork: false,
    fallbacks: [],
    updatedAt: Date.now(),
    updatedBy: identity,
  };

  // 无密钥的个人配置会在解析链里被跳过（等于没配），必须明确拒绝而不是静默保存
  if (!stored.apiKeyEnc) {
    throw new LlmError("config", "请填写 API 密钥：没有密钥的个人模型不会生效");
  }

  await ctx.repo.upsertUserLlmConfig(identity, stored as unknown as Record<string, unknown>);
  invalidateLlmCache(ctx);
  await ctx.repo.audit({
    actor: identity,
    actorKind: "user",
    action: "llm.config.user.set",
    target: "user_llm_configs",
    diff: { model: stored.model, apiKeyChanged: rawKey !== undefined },
    ip,
  });
  return getUserLlmConfigView(ctx, identity);
}

/**
 * 删除用户级 LLM 配置：删库、清缓存、记审计。
 * @param ctx 应用上下文
 * @param identity 用户身份
 * @param ip 来源 IP
 * @returns 删除后的用户配置视图（回落系统）
 */
export async function deleteUserLlmConfig(ctx: AppContext, identity: string, ip?: string): Promise<UserLlmConfigView> {
  await ctx.repo.deleteUserLlmConfig(identity);
  invalidateLlmCache(ctx);
  await ctx.repo.audit({
    actor: identity,
    actorKind: "user",
    action: "llm.config.user.reset",
    target: "user_llm_configs",
    ip,
  });
  return getUserLlmConfigView(ctx, identity);
}

/* ------------------------------------------------------------------ *
 * 连通性测试
 * ------------------------------------------------------------------ */

export interface LlmTestResult {
  ok: boolean;
  latencyMs: number;
  model: string;
  replyPreview: string;
  error?: string;
  code?: string;
  status?: number | undefined;
}

/**
 * 用候选配置发一次最小请求。
 *
 * ⚠️ 安全边界（2026-11-06 深扫 P0）：**不得回退任何已存密钥**。
 * 旧实现「未填密钥 → 用户级已存 → 系统级已存 → 环境变量」让 public 路由
 * `/api/user/ai/config/test` 的匿名访客只需省略 apiKey、把 baseUrl 指向自己的
 * 公网服务器，就能让服务端把系统 LLM Key 以 `Authorization: Bearer` 发出去
 * （assertLlmEndpoint 只拦私网，拦不住凭据外带；密钥加密落库在出库这一刻失效）。
 * 现在连通性测试必须显式携带待测试的 apiKey；只想测「已保存配置」请走正式保存接口
 * 再测，或由调用方自己取出密钥显式传入（服务端不代劳解密）。
 * 本地 Ollama 等 allowPrivate 端点本就无需密钥，保持可用。
 */
export async function testLlmProvider(
  ctx: AppContext,
  input: LlmProviderInput & { allowPrivateNetwork?: boolean | undefined },
  identity?: string | null,
): Promise<LlmTestResult> {
  const allowPrivate = input.allowPrivateNetwork === true;
  await assertLlmEndpoint(input.baseUrl, allowPrivate);

  const apiKey = typeof input.apiKey === "string" && input.apiKey.trim() ? input.apiKey.trim() : null;

  if (!apiKey && !allowPrivate) {
    return {
      ok: false,
      latencyMs: 0,
      model: input.model,
      replyPreview: "",
      error: "连通性测试必须显式提供待测试的 API 密钥（不会使用已保存的配置）",
      code: "config",
    };
  }

  const startedAt = Date.now();
  try {
    const result = await chatCompletion(
      {
        baseUrl: input.baseUrl,
        model: input.model,
        apiKey,
        timeoutMs: Math.min(input.timeoutMs ?? 20_000, 30_000),
        temperature: 0,
        maxTokens: 32,
        jsonMode: input.jsonMode ?? "auto",
        // 连通性探测只要一个 token，开思考纯属浪费
        thinking: false,
        allowPrivateNetwork: allowPrivate,
      },
      {
        messages: [
          { role: "system", content: "你是连通性测试助手，只回复 ok，不要输出其它内容。" },
          { role: "user", content: "ping" },
        ],
        temperature: 0,
        maxTokens: 32,
        fetchImpl: ctx.config.llm.fetchImpl,
      },
    );
    const latencyMs = result.latencyMs || (Date.now() - startedAt);
    void ctx.repo.recordLlmUsage({
      scenario: "ai_config_test",
      // source 描述的是「哪个配置层发起的测试」：带身份 = 用户级配置，否则是系统级。
      // 不能用 allowPrivateNetwork 代替 —— 它只表示是否放行内网地址，
      // 否则管理端测系统配置会被记成 user，观测面板的来源分布从此失真。
      source: identity ? "user" : "system",
      model: result.model,
      identity,
      promptTokens: result.usage.promptTokens,
      completionTokens: result.usage.completionTokens,
      latencyMs,
      ok: true,
      price: await resolveLlmPrice(ctx, result.model),
    });
    return {
      ok: true,
      latencyMs,
      model: result.model,
      replyPreview: result.content.trim().slice(0, 80),
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    void ctx.repo.recordLlmUsage({
      scenario: "ai_config_test",
      source: identity ? "user" : "system",
      model: input.model,
      identity,
      latencyMs,
      ok: false,
      errorCode: err instanceof LlmError ? err.code : "network",
      price: await resolveLlmPrice(ctx, input.model),
    });
    if (err instanceof LlmError) {
      return {
        ok: false,
        latencyMs,
        model: input.model,
        replyPreview: "",
        error: err.message,
        code: err.code,
        status: err.status,
      };
    }
    return {
      ok: false,
      latencyMs,
      model: input.model,
      replyPreview: "",
      error: err instanceof Error ? err.message : String(err),
      code: "network",
    };
  }
}
