/**
 * 启动分段计时（㊼规格实施，2026-12-24）。
 *
 * 格式：一行一段、机器可解析、tail200 可回收：
 *   [navhub-boot] phase=<phase> event=end dur_ms=<int> cum_ms=<int> ok=<0|1> [k=v ...]
 *   [navhub-boot] phase=summary event=end cum_ms=<int> slowest=<phase>:<dur_ms> budget_ms=180000 verdict=<ok|warn|critical>
 * 长段（>15s）每 15s 一行 event=progress、上限 12 行，区分慢与挂死。
 * listen 后链用独立前缀 [navhub-boot-post]，不计入 180s budget。
 *
 * 零泄密：只打段名/整数耗时/净化计数；err 只打错误类名或 code，
 * 不打堆栈/连接串/路径/查询内容。敏感计数键（password/secret/token 等）丢弃，
 * 计数值净化为 [A-Za-z0-9._:-]。耗时用单调时钟（performance.now），禁 Date.now。
 *
 * 段序即真实执行序：open_db（打开+PRAGMA+基础 DDL）→ migrations
 * （migrateColumns+版本化迁移+workspace blobs+orphan 清理，经 openDb
 * onMigrationsStart 回调分界）→ vector_rehydrate（sites+plugins 向量）
 * → fts_init → linucb_init → llm_capability → build_server → listen → summary。
 * （㊼表 fts/vector 序与真实链相反，按真实链登记，防 G1 顺序断言造假。）
 */
export const BOOT_PHASES = [
  "process_start",
  "open_db",
  "migrations",
  "vector_rehydrate",
  "fts_init",
  "linucb_init",
  "llm_capability",
  "build_server",
  "listen",
  "summary",
] as const;

export type BootPhase = (typeof BOOT_PHASES)[number];

export const BOOT_BUDGET_MS = 180_000;
export const BOOT_WARN_MS = 60_000;
export const BOOT_CRITICAL_MS = 120_000;
export const BOOT_HEARTBEAT_MS = 15_000;
export const BOOT_HEARTBEAT_MAX = 12;

/**
 * G6 登记表：段 → 打点调用点（与 BOOT_PHASES 同源同序）。
 * listen 前新增未登记 await 时，boot-timing.test.ts 的静态守卫变红。
 */
export const BOOT_PHASE_REGISTRY: ReadonlyArray<{ phase: BootPhase; file: string; token: string; occurrences?: number }> = [
  { phase: "process_start", file: "main.ts", token: "timer.start()" },
  { phase: "open_db", file: "context.ts", token: "timer.begin(\"open_db\")" },
  { phase: "migrations", file: "context.ts", token: "timer.begin(\"migrations\")" },
  { phase: "vector_rehydrate", file: "context.ts", token: "timer.begin(\"vector_rehydrate\")", occurrences: 2 }, // lite/pg 双分支
  { phase: "fts_init", file: "context.ts", token: "timer.begin(\"fts_init\")", occurrences: 2 }, // lite/pg 双分支
  { phase: "linucb_init", file: "context.ts", token: "timer.begin(\"linucb_init\")" },
  { phase: "llm_capability", file: "context.ts", token: "timer.begin(\"llm_capability\")" },
  { phase: "build_server", file: "main.ts", token: "timer.phase(\"build_server\"" },
  { phase: "listen", file: "main.ts", token: "timer.phase(\"listen\"" },
  { phase: "summary", file: "main.ts", token: "timer.summary()" },
];

/** 预算判定（㊼ §2 暂定告警线：>60s warn、>120s critical，只告警不阻断）。 */
export function bootVerdict(cumMs: number): "ok" | "warn" | "critical" {
  if (cumMs > BOOT_CRITICAL_MS) return "critical";
  if (cumMs > BOOT_WARN_MS) return "warn";
  return "ok";
}

export type BootCounts = Record<string, string | number | boolean>;

export interface BootTimerOptions {
  log?: (line: string) => void;
  /** 单调时钟（毫秒），测试注入假时钟 */
  now?: () => number;
  heartbeatMs?: number;
  maxHeartbeats?: number;
  setIntervalFn?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearIntervalFn?: (handle: ReturnType<typeof setInterval>) => void;
  prefix?: string;
}

export interface BootRecord {
  phase: string;
  durMs: number;
  cumMs: number;
  ok: boolean;
}

export type BootReport = (counts?: BootCounts, ok?: boolean) => void;
export type BootFinish = (ok?: boolean, counts?: BootCounts, err?: unknown) => void;

export interface BootTimer {
  /** 打 process_start 行（cum 基线） */
  start(counts?: BootCounts): void;
  /** 手工分段：返回 finish(ok, counts, err)，幂等；抛错路径须 finish(false, {}, err) 后上抛 */
  begin(phase: string): BootFinish;
  /** 包裹分段：try/finally 打点，抛错打 ok=0 后原样上抛，禁止吞错 */
  phase<T>(phase: string, fn: (report: BootReport) => Promise<T> | T): Promise<T>;
  /** listen 后立即汇总 slowest/budget/verdict */
  summary(): void;
  readonly records: readonly BootRecord[];
}

const SENSITIVE_KEY = /password|secret|token|credential|api[_-]?key|authorization/i;

function sanitizeValue(value: string | number | boolean): string {
  if (typeof value === "number") return String(Math.trunc(value));
  if (typeof value === "boolean") return value ? "1" : "0";
  const cleaned = value.replace(/[^A-Za-z0-9._:-]/g, "_").slice(0, 64);
  return cleaned.length > 0 ? cleaned : "_";
}

