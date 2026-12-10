/**
 * 站点截图 CDP 采集器（U-5）。
 *
 * 用 Chrome DevTools Protocol 驱动一个已启动的浏览器（--remote-debugging-port）
 * 打开站点首页并截取首屏。采集口径：
 *  - 视口 1280×800、deviceScaleFactor 0.5 → 640×400 JPEG；
 *  - 体积超 120KB 上限时自动降质重试（72 → 50 → 降缩放），仍超限则失败登记，
 *    绝不把超限图硬塞进资产目录；
 *  - SSRF 防线与图标代理同源（@navhub/ai 的 isBlockedIp）：导航前解析目标
 *    主机、命中私网即拒；加载完成后复核最终 URL 主机（防重定向进私网）。
 *    allowPrivate 只供本地样本验证，生产配置必须关；
 *  - SEC-11：导航前预解析的地址集会与导航后 CDP Network 域观测到的实际
 *    远端 IP（remoteIPAddress）逐跳比对——DNS 重绑定导致浏览器实际连到
 *    另一地址时丢弃截图；只比对真实建连的 Document 响应，从缓存/错误页
 *    加载（无新连接）时无可比对项，仍受导航前后双复核保护；
 *  - 失败抛带阶段前缀的错误（dns:/blocked:/navigate:/timeout:/capture:），
 *    供登记表与批量日志直接读。
 *
 * 本模块只负责「截一张图」，到期选择/登记/落盘在任务与路由层。
 */
import { lookup } from "node:dns/promises";
import { isBlockedIp } from "@navhub/ai";
import {
  SCREENSHOT_MAX_BYTES,
  validateScreenshotJpeg,
  type ScreenshotImageInfo,
} from "./screenshots.ts";

export interface CaptureResult extends ScreenshotImageInfo {
  buffer: Buffer;
  finalUrl: string;
}

export interface CaptureOptions {
  /** CDP 端点：http://127.0.0.1:9222（自动取 /json/version）或 ws://… 浏览器级 WS */
  cdpUrl: string;
  url: string;
  timeoutMs?: number;
  allowPrivate?: boolean;
  /** 加载完成后的静置毫秒（等首屏渲染/懒加载图片），默认 1500 */
  settleMs?: number;
}

const VIEWPORT = { width: 1280, height: 800 };

/** 导航前解析目标主机并做私网拦截；返回解析到的地址集（供 SEC-11 与实际远端 IP 比对）。allowPrivate 时返回空集。 */
async function assertHostAllowed(url: URL, allowPrivate: boolean, stage: string): Promise<string[]> {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`blocked: 只采集 http/https 站点（${url.protocol}）`);
  }
  if (allowPrivate) return [];
  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookup(url.hostname, { all: true });
  } catch {
    throw new Error(`dns: ${stage}主机解析失败 ${url.hostname}`);
  }
  for (const addr of addresses) {
    if (isBlockedIp(addr.address)) {
      throw new Error(`blocked: ${stage}主机命中私网/保留地址 ${url.hostname}`);
    }
  }
  return addresses.map((a) => a.address);
}

/**
 * SEC-11：把导航中真实建连的 Document 响应的远端 IP 与导航前预解析的
 * 地址集逐跳比对。任一跳的实际 IP 不在该跳主机预解析集内，即 DNS 在
 * 校验与连接之间被重绑定，丢弃本次采集。allowPrivate 时跳过。
 * 无 Document 远端 IP 记录时（缓存/错误页，无新连接）不比对——该场景
 * 本就没有发出新的网络请求，仍受导航前后双复核保护。
 */
async function verifyObservedRemoteIps(
  documentRemoteIps: Map<string, string>,
  allowPrivate: boolean,
): Promise<void> {
  if (allowPrivate) return;
  for (const [url, remoteIp] of documentRemoteIps) {
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      throw new Error(`blocked: 跳转 URL 无法解析 ${url}`);
    }
    const resolved = await assertHostAllowed(target, allowPrivate, "跳转");
    if (!resolved.includes(remoteIp)) {
      throw new Error(`blocked: 跳转实际远端 IP 与预解析不一致 ${url} → ${remoteIp}`);
    }
  }
}

async function resolveBrowserWsUrl(cdpUrl: string): Promise<string> {
  if (cdpUrl.startsWith("ws://") || cdpUrl.startsWith("wss://")) return cdpUrl;
  const base = cdpUrl.replace(/\/$/, "");
  const res = await fetch(`${base}/json/version`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`cdp: /json/version 返回 ${res.status}`);
  const body = (await res.json()) as { webSocketDebuggerUrl?: string };
  if (!body.webSocketDebuggerUrl) throw new Error("cdp: /json/version 缺 webSocketDebuggerUrl");
  return body.webSocketDebuggerUrl;
}

interface CdpPending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** 最小 CDP 客户端：浏览器级连接 + flatten 会话，命令按 id 对应、事件按 method 分发 */
class CdpClient {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, CdpPending>();
  private eventWaiters = new Map<string, Array<(params: unknown) => void>>();
  private eventListeners = new Map<string, Set<(params: unknown) => void>>();

