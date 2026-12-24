/**
 * Local embedding service with worker-thread isolation and in-process fallback.
 */
import { Worker } from "node:worker_threads";
import { withTimeout } from "./with-timeout.ts";

export interface EmbeddingConfig {
  model: string;
  endpoint: string;
  dtype: "q8" | "fp16" | "fp32" | "q4";
  cacheDir: string;
  dim: number;
  allowRemote: boolean;
  /** allowRemote=true 时允许的模型下载主机名（小写精确匹配）；缺省用内置白名单 */
  allowedRemoteHosts?: string[] | undefined;
  useWorker: boolean;
  /** 调度器在途上限（默认 2，见 EMBEDDING_MAX_IN_FLIGHT）；大机器可调回 4 */
  maxInFlight?: number | undefined;
  /** interactive 排队上限（默认 16）；满时立即 reject，引擎降级词法结果 */
  interactiveQueueMax?: number | undefined;
  /** background 排队上限（默认 64）；满时立即 reject，由调用方重试/丢弃 */
  backgroundQueueMax?: number | undefined;
}

/**
 * embedding 远程下载门控（2026-12-14 安全残留 A2-7）：此前默认
 * allowRemote=true 且 endpoint 默认第三方镜像 hf-mirror.com，
 * @huggingface/transformers 内部 fetch 绕过 SSRF 守卫且无完整性校验。
 * 现在：默认 allowRemote=false（只用本地缓存，语义通道在无缓存时如实
 * 不可用）；显式开启时 endpoint 必须是 https + 主机在白名单内 +
 * 模型名形状合法，且给 transformers 的 env.fetch 套一层守卫
 * （拒非 https / localhost / 私网 IP 字面量，含重定向落点）。
 * 残留：域名解析到私网的 DNS rebinding 无法在此层钉扎（transformers
 * 内部 fetch 不暴露 lookup 注入，CDN 重定向也使 safeFetch 直连不可行）；
 * endpoint 是运营配置而非用户输入，白名单 + 默认关是本层能做的收紧。
 */
export const DEFAULT_EMBEDDING_ALLOWED_REMOTE_HOSTS: readonly string[] = [
  "hf-mirror.com",
  "huggingface.co",
];

const EMBEDDING_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)?$/;

function isPrivateIpLiteral(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h === "::" || h === "::1" || h.startsWith("::ffff:")) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) {
    const a = Number(v4[1]); const b = Number(v4[2]);
    return a === 127 || a === 10 || a === 0 || (a === 192 && b === 168) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127);
  }
  if (/^f[cd][0-9a-f]{2}:/.test(h) || /^fe[89ab][0-9a-f]:/.test(h)) return true;
  return false;
}

/** allowRemote 开启时的配置闸：不合规直接抛错，绝不带着坏配置去下载。 */
export function assertEmbeddingRemoteAllowed(
  cfg: Pick<EmbeddingConfig, "model" | "endpoint" | "allowRemote" | "allowedRemoteHosts">,
): void {
  if (!EMBEDDING_MODEL_RE.test(cfg.model) || cfg.model.includes("..")) {
    throw new Error("非法 embedding 模型名: " + cfg.model);
  }
  if (!cfg.allowRemote) return;
  let url: URL;
  try {
    url = new URL(cfg.endpoint);
  } catch {
    throw new Error("非法 embedding endpoint: " + cfg.endpoint);
  }
  if (url.protocol !== "https:") {
    throw new Error("embedding 远程下载只允许 https endpoint: " + cfg.endpoint);
  }
  if (url.username || url.password) {
    throw new Error("embedding endpoint 不得带 userinfo");
  }
  const allowed = (cfg.allowedRemoteHosts?.length
    ? cfg.allowedRemoteHosts
    : DEFAULT_EMBEDDING_ALLOWED_REMOTE_HOSTS
  ).map((h) => h.trim().toLowerCase()).filter(Boolean);
  if (!allowed.includes(url.hostname.toLowerCase())) {
    throw new Error(
      "embedding endpoint 主机不在白名单内: " + url.hostname +
      "（确需自建镜像请设 NAVHUB_EMBEDDING_ALLOWED_HOSTS 显式放行）",
    );
  }
}

