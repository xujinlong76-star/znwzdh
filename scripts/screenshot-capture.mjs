#!/usr/bin/env node
/**
 * 站点截图批量采集 worker（U-5）——电脑恢复后全量 6,689 站首采的执行入口。
 *
 * 流程：向中枢要到期清单（GET /api/admin/screenshots/due）→ CDP 驱动浏览器
 * 逐站截首屏 → 成功 POST 上传（中枢验收落盘写 key）、失败 POST 登记
 * （退避重试）。本脚本不直接写库、不写资产目录——所有写入都经中枢路由，
 * 与站内 screenshot_capture 任务同一口径，跑到一半中断也安全（下轮按
 * 到期口径续采）。
 *
 * 用法（在电脑实况树或任意能连中枢的机器上）：
 *   NAVHUB_ADMIN_TOKEN=… node scripts/screenshot-capture.mjs \
 *     --api http://127.0.0.1:8787 --chrome-path "C:\Program Files\Google\Chrome\Application\chrome.exe" \
 *     --limit 200 --concurrency 3 --until-done
 *
 * 选项：
 *   --api <url>          中枢地址（默认 http://127.0.0.1:8787）
 *   --token <token>      管理员凭据（或环境变量 NAVHUB_ADMIN_TOKEN / NAVHUB_BOOTSTRAP_TOKEN）
 *   --limit <n>          每轮最多采多少站（默认 100）
 *   --concurrency <n>    并发标签页数（默认 2）
 *   --until-done         循环跑到到期清单为空（全量首采）
 *   --max-rounds <n>     --until-done 的轮数上限（默认 200，防无限循环）
 *   --cdp-url <url>      连已启动浏览器的 CDP 端点（http://127.0.0.1:9222）
 *   --chrome-path <path> 拉起无头 Chrome 采集（与 --cdp-url 二选一）
 *   --allow-private      允许私网目标（仅本地样本验证，生产禁用）
 *   --dry-run            只列到期清单与统计，不采集
 *
 * 退出码：0 = 管线跑通（单站失败已登记，不算 worker 失败）；
 *         1 = 基础设施错误（中枢不可达/凭据无效/浏览器拉不起来）。
 *
 * CDP 采集语义与 apps/api/src/screenshot-capture.ts 同源（视口 1280×800@0.5、
 * 降质阶梯 72→50→缩放、120KB 上限、导航前后双复核私网）；私网判定直接复用
 * packages/ai 的规范实现（与 scripts/self-healing-agent.mjs 同法 import），
 * 不再自带手写副本——手写版漏 6to4/Teredo/NAT64 等过渡形态且字符串前缀匹配
 * 会放行 ::ffff:7f00:1（SEC-05）。本脚本在仓库检出内运行（Node 24 原生
 * strip-types 可直接 import .ts），中枢上传验收是最终防线（超限/坏图回 422，
 * 本脚本按失败登记）。
 */
import { spawn } from "node:child_process";
import { lookup } from "node:dns/promises";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isBlockedIp } from "../packages/ai/src/ssrf.ts";

const MAX_BYTES = 120 * 1024;
const VIEWPORT = { width: 1280, height: 800 };

function parseArgs(argv) {
  const out = { api: "http://127.0.0.1:8787", limit: 100, concurrency: 2, maxRounds: 200 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "--api") out.api = next();
    else if (a === "--token") out.token = next();
    else if (a === "--limit") out.limit = Number(next());
    else if (a === "--concurrency") out.concurrency = Number(next());
    else if (a === "--max-rounds") out.maxRounds = Number(next());
    else if (a === "--cdp-url") out.cdpUrl = next();
    else if (a === "--chrome-path") out.chromePath = next();
    else if (a === "--until-done") out.untilDone = true;
    else if (a === "--allow-private") out.allowPrivate = true;
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else throw new Error(`未知参数：${a}`);
  }
  out.token = out.token || process.env.NAVHUB_ADMIN_TOKEN || process.env.NAVHUB_BOOTSTRAP_TOKEN || "";
  return out;
}

/* ---------- 私网判定：直接复用 @navhub/ai 规范实现（SEC-05） ---------- */

async function assertHostAllowed(url, allowPrivate, stage) {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`blocked: 只采集 http/https 站点（${url.protocol}）`);
  }
  if (allowPrivate) return [];
  let addresses;
  try {
    addresses = await lookup(url.hostname, { all: true });
  } catch {
    throw new Error(`dns: ${stage}主机解析失败 ${url.hostname}`);
  }
  for (const addr of addresses) {
    if (isBlockedIp(addr.address)) throw new Error(`blocked: ${stage}主机命中私网/保留地址 ${url.hostname}`);
  }
  return addresses.map((a) => a.address);
}

/**
 * SEC-11（与 apps/api/src/screenshot-capture.ts 同源）：把导航中真实建连的
 * Document 响应的远端 IP 与导航前预解析的地址集逐跳比对。任一跳的实际 IP
 * 不在该跳主机预解析集内，即 DNS 在校验与连接之间被重绑定，丢弃本次采集。
 * allowPrivate 时跳过；无 Document 远端 IP 记录时（缓存/错误页，无新连接）
 * 不比对，仍受导航前后双复核保护。
 */
