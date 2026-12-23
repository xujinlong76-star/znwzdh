/**
 * 启动分段计时（API 冷启动异步修复，2026-12-23）。
 *
 * 背景：生产 both 部署三次死于 api readiness 回滚，冷启动各段耗时此前
 * 无统一日志、无法定位慢段。统一 `[navhub-boot] <段> <ms>ms` 一行一段，
 * 只打段名与耗时，不含密钥/连接串/路径。
 */
export const BOOT_STAGES = [
  "open-db",
  "sites-vector",
  "plugins-vector",
  "fts",
  "linucb",
  "refresh-llm",
  "create-context",
  "build-server",
  "audit",
  "taps",
  "seed",
  "listen",
  "post-listen",
] as const;

export type BootStage = (typeof BOOT_STAGES)[number];

/** 打印一段启动耗时。startedAt 为该段开始时的 Date.now()。 */
export function bootLog(
  stage: BootStage,
  startedAt: number,
  log: (line: string) => void = (line) => console.info(line),
): void {
  log(`[navhub-boot] ${stage} ${Math.max(0, Date.now() - startedAt)}ms`);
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
 *
 * 冷启动异步化（2026-12-23）：这四步此前全在 listen 前串行 await，
 * 生产冷启动 readiness 因此超时回滚。改为 listen 后后台串行执行，
 * health/ready 先 200；顺序与失败语义不变——每步失败只记日志、
 * 不阻断后续（与原启动路径同口径），runner 仍在 audit+seed 之后
 * 启动，禁止三者并行写库。本函数永不 reject。
 */
export async function runPostListenBoot(steps: PostListenBootSteps): Promise<void> {
  const chainStartedAt = Date.now();
  const run = async (name: "audit" | "taps" | "seed", fn: () => Promise<void>) => {
    const startedAt = Date.now();
    try {
      await fn();
    } catch (err) {
      steps.onStepError?.(name, err);
    } finally {
      bootLog(name, startedAt);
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
  bootLog("post-listen", chainStartedAt);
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
