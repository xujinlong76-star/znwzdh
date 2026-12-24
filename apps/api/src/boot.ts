/**
 * 启动分段计时（㊼规格实施，2026-12-24）。
 *
 * 格式：一行一段、机器可解析、tail200 可回收：
 *   [navhub-boot] phase=<phase> event=end dur_ms=<int> cum_ms=<int> ok=<0|1> [k=v ...]
 *   [navhub-boot] phase=summary event=end cum_ms=<int> slowest=<phase>:<dur_ms> budget_ms=180000 verdict=<ok|warn|critical>
 * 长段（>15s）每 15s 一行 event=progress、上限 12 行，区分慢与挂死。
 * listen 后链用独立前缀 [navhub-boot-post]，不计入 180s budget。
 *
 * 零泄密：只打段名/整数耗时/计数；计数只收数值/布尔（字符串值一律丢弃，
 * 不靠键黑名单），err.code 只收格式白名单（^[A-Z][A-Z0-9_]{1,31}$ 或 5 位
 * SQLSTATE）否则回退错误类名，不打堆栈/连接串/路径/查询内容。
 * cum 基线为 performance.timeOrigin（默认时钟 cum=performance.now() 本身，
 * 含模块加载段，79 复核 A 项）；process_start 的 dur_ms 即入口→timer 创建
 * 的已流逝（模块加载）并参与 slowest 比较。禁 Date.now。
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

/** 计数只收数值/布尔：字符串值运行时一律丢弃（79 复核 B2，防连接串/路径经任意键泄漏）。 */
export type BootCounts = Record<string, number | boolean>;

export interface BootTimerOptions {
  log?: (line: string) => void;
  /** 单调时钟（毫秒），测试注入假时钟 */
  now?: () => number;
  /**
   * now() 在进程原点（timeOrigin）时的读数，cum = now() - originNowMs。
   * 默认时钟（performance.now）原点读数为 0，故 cum 含模块加载；
   * 注入假时钟且未给 originNowMs 时以创建时刻为基线（post 链等局部计时）。
   */
  originNowMs?: number;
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
// err.code 格式白名单（79 复核 B1）：Node/SQLite 风格大写码或 5 位 SQLSTATE；
// 连接串形态（如 postgres://user:<口令>@host）不匹配、回退类名，口令段不进日志。
const ERR_CODE_RE = /^(?:[A-Z][A-Z0-9_]{1,31}|[0-9A-Z]{5})$/;
const CLASS_NAME_RE = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/;

function countsSuffix(counts?: BootCounts): string {
  if (!counts) return "";
  let out = "";
  for (const [key, value] of Object.entries(counts)) {
    if (!/^[a-z][a-z0-9_]*$/.test(key) || SENSITIVE_KEY.test(key)) continue;
    // 只收数值/布尔：字符串（note/dsn/path/host 等任意键）与 NaN/Infinity 一律丢弃
    if (typeof value === "number" && Number.isFinite(value)) out += ` ${key}=${Math.trunc(value)}`;
    else if (typeof value === "boolean") out += ` ${key}=${value ? 1 : 0}`;
  }
  return out;
}

function errLabel(err: unknown): string {
  if (!(err instanceof Error)) return "Error";
  const code = (err as { code?: unknown }).code;
  if (typeof code === "string" && ERR_CODE_RE.test(code)) return code;
  const name = err.constructor?.name || err.name || "Error";
  return CLASS_NAME_RE.test(name) ? name : "Error";
}

export function createBootTimer(options: BootTimerOptions = {}): BootTimer {
  const log = options.log ?? ((line: string) => console.info(line));
  const now = options.now ?? (() => performance.now());
  const heartbeatMs = options.heartbeatMs ?? BOOT_HEARTBEAT_MS;
  const maxHeartbeats = options.maxHeartbeats ?? BOOT_HEARTBEAT_MAX;
  const setIntervalFn = options.setIntervalFn ?? ((fn, ms) => setInterval(fn, ms));
  const clearIntervalFn = options.clearIntervalFn ?? ((h) => clearInterval(h));
  const prefix = options.prefix ?? "[navhub-boot]";
  // A 项：默认时钟 performance.now() 自 timeOrigin 计，基线 0 含模块加载；
  // 注入时钟未给 originNowMs 时退回创建时刻基线（局部计时语义不变）。
  const t0 = options.originNowMs ?? (options.now ? now() : 0);
  const records: BootRecord[] = [];

  const cumMs = () => Math.max(0, Math.round(now() - t0));

  function begin(phase: string): BootFinish {
    return beginAt(phase, now());
  }

  function beginAt(phase: string, startedAt: number): BootFinish {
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
      // process_start 段 = 进程原点→此刻（模块加载+loadEnvFile），dur/cum 同为已流逝
      const finish = beginAt("process_start", t0);
      finish(true, { node_major: Number.parseInt(process.versions.node, 10) || 0, ...counts });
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
      // slowest 含 process_start：模块加载若最慢须如实归因（79 复核 A 项）
      const slowest = records.reduce<BootRecord | null>(
        (acc, r) => (acc === null || r.durMs > acc.durMs ? r : acc),
        null,
      );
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
  // post 链 cum 保持局部基线（链启动时刻），不与 boot budget 的进程基线混读
  const timer = createBootTimer({
    ...options,
    prefix: "[navhub-boot-post]",
    originNowMs: options.originNowMs ?? (options.now ? undefined : performance.now()),
  });
  const finishAll = timer.begin("post_listen");
  let allOk = true;
  const run = async (name: "audit" | "taps" | "seed" | "runner", fn: () => Promise<void> | void) => {
    try {
      await timer.phase(name, fn);
    } catch (err) {
      allOk = false;
      steps.onStepError?.(name, err);
    }
  };
  await run("audit", steps.audit);
  await run("taps", steps.taps);
  await run("seed", steps.seed);
  await run("runner", steps.startRunner);
  // C 项：任一步失败汇总行 ok=0，不再恒 ok=1 掩盖失败
  finishAll(allOk);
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
