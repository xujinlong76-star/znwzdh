/**
 * 任务失败告警的 webhook 投递。
 *
 * 设计约束与安全契约（2026-12-05 R70）：
 *  - URL 来自运维配置（非用户输入），允许内网地址（内网机器人是常见目标），
 *    因此不走 SSRF 守卫；但协议限定 http/https，防 `file://` 这类误配。
 *  - 唯一例外：169.254.0.0/16（链路本地，含全部云厂商元数据端点）默认拒绝，
 *    除非运维显式声明允许（`NAVHUB_ALERT_WEBHOOK_ALLOW_LINK_LOCAL=1`，见
 *    validateAlertWebhookUrl）。该段不是“内网机器人”的合法目标。
 *  - 若将来该值被接到管理后台/用户输入上，必须改走 SSRF 守卫——本契约
 *    只在“URL 完全来自运维配置”时成立。
 *  - URL（含机器人 token）永不记入日志与返回的错误串，只记 kind。
 *  - 永不抛错：投递失败返回 false，Runner 本体不受影响。
 *  - 不跟随重定向（`redirect: 'manual'`）：3xx 直接按未送达处理；自动跟随会把
 *    机器人 token 送到重定向目标，且 302 到 169.254 即 SSRF（SEC-22，2026-12-07）。
 *  - 响应体有界消费（64KB 上限，超限取消流）：不断开半开连接，但不无界读 body。
 *  - 超时钳制在 1s~30s：太短内网抖动误杀，太长拖住 tick（虽然调用方 fire-and-forget）。
 */

export interface WebhookAlertPayload {
  /** 固定来源标识，接收方可据此做路由 */
  source: "navhub-jobs";
  /** 人类可读的一句话（如飞书 text） */
  text: string;
  detail: { kind: string; attempts: number; error: string };
  /** 发送时间（毫秒时间戳） */
  at: number;
}

/**
 * 把 webhook 超时钳制到 1 秒到 30 秒之间；非法输入回退 5000 毫秒。
 * @param ms 期望的超时毫秒数
 * @returns 钳制后的超时毫秒数
 */
export function clampWebhookTimeout(ms: unknown): number {
  const n = typeof ms === "number" && Number.isFinite(ms) ? ms : 5000;
  return Math.min(Math.max(n, 1000), 30_000);
}

/**
 * 告警 webhook URL 的启动时/发送时校验（2026-12-05 R70）。
 *
 * 只做不依赖 DNS 的静态检查：协议须为 http/https；字面 IP 主机名落在
 * 169.254.0.0/16 时默认拒绝（云元数据段），除非调用方显式声明
 * `allowLinkLocal: true`（内网机器人确实用链路本地地址的罕见情况）。
 * 主机名形式的目标无法在不解析 DNS 的前提下判定 IP——本校验不承诺拦住
 * “域名解析到 169.254”的投毒，运维配置的来源可信是本契约的前提。
 * 返回的 reason 不含 URL 本身（可能含 token），只描述失败类别。
 */
export function validateAlertWebhookUrl(
  url: string,
  opts: { allowLinkLocal?: boolean } = {},
): { ok: true } | { ok: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(String(url).trim());
  } catch {
    return { ok: false, reason: "invalid-url" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: "protocol-not-allowed" };
  }
  if (!opts.allowLinkLocal) {
    const host = parsed.hostname.replace(/^\[|\]$/g, "");
    const parts = host.split(".");
    if (
      parts.length === 4 &&
      parts.every((p) => /^\d+$/.test(p)) &&
      Number(parts[0]) === 169 &&
      Number(parts[1]) === 254
    ) {
      return { ok: false, reason: "link-local-requires-explicit-opt-in" };
    }
  }
  return { ok: true };
}

/** 同一 kind+error+message 的告警去重窗口（多实例同时失败时不刷屏） */
export const ALERT_DEDUPE_WINDOW_MS = 5 * 60_000;
const ALERT_MAX_ATTEMPTS = 3;

/**
 * 告警去重的抽象。
 *
 * 进程内 Map 只能挡住单副本内的重复；多副本部署时每个副本都会各发一条
 * （Runner 有单实例锁，但锁只保证一个副本跑任务，告警 webhook 是跨轮次共享的）。
 * `claim` 必须是原子的：两个副本并发调用最多一个拿到 true。
 */
export interface AlertDeduper {
  /** true = 本次应当投递；false = 窗口内已有实例投过 */
  claim(key: string, now: number): Promise<boolean>;
  /** 投递最终失败时释放占位，让下一轮/其它实例还能再试 */
  release(key: string): Promise<void>;
}

/** 进程内去重（默认实现；单实例部署已足够） */
export class MemoryAlertDeduper implements AlertDeduper {
  private readonly windowMs: number;
  private readonly entries = new Map<string, number>();

  // 去重窗口下限 1 毫秒，避免窗口为 0 导致每次都放行
  constructor(windowMs = ALERT_DEDUPE_WINDOW_MS) {
    this.windowMs = Math.max(1, windowMs);
  }

  // 占位：窗口内重复出现返回 false；首次出现登记并返回 true，超 1000 条时清理过期条目
  async claim(key: string, now: number): Promise<boolean> {
    const last = this.entries.get(key);
    if (last !== undefined && now - last < this.windowMs) return false;
    this.entries.set(key, now);
    if (this.entries.size > 1_000) {
      for (const [k, at] of this.entries) {
        if (now - at >= this.windowMs) this.entries.delete(k);
      }
    }
    return true;
  }