/**
 * 给 transformers env.fetch 的守卫：逐跳手动跟随重定向，每个落点都必须是
 * https 且主机不是 localhost/私网 IP 字面量。CDN 主机不固定，故不做白名单，
 * 但绝不把自动重定向交给底层 fetch（否则私网落点会在检查前被请求）。
 */
export function createEmbeddingFetchGuard(
  baseFetch: typeof fetch = fetch,
): (input: string | URL, init?: RequestInit) => Promise<Response> {
  return async (input, init) => {
    const raw = typeof input === "string" ? input : input.toString();
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new Error("embedding 下载 URL 非法: " + raw.slice(0, 120));
    }
    let method = init?.method ?? "GET";
    let body = init?.body;
    const headers = new Headers(init?.headers);
    const redirectStatuses = new Set([301, 302, 303, 307, 308]);
    for (let hop = 0; ; hop++) {
      if (url.protocol !== "https:" || url.username || url.password || isPrivateIpLiteral(url.hostname)) {
        throw new Error("embedding 下载被守卫拦截: " + url.protocol + "//" + url.hostname);
      }
      const response = await baseFetch(url, { ...init, method, body, headers, redirect: "manual" });
      if (!redirectStatuses.has(response.status)) return response;
      const location = response.headers.get("location");
      if (!location) return response;
      if (hop >= 10) throw new Error("embedding 下载重定向次数过多");
      const next = new URL(location, url);
      if (next.origin !== url.origin) {
        headers.delete("authorization");
        headers.delete("cookie");
      }
      if ((response.status === 303 && method !== "GET" && method !== "HEAD") || ((response.status === 301 || response.status === 302) && method === "POST")) {
        method = "GET";
        body = undefined;
        headers.delete("content-length");
        headers.delete("content-type");
      }
      url = next;
    }
  };
}

const defaultUseWorker =
  process.env.NAVHUB_WORKER_EMBEDDING === undefined
    ? true
    : process.env.NAVHUB_WORKER_EMBEDDING === "1" ||
      process.env.NAVHUB_WORKER_EMBEDDING.toLowerCase() === "true";

/** 主线程 → embedding-worker 的请求（postMessage 协议，两侧共用此类型）。 */
export interface EmbeddingWorkerRequest {
  id: number;
  type: "init" | "warmup" | "encode" | "ping";
  text?: string;
  config: EmbeddingConfig;
}

/** embedding-worker → 主线程的响应（encode 成功时带零拷贝 ArrayBuffer）。 */
export interface EmbeddingWorkerResponse {
  id: number;
  ok: boolean;
  buffer?: ArrayBuffer;
  ready?: boolean;
  error?: string | null;
}

export const DEFAULT_EMBEDDING_CONFIG: EmbeddingConfig = {
  model: "Xenova/bge-small-zh-v1.5",
  endpoint: "https://hf-mirror.com",
  dtype: "q8",
  cacheDir: "./data/models",
  dim: 512,
  // 默认关远程下载（A2-7）：只用本地模型缓存；首次部署需下载时显式设
  // NAVHUB_EMBEDDING_ALLOW_REMOTE=true（endpoint 仍须过白名单闸）。
  allowRemote: false,
  useWorker: defaultUseWorker,
};

/**
 * 编码优先级：interactive 是用户正在等的在线请求（搜索/问答/相似发现），
 * background 是离线批任务（reindex/导入/播种）。调度器保证 interactive
 * 先于排队中的 background 被派发进推理，background 长批次不再把在线
 * 搜索的 P95 顶到秒级。
 */
export type EmbeddingPriority = "interactive" | "background";

export interface EncodeOptions {
  /** 缺省 interactive：与加优先级之前的「提交即派发」行为一致，老调用方零感知。 */
  priority?: EmbeddingPriority;
  /**
   * 排队截止时刻（epoch ms）：任务派发进推理前已越过该时刻则直接丢弃
   * （reject embedding_queue_expired，不推理）。搜索引擎按 embed 子预算
   * 传入——已超时的查询再推理纯属烧 CPU，这是引擎层 race 做不到的一步。
   * 已派发进推理的任务不可取消，结果回来后由调用方按自身 deadline 丢弃。
   */
  deadlineAt?: number;
}

