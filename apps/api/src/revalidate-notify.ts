/**
 * 中枢写内容后通知 web 侧按需刷新（`POST /api/revalidate`）。
 *
 * 为什么需要：`/videos` 等页面是构建期预渲染 + `cacheLife`，web 侧只会在
 * 「自己的写请求」里 `revalidatePath`（见 apps/web 的 github.ts）。抓取任务、
 * CLI 导入、后台脚本这些**绕过 web** 的写入路径，只能等 ISR 窗口过期才会反映，
 * 实测会出现「库里 6063 条、页面还写着 2265」的长时间错位（2026-12-14 事故）。
 *
 * 纪律：
 *  - **best-effort**：通知失败只打 warn，绝不影响本次写入的成败（正本已落库）；
 *  - **不阻塞**：调用方用 notifyWebRevalidateDetached，写入延迟不受 web 抖动影响；
 *  - **未配置即静默**：没有 `NAVHUB_REVALIDATE_SECRET` 时直接跳过，只在第一次打一条 warn，
 *    避免每次写入刷屏（生产按需在 prod.env 配齐两个变量即可启用）。
 */

/** 一次刷新通知：paths 与 tags 语义同 web 侧 `/api/revalidate` 入参 */
export interface RevalidateNotice {
  /** 要失效的页面路径，如 ["/videos"]；留空表示用 web 侧默认（首页） */
  paths?: string[];
  /** 要失效的 Data Cache 标签，如 ["navhub-hub"] */
  tags?: string[];
  /** 触发原因，只用于日志定位 */
  reason: string;
}

const DEFAULT_REVALIDATE_URL = "http://127.0.0.1:3000/api/revalidate";
const NOTIFY_TIMEOUT_MS = 3_000;

let _warnedMissingSecret = false;

/**
 * 解析刷新入口地址：优先 NAVHUB_REVALIDATE_URL，默认本机 3000。
 * @param env 环境变量表，默认 process.env
 * @returns 完整 URL
 */
export function resolveRevalidateUrl(env: Record<string, string | undefined> = process.env): string {
  const raw = (env.NAVHUB_REVALIDATE_URL ?? "").trim();
  return raw || DEFAULT_REVALIDATE_URL;
}

/**
 * 通知 web 刷新（可 await，主要用于测试与需要确认结果的场景）。
 * @param notice 刷新内容
 * @param fetchImpl fetch 实现，默认全局 fetch（测试注入用）
 * @returns 通知是否被 web 接受（未配置密钥时返回 false）
 */
export async function notifyWebRevalidate(
  notice: RevalidateNotice,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const secret = (process.env.NAVHUB_REVALIDATE_SECRET ?? "").trim();
  if (!secret) {
    if (!_warnedMissingSecret) {
      _warnedMissingSecret = true;
      console.warn(
        "[revalidate] 未配置 NAVHUB_REVALIDATE_SECRET，写入后不会主动刷新 web 缓存" +
        "（页面将按 ISR 窗口自然过期）。",
      );
    }
    return false;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), NOTIFY_TIMEOUT_MS);
  try {
    const res = await fetchImpl(resolveRevalidateUrl(), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-revalidate-secret": secret,
      },
      body: JSON.stringify({ paths: notice.paths ?? [], tags: notice.tags ?? [] }),
      signal: controller.signal,
    });
    if (!res.ok) {
      console.warn(`[revalidate] 刷新被拒绝 ${res.status}（${notice.reason}）`);
      return false;
    }
    return true;
  } catch (err) {
    // web 侧可能正在重启：这不是写入失败，只是本次没能及时刷新
    console.warn(`[revalidate] 刷新通知失败（${notice.reason}）: ${(err as Error).message}`);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 不阻塞地发一条刷新通知：调用方直接调用即可，不会抛错、不会拖慢写入。
 * @param notice 刷新内容
 */
export function notifyWebRevalidateDetached(notice: RevalidateNotice): void {
  void notifyWebRevalidate(notice).catch(() => {
    /* notifyWebRevalidate 内部已吞掉全部异常，这里只是兜底 */
  });
}