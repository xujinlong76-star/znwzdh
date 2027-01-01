import {
  DEFAULT_WEIGHTS,
  CHANNELS,
  createLinUCBModel,
  predictArmWeights,
  updateDiscountedArmReward,
  computeDwellTimeReward,
  isValidDwellSeconds,
  isValidLinUCBReward,
  fuse,
  type LinUCBModel,
  type RetrievalChannel,
  looksLikeLatinQuery,
  normalizeQueryPinyin,
  personalCandidates,
  ctrCandidates,
  type FusionWeights,
  type PersonalizableSite,
  type SearchCandidate,
  type SearchChannel,
  type SearchHit,
  type SearchQuery,
  type SearchResult,
  buildCorrectionKeys,
  type CorrectionSiteKeys,
  resolveQueryCorrection,
  resolveSiteAlias,
  resolveSiteAliasesPerToken,
  findDidYouMeanSuggestion,
  parseFacetedQuery,
  extractQueryTerms,
  termCoveredBySite,
  FACET_MISSING_VALUE,
  FACET_UNKNOWN_VALUE,
  isFacetMissingBucketValue,
} from "@navhub/core";
import type { Db } from "./driver.ts";
import type { FullTextStore } from "./fts.ts";
import { bindSqlite, slugify, toPgSql } from "./repository.ts";
import { containsLike, escapeLike, prefixLike } from "./sql-like.ts";
import { chunkList } from "./sql-in.ts";
import { readWithDbGate } from "./db-access.ts";
import type { VectorStore } from "./vector/types.ts";
import { buildSpellingDictionary, enabledValue, ftsPhrase, pinyinMatchable, stripSearchOperators, trigramEligible } from "./search-terms.ts";
export { ftsPhrase, pinyinMatchable, trigramEligible } from "./search-terms.ts";
const EXCLUDED_TERM_SQL = "NOT (lower(title) LIKE ? ESCAPE '!' OR lower(coalesce(description,'')) LIKE ? ESCAPE '!' OR lower(url) LIKE ? ESCAPE '!')";
const hasSearchFilter = (opt: SearchQuery) => Boolean(opt.categoryId || opt.tag || opt.tags?.length || (opt.facets && Object.keys(opt.facets).length > 0) || opt.excludedTerms?.length || opt.statuses?.length);

/** deadline 超时错误（code 供 degradedReasonOf 分类，不靠 message 匹配） */
class SemanticDeadlineError extends Error {
  readonly code = "semantic_deadline_exceeded" as const;
  constructor(ms: number) {
    super(`语义通道超过 deadline ${ms}ms`);
    this.name = "SemanticDeadlineError";
  }
}

/**
 * 给 promise 套 deadline：ms<=0 原样返回（关闭）；超时 reject
 * SemanticDeadlineError。被抛弃的原 promise 不取消（ONNX 推理/SQL
 * 无法真中断），其后续结果由调用方丢弃、抛错须由调用方 catch 兜底。
 */
function raceDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  if (ms <= 0) return promise;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SemanticDeadlineError(ms)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/** 把语义通道失败分类为降级原因（按错误 code，不解析 message） */
function degradedReasonOf(err: unknown): SemanticDegradedReason {
  const code = (err as { code?: unknown } | null)?.code;
  if (code === "embedding_queue_full") return "queue-full";
  if (code === "embedding_queue_expired" || code === "semantic_deadline_exceeded") return "timeout";
  return "error";
}

/** 混合检索引擎：exact/fts/pinyin/semantic 四路召回 + RRF 融合 + 个性化 rerank；coverage 乘子奖励多路共识。 */

export interface SearchEngineDeps {
  db: Db;
  fts: FullTextStore | null;
  vectors: VectorStore | null;
  /**
   * 查询向量编码。opts.deadlineAt 为 embed 子预算截止时刻（epoch ms）：
   * 实现方（embedding 调度器）应在派发推理前丢弃已过期任务；
   * 队列满/排队过期以带 code 的错误拒绝（embedding_queue_full /
   * embedding_queue_expired），引擎据此区分降级原因。
   */
  embed?: ((text: string, opts?: { deadlineAt?: number }) => Promise<Float32Array>) | null;
  weights?: FusionWeights;
  repo?: {
    getSystemState<T = unknown>(key: string): Promise<T | null>;
    setSystemState(key: string, value: unknown): Promise<void>;
    /** W106：逐事件落库反馈。完整 Repository 已实现；可选以保持旧调用方兼容。 */
    recordEvent?(kind: string, payload: {
      siteId?: string | undefined;
      query?: string;
      categoryId?: string;
      identity?: string | undefined;
      meta?: unknown;
    }): Promise<boolean>;
    /** P1-1 线B：搜索相关表写通知订阅（Repository 写漏斗）；缺省时缓存只靠 TTL 兜底。 */
    onSearchDataChanged?(listener: (table: string) => void): () => void;
    /** P1-1 线C2：CTR 先验读面（Repository 已实现）；缺省时 ctr 通道无先验、排序不变。 */
    listQuerySiteCtr?(query: string): Promise<Array<{ siteId: string; score: number | null }>>;
  };
}

export interface SearchEngineOptions {
  /** 每路召回条数（越大越准但越慢）。RRF 需要足够的候选池 */
  perChannel?: number;
  /**
   * Query Planner 强精确命中 early-exit 阈值。
   * exact 通道命中数 >= 该值时直接跳过 semantic（省一次 embedding 推理），默认 5。
   * 设为 0 关闭 early-exit（全通道恒跑，便于离线评估与回归对比）。
   */
  earlyExitExactHits?: number;
  /**
   * 语义通道的余弦相似度闸门：低于该值的向量命中不进入候选池。
   * 0（默认）= 关闭闸门，保持旧行为；API 层按 NAVHUB_SEMANTIC_MIN_SIMILARITY 注入。
   * 只认 VectorMatch.similarity —— 各存储实现的 distance 度量不同（L2 / 余弦），
   * 拿 distance 当阈值会在换存储后端时静默改变语义。
   */
  semanticMinSimilarity?: number;
  /**
   * 语义独占时的严格闸门：词法通道（exact/fts/pinyin）全线无命中、结果只剩
   * 语义近邻时，低于该值的候选在融合前剔除。
   *
   * 为什么需要第二档：KNN 对任何输入都返回 top-N，bge 这类模型对无关文本的
   * 余弦相似度本来就集中在 0.5 上下（各向异性），基础闸门 0.4 挡不住——
   * 乱码查询会拿到一批「最像的噪声」并伪装成结果。宁可给出诚实的零结果，
   * 让 didYouMean 接手纠错，也不假装配对。
   *
   * 默认 0.55；0 表示关闭；基础闸门为 0（显式关闭相似度过滤）时不生效，
   * 严格闸门比基础闸门更松时也不生效（基础闸门已经更严）。
   */
  semanticOnlyMinSimilarity?: number;
  /**
   * 语义通道总预算（ms，embed+KNN+postFilter 全含），默认 700。
   * 超时降级为词法结果并透出 semanticDegraded="timeout"——旧行为无界
   * await embed，embed 挂起则整请求挂到 BFF 30s 兜底（线64 缺口一）。
   * 0 = 关闭 deadline 与熔断（回滚旧行为，离线评估/回归对比）。
   * API 层按 NAVHUB_SEARCH_SEMANTIC_DEADLINE_MS 注入。
   */
  semanticDeadlineMs?: number;
  /**
   * embed 子预算（ms），默认 500（≤ semanticDeadlineMs 时生效口径取小者）。
   * 截止时刻透传给 embed 实现做排队过期丢弃；已派发推理不可取消，
   * 结果回来后引擎已超时则丢弃。0 = 不设子预算（只受总预算约束）。
   */
  embedDeadlineMs?: number;
  /**
   * 整请求软上限（ms），默认 1500：通道批（fts/pinyin/semantic 并行段）
   * 超限以已完成通道结果融合返回，不再等慢通道。0 = 关闭。
   * exact 不设 race（~1ms 且是主召回）；同步 SQL 无法真中断，race 只
   * 保证请求不被拖住。API 层按 NAVHUB_SEARCH_SOFT_DEADLINE_MS 注入。
   */
  searchSoftDeadlineMs?: number;
  /**
   * 语义熔断参数（缺省：20 样本/60s 窗口、≥10 样本且失败率 >50% 打开
   * 30s、半开单探针、探针失败翻倍封顶 120s）。仅测试/调参注入，
   * 生产走默认。semanticDeadlineMs=0 时熔断一并关闭。
   */
  semanticCircuit?: {
    windowSize?: number;
    windowMs?: number;
    minSamples?: number;
    failureRatio?: number;
    openMs?: number;
    maxOpenMs?: number;
  };
  /** 时钟注入（熔断计时，测试用）；缺省 Date.now。deadline race 用真实定时器。 */
  now?: () => number;
  /**
   * W106 修正：刻意不提供实例级身份字段。
   *
   * SearchEngine 在 apps/api 是进程级单例，实例级身份会让 A 的反馈被落库成 B 的身份，
   * 也会把某个人的历史灌进所有人共享的全局模型。身份必须是 per-request 的：
   *  - 落库：由调用方在 recordFeedback(..., { identity }) 显式传入；
   *  - 回放：由调用方显式 await search.replayFeedbackEvents(identity) 决定何时、为谁。
   * 本机制当前未在 apps/api 接线（后端侧需显式传 identity 并在合适时机调用回放），未接线时行为与旧版一致。
   */
}

/**
 * 单次检索各通道耗时明细（供 Query Planner 调参与 OTel/Prometheus 透出）。
 *
 * 计量口径：各通道**自身**从发起到 resolve 的墙钟毫秒。fts/pinyin/semantic 是并行执行的，
 * 区间可以相互重叠 —— 三者之和允许大于请求总耗时，端到端时间看 SearchResult.tookMs。
 */
export interface ChannelTimings {
  exactMs: number;
  ftsMs: number;
  pinyinMs: number;
  semanticMs: number;
  skippedSemantic: boolean;
  /**
   * 被相似度闸门剔除的向量命中数。
   * 基础闸门在通道内回表前统计；语义独占的严格闸门在融合前追加统计。
   * 两档都关闭时恒为 0。
   */
  semanticFiltered: number;
  /**
   * 语义通道降级原因：timeout（超总/子预算或排队过期）/ queue-full
   * （调度队列满）/ circuit-open（熔断打开未调用）/ error（抛错）。
   * 缺席 = 未降级（early-exit/disableSemantic 剪枝不是降级）。
   * 降级结果只来自词法通道，响应透出 degradedChannels 且不进缓存。
   */
  semanticDegraded?: SemanticDegradedReason;
}

/** 语义通道降级原因（与 core SearchResult.channelTimings 同口径） */
export type SemanticDegradedReason = "timeout" | "queue-full" | "circuit-open" | "error";

/** 语义熔断状态（health 透出：熔断打开期报 degraded，不报未配置） */
export interface SemanticCircuitState {
  state: "closed" | "open" | "half-open";
  /** 打开期截止时刻（epoch ms）；closed 时为 null */
  openUntil: number | null;
  /** 当前窗口样本数 / 失败数 */
  samples: number;
  failures: number;
}

/**
 * 单次检索内共享的过滤集合缓存。
 *
 * 为什么需要：category/tag/facets 三组过滤是**通道无关**的，但四个通道各自
 * 调一次 postFilter —— 一个带类目+标签+2 个分面的查询，同一份过滤集合会被
 * 重复算 4 次（每次 3~5 条 SQL），纯属浪费。这里让同一次 search 内只算一次。
 *
 * 只挂在单次 search 的局部变量上，不放到实例上 —— 放实例就成了跨请求共享，
 * 并发下会把 A 用户的过滤集合套到 B 用户的查询上。
 */
interface FilterCache {
  category?: Promise<Set<string>>;
  tag?: Promise<Set<string>>;
  /**
   * 多标签**交集**集合。
   *
   * 只挂在单次 search 的局部变量上，不放到实例上 —— 放实例就成了跨请求共享，
   * 并发下会把 A 用户的过滤集合套到 B 用户的查询上。
   */
  tags?: Promise<Set<string>>;
  facets?: Promise<Set<string>>;
}

/**
 * 原始行形态。
 *
 * 属性名一律**小写**：PostgreSQL 会把未加引号的别名折叠为小写，
 * 因此统一用小写键可以同时适配两种方言（SQLite 保留原样，但我们的别名也是小写）。
 */
interface SiteRow {
  id: string;
  url: string;
  title: string;
  description: string | null;
  categoryid: string;
  pinyinfull: string;
  pinyininitials: string;
  status: string;
  tags: string | null;
  /** 仅 channelFts 取回（覆盖门控用），其余通道不选此列。 */
  ftstokens?: string | null;
}

