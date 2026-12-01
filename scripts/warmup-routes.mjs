#!/usr/bin/env node
/**
 * warmup-routes.mjs — 重启后路由暖机。
 *
 * 背景：Next.js dev（Turbopack）按需编译路由，重启后第一个访问某路由的用户
 * 要付一次编译税。实测 /sites 首击 TTFB 3,215 ms，编译完成后常态约 1.4–1.5 s
 * （2026-12-01 深扫 P1，n=1，未经复测）。本脚本在重启后立即依次 GET 主要
 * 路由，把编译税提前付掉，让第一个真实用户直接命中已编译路由。
 *
 * 用法（仓库根目录运行）：
 *   node scripts/warmup-routes.mjs [--base http://127.0.0.1:3000]
 *                                    [--timeout 60000]
 *                                    [--routes /, /sites, /hot]
 *
 * 默认 base 取环境变量 NAVHUB_WARMUP_BASE，否则 http://127.0.0.1:3000。
 * 默认预热：/、/sites、/hot、/search?q=导航、/brief、/graph（均为只读 GET，
 * 不写库、不改任何状态）。逐个顺序请求，不并行，避免重启后 CPU 已饱和时
 * 再被暖机打满。
 * 退出码：全部路由最终状态为 2xx 时为 0；任一路由超时或非 2xx 时为 1，
 * 并在摘要里逐条列出状态与耗时。
 */
import { argv, env, exit } from "node:process";

const DEFAULT_ROUTES = [
  "/",
  "/sites",
  "/hot",
  "/search?q=%E5%AF%BC%E8%88%AA",
  "/brief",
  "/graph",
];
const DEFAULT_BASE = "http://127.0.0.1:3000";
const DEFAULT_TIMEOUT_MS = 60_000;

function parseArgs(args) {
  const opts = { base: env.NAVHUB_WARMUP_BASE ?? DEFAULT_BASE, timeoutMs: DEFAULT_TIMEOUT_MS, routes: DEFAULT_ROUTES };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--help" || arg === "-h") {
      console.log(
        "用法：node scripts/warmup-routes.mjs [--base <url>] [--timeout <ms>] [--routes <a,b,c>]\n" +
          `默认 base：${DEFAULT_BASE}（或环境变量 NAVHUB_WARMUP_BASE）\n` +
          `默认路由：${DEFAULT_ROUTES.join(" ")}`,
      );
      exit(0);
    } else if (arg === "--base") {
      opts.base = args[(i += 1)];
    } else if (arg.startsWith("--base=")) {
      opts.base = arg.slice("--base=".length);
    } else if (arg === "--timeout") {
      opts.timeoutMs = Number(args[(i += 1)]);
    } else if (arg.startsWith("--timeout=")) {
      opts.timeoutMs = Number(arg.slice("--timeout=".length));
    } else if (arg === "--routes") {
      opts.routes = args[(i += 1)].split(",").map((r) => r.trim()).filter(Boolean);
    } else if (arg.startsWith("--routes=")) {
      opts.routes = arg.slice("--routes=".length).split(",").map((r) => r.trim()).filter(Boolean);
    } else {
      console.error(`未知参数：${arg}（用 --help 查看用法）`);
      exit(2);
    }
  }
  if (!opts.base || !/^https?:\/\//.test(opts.base)) {
    console.error(`--base 必须是 http(s) URL，当前值：${opts.base}`);
    exit(2);
  }
  if (!Number.isFinite(opts.timeoutMs) || opts.timeoutMs <= 0) {
    console.error(`--timeout 必须是正整数毫秒，当前值：${opts.timeoutMs}`);
    exit(2);
  }
  if (opts.routes.length === 0) {
    console.error("--routes 不能为空");
    exit(2);
  }
  opts.base = opts.base.replace(/\/$/, "");
  return opts;
}

async function warmOne(base, route, timeoutMs) {
  const url = `${base}${route}`;
  const started = Date.now();
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    // 读掉 body 再计时结束：流式文档不读完会低估服务端编译耗时。
    await res.arrayBuffer();
    return { route, status: res.status, ms: Date.now() - started, ok: res.status >= 200 && res.status < 300 };
  } catch (err) {
    const reason = err?.name === "TimeoutError" ? "timeout" : String(err?.message ?? err);
    return { route, status: 0, ms: Date.now() - started, ok: false, error: reason };
  }
}

const opts = parseArgs(argv.slice(2));
console.log(`[warmup] base=${opts.base} timeout=${opts.timeoutMs}ms routes=${opts.routes.length}`);
const started = Date.now();
const results = [];
for (const route of opts.routes) {
  const r = await warmOne(opts.base, route, opts.timeoutMs);
  results.push(r);
  console.log(`[warmup] ${r.ok ? "OK  " : "FAIL"} ${String(r.status).padStart(3, " ")} ${String(r.ms).padStart(6, " ")}ms ${r.route}${r.error ? ` (${r.error})` : ""}`);
}
const failed = results.filter((r) => !r.ok);
console.log(
  `[warmup] 完成：${results.length - failed.length}/${results.length} 成功，总耗时 ${Date.now() - started}ms` +
    (failed.length > 0 ? `；失败：${failed.map((r) => r.route).join(", ")}` : ""),
);
exit(failed.length > 0 ? 1 : 0);