  constructor(ws: WebSocket) {
    this.ws = ws;
    this.ws.addEventListener("message", (ev) => {
      let msg: { id?: number; method?: string; params?: unknown; result?: unknown; error?: { message?: string } };
      try {
        msg = JSON.parse(String(ev.data)) as typeof msg;
      } catch {
        return;
      }
      if (typeof msg.id === "number") {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new Error(`cdp: ${msg.error.message ?? "unknown error"}`));
        else p.resolve(msg.result);
        return;
      }
      if (msg.method) {
        const waiters = this.eventWaiters.get(msg.method);
        if (waiters) {
          this.eventWaiters.delete(msg.method);
          for (const w of waiters) w(msg.params);
        }
        // 持久监听（SEC-11 用 Network.responseReceived 收集实际远端 IP）：
        // 与 waitEvent 的一次性等待不同，监听器在退订前对每次事件都触发。
        const listeners = this.eventListeners.get(msg.method);
        if (listeners) {
          for (const l of [...listeners]) l(msg.params);
        }
      }
    });
  }

  /** 注册持久事件监听，返回退订函数。 */
  onEvent(method: string, handler: (params: unknown) => void): () => void {
    const set = this.eventListeners.get(method) ?? new Set<(params: unknown) => void>();
    set.add(handler);
    this.eventListeners.set(method, set);
    return () => {
      set.delete(handler);
    };
  }

  static async connect(wsUrl: string): Promise<CdpClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("cdp: WebSocket 连接超时")), 10_000);
      ws.addEventListener("open", () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error("cdp: WebSocket 连接失败"));
      }, { once: true });
    });
    return new CdpClient(ws);
  }

  send<T = unknown>(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = 30_000): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`timeout: CDP ${method} 超时`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });
  }

  waitEvent(method: string, timeoutMs: number): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout: 等待 ${method} 超时`)), timeoutMs);
      const arr = this.eventWaiters.get(method) ?? [];
      arr.push((params) => {
        clearTimeout(timer);
        resolve(params);
      });
      this.eventWaiters.set(method, arr);
    });
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // 连接已断即达成目的
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** 截一张站点首屏图。失败抛带阶段前缀的 Error（登记表直接存 message）。 */
export async function captureSiteScreenshot(options: CaptureOptions): Promise<CaptureResult> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const allowPrivate = options.allowPrivate ?? false;
  let target: URL;
  try {
    target = new URL(options.url);
  } catch {
    throw new Error(`blocked: URL 无法解析 ${options.url}`);
  }
  await assertHostAllowed(target, allowPrivate, "目标");

  const wsUrl = await resolveBrowserWsUrl(options.cdpUrl);
  const client = await CdpClient.connect(wsUrl);
  let targetId: string | null = null;
  let unsubscribeNetwork: (() => void) | null = null;
  try {
    const created = await client.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" });
    targetId = created.targetId;
    const attached = await client.send<{ sessionId: string }>("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    const sessionId = attached.sessionId;
    const send = <T = unknown>(method: string, params: Record<string, unknown> = {}, t = 30_000) =>
      client.send<T>(method, params, sessionId, t);

    await send("Page.enable");
    // SEC-11：记录导航中真实建连的 Document 响应的远端 IP，加载后与预解析比对。
    const documentRemoteIps = new Map<string, string>();
    await send("Network.enable");
    unsubscribeNetwork = client.onEvent("Network.responseReceived", (params) => {
      const p = params as { response?: { url?: string; type?: string; remoteIPAddress?: string } };
      const resp = p.response;
      if (resp?.type === "Document" && resp.url && resp.remoteIPAddress) {
        documentRemoteIps.set(resp.url, resp.remoteIPAddress);
      }
    });
    await send("Emulation.setDeviceMetricsOverride", {
      width: VIEWPORT.width,
      height: VIEWPORT.height,
      deviceScaleFactor: 0.5,
      mobile: false,
    });

    const loaded = client.waitEvent("Page.loadEventFired", timeoutMs);
    const nav = await send<{ errorText?: string }>("Page.navigate", { url: target.toString() });
    if (nav.errorText) throw new Error(`navigate: ${nav.errorText}`);
    await loaded;
    await sleep(options.settleMs ?? 1500);

    // 复核最终 URL：重定向进私网同样拒绝（截图会把内网页面带出来）
    const evalRes = await send<{ result?: { value?: string } }>("Runtime.evaluate", {
      expression: "location.href",
      returnByValue: true,
    });
    const finalUrl = String(evalRes.result?.value ?? target.toString());
    await assertHostAllowed(new URL(finalUrl), allowPrivate, "最终");
    // SEC-11：导航后实际远端 IP 必须落在导航前预解析的地址集里，否则丢弃。
    await verifyObservedRemoteIps(documentRemoteIps, allowPrivate);

    // 降质阶梯：72 → 50 → 缩放 0.35+50；任一档过体积门禁即用
    const attempts: Array<{ quality: number; scale: number }> = [
      { quality: 72, scale: 0.5 },
      { quality: 50, scale: 0.5 },
      { quality: 50, scale: 0.35 },
    ];
    let lastError: Error | null = null;
    for (const attempt of attempts) {
      if (attempt.scale !== 0.5) {
        await send("Emulation.setDeviceMetricsOverride", {
          width: VIEWPORT.width,
          height: VIEWPORT.height,
          deviceScaleFactor: attempt.scale,
          mobile: false,
        });
        await sleep(300);
      }
      const shot = await send<{ data: string }>("Page.captureScreenshot", {
        format: "jpeg",
        quality: attempt.quality,
        fromSurface: true,
        captureBeyondViewport: false,
      });
      const buffer = Buffer.from(shot.data, "base64");
      try {
        const info = validateScreenshotJpeg(buffer);
        return { ...info, buffer, finalUrl };
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        if (buffer.length <= SCREENSHOT_MAX_BYTES) throw new Error(`capture: ${lastError.message}`);
        // 超限才降质重试；尺寸/格式类错误重试无用
      }
    }
    throw new Error(`capture: 降质后仍超限（${lastError?.message ?? "unknown"}）`);
  } finally {
    if (unsubscribeNetwork) unsubscribeNetwork();
    if (targetId) {
      await client.send("Target.closeTarget", { targetId }).catch(() => {
        // 关闭失败不影响采集结果（浏览器进程由外部管理）
      });
    }
    client.close();
  }
}