export class SearchEngine {
  private deps: SearchEngineDeps;
  private perChannel: number;
  private earlyExitExactHits: number;
  private semanticMinSimilarity: number;
  private semanticOnlyMinSimilarity: number;
  private semanticDeadlineMs: number;
  private embedDeadlineMs: number;
  private searchSoftDeadlineMs: number;
  private readonly nowFn: () => number;
  // 语义熔断（进程级单例状态，与 lastTimings 同级）：滚动窗口 outcomes
  // 只记真调用结果（熔断短路不记，否则打开期自证失败永不半开）。
  private circuitOutcomes: Array<{ at: number; failed: boolean }> = [];
  private circuitOpenUntil = 0;
  private circuitOpenDurationMs: number;
  private circuitProbeInFlight = false;
  private readonly circuitWindowSize: number;
  private readonly circuitWindowMs: number;
  private readonly circuitMinSamples: number;
  private readonly circuitFailureRatio: number;
  private readonly circuitBaseOpenMs: number;
  private readonly circuitMaxOpenMs: number;
  private linucbModel: LinUCBModel;
  private feedbackCount = 0;
  private savingPromise: Promise<void> | null = null;
  private readonly MODEL_STATE_KEY = "model:linucb:search";
  /** W106：feedback 事件 kind，与 telemetry.ts 写入的 kind 区分，专供回放 */
  private readonly FEEDBACK_EVENT_KIND = "search_feedback";
  /** 最近一次检索的通道耗时（供 /api/search 透出与 Prometheus 采集） */
  private lastTimings: ChannelTimings | null = null;

// 每通道默认 50 条；exact 命中 5 条即提前退出；语义阈值默认 0、严格通道默认 0.55
  constructor(deps: SearchEngineDeps, opts: SearchEngineOptions = {}) {
    this.deps = deps;
    this.perChannel = opts.perChannel ?? 50;
    this.earlyExitExactHits = opts.earlyExitExactHits ?? 5;
    const gate = opts.semanticMinSimilarity ?? 0;
    this.semanticMinSimilarity = Number.isFinite(gate) ? Math.min(1, Math.max(0, gate)) : 0;
    const strictGate = opts.semanticOnlyMinSimilarity ?? 0.55;
    this.semanticOnlyMinSimilarity = Number.isFinite(strictGate)
      ? Math.min(1, Math.max(0, strictGate))
      : 0.55;
    // deadline 类参数：非有限/负数回退默认，0 是显式关闭（回滚开关），不钳掉。
    const deadlineOpt = (value: number | undefined, fallback: number) =>
      value === undefined || !Number.isFinite(value) || value < 0 ? fallback : Math.floor(value);
    this.semanticDeadlineMs = deadlineOpt(opts.semanticDeadlineMs, 700);
    this.embedDeadlineMs = deadlineOpt(opts.embedDeadlineMs, 500);
    this.searchSoftDeadlineMs = deadlineOpt(opts.searchSoftDeadlineMs, 1_500);
    this.nowFn = opts.now ?? Date.now;
    const circuit = opts.semanticCircuit ?? {};
    this.circuitWindowSize = Math.max(1, Math.floor(circuit.windowSize ?? 20));
    this.circuitWindowMs = Math.max(1, Math.floor(circuit.windowMs ?? 60_000));
    this.circuitMinSamples = Math.max(1, Math.floor(circuit.minSamples ?? 10));
    this.circuitFailureRatio =
      circuit.failureRatio !== undefined && Number.isFinite(circuit.failureRatio)
        ? Math.min(1, Math.max(0, circuit.failureRatio))
        : 0.5;
    this.circuitBaseOpenMs = Math.max(1, Math.floor(circuit.openMs ?? 30_000));
    this.circuitMaxOpenMs = Math.max(
      this.circuitBaseOpenMs,
      Math.floor(circuit.maxOpenMs ?? 120_000),
    );
    this.circuitOpenDurationMs = this.circuitBaseOpenMs;
    this.linucbModel = createLinUCBModel(0.15);
    // 写失效订阅：sites/tags/categories 写 → 纠错词典/别名图标脏，懒重建+单飞；无订阅靠 TTL。
    this.deps.repo?.onSearchDataChanged?.((table) => {
      if (table === "sites" || table === "site_tags") {
        this.invalidateCorrectionDictionary();
      } else {
        this.invalidateAliasGraph();
        this.invalidateCorrectionDictionary();
        // categories 写必须失效分类树缓存：此前无生产调用方接线，类目增删改移后
        // 60s TTL 内搜索分类过滤仍用旧树（新类目搜不到、移走的子树按旧展开）。
        this.invalidateCategoryTree();
      }
    });
  }

  /** 最近一次 search() 的通道耗时明细；search 前为 null */
  getLastTimings(): ChannelTimings | null {
    return this.lastTimings;
  }

  /** 语义熔断当前状态（health 透出用；deadline 关闭时恒 closed） */
  getSemanticCircuitState(): SemanticCircuitState {
    this.pruneCircuitOutcomes(this.nowFn());
    const failures = this.circuitOutcomes.filter((o) => o.failed).length;
    const now = this.nowFn();
    return {
      state:
        this.semanticDeadlineMs > 0 && now < this.circuitOpenUntil
          ? "open"
          : this.circuitProbeInFlight
            ? "half-open"
            : "closed",
      openUntil: this.circuitOpenUntil > now ? this.circuitOpenUntil : null,
      samples: this.circuitOutcomes.length,
      failures,
    };
  }

  private pruneCircuitOutcomes(now: number): void {
    const cutoff = now - this.circuitWindowMs;
    this.circuitOutcomes = this.circuitOutcomes
      .filter((o) => o.at >= cutoff)
      .slice(-this.circuitWindowSize);
  }

  /**
   * 熔断闸门：返回 "run"（正常调用）/ "probe"（半开探针，独占）/
   * "open"（打开期或探针已被占，本次短路降级）。
   */
  private circuitGate(): "run" | "probe" | "open" {
    if (this.semanticDeadlineMs <= 0) return "run";
    const now = this.nowFn();
    if (now < this.circuitOpenUntil) return "open";
    if (this.circuitOpenUntil > 0) {
      // 打开期刚到期：半开，只放行一个探针，其余请求继续短路。
      if (this.circuitProbeInFlight) return "open";
      this.circuitProbeInFlight = true;
      return "probe";
    }
    return "run";
  }

  /** 记录一次真调用结果并推进熔断状态机（短路降级不调用本函数）。 */
  private recordSemanticOutcome(failed: boolean, wasProbe: boolean): void {
    if (this.semanticDeadlineMs <= 0) return;
    const now = this.nowFn();
    if (wasProbe) {
      this.circuitProbeInFlight = false;
      if (!failed) {
        // 探针成功：关闭并清窗口、时长重置，后续按新窗口重新评估。
        this.circuitOpenUntil = 0;
        this.circuitOpenDurationMs = this.circuitBaseOpenMs;
        this.circuitOutcomes = [];
      } else {
        // 探针失败：再打开，时长翻倍封顶（30s→60s→120s）。
        this.circuitOpenDurationMs = Math.min(
          this.circuitMaxOpenMs,
          this.circuitOpenDurationMs * 2,
        );
        this.circuitOpenUntil = now + this.circuitOpenDurationMs;
      }
      return;
    }
    this.pruneCircuitOutcomes(now);
    this.circuitOutcomes.push({ at: now, failed });
    this.circuitOutcomes = this.circuitOutcomes.slice(-this.circuitWindowSize);
    // 已在打开期（并发在途请求陆续回来）只记样本、不延长打开期。
    if (now < this.circuitOpenUntil) return;
    const samples = this.circuitOutcomes.length;
    const failures = this.circuitOutcomes.filter((o) => o.failed).length;
    if (samples >= this.circuitMinSamples && failures / samples > this.circuitFailureRatio) {
      this.circuitOpenDurationMs = this.circuitBaseOpenMs;
      this.circuitOpenUntil = now + this.circuitOpenDurationMs;
    }
  }

