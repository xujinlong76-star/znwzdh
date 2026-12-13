/**
 * 代理链路的资源预算（升级改造方案 P0-5）。
 *
 * B 站流代理与媒体封面代理都是「匿名可访问的出站通道」。修复前它们没有任何
 * 并发、时长与字节上限：慢上游能把 Node 的 socket 长期占死，超大响应能直接把
 * 进程内存吃穿。这里只放纯逻辑（预算、Range 夹紧、空闲读取），
 * 路由负责把它们接上，边界本身可以离线单测。
 *
 * 预算按**进程**计：多副本部署时每副本各持一份，总量约为 副本数 × 阈值。
 * 要全局精确配额得放到共享存储里，而不是在进程内造一个假全局。
 */

interface StreamBudgetOptions {
  /** 进程级并发流上限 */
  maxConcurrent: number
  /** 单调用方（按 IP 归并）在一个窗口内允许的请求数 */
  maxPerWindow: number
  /** 窗口长度（毫秒） */
  windowMs: number
  /** 窗口表的最大条目数：防止被海量不同 IP 撑爆内存 */
  maxKeys?: number
}

/** 拒绝原因：限流（调用方自己打得太快）与饱和（进程并发满了）给不同的状态码 */
type StreamBudgetDenial = "rate_limited" | "saturated"

export class StreamBudget {
  private readonly maxConcurrent: number;
  private readonly maxPerWindow: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;
  private active = 0;
  private readonly windows = new Map<string, { start: number; count: number }>();

  // 流式预算器的构造：并发数、窗口内上限、窗口毫秒与跟踪键上限均至少为 1
  constructor(options: StreamBudgetOptions) {
    this.maxConcurrent = Math.max(1, Math.floor(options.maxConcurrent));
    this.maxPerWindow = Math.max(1, Math.floor(options.maxPerWindow));
    this.windowMs = Math.max(1, Math.floor(options.windowMs));
    this.maxKeys = Math.max(1, Math.floor(options.maxKeys ?? 10_000));
  }

  /**
   * 申请一个流槽位。
   *
   * 判定顺序：先判调用方额度（rate_limited 优先，语义与状态码不变），再判并发
   * （saturated），**占槽成功才计一次窗口额度**。旧实现先记账再判并发，被全局
   * 饱和拒绝的请求会白吃掉调用方的窗口额度——bili-parse 每调用方只有 12 次/分钟，
   * 别人占满并发时正常用户重试几次就被 429，闸门保护的对象反而是守规矩的人。
   *
   * @returns null 表示已占用（调用方必须在流结束/失败时 `release()`）；
   *          否则返回拒绝原因。
   */
  tryAcquire(key: string): StreamBudgetDenial | null {
    const now = Date.now();
    const window = this.windows.get(key);
    if (window !== undefined && now - window.start < this.windowMs && window.count >= this.maxPerWindow) {
      return "rate_limited";
    }
    if (this.active >= this.maxConcurrent) return "saturated";

    if (window === undefined || now - window.start >= this.windowMs) {
      // 窗口表本身要有界：匿名端点不能靠伪造海量 IP 把 Map 撑大
      if (this.windows.size >= this.maxKeys) this.windows.clear();
      this.windows.set(key, { start: now, count: 1 });
    } else {
      window.count += 1;
    }
    this.active += 1;
    return null;
  }

  /** 释放一个并发槽位；窗口计数不回退（请求确实发生过） */
  release(): void {
    if (this.active > 0) this.active -= 1;
  }

  // 返回当前流式预算快照：进行中数量与已跟踪键数
  snapshot(): { active: number; trackedKeys: number } {
    return { active: this.active, trackedKeys: this.windows.size };
  }

  /** 仅测试用：恢复到初始状态 */
  reset(): void {
    this.active = 0;
    this.windows.clear();
  }
}

/**
 * 夹紧 `Range: bytes=start-end`，把单次响应限制在 maxBytes 内。
 *
 * 玩家常用 `bytes=0-` 请求整条流；对上百 MB 的视频这就成了一次无上限的出站转发。
 * 只处理「单段、纯数字」这一种形式（播放器实际发的就是它）；解析不了的原样带回，
 * 让上游按标准 416 处理，而不是我们擅自改写成语义不同的请求。
 */
export function clampRangeHeader(raw: string | null, maxBytes: number): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const matched = /^bytes=(\d+)-(\d*)$/.exec(trimmed);
  if (!matched) return trimmed;
  const start = Number(matched[1]);
  const requestedEnd = matched[2] ? Number(matched[2]) : null;
  const ceiling = start + maxBytes - 1;
  const end = requestedEnd === null ? ceiling : Math.min(requestedEnd, ceiling);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return trimmed;
  return `bytes=${start}-${end}`;
}

