#!/usr/bin/env node
/**
 * 健康探活（监控告警最小实现，docs/OBSERVABILITY.md §6）：
 * 轮询 /api/health 匿名面（只认 ok/status，不依赖明细字段），失败重试后
 * 输出结构化告警事件（一行 JSON，event=health_probe_failed）并以退出码 1 结束，
 * 供定时 workflow / cron / 外部监控把失败升级成 issue 或通知。
 *
 * 用法：
 *   node scripts/health-probe.mjs [--url https://58q8.com/api/health]
 *     [--retries 3] [--timeout-ms 10000] [--interval-ms 5000] [--allow-degraded]
 * 退出码：0 健康；1 不健康（HTTP 非 200 / ok!=true / status=degraded 且未放行）；2 参数错误。
 */

/** 判定一次探活响应是否健康（纯函数，供测试） */
export function evaluateHealth({ httpStatus, body }, { allowDegraded = false } = {}) {
  if (httpStatus !== 200) return { ok: false, reason: `http_${httpStatus}` };
  if (!body || typeof body !== "object") return { ok: false, reason: "body_not_json_object" };
  if (body.ok !== true) return { ok: false, reason: "ok_not_true" };
  if (body.status === "degraded" && !allowDegraded) return { ok: false, reason: "status_degraded" };
  if (body.status !== "ok" && body.status !== "degraded") return { ok: false, reason: "status_unknown" };
  return { ok: true, reason: body.status };
}

function parseArgs(argv) {
  const args = {
    url: process.env.HEALTH_PROBE_URL ?? "https://58q8.com/api/health",
    retries: 3,
    timeoutMs: 10_000,
    intervalMs: 5_000,
    allowDegraded: false,
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--url") args.url = argv[++i];
    else if (a === "--retries") args.retries = Math.max(1, Number(argv[++i]) || 3);
    else if (a === "--timeout-ms") args.timeoutMs = Math.max(100, Number(argv[++i]) || 10_000);
    else if (a === "--interval-ms") args.intervalMs = Math.max(0, Number(argv[++i]) || 0);
    else if (a === "--allow-degraded") args.allowDegraded = true;
    else if (a === "--help" || a === "-h") {
      console.log("用法: node scripts/health-probe.mjs [--url <url>] [--retries n] [--timeout-ms n] [--interval-ms n] [--allow-degraded]");
      process.exit(0);
    } else {
      console.error(`未知参数: ${a}（--help 查看用法）`);
      process.exit(2);
    }
  }
  return args;
}

async function probeOnce(url, timeoutMs) {
  const started = Date.now();
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: "application/json" } });
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { httpStatus: res.status, body, latencyMs: Date.now() - started };
  } catch (err) {
    return { httpStatus: 0, body: null, latencyMs: Date.now() - started, error: String(err?.name ?? err) };
  }
}

export async function runProbe(args, probe = probeOnce, sleep = (ms) => new Promise((r) => setTimeout(r, ms))) {
  let last = null;
  for (let attempt = 1; attempt <= args.retries; attempt++) {
    last = await probe(args.url, args.timeoutMs);
    const verdict = evaluateHealth(last, { allowDegraded: args.allowDegraded });
    if (verdict.ok) return { ok: true, attempt, ...last, reason: verdict.reason };
    if (attempt < args.retries && args.intervalMs > 0) await sleep(args.intervalMs);
    last = { ...last, reason: verdict.reason };
  }
  return { ok: false, attempt: args.retries, ...last };
}

const isMain = process.argv[1] && process.argv[1].endsWith("health-probe.mjs");
if (isMain) {
  const args = parseArgs(process.argv);
  const result = await runProbe(args);
  const event = {
    event: result.ok ? "health_probe_ok" : "health_probe_failed",
    url: args.url,
    attempts: result.attempt,
    httpStatus: result.httpStatus,
    reason: result.reason,
    latencyMs: result.latencyMs,
    at: new Date().toISOString(),
  };
  console.log(JSON.stringify(event));
  process.exit(result.ok ? 0 : 1);
}