async function verifyObservedRemoteIps(documentRemoteIps, allowPrivate) {
  if (allowPrivate) return;
  for (const [url, remoteIp] of documentRemoteIps) {
    let target;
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

/* ---------- 最小 CDP 客户端 ---------- */

class CdpClient {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.eventWaiters = new Map();
    this.eventListeners = new Map();
    ws.addEventListener("message", (ev) => {
      let msg;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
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
  onEvent(method, handler) {
    const set = this.eventListeners.get(method) ?? new Set();
    set.add(handler);
    this.eventListeners.set(method, set);
    return () => { set.delete(handler); };
  }

  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("cdp: WebSocket 连接超时")), 10_000);
      ws.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
      ws.addEventListener("error", () => { clearTimeout(timer); reject(new Error("cdp: WebSocket 连接失败")); }, { once: true });
    });
    return new CdpClient(ws);
  }

  send(method, params = {}, sessionId, timeoutMs = 30_000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`timeout: CDP ${method} 超时`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });
  }

  waitEvent(method, timeoutMs) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout: 等待 ${method} 超时`)), timeoutMs);
      const arr = this.eventWaiters.get(method) ?? [];
      arr.push((params) => { clearTimeout(timer); resolve(params); });
      this.eventWaiters.set(method, arr);
    });
  }

  close() {
    try { this.ws.close(); } catch { /* 已断即达成目的 */ }
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function resolveBrowserWsUrl(cdpUrl) {
  if (cdpUrl.startsWith("ws://") || cdpUrl.startsWith("wss://")) return cdpUrl;
  const res = await fetch(`${cdpUrl.replace(/\/$/, "")}/json/version`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`cdp: /json/version 返回 ${res.status}`);
  const body = await res.json();
  if (!body.webSocketDebuggerUrl) throw new Error("cdp: /json/version 缺 webSocketDebuggerUrl");
  return body.webSocketDebuggerUrl;
}

async function captureOne(client, url, allowPrivate) {
  const target = new URL(url);
  await assertHostAllowed(target, allowPrivate, "目标");
  const created = await client.send("Target.createTarget", { url: "about:blank" });
  const targetId = created.targetId;
  let unsubscribeNetwork = null;
  try {
    const attached = await client.send("Target.attachToTarget", { targetId, flatten: true });
    const sessionId = attached.sessionId;
    const send = (m, p = {}, t = 30_000) => client.send(m, p, sessionId, t);
    await send("Page.enable");
    // SEC-11：记录导航中真实建连的 Document 响应的远端 IP，加载后与预解析比对。
    const documentRemoteIps = new Map();
    await send("Network.enable");
    unsubscribeNetwork = client.onEvent("Network.responseReceived", (params) => {
      const resp = params?.response;
      if (resp?.type === "Document" && resp.url && resp.remoteIPAddress) {
        documentRemoteIps.set(resp.url, resp.remoteIPAddress);
      }
    });
    await send("Emulation.setDeviceMetricsOverride", { width: VIEWPORT.width, height: VIEWPORT.height, deviceScaleFactor: 0.5, mobile: false });
    const loaded = client.waitEvent("Page.loadEventFired", 30_000);
    const nav = await send("Page.navigate", { url: target.toString() });
    if (nav.errorText) throw new Error(`navigate: ${nav.errorText}`);
    await loaded;
    await sleep(1500);
    const evalRes = await send("Runtime.evaluate", { expression: "location.href", returnByValue: true });
    const finalUrl = String(evalRes.result?.value ?? target.toString());
    await assertHostAllowed(new URL(finalUrl), allowPrivate, "最终");
    // SEC-11：导航后实际远端 IP 必须落在导航前预解析的地址集里，否则丢弃。
    await verifyObservedRemoteIps(documentRemoteIps, allowPrivate);

    const attempts = [
      { quality: 72, scale: 0.5 },
      { quality: 50, scale: 0.5 },
      { quality: 50, scale: 0.35 },
    ];
    for (const attempt of attempts) {
      if (attempt.scale !== 0.5) {
        await send("Emulation.setDeviceMetricsOverride", { width: VIEWPORT.width, height: VIEWPORT.height, deviceScaleFactor: attempt.scale, mobile: false });
        await sleep(300);
      }
      const shot = await send("Page.captureScreenshot", { format: "jpeg", quality: attempt.quality, fromSurface: true, captureBeyondViewport: false });
      const buffer = Buffer.from(shot.data, "base64");
      if (buffer.length <= MAX_BYTES) return buffer;
    }
    throw new Error("capture: 降质后仍超限");
  } finally {
    if (unsubscribeNetwork) unsubscribeNetwork();
    await client.send("Target.closeTarget", { targetId }).catch(() => {});
  }
}

/* ---------- 浏览器拉起 ---------- */

async function launchChrome(chromePath) {
  const profile = mkdtempSync(join(tmpdir(), "navhub-shot-chrome-"));
  const proc = spawn(chromePath, [
    "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--disable-gpu",
    "--hide-scrollbars",
    // root 环境（容器/VM）Chrome 拒绝无沙箱启动；普通用户机器保留沙箱
    ...(typeof process.getuid === "function" && process.getuid() === 0 ? ["--no-sandbox"] : []),
    "about:blank",
  ], { stdio: "ignore" });
  const portFile = join(profile, "DevToolsActivePort");
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const port = readFileSync(portFile, "utf8").split("\n")[0].trim();
      if (port) return { cdpUrl: `http://127.0.0.1:${port}`, proc, profile };
    } catch { /* 还没写出来 */ }
    await sleep(250);
  }
  proc.kill();
  throw new Error("cdp: Chrome 启动超时（DevToolsActivePort 未出现）");
}