export class StreamIdleTimeoutError extends Error {
  // 上游流空闲超时错误的构造：错误名固定，文案带空闲毫秒数
  constructor(idleMs: number) {
    super(`上游流 ${idleMs}ms 内没有新数据`);
    this.name = "StreamIdleTimeoutError";
  }
}

/**
 * 判断错误是否为上游流空闲超时。
 * @param err 待判断的错误
 * @returns 是空闲超时错误返回 true，否则返回 false
 */
export function isStreamIdleTimeout(err: unknown): boolean {
  return err instanceof StreamIdleTimeoutError;
}

/**
 * 给一次「读下一块」套上空闲超时。
 *
 * 关键取值时刻是**首块**：还没发出响应头时中止，路由可以如实回 504；
 * 首块之后中止只能截断流（状态码已经发出去了）。
 */
export function readWithIdleTimeout<T>(read: () => Promise<T>, idleMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new StreamIdleTimeoutError(idleMs)), idleMs);
    read().then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/** 读取超时环境变量：默认值面向公网，测试与慢链路可以下调 */
export function envPositiveInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

/** 全局兜底预算的键：所有调用方共享一份窗口 */
export const GLOBAL_BUDGET_KEY = "__global__";

/**
 * 匿名出站通道的限流键（尽力而为的按调用方分桶）。
 *
 * `x-forwarded-for` 的第一段**可被任意伪造**：直连部署（没有可信反代重写该头）
 * 时攻击者换个头就能绕过每窗口额度。所以按调用方的分桶只是体验层
 * （正常用户互不牵连），真正的滥用闸门是路由层叠加的**全局兜底预算**
 * （`GLOBAL_BUDGET_KEY` 一份窗口，伪造头绕不过去）。两级叠加，缺一不可。
 */
export function resolveRateLimitKey(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for");
  const first = forwarded?.split(",")[0]?.trim();
  return first || headers.get("x-real-ip") || "unknown";
}

/**
 * 请求级有界限流：按调用方分桶 + 进程总量双闸，供公共只读路由挡请求洪峰。
 *
 * 与 `StreamBudget` 的区别：后者管「占着的并发槽」，必须配对 `release()`；
 * 这里只判额度、不占槽，纯限流场景直接用。
 *
 * 两条闸门的分工与 `resolveRateLimitKey` 注释同口径：分桶键可被伪造，只是体验层；
 * 真正拦滥用的是伪造不掉的进程总量。**拿不到客户端 IP 时不按分桶拦**——没有反代头
 * 的部署里所有访客会落进同一个桶，按分桶限流等于把全站压成一个额度，那不是防护
 * 是误伤，此时只由总量把关。
 *
 * 预算按进程计（多副本部署每副本各持一份），与本文件其余部分一致。
 */
export function createRequestRateLimiter(options: {
  /** 单调用方每分钟上限 */
  perMinute: number;
  /** 进程总量每分钟上限（伪造分桶键绕不过） */
  globalPerMinute: number;
  /** 环境变量前缀：`<PREFIX>_MAX_PER_MIN` / `<PREFIX>_GLOBAL_MAX_PER_MIN` */
  envPrefix: string;
}): (request: Request) => boolean {
  const buckets = new Map<string, { start: number; count: number }>();
  const global = { start: 0, count: 0 };
  const windowMs = 60_000;
  const maxKeys = 10_000;

  return (request: Request): boolean => {
    const now = Date.now();
    const perMax = envPositiveInt(`${options.envPrefix}_MAX_PER_MIN`, options.perMinute);
    const globalMax = envPositiveInt(`${options.envPrefix}_GLOBAL_MAX_PER_MIN`, options.globalPerMinute);

    if (now - global.start >= windowMs) {
      global.start = now;
      global.count = 0;
    }
    global.count += 1;
    if (global.count > globalMax) return false;

    const key = resolveRateLimitKey(request.headers);
    if (key === "unknown") return true;

    const bucket = buckets.get(key);
    if (!bucket || now - bucket.start >= windowMs) {
      // 桶表同样有界：匿名端点不能靠伪造海量 IP 把 Map 撑大
      if (buckets.size >= maxKeys) buckets.clear();
      buckets.set(key, { start: now, count: 1 });
      return true;
    }
    bucket.count += 1;
    return bucket.count <= perMax;
  };
}