/**
 * 调度器默认参数（线64 缺口一）：生产 2 核机 ONNX 4 路并发只会互相抢核，
 * 在途上限降为 2；双队列有界，满时立即 reject 而不是无界排队等死。
 * env 覆盖见 apps/api config（NAVHUB_EMBED_MAX_INFLIGHT 等）。
 */
export const EMBEDDING_MAX_IN_FLIGHT = 2;
export const EMBEDDING_INTERACTIVE_QUEUE_MAX = 16;
export const EMBEDDING_BACKGROUND_QUEUE_MAX = 64;

/** 队列已满：立即拒绝入队。code 供引擎区分降级原因（queue-full）。 */
export class EmbeddingQueueFullError extends Error {
  readonly code = "embedding_queue_full" as const;
  constructor(priority: EmbeddingPriority, limit: number) {
    super(`embedding ${priority} 队列已满（上限 ${limit}），拒绝入队`);
    this.name = "EmbeddingQueueFullError";
  }
}

/** 排队已过期：派发前丢弃、未推理。code 供引擎区分降级原因（timeout）。 */
export class EmbeddingQueueExpiredError extends Error {
  readonly code = "embedding_queue_expired" as const;
  constructor() {
    super("embedding 排队已越过 deadline，派发前丢弃");
    this.name = "EmbeddingQueueExpiredError";
  }
}

export interface EmbeddingService {
  readonly dim: number;
  readonly model: string;
  encode(text: string, opts?: EncodeOptions): Promise<Float32Array>;
  encodeBatch(texts: string[], opts?: EncodeOptions): Promise<Float32Array[]>;
  ready(): boolean;
  warmup(): Promise<boolean>;
  stats?: () => { size: number; hits: number; misses: number };
  close?: () => Promise<void>;
}

export interface EmbeddingPrioritySchedulerSnapshot {
  interactiveQueued: number;
  backgroundQueued: number;
  inFlight: number;
}

export interface EmbeddingPriorityScheduler {
  submit<T>(
    priority: EmbeddingPriority,
    run: () => Promise<T>,
    opts?: { deadlineAt?: number },
  ): Promise<T>;
  snapshot(): EmbeddingPrioritySchedulerSnapshot;
}

interface QueuedEmbeddingJob {
  priority: EmbeddingPriority;
  enqueuedAt: number;
  deadlineAt?: number | undefined;
  run: () => Promise<unknown>;
  resolve: (value: never) => void;
  reject: (err: unknown) => void;
}

/**
 * 双优先级派发调度器（主线程侧）：推理本身在 Worker/进程内执行，调度器只决定
 * 「谁先被派发进推理」。
 *
 * 语义：
 *  - 在途上限 maxInFlight（默认 2：生产 2 核机 4 路 ONNX 并发只会抢核；
 *    encodeBatch 的后台吞吐靠排队而非并发，aging 防饿死保留）；
 *  - 双队列有界（interactive 16 / background 64）：满时立即 reject
 *    EmbeddingQueueFullError，调用方降级/重试，不无界排队等死；
 *  - 带 deadlineAt 的任务派发前已过期则丢弃（reject
 *    EmbeddingQueueExpiredError，run 不被调用）——引擎 race 超时释放不了
 *    队列槽位，这一步必须在调度器做；
 *  - 槽位释放时先派发 interactive 队列，再派发 background；同优先级内 FIFO；
 *  - background 队首等待超过 agingMs（默认 3s）时先行派发，防止持续的
 *    interactive 流量把离线批次无限推迟（防饿死）；
 *  - 已派发进推理的任务不可抢占（ONNX 推理不可取消），interactive 的等待
 *    上界是「当前在途任务里最先完成的那一个」。
 *
 * @param options maxInFlight 在途上限；interactiveQueueMax/backgroundQueueMax
 *   队列上限；agingMs background 老化阈值；now 时钟注入（测试用）
 * @returns submit / snapshot
 */