  /**
   * W106：把单条反馈落进 events 表（可 await，供测试确定性驱动）。
   * 返回 true=已落库，false=无 repo/无 recordEvent 能力或身份缺失。
   */
  async persistFeedbackEvent(
    channel: RetrievalChannel,
    query: string,
    reward: number,
    identity: string,
    siteId?: string,
    interactionType?: string | undefined,
  ): Promise<boolean> {
    const recordEvent = this.deps.repo?.recordEvent;
    if (!recordEvent || !identity) return false;
    try {
      await recordEvent.call(this.deps.repo, this.FEEDBACK_EVENT_KIND, {
        identity,
        query,
        siteId,
        meta: { channel, reward, interactionType: interactionType ?? "click" },
      });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 从持久化存储还原 LinUCB 在线学习模型参数
   */
  async initLinUCB(): Promise<void> {
    if (!this.deps.repo) return;
    try {
      const saved = await this.deps.repo.getSystemState<{
        model: LinUCBModel;
        feedbackCount: number;
      }>(this.MODEL_STATE_KEY);
      if (saved?.model?.arms && saved.model.dimension === this.linucbModel.dimension) {
        this.linucbModel = saved.model;
        this.feedbackCount = saved.feedbackCount ?? 0;
      }
    } catch {
      // 容错降级：快照不可用时保留零起点模型，不自动回放。
    }
    // W106：initLinUCB 只恢复快照不自动回放；回放须调用方显式 await replayFeedbackEvents(identity)。
  }

  /**
   * W106：从 events 回放某身份的历史 feedback，**仅用于冷启动零起点模型**。
   *
   * 硬守卫：feedbackCount !== 0 时直接拒绝（返回 0）。理由——本模型是进程级全局共享的，
   * 已有学习态时把某个用户的偏好灌进去会污染其他所有人；只有模型还是零起点（尚未被任何
   * 反馈训练过）时，回放才安全。要按某用户重排请用 personalCandidates 的路由，不要改全局模型。
   *
   * 本机制当前未在 apps/api 接线：调用方需显式 await 本方法并自行保证身份可信（真实令牌
   * owner 或域分离 v3 签名），未接线时本方法不会被触发。
   *
   * 回放查询走 events_identity_query_site_idx(identity, query, site_id)：
   *   WHERE identity = ? AND kind = ? —— 前缀 identity 命中索引。
   * 复杂度：O(R) 回放 R 条事件，每步 O(d²) 矩阵更新（d=CONTEXT_DIM=5，常数）；
   * 空间 O(d²) 复用现有模型，无额外结构。按 created_at 升序回放保证折扣语义与时序一致。
   */
  async replayFeedbackEvents(identity: string): Promise<number> {
    // 守卫：绝不覆盖已学习的全局模型；身份为空也不回放。
    if (!identity || this.feedbackCount !== 0) return 0;
    if (!this.deps.repo) return 0;
    const repo = this.deps.repo as typeof this.deps.repo & {
      raw?: (sql: string, params: unknown[]) => Promise<Array<Record<string, unknown>>>;
    };
    if (typeof repo.raw !== "function") return 0;
    try {
      // 只取该身份的 feedback 事件；meta 里带 channel/reward/query/siteId。
      // 列序与索引 (identity, query, site_id) 对齐：identity 等值 + query/site_id 参与覆盖。
      const rows = await repo.raw(
        "SELECT query, site_id AS siteid, meta FROM events " +
          "WHERE identity = ? AND kind = ? AND query IS NOT NULL ORDER BY created_at ASC, id ASC",
        [identity, this.FEEDBACK_EVENT_KIND],
      );
      let replayed = 0;
      for (const row of rows) {
        let meta: { channel?: unknown; reward?: unknown } = {};
        try {
          const raw = row.meta;
          const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
          if (parsed && typeof parsed === "object") meta = parsed as typeof meta;
        } catch { continue; }
        const channel = meta.channel;
        const reward = meta.reward;
        if (typeof channel !== "string" || !isValidLinUCBReward(reward as number)) continue;
        if (!(CHANNELS as readonly string[]).includes(channel)) continue;
        updateDiscountedArmReward(this.linucbModel, channel as RetrievalChannel, String(row.query ?? ""), reward as number, 0.98);
        replayed++;
      }
      this.feedbackCount += replayed;
      return replayed;
    } catch {
      return 0;
    }
  }

  /**
   * 将当前 LinUCB 模型参数异步快照刷入持久化存储
   */
  async flushLinUCB(): Promise<void> {
    if (!this.deps.repo) return;
    try {
      await this.deps.repo.setSystemState(this.MODEL_STATE_KEY, {
        model: this.linucbModel,
        feedbackCount: this.feedbackCount,
        updatedAt: Date.now(),
      });
    } catch {
      // 容错
    }
  }

  /**
   * 导出 LinUCB 在线多臂老虎机模型遥测指标（供管理端仪表盘展现各检索通道权重演进）
   */
  getLinUCBTelemetry(): {
    dimension: number;
    alpha: number;
    feedbackCount: number;
    arms: Record<RetrievalChannel, { bNorm: number; bSum: number; weightEstimate: number }>;
  } {
    const armsTelemetry = {} as Record<RetrievalChannel, { bNorm: number; bSum: number; weightEstimate: number }>;
    for (const ch of CHANNELS) {
      const arm = this.linucbModel.arms[ch];
      if (!arm) continue;
      const b = arm.b || [];
      const bSum = b.reduce((s, v) => s + v, 0);
      const bNorm = Math.sqrt(b.reduce((s, v) => s + v * v, 0));
      // 权重估值：以基准权重 1.0 + 累加奖励反馈偏移
      const weightEstimate = Math.round((1.0 + bSum) * 100) / 100;
      armsTelemetry[ch] = {
        bNorm: Math.round(bNorm * 1000) / 1000,
        bSum: Math.round(bSum * 1000) / 1000,
        weightEstimate,
      };
    }

    return {
      dimension: this.linucbModel.dimension,
      alpha: this.linucbModel.alpha,
      feedbackCount: this.feedbackCount,
      arms: armsTelemetry,
    };
  }

  /**
   * 在线强化学习反馈更新：根据用户点击/驻留行为实时更新 Discounted-LinUCB 模型
   */
  recordFeedback(
    channel: RetrievalChannel,
    query: string,
    rewardOrDwell?: {
      reward?: number | undefined;
      dwellSeconds?: number | undefined;
      interactionType?: "click" | "copy" | "bounce" | undefined;
      /**
       * W106：逐事件落库所需身份，**必须由调用方按当前请求显式传入**。
       * 没有实例级兜底：SearchEngine 是进程级单例，实例级身份会跨用户串号。
       * 未传 identity 时本方法只更新内存模型，不落库（生产 apps/api 当前未接线传此参数）。
       */
      identity?: string | undefined;
      siteId?: string | undefined;
    }
  ): void {
    const q = (query ?? "").trim();
    if (!q) return;
    // 必须在 dwell -> reward 映射之前拦截非法时长；否则 ±Infinity 会分别被
    // 钳成 1.5 或 -0.5，NaN 也可能绕过后续奖励范围检查。
    if (
      rewardOrDwell?.reward === undefined &&
      rewardOrDwell?.dwellSeconds !== undefined &&
      !isValidDwellSeconds(rewardOrDwell.dwellSeconds)
    ) return;
    const reward =
      rewardOrDwell?.reward !== undefined
        ? rewardOrDwell.reward
        : rewardOrDwell?.dwellSeconds !== undefined
          ? computeDwellTimeReward(rewardOrDwell.dwellSeconds, rewardOrDwell.interactionType ?? "click")
          : 1.0;
    // 公开遥测或其它调用方传入 NaN/Infinity/越界值时静默丢弃，绝不能污染全局模型。
    if (!isValidLinUCBReward(reward)) return;
    updateDiscountedArmReward(this.linucbModel, channel, q, reward, 0.98);
    this.feedbackCount++;
    // W106：逐事件落库供冷启动回放（fire-and-forget）；身份只认调用方显式传入，缺失不落库。
    const identity = rewardOrDwell?.identity;
    if (identity) {
      void this.persistFeedbackEvent(channel, q, reward, identity, rewardOrDwell?.siteId, rewardOrDwell?.interactionType)
        .catch(() => { /* 遥测落库失败不阻断主操作 */ });
    }
    // 每 10 次交互反馈自动进行一次轻量后台落库
    if (this.feedbackCount % 10 === 0 && this.deps.repo && !this.savingPromise) {
      this.savingPromise = this.flushLinUCB().finally(() => {
        this.savingPromise = null;
      });
    }
  }

  /**
   * 获取当前在线 LinUCB 模型快照与针对指定查询词的预测动态权重。
   *
   * 只回摘要（维度/探索系数/各臂的 b 范数与权重估值），不回原始 A/b 矩阵：
   * 调用方是管理端探针，矩阵属于排序器内部状态，没有展示需求。
   */
  getLinUCBStatus(sampleQuery = "react"): {
    feedbackCount: number;
    dimension: number;
    alpha: number;
    predictedWeights: Record<RetrievalChannel, number>;
    arms: Record<RetrievalChannel, { bNorm: number; bSum: number; weightEstimate: number }>;
  } {
    const basePriors: Record<RetrievalChannel, number> = {
      exact: DEFAULT_WEIGHTS.exact ?? 1.4,
      fts: DEFAULT_WEIGHTS.fts ?? 1.0,
      pinyin: DEFAULT_WEIGHTS.pinyin ?? 0.9,
      semantic: DEFAULT_WEIGHTS.semantic ?? 1.15,
      personal: DEFAULT_WEIGHTS.personal ?? 0.3,
    };
    const telemetry = this.getLinUCBTelemetry();
    return {
      feedbackCount: telemetry.feedbackCount,
      dimension: telemetry.dimension,
      alpha: telemetry.alpha,
      predictedWeights: predictArmWeights(this.linucbModel, sampleQuery, basePriors),
      arms: telemetry.arms,
    };
  }

// 语义通道可用当且仅当同时配了向量库与 embed 函数
  get semanticAvailable(): boolean {
    return Boolean(this.deps.vectors && this.deps.embed);
  }

  /** 「启用中」的值：SQLite 用 1，PostgreSQL 用 TRUE */
  private get enabled(): string {
    return enabledValue(this.deps.db.dialect);
  }

  /**
   * 同义词/别名扩展结果的短 TTL 缓存。
   *
   * 扩展本身已改走内存别名图（见 aliasGraph），这层按查询词分桶的结果缓存
   * 省掉热门查询的重复匹配计算；别名图失效时同步清空（invalidateAliasGraph）。
   * 60 秒 TTL + 上限 FIFO，避免高基数查询把内存撑爆。
   */
  private expansionCache = new Map<string, { at: number; terms: string[] }>();
  private static readonly EXPANSION_TTL_MS = 60_000;
  private static readonly EXPANSION_CACHE_MAX = 512;

  /**
   * 类目子树解析结果的短 TTL 缓存。
   *
   * categoryWithDescendants 是全站最热的重复读：每个类目页、每次带 categoryId 的
   * 检索都要付 1~3 次解析查询 + 一次 anchor 前缀扫描，而类目树由管理端手工维护、
   * 几乎不变。此前只有单次检索内的 FilterCache 复用（browse 分支甚至不走它），
   * 跨请求每次都重跑。
   *
   * 与 expansionCache 同构：60s TTL + 上限 FIFO。失效靠 invalidateCategoryTree()，
   * 类目增删改（写路径）必须调用它，否则最长 60s 内新类目搜不到。
   */
  private categoryTreeCache = new Map<string, { at: number; ids: Set<string> }>();
  private static readonly CATEGORY_TREE_TTL_MS = 60_000;
  private static readonly CATEGORY_TREE_CACHE_MAX = 512;

  /** 类目写路径调用：类目增删改后清空子树缓存，避免最长 60s 的陈旧解析。 */
  invalidateCategoryTree(): void {
    this.categoryTreeCache.clear();
  }

  /**
   * 纠错词典整包缓存（P1-1 线B 1d）：纠正键集 + didYouMean 建议词表 +
   * 拼音→标题映射，三件套一次构建、原子替换。
   *
   * 旧实现在零结果/纯语义路径（用户体验最差的时刻）每次扫 sites LIMIT 5000
   * 现场建键、didYouMean 再扫 titles+tags 各 LIMIT 5000；现库 6,677 站已超
   * 5000，截断外的站永远纠不到。现改为全量分页构建（id 游标，每页 2000），
   * 进程内缓存：站点/标签写经 Repository 写漏斗标脏，10 分钟 TTL 兜底
   * （覆盖多副本与直写 db 的路径）；重建 single-flight——并发零结果请求
   * 只触发一次重建并共享结果，构建失败保留旧词典降级，代次校验防
   * 「构建中途的写被误清脏标志」。
   */
  private correctionDict: {
    keys: CorrectionSiteKeys[];
    suggestionVocab: string[];
    pinyinDisplay: Map<string, string>;
    sites: number;
    builtAt: number;
  } | null = null;
  private correctionDictPromise: Promise<void> | null = null;
  private correctionDictDirty = true;
  private correctionDictGeneration = 0;
  private correctionDictBuilds = 0;
  private static readonly CORRECTION_DICT_TTL_MS = 600_000;
  private static readonly CORRECTION_DICT_PAGE = 2000;

  /** 站点/标签写路径调用（经 Repository 写漏斗自动触发）：纠错词典标脏，下次需要时单飞重建。 */
  invalidateCorrectionDictionary(): void {
    this.correctionDictDirty = true;
    this.correctionDictGeneration += 1;
  }

  /** 纠错词典构建统计（可观测性与测试守卫用）：累计成功构建次数、覆盖站数、构建时刻。 */
  getCorrectionDictionaryStats(): { builds: number; sites: number; builtAt: number | null } {
    return {
      builds: this.correctionDictBuilds,
      sites: this.correctionDict?.sites ?? 0,
      builtAt: this.correctionDict?.builtAt ?? null,
    };
  }

  private async ensureCorrectionDictionary(): Promise<void> {
    const fresh =
      this.correctionDict &&
      !this.correctionDictDirty &&
      Date.now() - this.correctionDict.builtAt < SearchEngine.CORRECTION_DICT_TTL_MS;
    if (fresh) return;
    if (this.correctionDictPromise) return this.correctionDictPromise;
    const generation = this.correctionDictGeneration;
    this.correctionDictPromise = (async () => {
      try {
        type SiteDictRow = { id?: string; title?: string; url?: string; pinyinfull?: string; pinyininitials?: string };
        const siteRows: SiteDictRow[] = [];
        let cursor = "";
        for (;;) {
          const page = (await this.rawRows(
            `SELECT id, title, url, pinyin_full AS pinyinfull, pinyin_initials AS pinyininitials
               FROM sites
              WHERE deleted_at IS NULL AND enabled = ${this.enabled} AND id > ?
              ORDER BY id ASC LIMIT ?`,
            [cursor, SearchEngine.CORRECTION_DICT_PAGE]
          )) as unknown as SiteDictRow[];
          if (page.length === 0) break;
          siteRows.push(...page);
          cursor = page[page.length - 1]!.id ?? cursor;
          if (page.length < SearchEngine.CORRECTION_DICT_PAGE) break;
        }
        const tagNames: string[] = [];
        let tagCursor = "";
        for (;;) {
          const page = (await this.rawRows(
            `SELECT id, name FROM tags WHERE id > ? ORDER BY id ASC LIMIT ?`,
            [tagCursor, SearchEngine.CORRECTION_DICT_PAGE]
          )) as unknown as Array<{ id?: string; name?: string }>;
          if (page.length === 0) break;
          for (const r of page) if (r.name) tagNames.push(r.name);
          tagCursor = page[page.length - 1]!.id ?? tagCursor;
          if (page.length < SearchEngine.CORRECTION_DICT_PAGE) break;
        }
        const keys = siteRows.map((r) => ({
          siteId: r.id,
          title: r.title || "",
          keys: buildCorrectionKeys({
            title: r.title || "",
            url: r.url || "",
            pinyinFull: r.pinyinfull || "",
            pinyinInitials: r.pinyininitials || "",
          }),
        }));
        // 拼音键 → 标题映射：建议算在拼音键上时（如 zhihhu→zhihu），
        // 前端要看到标题「知乎」而不是拼音串；拼音键本身也要进词典。
        const pinyinDisplay = new Map<string, string>();
        for (const r of siteRows) {
          const title = (r.title || "").trim();
          if (!title) continue;
          for (const k of [r.pinyinfull, r.pinyininitials]) {
            const norm = (k || "").trim().toLowerCase();
            if (norm && norm !== title.toLowerCase()) pinyinDisplay.set(norm, title);
          }
        }
        const suggestionVocab = [
          ...buildSpellingDictionary([...siteRows.map((r) => r.title || ""), ...tagNames]),
          ...pinyinDisplay.keys(),
        ];
        this.correctionDict = { keys, suggestionVocab, pinyinDisplay, sites: siteRows.length, builtAt: Date.now() };
        this.correctionDictBuilds += 1;
        if (this.correctionDictGeneration === generation) this.correctionDictDirty = false;
      } catch {
        // 容错降级：构建失败保留旧词典（无旧词典则本次跳过纠错，与旧实现失败口径一致）
      } finally {
        this.correctionDictPromise = null;
      }
    })();
    return this.correctionDictPromise;
  }

  /**
   * 别名图（P1-1 线B 1c）：tag_aliases 全表 + tags 名/slug + categories.alt_labels
   * 整包入内存，按「键 → 扩展词集」索引。
   *
   * 旧实现每查询跑 2 条整句精确匹配 SQL，多词查询中单个词命中别名时零扩展
   * （「代理 工具 推荐」里的 代理 永远扩展不到 代理工具）。别名是管理端手工
   * 维护的小表，全量入内存后匹配改走内存：整句命中优先（旧行为），未命中时
   * 拉丁/数字 token 等值查图、中文键在查询串上最长子串匹配（别名是词组级，
   * 不用二字 shingle）。扩展词进 exact 通道后每词展开 UNION 分支，总数
   *（含原词）封顶 EXPANSION_MAX_TERMS，防分支爆炸。
   *
   * 失效：Repository 写漏斗通知（tags/tag_aliases/categories 写）标脏，
   * 60s TTL 兜底（与 expansionCache 同档）；重建单飞，失败保留旧图降级。
   */
  private aliasGraph: { byKey: Map<string, string[]>; cjkKeysByLengthDesc: string[]; builtAt: number } | null = null;
  private aliasGraphPromise: Promise<void> | null = null;
  private aliasGraphDirty = true;
  private aliasGraphGeneration = 0;
  private static readonly EXPANSION_MAX_TERMS = 8;

  /** 标签/别名/类目写路径调用（经 Repository 写漏斗自动触发）：别名图标脏并清扩展结果缓存。 */
  invalidateAliasGraph(): void {
    this.aliasGraphDirty = true;
    this.aliasGraphGeneration += 1;
    this.expansionCache.clear();
  }

  private async ensureAliasGraph(): Promise<void> {
    const fresh =
      this.aliasGraph && !this.aliasGraphDirty && Date.now() - this.aliasGraph.builtAt < SearchEngine.EXPANSION_TTL_MS;
    if (fresh) return;
    if (this.aliasGraphPromise) return this.aliasGraphPromise;
    const generation = this.aliasGraphGeneration;
    this.aliasGraphPromise = (async () => {
      try {
        const byKey = new Map<string, Set<string>>();
        const addEdge = (key: string, expansions: string[]) => {
          const k = key.trim().toLowerCase();
          if (!k) return;
          let set = byKey.get(k);
          if (!set) byKey.set(k, (set = new Set()));
          for (const e of expansions) {
            const v = e.trim().toLowerCase();
            // 键本身也进扩展集：子串命中的键（如 代理工具）正是 exact 通道
            // 要拿去匹配标签名的词；与原词相同的一份在组装 terms 时再滤掉。
            if (v) set.add(v);
          }
        };
        // 标签面：每标签的键集 = {name, slug, 全部别名}，互为扩展
        const tagRows = (await this.rawRows(`SELECT id, name, slug FROM tags`, [])) as unknown as Array<{
          id?: string;
          name?: string;
          slug?: string;
        }>;
        const aliasRows = (await this.rawRows(`SELECT alias, tag_id AS tagid FROM tag_aliases`, [])) as unknown as Array<{
          alias?: string;
          tagid?: string;
        }>;
        const aliasesByTag = new Map<string, string[]>();
        for (const r of aliasRows) {
          if (!r.tagid || !r.alias) continue;
          const list = aliasesByTag.get(r.tagid) ?? [];
          list.push(r.alias);
          aliasesByTag.set(r.tagid, list);
        }
        for (const t of tagRows) {
          if (!t.id) continue;
          const group = [t.name ?? "", t.slug ?? "", ...(aliasesByTag.get(t.id) ?? [])].filter(Boolean);
          for (const key of group) addEdge(key, group);
        }
        // 类目面：键集 = {title, alt_labels[]}，互为扩展（旧实现只加 title，
        // alt label 本身也是同义词，一并进扩展集对召回只有增益）
        const catRows = (await this.rawRows(
          `SELECT title, alt_labels FROM categories WHERE alt_labels IS NOT NULL AND alt_labels <> '[]'`,
          []
        )) as unknown as Array<{ title?: string; alt_labels?: string }>;
        for (const c of catRows) {
          if (!c.title) continue;
          let labels: string[] = [];
          try {
            const parsed = JSON.parse(c.alt_labels ?? "[]") as unknown;
            if (Array.isArray(parsed)) labels = parsed.filter((x): x is string => typeof x === "string");
          } catch {
            // alt_labels 非法 JSON 时只保留 title 自身，不阻断整图构建
          }
          const group = [c.title, ...labels];
          for (const key of group) addEdge(key, group);
        }
        const frozen = new Map<string, string[]>();
        for (const [k, set] of byKey) frozen.set(k, [...set]);
        const cjkKeysByLengthDesc = [...frozen.keys()]
          .filter((k) => /[\u4e00-\u9fa5]/.test(k))
          .sort((a, b) => b.length - a.length);
        this.aliasGraph = { byKey: frozen, cjkKeysByLengthDesc, builtAt: Date.now() };
        // 构建期间又有写通知（代次变化）：图可能已旧，保持脏标志下轮重建
        if (this.aliasGraphGeneration === generation) this.aliasGraphDirty = false;
      } catch {
        // 容错降级：构建失败保留旧图（无旧图则本次无扩展，与旧实现失败口径一致）
      } finally {
        this.aliasGraphPromise = null;
      }
    })();
    return this.aliasGraphPromise;
  }

  /**
   * 基于 tag_aliases 与 categories.alt_labels 的同义词/知识图谱查询扩展
   */
  private async expandQueryTerms(raw: string): Promise<string[]> {
    const norm = raw.trim().toLowerCase();
    if (!norm) return [];
    const cached = this.expansionCache.get(norm);
    if (cached && Date.now() - cached.at < SearchEngine.EXPANSION_TTL_MS) return cached.terms;
    const terms = await this.loadExpandedTerms(norm);
    if (this.expansionCache.size >= SearchEngine.EXPANSION_CACHE_MAX) {
      // 简单的 FIFO 淘汰：Map 保持插入顺序，删最早的即可
      const oldest = this.expansionCache.keys().next();
      if (!oldest.done) this.expansionCache.delete(oldest.value);
    }
    this.expansionCache.set(norm, { at: Date.now(), terms });
    return terms;
  }

  // 内存别名图匹配：整句优先，其次分词（拉丁 token 等值 + 中文键最长子串）；上限 8 含原词
  private async loadExpandedTerms(norm: string): Promise<string[]> {
    await this.ensureAliasGraph();
    const graph = this.aliasGraph;
    if (!graph) return [norm];
    const expansions: string[] = [];
    const pushAll = (list: string[] | undefined) => {
      if (!list) return;
      for (const v of list) if (!expansions.includes(v)) expansions.push(v);
    };
    const whole = graph.byKey.get(norm);
    if (whole) {
      pushAll(whole);
    } else {
      // 拉丁/数字 token 等值查图（与 channelExact 的切分口径一致）
      const tokens = norm.split(/[\s,;|/]+/).map((t) => t.trim()).filter(Boolean);
      for (const token of tokens) pushAll(graph.byKey.get(token));
      // 中文键最长子串匹配：长键优先，避免短键抢先占满上限
      for (const key of graph.cjkKeysByLengthDesc) {
        if (expansions.length >= SearchEngine.EXPANSION_MAX_TERMS - 1) break;
        if (key.length >= 2 && norm.includes(key)) pushAll(graph.byKey.get(key));
      }
    }
    return [norm, ...expansions.filter((v) => v !== norm)].slice(0, SearchEngine.EXPANSION_MAX_TERMS);
  }

/**
 * 多通道检索入口：解析查询意图与分面算子后走各通道召回并融合排序。
 * @param q 检索请求（查询串、分面、分页）
 * @returns 命中列表与分页信息
 */
  async search(q: SearchQuery): Promise<SearchResult> {
    const started = Date.now();
    const limit = q.limit ?? 20;
    const offset = Math.max(0, q.offset ?? 0);
    const raw = (q.q ?? "").trim();

    // 智能分面修饰符与高级检索算子解析（如 "开源 矢量设计" 或 "cat:tools #design -adobe"）
    const parsedIntent = parseFacetedQuery(raw);
    const hasInferredFacets = Object.keys(parsedIntent.inferredFacets).length > 0;
    const effectiveFacets = hasInferredFacets
      ? { ...parsedIntent.inferredFacets, ...(q.facets ?? {}) }
      : q.facets;
    const effectiveTag = q.tag ?? parsedIntent.inferredTag;
    const effectiveCategory = q.categoryId ?? parsedIntent.inferredCategory;
    const effectiveExcluded = [...(q.excludedTerms ?? []), ...(parsedIntent.excludedTerms ?? [])];
    let effectiveQuery = parsedIntent.cleanedQuery;
    /**
     * mode 与 disableSemantic 二选一的**唯一裁定点**。
     *
     * mode 是新的声明式写法（"hybrid" / "keyword" / "semantic"），disableSemantic
     * 是旧开关。两者都给出时以 mode 为准，否则「mode=hybrid + disableSemantic:true」
     * 这种自相矛盾的入参会随调用方构造对象的顺序漂移——同一个请求两种行为。
     *
     * 未给 mode 时原样保留 disableSemantic：既有调用方（含本仓测试）全部走这条路径，
     * 行为逐字不变。
     *
     * "semantic" 只保留语义通道：词法三通道照跑（它们的 SQL 比一次 embedding
     * 推理便宜得多，且 early-exit 逻辑依赖 exact 命中数），但候选在融合前被剔除，
     * 因此**排序与召回集合**都只来自语义近邻 —— 与「只跑语义」等价，
     * 但又不用为它单独复制一套 runChannels 分支。
     */
    const wantSemanticOnly = q.mode === "semantic";
    const effectiveDisableSemantic = q.mode
      ? q.mode === "keyword"
      : Boolean(q.disableSemantic);
    let effectiveOpt: SearchQuery = {
      ...q,
      tag: effectiveTag,
      categoryId: effectiveCategory,
      facets: effectiveFacets,
      excludedTerms: effectiveExcluded.length > 0 ? effectiveExcluded : undefined,
      disableSemantic: effectiveDisableSemantic,
      mode: q.mode,
    };

    // 若已累积在线强化学习反馈且未硬性锁死静态权重，启用 Discounted-LinUCB 动态情境权重
    const weights: FusionWeights =
      this.deps.weights ??
      (this.feedbackCount > 0 && effectiveQuery.length > 0
        ? {
            ...DEFAULT_WEIGHTS,
            ...predictArmWeights(this.linucbModel, effectiveQuery, {
              exact: DEFAULT_WEIGHTS.exact ?? 1.4,
              fts: DEFAULT_WEIGHTS.fts ?? 1.0,
              pinyin: DEFAULT_WEIGHTS.pinyin ?? 0.9,
              semantic: DEFAULT_WEIGHTS.semantic ?? 1.15,
              personal: DEFAULT_WEIGHTS.personal ?? 0.3,
            }),
          }
        : DEFAULT_WEIGHTS);
    // 召回池须覆盖已取走+本页：按页码同步放大通道召回数，封顶 500。
    const recall = Math.max(this.perChannel, Math.min((offset + limit) * 5, 500));
    const pool = Math.max((offset + limit) * 3, 60);

    const hasParsedIntent =
      hasInferredFacets || Boolean(parsedIntent.inferredTag) || Boolean(parsedIntent.inferredCategory);

    // 空查询 = 浏览模式：按 featured/trend_score/sort 出列表，不经过 RRF
    let literalFallback = false;
    if (effectiveQuery.length === 0) {
      const browse = await this.browse(effectiveOpt, limit, offset);
      const browseResult: SearchResult = {
        hits: browse.hits,
        channelsUsed: [],
        semanticAvailable: this.semanticAvailable,
        tookMs: Date.now() - started,
        offset,
        hasMore: browse.hasMore,
        ...(hasInferredFacets ? { inferredFacets: parsedIntent.inferredFacets } : {}),
        ...(parsedIntent.inferredTag ? { inferredTag: parsedIntent.inferredTag } : {}),
        ...(parsedIntent.inferredCategory ? { inferredCategory: parsedIntent.inferredCategory } : {}),
        ...(effectiveExcluded.length > 0 ? { excludedTerms: effectiveExcluded } : {}),
      };
      if (browse.hits.length > 0 || !hasParsedIntent) return browseResult;
      // 自然语言分面/算子可以把整句吃光（「开源」「插件」「@design」），过滤后却一条不剩。
      // 这些词大概率就是用户想搜的文本 —— 退回字面检索，否则用户看到的是「有这个词却零结果」。
      // 显式过滤（URL 上的 tag/category/facets 参数）仍保留，只丢推断出来的那部分。
      const literal = stripSearchOperators(raw);
      if (literal.length === 0) return browseResult;
      effectiveQuery = literal;
      effectiveOpt = { ...effectiveOpt, categoryId: q.categoryId, tag: q.tag, tags: q.tags, facets: q.facets };
      literalFallback = true;
    }

    // 语义与知识图谱同义词扩展
    const expandedTerms = await this.expandQueryTerms(effectiveQuery);

    const hasFilter = Boolean(
      effectiveOpt.categoryId ||
      effectiveOpt.tag ||
      (effectiveOpt.tags && effectiveOpt.tags.length > 0) ||
      (effectiveOpt.facets && Object.keys(effectiveOpt.facets).length > 0)
    );
    /**
     * mode="semantic" 的通道裁剪：只留语义候选。
     *
     * 为什么在**每次** runChannels 之后立刻裁，而不是融合前统一裁一次：
     * 下面的零结果兜底按 candidates.length === 0 决定是否放宽过滤重试，
     * 若留到融合前才裁，词法命中会让兜底判定为「有结果」而不再重试，
     * 裁完却一条不剩 —— 用户拿到零结果且没有任何放宽提示。
     */
    const keepModeChannels = (list: SearchCandidate[]): SearchCandidate[] =>
      wantSemanticOnly ? list.filter((c) => c.channel === "semantic") : list;
    let fallback: SearchResult["fallback"];
    /** A3：放宽时被丢弃的分面条件，随结果回前端点名提示（见 SearchResult.relaxedFacets）。 */
    let relaxedFacets: Record<string, string[]> | undefined;
    // 过滤集合按「一次 search」缓存，四个通道共用 —— 见 FilterCache 注释
    const filterCache: FilterCache = {};
    let { candidates, timings } = await this.runChannels(
      effectiveQuery,
      effectiveOpt,
      false,
      expandedTerms,
      filterCache,
      recall,
    );
    candidates = keepModeChannels(candidates);
    /**
     * mode="semantic" 且语义降级（超时/熔断/队列满）：诚实返回空结果 +
     * degraded 标记，不走零结果放宽/纠错/建议——那会把「语义暂不可用」
     * 冒充成「没搜到/你拼错了」，且每级放宽都再打一次已故障的 embed。
     */
    const degradedSemanticOnly = wantSemanticOnly && Boolean(timings.semanticDegraded);

    // ---- 零结果兜底（两级放宽） ----
    // 第 1 级：原查询带类目/标签/分面正向过滤 → 先怀疑是过滤器太窄，去掉正向过滤重试（负向排除关键词仍坚决保留）
    if (candidates.length === 0 && hasFilter && !degradedSemanticOnly) {
      const widened = await this.runChannels(
        effectiveQuery,
        { ...effectiveOpt, categoryId: undefined, tag: undefined, tags: undefined, facets: undefined },
        false,
        expandedTerms,
        filterCache,
        recall,
      );
      const widenedKept = keepModeChannels(widened.candidates);
      if (widenedKept.length > 0) {
        candidates = widenedKept;
        timings = widened.timings;
        fallback = "filter";
        // 记录被丢弃的分面：前端要能点名说清是哪个条件被放宽（A3 静默放宽修复）
        if (effectiveOpt.facets && Object.keys(effectiveOpt.facets).length > 0) {
          relaxedFacets = effectiveOpt.facets;
        }
      }
    }
    // 第 2 级：拼音从「前缀」放宽为「包含」、英文多词改逐词 OR。
    if (candidates.length === 0 && !degradedSemanticOnly) {
      const widened = await this.runChannels(effectiveQuery, effectiveOpt, true, expandedTerms, filterCache, recall);
      const widenedKept = keepModeChannels(widened.candidates);
      if (widenedKept.length > 0) {
        candidates = widenedKept;
        timings = widened.timings;
        fallback = "fuzzy";
      }
    }
    // 字面回落：结果来自「丢掉推断过滤」，如实按筛选放宽上报（前端据此提示）
    if (literalFallback && candidates.length > 0 && !fallback) fallback = "filter";
    // 字面回落丢弃的是「推断」分面（如搜「免费短剧」推断出的 pricing=free）：
    // 同样点名上报，否则用户筛免费却看到收费站且无任何解释（A3）。
    if (literalFallback && candidates.length > 0 && hasInferredFacets && !relaxedFacets) {
      relaxedFacets = parsedIntent.inferredFacets;
    }

    // 语义独占的严格闸门：词法通道全线无命中时，剩下的只有「最近的向量邻居」。
    // KNN 对任何输入都有输出，乱码查询的最近邻相似度也能到 0.5 上下（bge 的各向异性），
    // 基础闸门 0.4 拦不住——这里再卡一刀，宁可零结果交给 didYouMean 纠错，也不假装配对。
    // 有词法命中时不开：弱语义只是低权重补充，RRF 已有权重兜底，不该整刀剔除。
    let lexicalHits = candidates.filter((c) => c.channel !== "semantic" && c.channel !== "personal");
    if (
      lexicalHits.length === 0 &&
      this.semanticMinSimilarity > 0 &&
      this.semanticOnlyMinSimilarity > this.semanticMinSimilarity
    ) {
      const before = candidates.length;
      candidates = candidates.filter(
        (c) => c.channel !== "semantic" || (c.similarity ?? 0) >= this.semanticOnlyMinSimilarity
      );
      timings.semanticFiltered += before - candidates.length;
    }

    // 拼写建议 (Did You Mean)：零结果，或**只有语义近邻、没有任何关键词命中**时计算。
    // 语义 KNN 对任何输入都返回最近邻，若只在零候选时算，带向量库的生产环境里
    // 这个功能永远不可达——拼错的词只会得到一批「最像的」站点，没有任何纠错提示。
    /**
     * 纠错建议的最短查询长度：**拉丁按 3、中文按 2**。
     *
     * 为什么按书写系统分档：硬卡 3 的本意是挡掉 go/ai 这类 2 字母缩写召出的噪声建议，
     * 但汉字信息密度高，2 字已是完整词（小说/简历/面试/字体/翻译/代理…）——实测这批
     * 2 字查询在真实查询里占比很大，卡 3 等于让它们**永远拿不到纠错**，只剩一批
     * 「语义上最像」的站点，用户看到的是答非所问且无从纠正。中文下限降到 2。
     * 自动纠正沿用同一分档（见下面的纠正步骤）。
     */
    const suggestMinLen = /[\u4e00-\u9fa5]/.test(effectiveQuery) ? 2 : 3;
    let semanticOnly = candidates.length > 0 && lexicalHits.length === 0;
    /**
     * 纠错建议的触发条件必须按**原查询**的状态快照：纠正重跑后 candidates 会
     * 被纠正后的结果替换（semanticOnly 也随之翻转），若事后再拿重跑后的
     * 状态判断，零结果/纯语义下触发的纠正会反手把 didYouMean 的触发条件
     * 抹掉——纠正与建议永远互斥，search-intelligence 的两条用例就是这么红的。
     * 快照只读触发条件，不改变纠正本身的跑法与重跑后的结果集。
     */
    const suggestionNeeded = !degradedSemanticOnly && (candidates.length === 0 || semanticOnly);

    // 自动查询纠正（搜索容错纠错 · 第 5 项）：只在「本来就零结果 / 纯语义」
    // 时跑，原查询有词法命中绝不改写；纠正只跑一次，不递归纠正第二次。
    // 词典取数扩展为 title/pinyin_full/pinyin_initials/url（+ 标签名）：
    // 拼音打错（zhihhu）只能对拼音键算距离，旧词典只有标题原文时永远纠不到。
    // pinyin_full 是标题+描述整串连写（无分隔符），做键时退回整串——
    // 标题部分的拼音由 pinyin_initials（写入期只取标题）兜底。
    // 词典走整包缓存（ensureCorrectionDictionary）：全量分页构建、写失效、
    // 单飞重建——旧 LIMIT 5000 截断缺口已修，库超 5000 站也全覆盖。
    let correction: SearchResult["correction"];
    // 别名（gh/bili 这类 2 字母简称）绕过最小长度门：core 内别名本就先于
    // 长度护栏判定，store 层若先卡长度，别名路径永远不可达。
    const aliasHit = resolveSiteAlias(effectiveQuery) ?? resolveSiteAliasesPerToken(effectiveQuery);
    if (!degradedSemanticOnly && (candidates.length === 0 || semanticOnly) && !q.disableCorrection && (effectiveQuery.length >= suggestMinLen || aliasHit)) {
      try {
        await this.ensureCorrectionDictionary();
        const keys = this.correctionDict?.keys ?? [];
        const resolved = resolveQueryCorrection(effectiveQuery, keys);
        if (resolved) {
          correction = { original: raw, corrected: resolved.corrected, reason: resolved.reason };
          // 用纠正后查询再跑一次（复用本次 filterCache；fallback 按第二次结果重算）
          const correctedExpanded = await this.expandQueryTerms(resolved.corrected);
          const second = await this.runChannels(resolved.corrected, effectiveOpt, false, correctedExpanded, filterCache, recall);
          let secondCandidates = keepModeChannels(second.candidates);
          let secondTimings = second.timings;
          let secondFallback: SearchResult["fallback"];
          if (secondCandidates.length === 0 && hasFilter) {
            const widened = await this.runChannels(
              resolved.corrected,
              { ...effectiveOpt, categoryId: undefined, tag: undefined, tags: undefined, facets: undefined },
              false,
              correctedExpanded,
              filterCache,
              recall,
            );
            const kept = keepModeChannels(widened.candidates);
            if (kept.length > 0) {
              secondCandidates = kept;
              secondTimings = widened.timings;
              secondFallback = "filter";
              if (effectiveOpt.facets && Object.keys(effectiveOpt.facets).length > 0) {
                relaxedFacets = effectiveOpt.facets;
              }
            }
          }
          if (secondCandidates.length === 0) {
            const widened = await this.runChannels(resolved.corrected, effectiveOpt, true, correctedExpanded, filterCache, recall);
            const kept = keepModeChannels(widened.candidates);
            if (kept.length > 0) {
              secondCandidates = kept;
              secondTimings = widened.timings;
              secondFallback = "fuzzy";
            }
          }
          if (secondCandidates.length > 0) {
            candidates = secondCandidates;
            timings = secondTimings;
            fallback = secondFallback;
            lexicalHits = candidates.filter((c) => c.channel !== "semantic" && c.channel !== "personal");
            semanticOnly = candidates.length > 0 && lexicalHits.length === 0;
          }
          // 纠正后仍零结果：correction 仍在、hits 为空、不递归（见 search-correction.test.ts）。
        }
      } catch {
        // 容错降级：纠正失败不影响原结果
      }
    }

    let didYouMean: string | undefined;
    // 与 correction 共存：前端渲染层二选一（有 correction 时只渲染纠正横幅，
    // 见 spotlight-modal），但 store 层两个字段都保留——didYouMean 是对原查询
    // 的建议，correction 是已执行的改写；触发条件看纠正前的快照 suggestionNeeded，
    // 不看纠正重跑后的 candidates/semanticOnly（见上）。
    if (suggestionNeeded && effectiveQuery.length >= suggestMinLen) {
      try {
        // 与纠正共用同一份整包词典：建议词表与拼音→标题映射构建期已备好，
        // 不再每请求扫 titles+tags。拼音映射恒可用（旧实现仅纠正路径跑过时才有，
        // disableCorrection 时建议丢拼音键——现统一，语义只增不减）。
        await this.ensureCorrectionDictionary();
        const dict = this.correctionDict;
        if (dict) {
          const suggestion = findDidYouMeanSuggestion(effectiveQuery, dict.suggestionVocab, 2);
          if (suggestion) didYouMean = dict.pinyinDisplay.get(suggestion.toLowerCase()) ?? suggestion;
        }
      } catch {
        // 容错降级
      }
    }

    // 个性化 rerank：只给四路已经召回的站点追加 personal 偏好信号，不发现/扩展召回集合。
    // 因此没有词法或语义命中的站点不会仅因画像相似而进入结果；这是重排，不是第五路召回。
    if (effectiveOpt.personalize && !effectiveOpt.disablePersonal && candidates.length > 0) {
      const recalled = [...new Set(candidates.map((c) => c.siteId))];
      const sites = await this.loadPersonalizable(recalled);
      candidates.push(...personalCandidates(sites, effectiveOpt.personalize));
    }

    // CTR 先验 rerank：query→site 点击份额只给已召回站加分（权重 0.5 限界，
    // 见 core ctrCandidates）。先验键是用户实际键入的词（点击事件按原词落库），
    // 故以 raw 为主、effective/corrected 为辅多键合并（同站取最高分）；
    // 无先验行（冷启动/新词）时零候选、排序逐字不变。聚合表读失败降级为无先验，
    // 不让先验面故障拖垮搜索主路径。
    if (!effectiveOpt.disableCtr && candidates.length > 0 && this.deps.repo?.listQuerySiteCtr) {
      try {
        const recalled = new Set(candidates.map((c) => c.siteId));
        const keys = [...new Set([raw, effectiveQuery, correction?.corrected].filter((k): k is string => Boolean(k)))];
        const rows = (await Promise.all(keys.map((k) => this.deps.repo!.listQuerySiteCtr!(k)))).flat();
        candidates.push(...ctrCandidates(rows, recalled));
      } catch {
        // 容错降级：CTR 先验不可用时按无先验排序
      }
    }

    const hits: SearchHit[] = fuse(candidates, weights, pool);
    // D1#2 召回触顶且本页取满：hasMore 保持 true 并标 truncated，不谎报终页。
    const truncated = recall >= 500 && offset < hits.length && offset + limit >= hits.length && hits.length >= limit;

    const used = new Set(candidates.map((c) => c.channel));
    // 兼容旧调用方（getLastTimings）；请求内请优先读 result.channelTimings ——
    // 实例字段在并发下会被其它请求覆盖，只有返回值是本请求自己的。
    this.lastTimings = timings;
    return {
      hits: hits.slice(offset, offset + limit),
      channelsUsed: [...used] as SearchChannel[],
      semanticAvailable: this.semanticAvailable,
      tookMs: Date.now() - started,
      offset,
      hasMore: offset + limit < hits.length || truncated,
      ...(truncated ? { truncated: true } : {}),
      ...(fallback ? { fallback } : {}),
      ...(relaxedFacets ? { relaxedFacets } : {}),
      ...(timings.semanticDegraded === "circuit-open"
        ? { planner: "circuit-open" as const }
        : timings.skippedSemantic && !effectiveOpt.disableSemantic
          ? { planner: "early-exit" as const }
          : {}),
      ...(timings.semanticDegraded ? { degradedChannels: ["semantic" as const] } : {}),
      channelTimings: timings,
      ...(hasInferredFacets && !literalFallback ? { inferredFacets: parsedIntent.inferredFacets } : {}),
      ...(parsedIntent.inferredTag && !literalFallback ? { inferredTag: parsedIntent.inferredTag } : {}),
      ...(parsedIntent.inferredCategory && !literalFallback
        ? { inferredCategory: parsedIntent.inferredCategory }
        : {}),
      ...(effectiveExcluded.length > 0 ? { excludedTerms: effectiveExcluded } : {}),
      ...(didYouMean ? { didYouMean } : {}),
      ...(correction ? { correction } : {}),
      ...(expandedTerms.length > 1 ? { queryExpansion: expandedTerms } : {}),
    };
  }

  /**
   * Query Planner：先跑 exact（~1ms），强命中直接跳过 semantic。
   * fuzzy=true（零结果兜底）时恒跑全通道，保证召回最大化。
   *
   * 通道耗时按「各通道自身墙钟」计量（并行区间可重叠）：旧实现把整批 await 时间
   * 同值写进 fts/pinyin/semantic 三个字段，Prometheus 上 fts/pinyin 均值被语义推理
   * 时间污染（三个通道永远同值），通道画像失真。
   */
  private async runChannels(
    raw: string,
    opt: SearchQuery,
    fuzzy: boolean,
    extraTerms: string[] = [],
    cache: FilterCache = {},
    recall: number = this.perChannel,
  ): Promise<{ candidates: SearchCandidate[]; timings: ChannelTimings }> {
    const t0 = Date.now();
    const exact = await this.channelExact(raw, opt, fuzzy, extraTerms, cache, recall);
    const exactMs = Date.now() - t0;
    /**
     * 并行通道批 + 整请求软上限：每通道独立计时、结果落槽；
     * 软上限（默认 1500ms）到期以已完成通道结果返回，未完成通道
     * 按空结果计（语义未完成标 degraded=timeout）。被抛弃的通道
     * 后续抛错只落槽不外抛，避免 unhandled rejection；软上限内
     * 完成的通道抛错仍按旧行为向上抛（fts/pinyin 故障不静默）。
     */
    interface ChannelSlot {
      value: SearchCandidate[];
      ms: number;
      done: boolean;
      error?: unknown;
    }
    const runBatch = async (
      jobs: Array<() => Promise<SearchCandidate[]>>,
    ): Promise<ChannelSlot[]> => {
      const batchStarted = Date.now();
      const slots: ChannelSlot[] = jobs.map(() => ({ value: [], ms: 0, done: false }));
      const pending = jobs.map(async (fn, i) => {
        const started = Date.now();
        try {
          slots[i]!.value = await fn();
        } catch (err) {
          slots[i]!.error = err;
        } finally {
          slots[i]!.ms = Date.now() - started;
          slots[i]!.done = true;
        }
      });
      const all = Promise.all(pending);
      if (this.searchSoftDeadlineMs > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const cap = new Promise<void>((resolve) => {
          timer = setTimeout(resolve, this.searchSoftDeadlineMs);
        });
        await Promise.race([all, cap]).finally(() => {
          if (timer) clearTimeout(timer);
        });
      } else {
        await all;
      }
      for (const slot of slots) {
        if (!slot.done) slot.ms = Date.now() - batchStarted;
        else if (slot.error !== undefined) throw slot.error;
      }
      return slots;
    };
    // early-exit：精确命中足够强时，语义通道的 embedding 推理是纯浪费（首次 300ms+）。
    // mode="semantic" 时**不得**剪枝：用户明确只要语义结果，剪掉就一条不剩，
    // 而候选在 search() 里会被裁成只剩语义 —— 结果是恒零且没有任何降级提示。
    if (
      !fuzzy &&
      !opt.disableSemantic &&
      opt.mode !== "semantic" &&
      this.earlyExitExactHits > 0 &&
      exact.length >= this.earlyExitExactHits
    ) {
      const [ftsSlot, pinyinSlot] = await runBatch([
        () => this.channelFts(raw, opt, extraTerms, cache, recall),
        () => this.channelPinyin(raw, opt, false, cache, recall),
      ]);
      return {
        candidates: [...exact, ...ftsSlot!.value, ...pinyinSlot!.value],
        timings: {
          exactMs,
          ftsMs: ftsSlot!.ms,
          pinyinMs: pinyinSlot!.ms,
          semanticMs: 0,
          skippedSemantic: true,
          semanticFiltered: 0,
        },
      };
    }
    const semanticStats: { filtered: number; degraded?: SemanticDegradedReason } = { filtered: 0 };
    const [ftsSlot, pinyinSlot, semanticSlot] = await runBatch([
      () => this.channelFts(raw, opt, extraTerms, cache, recall),
      () => this.channelPinyin(raw, opt, fuzzy, cache, recall),
      () =>
        opt.disableSemantic
          ? Promise.resolve<SearchCandidate[]>([])
          : this.channelSemantic(raw, opt, cache, recall, semanticStats),
    ]);
    // 软上限到期语义仍未完成（总预算被关或异常慢）：按超时降级透出，
    // 不冒充「语义无命中」。disableSemantic 时不标降级（用户主动关）。
    if (!opt.disableSemantic && !semanticSlot!.done && !semanticStats.degraded) {
      semanticStats.degraded = "timeout";
    }
    return {
      candidates: [...exact, ...ftsSlot!.value, ...pinyinSlot!.value, ...semanticSlot!.value],
      timings: {
        exactMs,
        ftsMs: ftsSlot!.ms,
        pinyinMs: pinyinSlot!.ms,
        semanticMs: opt.disableSemantic ? 0 : semanticSlot!.ms,
        skippedSemantic: Boolean(opt.disableSemantic) || semanticStats.degraded === "circuit-open",
        semanticFiltered: opt.disableSemantic ? 0 : semanticStats.filtered,
        ...(semanticStats.degraded && !opt.disableSemantic
          ? { semanticDegraded: semanticStats.degraded }
          : {}),
      },
    };
  }

  /**
   * 通道 1：子串精确匹配（支持站点标签、多词交叉检索与同义词扩展）。
   *
   * 排序分档（粗到细，见下方 ORDER BY）：标题精确 > 标题包含 > **标签精确** >
   * 标签包含 > 标题首词 > 其它。加中间两档的原因：此前只有标题参与分档，
   * 标签与描述同落最后一档、再按 trend_score 排，于是「热门但不相关」的站会
   * 压过「标签就是这个词」的站——实测搜「代理」时 OpenHands（tag=开发代理）
   * 排在 Nginx（tag=代理）之前、搜「k8s」时 containerd 压过 Knative（tag=k8s）。
   * 标签是人工策划的强相关信号，必须先于热度。
   */
  private async channelExact(q: string, opt: SearchQuery, fuzzy = false, extraTerms: string[] = [], cache?: FilterCache, limit = this.perChannel): Promise<SearchCandidate[]> {
    const lowered = q.toLowerCase();
    const tokens = q.split(/[\s,;|/]+/).map((t) => t.trim().toLowerCase()).filter(Boolean);
    const terms: string[] = [lowered, ...extraTerms.map((t) => t.toLowerCase())];
    if (fuzzy) {
      const parts = tokens.filter((t) => t.length >= 2);
      if (parts.length > 1) terms.push(...parts);
    }
    const uniqueTerms = [...new Set(terms.filter(Boolean))];
    if (uniqueTerms.length === 0) return [];

    // 每个匹配来源独立成一个 SELECT 分支，再 UNION 成候选 id 集。
    // 不能把这些条件写成一个 OR：只要 OR 里有一条前导通配符 LIKE 无法索引，
    // SQLite 就会放弃 trigram 索引、退化成全表扫描（P1-3 实测的规划器行为）。
    const trigram = this.trigramTable();
    const branches = uniqueTerms.flatMap((term) => this.termBranches(term, trigram));
    // 多词且非 fuzzy 模式下，增加所有 token 的文本交叉与 (AND) 条件
    // 使得 "react 状态" 能成功召回 Title="React..." 且 Description="...状态管理..." 的多词交叉站点
    const multi = !fuzzy && tokens.length > 1 ? this.multiTokenBranch(tokens, trigram) : null;
    if (multi) branches.push(multi);

    const pre = await this.buildPreFilterClauses(opt, cache);
    if (pre.empty) return [];
    const extraWhere = pre.wheres.length > 0 ? " AND " + pre.wheres.join(" AND ") : "";

    const rows = await this.rawRows(
      // 同分决胜键（CI 基线修复批）：weight/trend/sort 全等时先比 title/url
      // 内容键，id 只兜真重复。旧口径直接 id ASC——id 是随机 UUID，同分站
      // 顺序随建站批次漂移，场景包零泄漏断言因此在 CI 间歇判红。
      //
      // 2026-12-07 perf：标签分档（2/3 档）原先是 ORDER BY 里的两条相关
      // EXISTS，候选集每行各跑两次 site_tags 探针；改成 LEFT JOIN 一次算好
      // 的标签集（te=标签精确，tl=标签包含），逐行只剩 IS NOT NULL 判定。
      // 两档谓词与旧 EXISTS 逐字一致，分档语义不变；派生表各算一次，
      // 不再随候选行数放大。LIKE 那档复用下方标签先行派生表（见 termBranches）。
      `SELECT id, url, title, description, category_id AS categoryid,
              pinyin_full AS pinyinfull, pinyin_initials AS pinyininitials, status, NULL AS tags
         FROM sites
         LEFT JOIN (SELECT DISTINCT st.site_id AS sid FROM site_tags st JOIN tags t ON t.id = st.tag_id WHERE lower(t.name) = ? OR t.slug = ?) te ON te.sid = sites.id
         LEFT JOIN (SELECT DISTINCT st.site_id AS sid FROM (SELECT id FROM tags WHERE lower(name) LIKE ? ESCAPE '!' OR lower(slug) LIKE ? ESCAPE '!') AS m JOIN site_tags st ON st.tag_id = m.id) tl ON tl.sid = sites.id
        WHERE enabled = ${this.enabled}
          AND deleted_at IS NULL
          AND id IN (${branches.map((b) => b.sql).join(" UNION ")})
          ${extraWhere}
        ORDER BY
          CASE WHEN lower(title) = ? THEN 0
               WHEN lower(title) LIKE ? ESCAPE '!' THEN 1
               WHEN te.sid IS NOT NULL THEN 2
               WHEN tl.sid IS NOT NULL THEN 3
               WHEN lower(title) LIKE ? ESCAPE '!' THEN 4
               ELSE 5 END,
          popularity_score DESC, trend_score DESC, sort ASC, title ASC, url ASC, id ASC
        LIMIT ?`,
      [
        lowered,
        lowered,
        containsLike(lowered),
        containsLike(lowered),
        ...branches.flatMap((b) => b.params),
        ...pre.params,
        lowered,
        containsLike(lowered),
        containsLike(tokens[0] || lowered),
        limit,
      ],
    );
    const filtered = await this.postFilter(rows, opt, cache);
    return filtered.map((r, i) => ({
      siteId: r.id,
      channel: "exact" as const,
      rank: i + 1,
      // 第 0 档（标题全等）才钉首位，见 core fusion A-07
      ...(typeof r.title === "string" && r.title.toLowerCase() === lowered ? { exactTitle: true } : {}),
    }));
  }

  /** 构造前过滤 SQL 谓词下推（Pre-filtering Pushdown），从根源杜绝后过滤截断与漏召回 */
  private async buildPreFilterClauses(
    opt: SearchQuery,
    cache?: FilterCache
  ): Promise<{ wheres: string[]; params: unknown[]; empty: boolean }> {
    const wheres: string[] = [];
    const params: unknown[] = [];

    if (opt.statuses?.length) {
      wheres.push(`status IN (${opt.statuses.map(() => "?").join(",")})`);
      params.push(...opt.statuses);
    } else {
      wheres.push("status != 'archived'");
    }

    if (opt.categoryId) {
      const ids = await (cache
        ? (cache.category ??= this.categoryWithDescendants(opt.categoryId))
        : this.categoryWithDescendants(opt.categoryId));
      if (ids.size > 0) {
        wheres.push(`category_id IN (${[...ids].map(() => "?").join(",")})`);
        params.push(...ids);
      } else {
        return { wheres: [], params: [], empty: true };
      }
    }

    if (opt.tag) {
      const ids = await (cache
        ? (cache.tag ??= this.siteIdsWithTag(opt.tag))
        : this.siteIdsWithTag(opt.tag));
      if (ids.size > 0) {
        if (ids.size > 500) {
          const { sql, params: tagParams } = this.tagSiteIdsSql(opt.tag);
          wheres.push(`id IN (${sql})`);
          params.push(...tagParams);
        } else {
          wheres.push(`id IN (${[...ids].map(() => "?").join(",")})`);
          params.push(...ids);
        }
      } else {
        return { wheres: [], params: [], empty: true };
      }
    }

    if (opt.tags && opt.tags.length > 0) {
      const ids = await (cache
        ? (cache.tags ??= this.siteIdsWithAllTags(opt.tags))
        : this.siteIdsWithAllTags(opt.tags));
      if (ids.size > 0) {
        wheres.push("id IN (" + [...ids].map(() => "?").join(",") + ")");
        params.push(...ids);
      } else {
        return { wheres: [], params: [], empty: true };
      }
    }

    // D1#3 分面/排除词下推（与 postFilter 同口径），避免 LIMIT 先截断整页缺失。
    if (opt.facets && Object.keys(opt.facets).length > 0) {
      const ids = await (cache ? (cache.facets ??= this.siteIdsWithFacets(opt.facets)) : this.siteIdsWithFacets(opt.facets));
      if (!ids.size) return { wheres: [], params: [], empty: true };
      wheres.push("id IN (" + [...ids].map(() => "?").join(",") + ")"); params.push(...ids);
    }
    for (const term of opt.excludedTerms ?? []) { const like = containsLike(term.toLowerCase()); wheres.push(EXCLUDED_TERM_SQL); params.push(like, like, like); }

    return { wheres, params, empty: false };
  }

  /** trigram 索引只在 SQLite FTS5 实现里可用；PG 靠 pg_trgm 表达式索引服务 LIKE */
  private trigramTable(): string | null {
    const fts = this.deps.fts;
    return fts && fts.kind === "sqlite-fts5" ? fts.substringIndex ?? null : null;
  }

  /** 单个查询词的全部匹配来源：标题/URL/描述（长词走 trigram）、拼音、标签 */
  private termBranches(term: string, trigram: string | null): Array<{ sql: string; params: unknown[] }> {
    const branches: Array<{ sql: string; params: unknown[] }> = [];
    if (trigram && trigramEligible(term)) {
      branches.push({
        // 从 trigram 索引驱动（MATCH 在 JOIN 内侧），再回 sites 校验启用/未删；
        // 这样规划器不会因为别的 LIKE 分支退化成全表扫描。
        sql: `SELECT s2.id AS id FROM ${trigram} JOIN sites s2 ON s2.rowid = ${trigram}.rowid
               WHERE ${trigram} MATCH ? AND s2.enabled = ${this.enabled} AND s2.deleted_at IS NULL`,
        params: [ftsPhrase(term)],
      });
    } else {
      const like = containsLike(term);
      branches.push({
        sql: `SELECT id FROM sites WHERE enabled = ${this.enabled} AND deleted_at IS NULL
                 AND (lower(title) LIKE ? ESCAPE '!'
                   OR lower(url) LIKE ? ESCAPE '!'
                   OR lower(coalesce(description,'')) LIKE ? ESCAPE '!')`,
        params: [like, like, like],
      });
    }
    if (pinyinMatchable(term)) {
      // 性能优化：短字母/拼音(<=2字符如 'jd'、'wx')坚决走前缀索引 prefixLike ('jd%')，
      // 命中 sites_pinyin_initials_idx 与 sites_pinyin_full_idx B-Tree 索引裁剪；
      // >=3 字符才放宽为 containsLike 兜底中段匹配，消灭海量短词前导通配 % 全表扫描。
      const pfx = term.length <= 2 ? prefixLike(term) : containsLike(term);
      branches.push({
        sql: `SELECT id FROM sites WHERE enabled = ${this.enabled} AND deleted_at IS NULL
                 AND (pinyin_initials LIKE ? ESCAPE '!' OR pinyin_full LIKE ? ESCAPE '!')`,
        params: [pfx, pfx],
      });
    }
    // 2026-12-07 perf：标签先行。tags 表小（百级）、site_tags 大（万级）；
    // 直接 JOIN 时 SQLite 规划器选 SCAN site_tags + 逐行探 tags（6000 站库
    // 实测 5.7ms）；先由派生表在 tags 上过滤出命中标签（通常个位数），
    // 再探 site_tags_tag_idx（实测 0.1ms）。谓词逐字不变，只换驱动顺序。
    // 派生表写法两方言通用——CROSS JOIN 的 ON 在 PG 是语法错误，不能用。
    const tagLike = containsLike(term);
    branches.push({
      sql: `SELECT st.site_id AS id FROM (SELECT id FROM tags WHERE lower(name) LIKE ? ESCAPE '!' OR lower(slug) LIKE ? ESCAPE '!') AS m JOIN site_tags st ON st.tag_id = m.id`,
      params: [tagLike, tagLike],
    });
    return branches;
  }

  /** 多词交叉：每个 token 各自命中（文本或标签），不要求落在同一列 */
  private multiTokenBranch(tokens: string[], trigram: string | null): { sql: string; params: unknown[] } | null {
    const clauses: string[] = [];
    const params: unknown[] = [];
    for (const tok of tokens) {
      const tagLike = containsLike(tok);
      // 标签子查询同样走标签先行派生表（见 termBranches 的 perf 注释）。
      const tagIn = "id IN (SELECT st.site_id FROM (SELECT id FROM tags WHERE lower(name) LIKE ? ESCAPE '!' OR lower(slug) LIKE ? ESCAPE '!') AS m JOIN site_tags st ON st.tag_id = m.id)";
      if (trigram && trigramEligible(tok)) {
        clauses.push(`(id IN (SELECT s2.id FROM ${trigram} JOIN sites s2 ON s2.rowid = ${trigram}.rowid WHERE ${trigram} MATCH ?) OR ${tagIn})`);
        params.push(ftsPhrase(tok), tagLike, tagLike);
      } else {
        const like = containsLike(tok);
        clauses.push(`(lower(title) LIKE ? ESCAPE '!' OR lower(url) LIKE ? ESCAPE '!' OR lower(coalesce(description,'')) LIKE ? ESCAPE '!' OR ${tagIn})`);
        params.push(like, like, like, tagLike, tagLike);
      }
    }
    return {
      sql: `SELECT id FROM sites WHERE enabled = ${this.enabled} AND deleted_at IS NULL AND ${clauses.join(" AND ")}`,
      params,
    };
  }

  /** 通道 2：BM25 全文（支持同义词多词检索） */
  private async channelFts(q: string, opt: SearchQuery, extraTerms: string[] = [], cache?: FilterCache, limit = this.perChannel): Promise<SearchCandidate[]> {
    if (!this.deps.fts) return [];
    try {
      // D1#3 带筛选放大召回窗 4 倍（封顶 2000）再 postFilter 截回。
      const window = hasSearchFilter(opt) ? Math.min(limit * 4, 2000) : limit;
      const searchQueries = [q, ...extraTerms.filter((t) => t !== q.toLowerCase())];
      // sourceQuery 记录命中来自哪条检索串（原查询或同义词扩展），
      // 下面的覆盖门控按来源串算词元覆盖，同义词命中不被原查询误杀。
      const allHits: Array<{ siteId: string; rank: number; sourceQuery: string }> = [];
      const seen = new Set<string>();

      for (const query of searchQueries) {
        const hits = await this.deps.fts.search(query, window);
        for (const h of hits) {
          if (!seen.has(h.siteId)) {
            seen.add(h.siteId);
            allHits.push({ ...h, sourceQuery: query });
          }
        }
        if (allHits.length >= window) break;
      }

      if (allHits.length === 0) return [];
      const rows = await this.rawRows(
        // enabled 与 exact/pinyin/browse 通道对齐：停用站点不应经 FTS 通道回流。
        // PG 的 fts-pg 已在 SQL 内过滤，SQLite 的 Fts5Store 也已补上，这里是
        // 「通道取回后二次筛选」这层的兜底（防其它 FullTextStore 实现漏过滤）。
        `SELECT id, url, title, description, category_id AS categoryid,
                pinyin_full AS pinyinfull, pinyin_initials AS pinyininitials, status, NULL AS tags,
                fts_tokens AS ftstokens
           FROM sites WHERE id IN (${allHits.map(() => "?").join(",")})
             AND deleted_at IS NULL AND enabled = ${this.enabled}`,
        allHits.map((h) => h.siteId),
      );
      const allowed = await this.postFilter(rows, opt, cache);
      const allowedById = new Map(allowed.map((r) => [r.id, r]));
      /**
       * 弱覆盖门控（2026-12-27 公网实证）：FTS 查询是二元组/拉丁前缀的
       * OR，任一词元命中即召回——长 gibberish 查询只凭一个词元
       * （「xyzabc不存在站12345」靠数字前缀 12345 命中天天基金域名）
       * 就能拿到一条不相关结果，零结果态与多引擎入口被假阳性挡住。
       * 来源串词元 ≥4 且站点只覆盖 ≤1 个的命中丢弃；短查询与多词元
       * 覆盖的真长查询不受影响，exact/pinyin 通道命中也不经此门。
       * 覆盖口径与索引一致：fts_tokens（标题/描述/url/标签分词）+
       * 拼音两列，拉丁词元按 FTS 前缀语义判定。
       */
      const termsByQuery = new Map<string, string[]>();
      const passesCoverage = (h: (typeof allHits)[number]): boolean => {
        let terms = termsByQuery.get(h.sourceQuery);
        if (!terms) {
          terms = extractQueryTerms(h.sourceQuery);
          termsByQuery.set(h.sourceQuery, terms);
        }
        if (terms.length < 4) return true;
        const row = allowedById.get(h.siteId);
        if (!row) return false;
        const tokens = new Set(
          `${row.ftstokens ?? ""} ${row.pinyinfull ?? ""} ${row.pinyininitials ?? ""}`
            .toLowerCase()
            .split(/\s+/)
            .filter(Boolean),
        );
        let covered = 0;
        for (const term of terms) {
          if (termCoveredBySite(term, tokens)) covered += 1;
          else if (/^[a-z0-9]/.test(term) && [...tokens].some((tok) => tok.startsWith(term))) covered += 1;
          if (covered > 1) return true;
        }
        return false;
      };
      return allHits
        .filter((h) => allowedById.has(h.siteId) && passesCoverage(h))
        .slice(0, limit)
        .map((h, i) => ({ siteId: h.siteId, channel: "fts" as const, rank: i + 1 }));
    } catch {
      return [];
    }
  }

  /**
   * 通道 3：拼音。
   *
   * 默认前缀匹配：全拼串以查询词开头（`cainiao` → 菜鸟教程）或首字母精确命中
   * （`cnjc` → 菜鸟教程）。查询词出现在拼音串**中段**时（`tianqi` → 中国天气网）
   * 由 exact 通道的 contains 兜住；fuzzy 模式改为**包含**匹配，
   * 兜住「打了一半 / 拼错开头 / 非首字母」的查询（如 `tianq`、`gtqw`）。
   * 首字母串的包含放宽有长度门槛，理由见下方 initialPattern 注释。
   *
   * **中文查询压根不该进这条通道**：拼音列是给「用拉丁字母打中文」用的
   * （`qdjb` → 启动脚本），而中文查询在 exact 通道里已经按标题/描述原文 contains 过了。
   * 把中文再转成拼音去 LIKE 拼音列，只会撞上**跨词界拼出来的子串**——
   * `pinyin_full` 是标题+描述整串连写、没有隔音符号，于是 `梯子`→`tizi` 命中
   * Fontsource 描述里的「…限制 xian**tizi**tuoguan …」，`小说`→`xiaoshuo` 命中 XState，
   * `书签`→`shuqian` 命中 SQLite，`面试`→`mianshi` 命中 MSI Afterburner。
   * 真库 88 条真实中文查询实测：跳过后 7 条结果集变化，丢掉的 9 条命中全是这类乱撞，
   * 没有一条本来是对的命中（`代` 那种单字查询整批都是垃圾，跳过反而干净）。
   */
  private async channelPinyin(q: string, opt: SearchQuery, fuzzy = false, cache?: FilterCache, limit = this.perChannel): Promise<SearchCandidate[]> {
    if (!looksLikeLatinQuery(q)) return [];
    const { full, initials } = normalizeQueryPinyin(q);
    if (!full) return [];
    const pattern = fuzzy ? containsLike(full) : prefixLike(full);
    // fuzzy 的「包含」放宽对首字母串要设长度门槛。库里拉丁标题的 pinyin_initials
    // 存的就是整串小写标题（实测 Photopea→`photopea`、Hetzner→`hetzner`、
    // Adobe Acrobat 在线工具→`adobeacrobatzxgj`），2 字母模式于是跨过词界乱撞：
    // `梯子`(tz) → StackBlitz / Hetzner / Forest 专注森林，`翻译`(fy) → Fastify / Dify / Iconify，
    // `内存`(nc) → SWE-bench / Let's Encrypt。而这些查询真正该命中的条目
    // （中国天气网、有道云笔记）由 exact 通道的标题 contains 兜住，放宽首字母只添噪声。
    // ≥3 字母仍按包含匹配，保住注释里 `gtqw` 这类「命中在中段」的查询。
    const initialPattern = fuzzy && initials.length >= 3 ? containsLike(initials) : prefixLike(initials);
    const pre = await this.buildPreFilterClauses(opt, cache);
    if (pre.empty) return [];
    const extraWhere = pre.wheres.length > 0 ? " AND " + pre.wheres.join(" AND ") : "";

    const rows = await this.rawRows(
      `SELECT id, url, title, description, category_id AS categoryid,
              pinyin_full AS pinyinfull, pinyin_initials AS pinyininitials, status, NULL AS tags
         FROM sites
        WHERE enabled = ${this.enabled} AND deleted_at IS NULL AND (pinyin_full LIKE ? ESCAPE '!' OR pinyin_initials LIKE ? ESCAPE '!')
          ${extraWhere}
        ORDER BY
          CASE WHEN pinyin_initials = ? THEN 0
               WHEN pinyin_full = ? THEN 0
               WHEN pinyin_initials LIKE ? ESCAPE '!' THEN 1
               ELSE 2 END,
          popularity_score DESC, trend_score DESC, sort ASC, title ASC, url ASC, id ASC
        LIMIT ?`,
      [pattern, initialPattern, ...pre.params, initials, full, initialPattern, limit],
    );
    const filtered = await this.postFilter(rows, opt, cache);
    return filtered.map((r, i) => ({ siteId: r.id, channel: "pinyin" as const, rank: i + 1 }));
  }

  /**
   * 通道 4：语义向量（deadline + 熔断三层根治，线64 缺口一）。
   *
   * 降级哲学与旧 catch 一致（搜索必须仍然可用），但不再静默：
   * 超时/队列满/熔断/抛错都写 stats.degraded 透出到响应，
   * 且计入熔断窗口（熔断短路本身不计）。未配置 vectors/embed 不是
   * 降级（semanticAvailable=false 已如实上报），直接返回空。
   */
  private async channelSemantic(
    q: string,
    opt: SearchQuery,
    cache?: FilterCache,
    limit = this.perChannel,
    stats?: { filtered: number; degraded?: SemanticDegradedReason },
  ): Promise<SearchCandidate[]> {
    if (!this.deps.vectors || !this.deps.embed) return [];
    const gate = this.circuitGate();
    if (gate === "open") {
      if (stats) stats.degraded = "circuit-open";
      return [];
    }
    const wasProbe = gate === "probe";
    const embed = this.deps.embed;
    const vectors = this.deps.vectors;
    // embed 子预算截止时刻透传调度器做排队过期丢弃；子预算取
    // embedDeadlineMs 与总预算的小者（总预算更紧时子预算不越界）。
    // 总预算=0 是回滚开关：子预算一并关闭，不留半套 deadline。
    const embedBudgetMs =
      this.semanticDeadlineMs > 0 && this.embedDeadlineMs > 0
        ? Math.min(this.embedDeadlineMs, this.semanticDeadlineMs)
        : 0;
    const work = (async (): Promise<SearchCandidate[]> => {
      const vec = await raceDeadline(
        embed(q, embedBudgetMs > 0 ? { deadlineAt: Date.now() + embedBudgetMs } : undefined),
        embedBudgetMs,
      );
      let matches = await vectors.search(vec, hasSearchFilter(opt) ? Math.min(limit * 4, 2000) : limit);
      // 闸门只认 similarity（统一余弦口径）；过滤放在回表之前，省掉无谓的 SQL。
      // 阈值 0 表示关闭：旧行为连「近似正交」的命中也会进 RRF，靠覆盖率乘子兜底。
      if (this.semanticMinSimilarity > 0 && matches.length > 0) {
        const kept = matches.filter((m) => m.similarity >= this.semanticMinSimilarity);
        if (stats) stats.filtered += matches.length - kept.length;
        matches = kept;
      }
      if (matches.length === 0) return [];
      const rows = await this.rawRows(
        // 语义通道同样只应召回启用中的站点：向量表不会随 enabled 变更自动清理，
        // 缺这层过滤会让「已停用」的站点继续出现在搜索结果里。
        `SELECT id, url, title, description, category_id AS categoryid,
                pinyin_full AS pinyinfull, pinyin_initials AS pinyininitials, status, NULL AS tags
           FROM sites WHERE id IN (${matches.map(() => "?").join(",")})
             AND deleted_at IS NULL AND enabled = ${this.enabled}`,
        matches.map((m) => m.siteId),
      );
      const allowed = await this.postFilter(rows, opt, cache);
      const allowedIds = new Set(allowed.map((r) => r.id));
      return matches
        .filter((m) => allowedIds.has(m.siteId))
        .slice(0, limit)
        .map((m, i) => ({
          siteId: m.siteId,
          channel: "semantic" as const,
          rank: i + 1,
          rawScore: m.distance,
          similarity: m.similarity,
        }));
    })();
    try {
      // 总预算 race：embed 已有子预算，KNN/postFilter 慢同样不拖整请求。
      // 被 race 抛弃的 work 后续抛错不得变成 unhandled rejection。
      work.catch(() => {});
      const result = await raceDeadline(work, this.semanticDeadlineMs);
      this.recordSemanticOutcome(false, wasProbe);
      return result;
    } catch (err) {
      // 模型不可用 / 超时 / 队列满时降级词法结果 —— 搜索必须仍然可用，
      // 但降级原因如实透出（旧行为静默吞掉，前端与缓存都无从分辨）。
      if (stats) stats.degraded = degradedReasonOf(err);
      this.recordSemanticOutcome(true, wasProbe);
      return [];
    }
  }

  /** 分类/标签/分面过滤，通道内统一处理 */
  private async postFilter(rows: SiteRow[], opt: SearchQuery, cache?: FilterCache): Promise<SiteRow[]> {
    let out = rows;
    if (opt.statuses?.length) {
      const set = new Set(opt.statuses);
      out = out.filter((r) => set.has(r.status as never));
    } else {
      out = out.filter((r) => r.status !== "archived");
    }
    if (opt.categoryId) {
      const ids = await (cache
        ? (cache.category ??= this.categoryWithDescendants(opt.categoryId))
        : this.categoryWithDescendants(opt.categoryId));
      out = out.filter((r) => ids.has(r.categoryid));
    }
    if (opt.tag) {
      const ids = await (cache
        ? (cache.tag ??= this.siteIdsWithTag(opt.tag))
        : this.siteIdsWithTag(opt.tag));
      out = out.filter((r) => ids.has(r.id));
    }
    if (opt.tags && opt.tags.length > 0) {
      // 多标签取交集（AND）；与单数 tag 同时给出时两个条件都生效。
      const ids = await (cache
        ? (cache.tags ??= this.siteIdsWithAllTags(opt.tags))
        : this.siteIdsWithAllTags(opt.tags));
      out = out.filter((r) => ids.has(r.id));
    }
    if (opt.facets && Object.keys(opt.facets).length > 0) {
      const facets = opt.facets;
      const ids = await (cache
        ? (cache.facets ??= this.siteIdsWithFacets(facets))
        : this.siteIdsWithFacets(facets));
      out = out.filter((r) => ids.has(r.id));
    }
    if (opt.excludedTerms && opt.excludedTerms.length > 0) {
      const lowerEx = opt.excludedTerms.map((t) => t.toLowerCase());
      out = out.filter((r) => {
        const hay = `${r.title} ${r.description ?? ""} ${r.url}`.toLowerCase();
        return !lowerEx.some((ex) => hay.includes(ex));
      });
    }
    return out;
  }

  /** 浏览模式：多取 1 条用于判断 hasMore（避免 COUNT 往返） */
  private async browse(q: SearchQuery, limit: number, offset: number): Promise<{ hits: SearchHit[]; hasMore: boolean }> {
    // 浏览排序（方案 A）：pin（官方入口）> 知名度(popularity_score) >
    // 编辑精选(featured) > 热度(trend_score) > 手工序(sort) > id 决胜。
    // popularity 为 0（未评估）时自然退化为 featured/trend/sort 旧序，
    // 因此这次排序升级对无分存量数据零影响。
    //
    // weight 不进键：它与 trend_score 同源——setTrendScores 每小时双写
    // trend_score 与 weight（repository/health.ts），旧 ORDER BY 把 weight
    // 排第一键等于热度双计且与注释矛盾（01 机制报告 §1.3 实测订正：
    // 旧注释称 weight 恒 0、无 UPDATE 写它，与实现不符）。weight 列保留
    // 供历史兼容，但不再参与任何排序。
    const wheres: string[] = [`enabled = ${this.enabled}`, "deleted_at IS NULL"];
    const params: unknown[] = [];

    if (q.statuses?.length) {
      wheres.push(`status IN (${q.statuses.map(() => "?").join(",")})`);
      params.push(...q.statuses);
    } else {
      wheres.push(`status != 'archived'`);
    }

    if (q.categoryId) {
      const ids = await this.categoryWithDescendants(q.categoryId);
      if (ids.size > 0) {
        wheres.push(`category_id IN (${[...ids].map(() => "?").join(",")})`);
        params.push(...ids);
      } else {
        return { hits: [], hasMore: false };
      }
    }

    if (q.tag) {
      const ids = await this.siteIdsWithTag(q.tag);
      if (ids.size > 0) {
        if (ids.size > 500) {
          // 命中过多时把过滤下推成子查询，避免上千个绑定参数；
          // 谓词与 siteIdsWithTag 同源（tagSiteIdsSql），口径不会分叉。
          const { sql, params: tagParams } = this.tagSiteIdsSql(q.tag);
          wheres.push(`id IN (${sql})`);
          params.push(...tagParams);
        } else {
          wheres.push(`id IN (${[...ids].map(() => "?").join(",")})`);
          params.push(...ids);
        }
      } else {
        return { hits: [], hasMore: false };
      }
    }

    if (q.tags && q.tags.length > 0) {
      // 浏览模式（空查询）同样支持多标签交集，口径与 postFilter 一致
      const ids = await this.siteIdsWithAllTags(q.tags);
      if (ids.size > 0) {
        wheres.push('id IN (' + [...ids].map(() => "?").join(",") + ')');
        params.push(...ids);
      } else {
        return { hits: [], hasMore: false };
      }
    }

    if (q.facets && Object.keys(q.facets).length > 0) {
      const ids = await this.siteIdsWithFacets(q.facets);
      if (ids.size > 0) {
        wheres.push(`id IN (${[...ids].map(() => "?").join(",")})`);
        params.push(...ids);
      } else {
        return { hits: [], hasMore: false };
      }
    }

    // D1#4 纯排除词 browse 同样过滤（谓词与 postFilter 同口径）。
    for (const term of q.excludedTerms ?? []) { const like = containsLike(term.toLowerCase()); wheres.push(EXCLUDED_TERM_SQL); params.push(like, like, like); }

    // 多取 1 条 = hasMore 探针；browse 是排行榜而非 RRF，offset 直接下推 SQL
    params.push(limit + 1, offset);
    const rows = await this.rawRows(
      `SELECT id, url, title, description, category_id AS categoryid,
              pinyin_full AS pinyinfull, pinyin_initials AS pinyininitials, status, NULL AS tags
         FROM sites WHERE ${wheres.join(" AND ")}
        ORDER BY popularity_pin DESC, popularity_score DESC, featured DESC, trend_score DESC, sort ASC, id ASC LIMIT ? OFFSET ?`,
      params,
    );
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    return { hits: page.map((r) => ({ siteId: r.id, score: 1, contributions: {} })), hasMore };
  }

// 批量取站点的类目与标签，供个性化重排用；空 id 列表直接返回空 Map
  private async loadPersonalizable(ids: string[]): Promise<Map<string, PersonalizableSite>> {
    const map = new Map<string, PersonalizableSite>();
    if (ids.length === 0) return map;
    const tagExpr = this.deps.db.dialect === "sqlite"
      ? "(SELECT group_concat(t.slug) FROM site_tags st JOIN tags t ON t.id = st.tag_id WHERE st.site_id = s.id)"
      : "(SELECT string_agg(t.slug, ',') FROM site_tags st JOIN tags t ON t.id = st.tag_id WHERE st.site_id = s.id)";
    for (const chunk of chunkList(ids)) {
      const rows = await this.rawRows(
        `SELECT s.id, s.category_id AS categoryid,
                ${tagExpr} AS tags
           FROM sites s WHERE s.id IN (${chunk.map(() => "?").join(",")}) AND s.deleted_at IS NULL`,
        chunk,
      );
      for (const r of rows) {
        map.set(r.id, { siteId: r.id, categoryId: r.categoryid, tags: r.tags ? r.tags.split(",") : [] });
      }
    }
    return map;
  }

  /**
   * 类目含后代（parentId 树展开，与计数侧 descendantSiteCounts 单一源）。
   *
   * R4（2026-12-22）：旧实现按 anchor 物化路径前缀展开，生产库 62 个类目
   * anchor 与 parentId 树不一致（旧 slug 路径/未回填），计数把这些叶子
   * 算入、分页却漏掉（ai-tools 标称 1276、分页 1215，差 61 =
   * prompt-engineering 32 + inference-and-deployment 29）。anchor 只是
   * 物化缓存，漂移不得改变可见集合；子树一律按 parent_id 递归，带环保护。
   *
   * 解析口径：**先 id，再 slug**（slug 全局唯一，见 categories_slug_idx）；
   * 两者都未命中才退回「标题 / SKOS altLabel」，且要求**唯一**命中。
   * 旧实现把三种解析并成一条 `LIMIT 1`，
   * 而标题既不唯一也不受约束（实测「语言」×3、「操作系统」×2），
   * 于是同名类目的过滤结果由存储顺序决定 —— 静默选错节点。
   * 歧义时按「无法解析」处理：返回只含入参的集合，结果为空而不是选错的那个。
   */
  private async categoryWithDescendants(categoryId: string): Promise<Set<string>> {
    const norm = categoryId.trim();
    const cached = this.categoryTreeCache.get(norm);
    if (cached && Date.now() - cached.at < SearchEngine.CATEGORY_TREE_TTL_MS) return cached.ids;
    const byId = (await this.rawRows(`SELECT id, anchor FROM categories WHERE id = ?`, [norm])) as unknown as Array<{ id?: string; anchor?: string }>;
    let target = byId[0];
    if (!target) {
      // /category/{slug} 的读路径要把 slug 直接透给检索，否则前端得先换成 id 多一跳
      const slugNorm = norm.toLowerCase() === "duanju" ? "short-drama" : norm.toLowerCase();
      const bySlug = (await this.rawRows(`SELECT id, anchor FROM categories WHERE slug = ? LIMIT 1`, [slugNorm])) as unknown as Array<{ id?: string; anchor?: string }>;
      target = bySlug[0];
    }
    if (!target) {
      const byName = (await this.rawRows(
        `SELECT id, anchor FROM categories WHERE title = ? OR alt_labels LIKE ? ESCAPE '!' LIMIT 2`,
        [norm, `%${escapeLike(JSON.stringify(norm))}%`],
      )) as unknown as Array<{ id?: string; anchor?: string }>;
      if (byName.length === 1) target = byName[0];
    }

    const ids = new Set<string>([target?.id ? String(target.id) : norm]);
    // 未解析到（歧义/不存在）也缓存：这是「每次都要重跑 3 条查询仍得到空」的最坏路径，
    // 缓存它才挡得住扫描式调用。缩短到 60s 由调用方 invalidateCategoryTree() 兜底。
    const remember = () => {
      if (this.categoryTreeCache.size >= SearchEngine.CATEGORY_TREE_CACHE_MAX) {
        const oldest = this.categoryTreeCache.keys().next();
        if (!oldest.done) this.categoryTreeCache.delete(oldest.value);
      }
      this.categoryTreeCache.set(norm, { at: Date.now(), ids });
    };
    if (!target?.id) {
      remember();
      return ids;
    }

    // parent_id 全表只有数百行且结果进 TTL 缓存；BFS 带环保护，
    // 脏环只让那一支少算，不会死循环（与 descendantSiteCounts 同口径）。
    const rows = (await this.rawRows(
      `SELECT id, parent_id AS parentid FROM categories`,
      [],
    )) as unknown as Array<{ id?: string; parentid?: string | null }>;
    const children = new Map<string, string[]>();
    for (const row of rows) {
      if (!row.id || !row.parentid) continue;
      const siblings = children.get(row.parentid);
      if (siblings) siblings.push(row.id);
      else children.set(row.parentid, [row.id]);
    }
    const queue = [String(target.id)];
    while (queue.length > 0) {
      const current = queue.pop() as string;
      for (const child of children.get(current) ?? []) {
        if (ids.has(child)) continue;
        ids.add(child);
        queue.push(child);
      }
    }
    remember();
    return ids;
  }

  /**
   * 标签过滤的匹配谓词（slug / name / alias 三路）。
   *
   * 归一化约定：**只在查询侧归一，不动库里已存的数据**。
   * 库里 t.slug 是 slugify 的产物（小写、空格转连字符），而 t.name 保留原始大小写
   * （"AI" / "SaaS"）。旧实现把 trim 后的原值直接和三者比，于是 tag=AI 匹配不到
   * slug 为 "ai" 的标签、tag="AI 工具" 匹配不到 slug 为 "ai-工具" 的标签 ——
   * 过滤结果静默为空（前端表现为「明明有这个标签却零结果」）。
   * 查询侧同时给出 lowercase 原值与 slugify 形态，两侧都能命中。
   *
   * siteIdsWithTag 与 browse(>500 命中时的 SQL 下推) 共用这一段，
   * 保证两条路径的口径永远一致。
   */
  private tagSiteIdsSql(tag: string): { sql: string; params: unknown[] } {
    const norm = tag.trim();
    if (!norm) return { sql: "SELECT NULL AS id FROM tags WHERE 1 = 0", params: [] };
    const lower = norm.toLowerCase();
    const slug = slugify(norm);
    const conds = ["lower(t.slug) = ?", "lower(t.name) = ?", "lower(ta.alias) = ?"];
    const params: unknown[] = [lower, lower, lower];
    // slugify 会把空格换成连字符（"AI 工具" → "ai-工具"），与 lowercase 原值不同时才需要补一路
    if (slug !== lower) {
      conds.push("lower(t.slug) = ?");
      params.push(slug);
    }
    return {
      sql: `SELECT DISTINCT st.site_id AS id
         FROM site_tags st
         JOIN tags t ON t.id = st.tag_id
         LEFT JOIN tag_aliases ta ON ta.tag_id = t.id
        WHERE ${conds.join(" OR ")}`,
      params,
    };
  }

  /**
   * 按标签过滤。
   * 同时匹配 slug、name 与 tag_aliases 别名（SKOS altLabel 归一化）：
   * 调用方可能传「天气」展示名，或者「AIGC」「AI」等别名；大小写不敏感。
   */
  private async siteIdsWithTag(tag: string): Promise<Set<string>> {
    return this.siteIdsWithAllTags([tag]);
  }

  /**
   * 多标签过滤：**交集** —— 站点必须同时具备 tags 里的每一个标签。
   *
   * 为什么是交集而不是并集：用户在标签页勾选第二个标签时，意图是「再收窄一层」
   * （设计 + 开源 = 既设计又开源）。并集会越勾越多，与「筛选」的直觉相反。
   *
   * 实现取舍：不做 N 路 SQL 自连接交集，而是「每个标签查一次 site_id
   * （复用 tagSiteIdsSql，与单标签口径完全一致：slug / name / alias + 大小写与
   * slugify 双形态），再在内存取交集」。标签数已由路由侧封顶（20），
   * 且每个标签的命中集合通常远小于站点总数，内存交集开销可忽略。
   *
   * 从最小的集合起步迭代；任一标签命中为空 ⇒ 交集为空，直接短路。
   */
  private async siteIdsWithAllTags(tags: string[]): Promise<Set<string>> {
    const norms = [...new Set(tags.map((t) => t.trim()).filter(Boolean))];
    if (norms.length === 0) return new Set();
    if (norms.length === 1) {
      const { sql, params } = this.tagSiteIdsSql(norms[0]!);
      const rows = await this.rawRows(sql, params);
      return new Set(rows.map((r) => r.id));
    }

    const perTag = await Promise.all(
      norms.map(async (tag) => {
        const { sql, params } = this.tagSiteIdsSql(tag);
        const rows = await this.rawRows(sql, params);
        return new Set(rows.map((r) => r.id));
      }),
    );

    perTag.sort((a, b) => a.size - b.size);
    let acc = perTag[0]!;
    for (const next of perTag.slice(1)) {
      if (acc.size === 0) break;
      const intersected = new Set<string>();
      for (const id of acc) if (next.has(id)) intersected.add(id);
      acc = intersected;
    }
    return acc;
  }

  /**
   * 按分面属性过滤。
   * 支持多分面正交组合：
   * - 分面键之间（例如 pricing 与 platform）为 AND（交集）
   * - 单个分面键内的多个取值（例如 platform = web OR platform = ios）为 OR（并集）
   */
  private async siteIdsWithFacets(facets: Record<string, string[]>): Promise<Set<string>> {
    const conditions = Object.entries(facets)
      .map(([key, rawVals]) => {
        const vals = [...new Set((rawVals ?? []).map((v) => String(v).trim().toLowerCase()).filter(Boolean))];
        return vals.length > 0 ? { key: key.toLowerCase(), vals } : null;
      })
      .filter((c): c is { key: string; vals: string[] } => c !== null);
    if (conditions.length === 0) return new Set();

    // 条件之间并发查（键数与每键值数已由路由侧 clampFacets 设预算），
    // 值再按 SQL_IN_CHUNK 分片，保证绑定参数不会撞语句级上限。
    const perCondition = await Promise.all(
      conditions.map(async ({ key, vals }) => {
        const sites = new Set<string>();
        const explicitVals = vals.filter((v) => !isFacetMissingBucketValue(v));
        const wantsMissing = vals.some((v) => isFacetMissingBucketValue(v));

        for (const part of chunkList(explicitVals)) {
          const placeholders = part.map(() => "?").join(", ");
          const rows = await this.rawRows(
            `SELECT DISTINCT site_id AS id FROM site_facets WHERE facet_key = ? AND facet_value IN (${placeholders})`,
            [key, ...part],
          );
          for (const r of rows) sites.add(r.id);
        }

        if (wantsMissing) {
          // A-13：未标注桶与仓储层同口径——显式 unknown/__missing 行
          // ∪ 该分面下无任何行的站点；同键内与显式值取并集。
          const markedRows = await this.rawRows(
            `SELECT DISTINCT site_id AS id FROM site_facets
              WHERE facet_key = ? AND LOWER(facet_value) IN (?, ?)`,
            [key, FACET_UNKNOWN_VALUE, FACET_MISSING_VALUE],
          );
          for (const r of markedRows) sites.add(r.id);

          const missingRows = await this.rawRows(
            `SELECT s.id AS id FROM sites s
              WHERE s.deleted_at IS NULL AND s.enabled = ${this.enabled}
                AND NOT EXISTS (
                  SELECT 1 FROM site_facets sf
                   WHERE sf.site_id = s.id AND sf.facet_key = ?
                )`,
            [key],
          );
          for (const r of missingRows) sites.add(r.id);
        }

        return sites;
      }),
    );

    let candidateSet = perCondition[0]!;
    for (const set of perCondition.slice(1)) {
      if (candidateSet.size === 0) break;
      const nextSet = new Set<string>();
      for (const id of candidateSet) {
        if (set.has(id)) nextSet.add(id);
      }
      candidateSet = nextSet;
    }

    return candidateSet;
  }

  /** 方言无关的原始查询：sqlite 同步、pg 异步，这里统一成 Promise */
  private async rawRows(sqlText: string, params: unknown[]): Promise<SiteRow[]> {
    if (this.deps.db.dialect === "sqlite" || this.deps.db.dialect === "libsql") {
      return readWithDbGate(this.deps.db, () =>
        this.deps.db.sqlite!.prepare(sqlText).all(...bindSqlite(params)) as SiteRow[],
      );
    }
    // PostgreSQL 用 $1..$n 占位符，且布尔必须是 true/false（不能传 0/1）
    const res = await this.deps.db.pg!.query(toPgSql(sqlText), params);
    // 关键：PostgreSQL 会把**未加引号的别名**折叠成小写，
    // 于是 `AS categoryid` 实际返回列名 `categoryid`，导致 r.categoryid 恒为 undefined。
    // 这里统一把 PG 的列名小写化，读取侧一律用小写属性名。
    return (res.rows as Record<string, unknown>[]).map((r) => {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(r)) out[k.toLowerCase()] = r[k];
      return out as unknown as SiteRow;
    });
  }
}