  // 删除该键的占位记录，投递失败后允许下一轮重新投递
  async release(key: string): Promise<void> {
    this.entries.delete(key);
  }
}

import type { CacheStore } from "./cache-store.ts";

/** 跨副本共享告警去重（Standard PG 模式委托 DbKvCacheStore 共享窗口防刷屏） */
export class CacheStoreAlertDeduper implements AlertDeduper {
  private readonly cache: CacheStore;
  private readonly windowMs: number;

  constructor(cache: CacheStore, windowMs = ALERT_DEDUPE_WINDOW_MS) {
    this.cache = cache;
    this.windowMs = Math.max(1000, windowMs);
  }

  async claim(key: string): Promise<boolean> {
    const cacheKey = `alert:${key}`;
    const hit = await this.cache.get<boolean>(cacheKey);
    if (hit) return false;
    await this.cache.set(cacheKey, true, this.windowMs);
    return true;
  }

  async release(key: string): Promise<void> {
    await this.cache.delete(`alert:${key}`);
  }
}

const defaultDeduper = new MemoryAlertDeduper();

// 单次 webhook 投递：超时可中断，2xx 才算送达，任何失败都返回 false 不抛错
/**
 * 有界消费响应体：读满上限即取消流。用于“只想把连接消费完、不关心内容”
 * 的 webhook 场景，防超大响应无界读入内存（SEC-22）。
 */
async function drainBounded(res: Response, maxBytes: number): Promise<void> {
  const reader = res.body?.getReader();
  if (!reader) return;
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

async function postOnce(
  url: string,
  message: string,
  detail: { kind: string; attempts: number; error: string },
  timeoutMs: number,
): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), clampWebhookTimeout(timeoutMs));
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": "NavHubAlert/0.1" },
      body: JSON.stringify({
        source: "navhub-jobs",
        text: message,
        detail,
        at: Date.now(),
      } satisfies WebhookAlertPayload),
      signal: controller.signal,
      // 不跟随重定向：3xx 直接按未送达处理（见文件头契约）。目标虽来自运维
      // 配置、允许内网机器人，但自动跟随会把机器人 token 送到重定向目标，
      // 且 302 到 169.254.169.254 即 SSRF。
      redirect: "manual",
    });
    // 有界消费 body 再判断：不断开半开连接，且 2xx 才算送达；上限 64KB，
    // 超限取消流——响应体再大也不拖住 tick / 撑爆内存。
    await drainBounded(res, 64 * 1024).catch(() => {
      // 尽力而为的附带操作：失败不影响主流程。
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 带去重与重试的 webhook 告警投递：先占坑再投递，失败重试最多 3 次，仍失败则释放占位。
 * @param url 告警接收地址（仅 http/https）
 * @param message 人类可读的一句话
 * @param detail 失败详情（kind / attempts / error）
 * @param timeoutMs 单次投递超时毫秒数，默认 5000
 * @param deduper 去重器，默认进程内实现
 * @returns 投递成功返回 true；重复告警被去重也返回 true；URL 非法或重试耗尽返回 false
 */
export async function sendWebhookAlert(
  url: string,
  message: string,
  detail: { kind: string; attempts: number; error: string },
  timeoutMs = 5000,
  /** 多实例部署传共享 deduper（见 main.ts）；默认进程内去重 */
  deduper: AlertDeduper = defaultDeduper,
): Promise<boolean> {
  // 2026-12-05 R70：发送时同样过校验——启动时校验拦不住运行期改配置的值，
  // 这里是最后一道。无效 URL 直接返回 false（不抛错、不占去重坑）。
  // 显式声明走环境变量 NAVHUB_ALERT_WEBHOOK_ALLOW_LINK_LOCAL=1。
  const allowLinkLocal = process.env.NAVHUB_ALERT_WEBHOOK_ALLOW_LINK_LOCAL === "1";
  const checked = validateAlertWebhookUrl(url, { allowLinkLocal });
  if (!checked.ok) {
    console.warn("[navhub-alert] webhook URL 未通过校验，已拒绝投递", { kind: detail.kind, reason: checked.reason });
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(String(url).trim());
  } catch {
    return false;
  }

  const key = detail.kind + "\u0000" + detail.error.slice(0, 200) + "\u0000" + message.slice(0, 200);
  // 先占坑再投递：并发同键只有第一个能发；发不出去再释放（见下方 for 之后）
  if (!(await deduper.claim(key, Date.now()))) return true;

  // 单次失败不重试就丢弃，最容易在 webhook 侧 5xx/重启窗口里静默漏告警。
  for (let attempt = 1; attempt <= ALERT_MAX_ATTEMPTS; attempt++) {
    if (await postOnce(parsed.toString(), message, detail, timeoutMs)) {
      return true;
    }
    if (attempt < ALERT_MAX_ATTEMPTS) {
      await new Promise((r) => setTimeout(r, 500 * 2 ** (attempt - 1)));
    }
  }
  // 投递失败：释放占位，下一轮 tick / 其它副本仍可再试（不能把告警永久吞掉）
  await deduper.release(key);
  // 不记录 URL（可能含机器人 token），只记录失败事实
  console.warn("[navhub-alert] webhook 投递失败，已重试 " + ALERT_MAX_ATTEMPTS + " 次", { kind: detail.kind });
  return false;
}