export function createEmbeddingPriorityScheduler(
  options: {
    maxInFlight?: number;
    interactiveQueueMax?: number;
    backgroundQueueMax?: number;
    agingMs?: number;
    now?: () => number;
  } = {},
): EmbeddingPriorityScheduler {
  const maxInFlight = Math.max(1, Math.floor(options.maxInFlight ?? EMBEDDING_MAX_IN_FLIGHT));
  const interactiveQueueMax = Math.max(
    0,
    Math.floor(options.interactiveQueueMax ?? EMBEDDING_INTERACTIVE_QUEUE_MAX),
  );
  const backgroundQueueMax = Math.max(
    0,
    Math.floor(options.backgroundQueueMax ?? EMBEDDING_BACKGROUND_QUEUE_MAX),
  );
  const agingMs = options.agingMs ?? 3_000;
  const now = options.now ?? Date.now;
  const interactiveQueue: QueuedEmbeddingJob[] = [];
  const backgroundQueue: QueuedEmbeddingJob[] = [];
  let inFlight = 0;

  // 取下一个待派发任务：老化的 background 队首优先，其次 interactive，最后 background。
  function pickNext(): QueuedEmbeddingJob | undefined {
    const bgHead = backgroundQueue[0];
    if (bgHead && now() - bgHead.enqueuedAt >= agingMs) return backgroundQueue.shift();
    return interactiveQueue.shift() ?? backgroundQueue.shift();
  }

  // 派发循环：有空槽就按优先级取任务执行；任务收尾后先派发再让等待者续跑，
  // 保证 interactive 抢在批次生产者补交的下一个 background 之前拿到槽位。
  function pump() {
    while (inFlight < maxInFlight) {
      const job = pickNext();
      if (!job) return;
      // 排队过期丢弃：派发前已越过 deadline 的任务不再推理（不占槽位），
      // 继续取下一个——洪峰后队列里积压的过期请求一次清完。
      if (job.deadlineAt !== undefined && now() > job.deadlineAt) {
        job.reject(new EmbeddingQueueExpiredError());
        continue;
      }
      inFlight += 1;
      void (async () => {
        try {
          job.resolve((await job.run()) as never);
        } catch (err) {
          job.reject(err);
        } finally {
          inFlight -= 1;
          pump();
        }
      })();
    }
  }

  return {
    submit<T>(
      priority: EmbeddingPriority,
      run: () => Promise<T>,
      opts?: { deadlineAt?: number },
    ): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        // 提交时已过期：立即拒绝，不入队不占槽位。
        if (opts?.deadlineAt !== undefined && now() > opts.deadlineAt) {
          reject(new EmbeddingQueueExpiredError());
          return;
        }
        const queue = priority === "interactive" ? interactiveQueue : backgroundQueue;
        const limit = priority === "interactive" ? interactiveQueueMax : backgroundQueueMax;
        // 有界队列：只有真的要排队（槽位已满）且队列已达上限才拒绝；
        // 有空槽时任务随即被 pump 派发，不受队列上限误伤。
        if (inFlight >= maxInFlight && queue.length >= limit) {
          reject(new EmbeddingQueueFullError(priority, limit));
          return;
        }
        const job: QueuedEmbeddingJob = {
          priority,
          enqueuedAt: now(),
          deadlineAt: opts?.deadlineAt,
          run: run as () => Promise<unknown>,
          resolve: resolve as (value: never) => void,
          reject,
        };
        queue.push(job);
        pump();
      });
    },
    snapshot: () => ({
      interactiveQueued: interactiveQueue.length,
      backgroundQueued: backgroundQueue.length,
      inFlight,
    }),
  };
}

type Extractor = (
  text: string,
  opts: { pooling: "cls" | "mean"; normalize: boolean }
) => Promise<{ data: ArrayLike<number> }>;

/**
 * 归一化缓存键：NFKC、去首尾空白、连续空白折成一个空格、转小写。
 * @param raw 原始文本
 * @returns 归一化后的缓存键
 */