function countsSuffix(counts?: BootCounts): string {
  if (!counts) return "";
  let out = "";
  for (const [key, value] of Object.entries(counts)) {
    if (!/^[a-z][a-z0-9_]*$/.test(key) || SENSITIVE_KEY.test(key)) continue;
    out += ` ${key}=${sanitizeValue(value)}`;
  }
  return out;
}

function errLabel(err: unknown): string {
  const raw =
    err instanceof Error
      ? ((err as { code?: unknown }).code as string | undefined) || err.constructor?.name || err.name || "Error"
      : "Error";
  return sanitizeValue(String(raw));
}

export function createBootTimer(options: BootTimerOptions = {}): BootTimer {
  const log = options.log ?? ((line: string) => console.info(line));
  const now = options.now ?? (() => performance.now());
  const heartbeatMs = options.heartbeatMs ?? BOOT_HEARTBEAT_MS;
  const maxHeartbeats = options.maxHeartbeats ?? BOOT_HEARTBEAT_MAX;
  const setIntervalFn = options.setIntervalFn ?? ((fn, ms) => setInterval(fn, ms));
  const clearIntervalFn = options.clearIntervalFn ?? ((h) => clearInterval(h));
  const prefix = options.prefix ?? "[navhub-boot]";
  const t0 = now();
  const records: BootRecord[] = [];

  const cumMs = () => Math.max(0, Math.round(now() - t0));

  function begin(phase: string): BootFinish {
    const startedAt = now();
    let heartbeats = 0;
    const handle = setIntervalFn(() => {
      if (heartbeats >= maxHeartbeats) return;
      heartbeats += 1;
      log(`${prefix} phase=${phase} event=progress dur_ms=${Math.max(0, Math.round(now() - startedAt))} cum_ms=${cumMs()} ok=1`);
    }, heartbeatMs);
    (handle as { unref?: () => void }).unref?.();
    let finished = false;
    return (ok = true, counts, err) => {
      if (finished) return;
      finished = true;
      clearIntervalFn(handle);
      const durMs = Math.max(0, Math.round(now() - startedAt));
      const cum = cumMs();
      records.push({ phase, durMs, cumMs: cum, ok });
      const errSuffix = ok ? "" : ` err=${errLabel(err)}`;
      log(`${prefix} phase=${phase} event=end dur_ms=${durMs} cum_ms=${cum} ok=${ok ? 1 : 0}${errSuffix}${countsSuffix(counts)}`);
    };
  }

  return {
    records,
    start(counts) {
      const finish = begin("process_start");
      finish(true, { node: process.version.replace(/^v/, ""), ...counts });
    },
    begin,
    async phase(phase, fn) {
      const finish = begin(phase);
      let reported: BootCounts | undefined;
      let reportedOk = true;
      const report: BootReport = (counts, ok) => {
        reported = { ...reported, ...counts };
        if (ok === false) reportedOk = false;
      };
      try {
        const result = await fn(report);
        finish(reportedOk, reported);
        return result;
      } catch (err) {
        finish(false, reported, err);
        throw err;
      }
    },
    summary() {
      const cum = cumMs();
      const slowest = records
        .filter((r) => r.phase !== "process_start")
        .reduce<BootRecord | null>((acc, r) => (acc === null || r.durMs > acc.durMs ? r : acc), null);
      log(
        `${prefix} phase=summary event=end cum_ms=${cum} slowest=${slowest ? `${slowest.phase}:${slowest.durMs}` : "none:0"} budget_ms=${BOOT_BUDGET_MS} verdict=${bootVerdict(cum)}`,
      );
    },
  };
}

export interface PostListenBootSteps {
  /** 审计队列存量迁移 + 停机续跑清扫（必须在 Runner 认领前） */
  audit: () => Promise<void>;
  /** 订阅源 Blob 存量迁移 */
  taps: () => Promise<void>;
  /** 分类注册表收敛 seed（必须在 Runner 启动前，避免 taxonomy_audit 并发写分类树） */
  seed: () => Promise<void>;
  /** 启动任务 Runner（链的最后一步） */
  startRunner: () => void;
  /** 单步失败回调（日志原文由调用方保留）；不传则静默继续 */
  onStepError?: (step: "audit" | "taps" | "seed" | "runner", err: unknown) => void;
}

/**
 * listen 后的后台串行链：audit → taps → seed → runner.start()。
 * 顺序与失败语义不变——每步失败只记日志、不阻断后续，本函数永不 reject。
 * 分段日志走 [navhub-boot-post] 独立前缀，不计入 readiness budget，
 * 供 ready 后 503 时归因 seed 写库争抢（㊼ §1.2）。
 */
export async function runPostListenBoot(
  steps: PostListenBootSteps,
  options: BootTimerOptions = {},
): Promise<void> {
  const timer = createBootTimer({ ...options, prefix: "[navhub-boot-post]" });
  const finishAll = timer.begin("post_listen");
  const run = async (name: "audit" | "taps" | "seed", fn: () => Promise<void>) => {
    try {
      await timer.phase(name, fn);
    } catch (err) {
      steps.onStepError?.(name, err);
    }
  };
  await run("audit", steps.audit);
  await run("taps", steps.taps);
  await run("seed", steps.seed);
  try {
    steps.startRunner();
  } catch (err) {
    steps.onStepError?.("runner", err);
  }
  finishAll(true);
}

/**
 * 优雅停机等后台链 settle（带超时）：链完成则等到，超时则放行关停，
 * 永不挂死、永不 reject。chain 为 null（listen 前收到信号）直接返回。
 */
export async function waitForBackground(
  chain: Promise<void> | null,
  timeoutMs: number,
): Promise<void> {
  if (!chain) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      chain.catch(() => { /* 链本身永不 reject，此处只防停机等待被链异常打断 */ }),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
