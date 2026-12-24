/**
 * per-host 礼貌限速（P1-2 线A）：进程内令牌桶，按 host 保证最小请求间隔。
 *
 * 为什么进程内而不是 DB 令牌桶：限速是礼貌约束不是配额账本——
 * 多副本时 crawl_tasks 的 host 串行认领（部分唯一索引）已保证同一
 * host 不被两个执行体并发抓取，令牌桶是同一进程内的第二道（同一
 * 执行体串行抓同 host 时也要留间隔）。DB 桶每请求一次写库，
 * 收益只是把「间隔」从近似变精确，不值这个成本（核对报告方案比较）。
 *
 * 实现：每 host 维护 nextSlotAt（下一次允许发请求的时刻）。
 * acquire 预留槽位后按需 sleep；同 host 的并发 acquire 按预留顺序
 * 排队（槽位预留是同步的，不会两个调用拿到同一时刻）。
 * robots 的 Crawl-delay 通过 minIntervalMs 参数并入：取
 * max(配置间隔, crawl-delay)。
 */

export interface RateLimiterOptions {
  /** 同 host 两次请求的最小间隔（毫秒） */
  minIntervalMs: number;
  /** 注入时钟（测试用）；默认 Date.now */
  now?: () => number;
  /** 注入 sleep（测试用）；默认 setTimeout */
  sleep?: (ms: number) => Promise<void>;
}

export class HostRateLimiter {
  private readonly minIntervalMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  /** 每 host 上一次已预留的请求时刻（间隔从它起算，Crawl-delay 抬升本次间隔） */
  private readonly lastSlotAt = new Map<string, number>();

  constructor(options: RateLimiterOptions) {
    this.minIntervalMs = Math.max(0, Math.floor(options.minIntervalMs));
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /**
   * 等到该 host 的下一个允许槽位。
   * @param host 目标 host（含端口，与 crawl_tasks.host 同口径）
   * @param minIntervalOverride 本次请求的最小间隔下限（robots Crawl-delay）；
   *   与配置间隔取较大者
   * @param signal 任务中止信号：等待中被中止则抛错，由调用方按停机语义收尾
   *   （槽位已预留但请求未发，下一位调用方仍按槽位表排队，不会提前放行）
   */
  async acquire(host: string, minIntervalOverride?: number | null, signal?: AbortSignal): Promise<void> {
    const interval = Math.max(this.minIntervalMs, Math.max(0, Math.floor(minIntervalOverride ?? 0)));
    const now = this.now();
    const last = this.lastSlotAt.get(host);
    const slot = last === undefined ? now : Math.max(now, last + interval);
    // 先预留再睡：同 host 的下一个 acquire 从本槽位之后排队
    this.lastSlotAt.set(host, slot);
    const waitMs = slot - now;
    if (waitMs <= 0) return;
    if (signal?.aborted) throw new Error("限速等待被任务中止信号打断");
    await this.sleep(waitMs);
    if (signal?.aborted) throw new Error("限速等待被任务中止信号打断");
  }

  /** 已登记槽位的 host 数（观测/测试用）。 */
  get trackedHosts(): number {
    return this.lastSlotAt.size;
  }
}