export function normalizeEmbeddingKey(raw: string): string {
  return raw.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

export interface EmbeddingCache {
  getOrCompute(
    key: string,
    compute: (normalizedKey: string) => Promise<Float32Array>
  ): Promise<Float32Array>;
  readonly size: number;
  stats(): { size: number; hits: number; misses: number };
}

/**
 * 创建 embedding 向量缓存（LRU 淘汰 + 在途请求合并）。
 * @param maxEntries 最大条目数，默认 2048；满了淘汰最久未用的
 * @returns 缓存对象：getOrCompute / size / stats
 */
export function createEmbeddingCache(maxEntries = 2048): EmbeddingCache {
  const cache = new Map<string, Float32Array>();
  const inflight = new Map<string, Promise<Float32Array>>();
  let hits = 0;
  let misses = 0;

  return {
// 当前缓存条目数。
    get size() {
      return cache.size;
    },
// 返回缓存规模与命中/未命中计数。
    stats: () => ({ size: cache.size, hits, misses }),
// 命中返回缓存向量并刷新 LRU；未命中时合并并发请求、算完再入库。
    async getOrCompute(key, compute) {
      const normalized = normalizeEmbeddingKey(key);
      const hit = cache.get(normalized);
      if (hit) {
        hits++;
        cache.delete(normalized);
        cache.set(normalized, hit);
        return hit;
      }
      misses++;
      const pending = inflight.get(normalized);
      if (pending) return pending;
      const task = compute(normalized).finally(() => inflight.delete(normalized));
      inflight.set(normalized, task);
      const vec = await task;
      if (cache.size >= maxEntries) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(normalized, vec);
      return vec;
    },
  };
}

/**
 * 创建 embedding 服务：优先 Worker 线程推理，Worker 不可用时回退进程内推理。
 * @param config 部分配置，未给的字段用默认（bge-small-zh-v1.5、512 维）
 * @returns embedding 服务：encode / encodeBatch / ready / warmup / stats / close
 */
export function createEmbeddingService(
  config: Partial<EmbeddingConfig> = {}
): EmbeddingService {
  const cfg: EmbeddingConfig = { ...DEFAULT_EMBEDDING_CONFIG, ...config };
  let inProcessExtractorPromise: Promise<Extractor | null> | null = null;
  let inProcessLoaded = false;
  let inProcessLastError: string | null = null;
  // 加载失败负缓存截止时刻：冷却期内直接快速失败，不重走导入/下载。
  // 2026-12-16 生产实测 transformers 包缺失时 misses=35706、size=0，
  // 每次搜索都重走加载失败路径，白占中枢 CPU（2 核小机上放大超时）。
  let inProcessRetryAfter = 0;
  const LOAD_FAILURE_COOLDOWN_MS = 60_000;

// 进程内加载特征提取管道（Worker 不可用时的回退路径）；并发调用共用同一份加载 Promise。
  async function loadInProcess(): Promise<Extractor | null> {
    if (!inProcessExtractorPromise && Date.now() < inProcessRetryAfter) {
      return null;
    }
    if (!inProcessExtractorPromise) {
// 进程内管道的单例加载 Promise：进行中复用同一份，失败时置空以便重试。
      inProcessExtractorPromise = (async () => {
        try {
          const tf = await import("@huggingface/transformers");
          const { pipeline, env } = tf;
          env.remoteHost = cfg.endpoint.endsWith("/")
            ? cfg.endpoint
            : cfg.endpoint + "/";
          env.cacheDir = cfg.cacheDir;
          assertEmbeddingRemoteAllowed(cfg);
          env.allowRemoteModels = cfg.allowRemote;
          env.fetch = createEmbeddingFetchGuard();
          env.allowLocalModels = true;
          env.useBrowserCache = false;
          env.useFSCache = true;
          if (!new Set(["q8", "fp16", "fp32", "q4"]).has(cfg.dtype)) {
            throw new Error("非法 embedding dtype: " + cfg.dtype);
          }
          const pipe = await pipeline("feature-extraction", cfg.model, {
            dtype: cfg.dtype,
          });
          inProcessLoaded = true;
          inProcessLastError = null;
          inProcessRetryAfter = 0;
          return pipe as Extractor;
        } catch (err) {
          inProcessLastError = err instanceof Error ? err.message : String(err);
          inProcessLoaded = false;
          inProcessExtractorPromise = null;
          inProcessRetryAfter = Date.now() + LOAD_FAILURE_COOLDOWN_MS;
          return null;
        }
      })();
    }
    return inProcessExtractorPromise;
  }

// 进程内编码：调管道推理并校验维度，超时 30 秒；模型不可用时抛错。
  async function encodeInProcess(sliced: string): Promise<Float32Array> {
    const ext = await loadInProcess();
    if (!ext) {
      throw new Error("embedding 模型不可用: " + (inProcessLastError ?? "未知原因"));
    }
    const out = await withTimeout(
      ext(sliced, { pooling: "cls", normalize: true }),
      30_000,
      "embedding 编码超时"
    );
    const vec = Float32Array.from(out.data);
    if (vec.length !== cfg.dim) {
      throw new Error(`embedding 维度不符：期望 ${cfg.dim}，实际 ${vec.length}`);
    }
    return vec;
  }

  let fallbackInProcess = !cfg.useWorker;
  let worker: Worker | null = null;
  let workerReady = false;
  let workerLastError: string | null = null;
  let isClosed = false;
  let reqId = 1;
  const pendingRequests = new Map<
    number,
    { resolve: (val: EmbeddingWorkerResponse) => void; reject: (err: Error) => void }
  >();

// 取 Worker 线程（懒创建）：挂消息/错误/退出回调；创建失败时标记回退进程内并抛错。
  function getWorker(): Worker {
    if (worker) return worker;
    try {
      const workerUrl = new URL("./embedding-worker.ts", import.meta.url);
      worker = new Worker(workerUrl, { execArgv: process.execArgv });
      worker.on("message", (msg: EmbeddingWorkerResponse) => {
        if (!msg || typeof msg !== "object") return;
        const entry = pendingRequests.get(msg.id);
        if (!entry) return;
        pendingRequests.delete(msg.id);
        if (msg.ok) entry.resolve(msg);
        else entry.reject(new Error(msg.error || "Worker embedding error"));
      });
      worker.on("error", (err) => {
        const error = err instanceof Error ? err : new Error(String(err));
        workerLastError = error.message;
        workerReady = false;
        for (const entry of pendingRequests.values()) entry.reject(error);
        pendingRequests.clear();
      });
      worker.on("exit", (code) => {
        if (code !== 0 && !isClosed) {
          workerLastError = `Worker thread terminated with code ${code}`;
        }
        worker = null;
        workerReady = false;
      });
      return worker;
    } catch (err) {
      fallbackInProcess = true;
      throw err;
    }
  }

  const vecCache = createEmbeddingCache(2048);
  // 双优先级派发：推理执行（Worker/进程内）统一过调度器，interactive 先于
  // 排队中的 background 派发；缓存命中不进队列（见 encodeOne）。
  const scheduler = createEmbeddingPriorityScheduler({
    maxInFlight: cfg.maxInFlight,
    interactiveQueueMax: cfg.interactiveQueueMax,
    backgroundQueueMax: cfg.backgroundQueueMax,
  });

// 执行一次推理：Worker 失败且尚未就绪时回退进程内推理。
  async function runInference(sliced: string): Promise<Float32Array> {
    if (!fallbackInProcess) {
      try {
        const w = getWorker();
        const id = reqId++;
        const task = new Promise<EmbeddingWorkerResponse>((resolve, reject) => {
          pendingRequests.set(id, { resolve, reject });
        });
        w.postMessage({ id, type: "encode", text: sliced, config: cfg });
        const res = await withTimeout(task, 30_000, "embedding 编码超时", () =>
          pendingRequests.delete(id)
        );
        workerReady = true;
        // ok=true 却缺 buffer 时按空向量处理，下面的维度校验会如实报错（与旧行为一致）。
        const vec = new Float32Array(res.buffer ?? new ArrayBuffer(0));
        if (vec.length !== cfg.dim) {
          throw new Error(`embedding 维度不符：期望 ${cfg.dim}，实际 ${vec.length}`);
        }
        return vec;
      } catch (err) {
        if (!workerReady) {
          fallbackInProcess = true;
          return encodeInProcess(sliced);
        }
        throw err;
      }
    }
    return encodeInProcess(sliced);
  }

// 编码单条文本：走缓存（命中/在途合并都不占调度槽位）；未命中时按优先级派发推理。
// 同文本并发合并时以先到者的优先级与 deadlineAt 为准——工作已在途，
// 后到者等的是同一份推理；先到者排队过期被丢弃时合并等待者一同降级，
// 下一请求会重新提交（缓存不存失败）。
  async function encodeOne(
    text: string,
    priority: EmbeddingPriority = "interactive",
    deadlineAt?: number,
  ): Promise<Float32Array> {
    return vecCache.getOrCompute(text, async (normalized) => {
      const sliced = normalized.slice(0, 2000);
      if (!sliced.trim()) throw new Error("embedding 输入为空");
      return scheduler.submit(priority, () => runInference(sliced), { deadlineAt });
    });
  }

  return {
    dim: cfg.dim,
    model: cfg.model,
// 服务是否就绪：Worker 模式看 Worker 就绪态，进程内模式看管道加载态。
    ready: () => (fallbackInProcess ? inProcessLoaded : workerReady),
// 返回向量缓存的规模与命中/未命中计数。
    stats: () => vecCache.stats(),
// 预热：先让 Worker 加载模型，失败则回退进程内加载；返回是否就绪。
    async warmup() {
      if (!fallbackInProcess) {
        try {
          const w = getWorker();
          const id = reqId++;
          let timer: NodeJS.Timeout | undefined;
          const task = new Promise<EmbeddingWorkerResponse>((resolve, reject) => {
            pendingRequests.set(id, { resolve, reject });
          });
          const timeoutPromise = new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              pendingRequests.delete(id);
              reject(new Error("embedding 预热超时"));
            }, 30_000);
          });
          w.postMessage({ id, type: "warmup", config: cfg });
          let res: EmbeddingWorkerResponse;
          try {
            res = await Promise.race([task, timeoutPromise]);
          } finally {
            if (timer) clearTimeout(timer);
          }
          workerReady = Boolean(res.ok);
          if (!workerReady && res.error) workerLastError = res.error;
          return workerReady;
        } catch {
          fallbackInProcess = true;
        }
      }
      try {
        await loadInProcess();
        return inProcessLoaded;
      } catch {
        return false;
      }
    },
    encode: (text, opts) => encodeOne(text, opts?.priority ?? "interactive", opts?.deadlineAt),