/* ---------- 中枢 API ---------- */

async function apiJson(args, method, path, body) {
  const res = await fetch(`${args.api.replace(/\/$/, "")}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${args.token}`,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON 响应按原文报错 */ }
  return { status: res.status, json, text };
}

/* ---------- 主流程 ---------- */

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log("用法见文件头注释：node scripts/screenshot-capture.mjs --chrome-path <chrome> --until-done");
    return;
  }
  if (!args.token) throw new Error("缺管理员凭据：--token 或环境变量 NAVHUB_ADMIN_TOKEN");
  if (!args.dryRun && !args.cdpUrl && !args.chromePath) {
    throw new Error("缺浏览器来源：--cdp-url <端点> 或 --chrome-path <chrome 路径>");
  }

  const probe = await apiJson(args, "GET", "/api/admin/screenshots/stats");
  if (probe.status !== 200) throw new Error(`中枢不可达或凭据无效：GET /api/admin/screenshots/stats → ${probe.status} ${probe.text.slice(0, 200)}`);
  console.log(`[screenshot-worker] 中枢连通，当前覆盖：${JSON.stringify(probe.json)}`);

  if (args.dryRun) {
    const due = await apiJson(args, "GET", `/api/admin/screenshots/due?limit=${args.limit}`);
    console.log(`[screenshot-worker] dry-run 到期 ${due.json.items.length} 站（本轮上限 ${args.limit}）：`);
    for (const item of due.json.items) console.log(`  ${item.id}\t${item.url}\t${item.refresh ? "刷新" : "首采"}`);
    return;
  }

  let chrome = null;
  let cdpUrl = args.cdpUrl;
  if (!cdpUrl) {
    chrome = await launchChrome(args.chromePath);
    cdpUrl = chrome.cdpUrl;
    console.log(`[screenshot-worker] Chrome 已拉起：${cdpUrl}`);
  }
  const client = await CdpClient.connect(await resolveBrowserWsUrl(cdpUrl));

  let totalOk = 0;
  let totalFail = 0;
  try {
    for (let round = 1; round <= args.maxRounds; round++) {
      const due = await apiJson(args, "GET", `/api/admin/screenshots/due?limit=${args.limit}`);
      if (due.status !== 200) throw new Error(`取到期清单失败：${due.status} ${due.text.slice(0, 200)}`);
      const items = due.json.items;
      if (items.length === 0) {
        console.log(`[screenshot-worker] 第 ${round} 轮：到期清单为空，收工`);
        break;
      }
      let cursor = 0;
      let ok = 0;
      let fail = 0;
      const worker = async () => {
        while (cursor < items.length) {
          const item = items[cursor++];
          try {
            const buffer = await captureOne(client, item.url, args.allowPrivate);
            const up = await apiJson(args, "POST", `/api/admin/sites/${encodeURIComponent(item.id)}/screenshot`, {
              imageBase64: buffer.toString("base64"),
            });
            if (up.status !== 200) throw new Error(`upload: ${up.status} ${up.text.slice(0, 200)}`);
            ok += 1;
            console.log(`  ✓ ${item.id} ${up.json.screenshotKey} (${Math.round(up.json.bytes / 1024)}KB)`);
          } catch (err) {
            fail += 1;
            const message = err instanceof Error ? err.message : String(err);
            await apiJson(args, "POST", `/api/admin/sites/${encodeURIComponent(item.id)}/screenshot/failure`, { error: message })
              .catch(() => { /* 登记失败不掩盖原错误 */ });
            console.log(`  ✗ ${item.id} ${message}`);
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(args.concurrency, items.length) }, () => worker()));
      totalOk += ok;
      totalFail += fail;
      console.log(`[screenshot-worker] 第 ${round} 轮完成：成功 ${ok}，失败 ${fail}`);
      if (!args.untilDone) break;
    }
  } finally {
    client.close();
    if (chrome) {
      chrome.proc.kill();
      rmSync(chrome.profile, { recursive: true, force: true });
    }
  }

  const stats = await apiJson(args, "GET", "/api/admin/screenshots/stats");
  console.log(`[screenshot-worker] 全部完成：成功 ${totalOk}，失败 ${totalFail}；覆盖统计 ${JSON.stringify(stats.json)}`);
}

main().catch((err) => {
  console.error(`[screenshot-worker] 基础设施错误：${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