// 批量编码：4 路生产者逐条提交（派发顺序由优先级调度器决定），保持输入顺序返回。
    async encodeBatch(texts: string[], opts?: EncodeOptions) {
      const priority = opts?.priority ?? "interactive";
      const concurrency = 4;
      const out: Float32Array[] = new Array(texts.length);
      let cursor = 0;
// 批量编码的工作协程：从共享游标取下标逐条编码，直到取完。
      async function workerRunner() {
        while (cursor < texts.length) {
          const i = cursor++;
          out[i] = await encodeOne(texts[i] ?? "", priority);
        }
      }
      await Promise.all(
        Array.from({ length: Math.min(concurrency, texts.length) }, () => workerRunner())
      );
      return out;
    },
// 关闭服务：终止 Worker 线程并清掉就绪态。
    async close() {
      isClosed = true;
      if (worker) {
        await worker.terminate();
        worker = null;
        workerReady = false;
      }
    },
  };
}

/**
 * 拼站点 embedding 文本：标题必有，描述与网址可选。
 * @param site 站点标题、描述、网址
 * @returns 供模型编码的中文提示文本
 */
export function siteEmbeddingText(site: {
  title: string;
  description?: string | null | undefined;
  url?: string | undefined;
}): string {
  const parts = ["为这个网站生成表示：" + site.title];
  if (site.description) parts.push("描述：" + site.description);
  if (site.url) parts.push("网址：" + site.url);
  return parts.join("。");
}

/**
 * 拼插件 embedding 文本：名称必有，描述、类型、标签、示例站点可选（示例最多 12 个）。
 * @param plugin 插件名称、描述、类型、标签、示例站点标题
 * @returns 供模型编码的中文提示文本
 */
export function pluginEmbeddingText(plugin: {
  name: string;
  description?: string | null;
  kind?: string | null;
  tags?: string[] | null;
  sampleTitles?: string[] | null | undefined;
}): string {
  const kindLabels: Record<string, string> = {
    "site-pack": "网址包",
    "workspace-preset": "工作台预设",
    theme: "主题",
  };
  const parts = ["为这个插件生成表示：" + plugin.name];
  if (plugin.description) parts.push("描述：" + plugin.description);
  if (plugin.kind) parts.push("类型：" + (kindLabels[plugin.kind] ?? plugin.kind));
  if (plugin.tags?.length) parts.push("标签：" + plugin.tags.join(" / "));
  if (plugin.sampleTitles?.length) {
    parts.push("包含：" + plugin.sampleTitles.slice(0, 12).join("、"));
  }
  return parts.join("。");
}
