#!/usr/bin/env node
/**
 * 健康探活（监控告警最小实现，docs/OBSERVABILITY.md §6）：
 * 轮询 /api/health 匿名面（只认 ok/status，不依赖明细字段），失败重试后
 * 输出结构化告警事件（一行 JSON，event=health_probe_failed）并以退出码 1 结束，
 * 供定时 workflow / cron / 外部监控把失败升级成 issue 或通知。
 *
 * 用法：
 *   node scripts/health-probe.mjs [--url https://www.58q8.com/api/health]
 *     [--retries 3] [--timeout-ms 10000] [--interval-ms 5000] [--allow-degraded]
 *     [--expect-build-sha <7-40位提交 SHA>]
 * 退出码：0 健康；1 不健康（HTTP 非 200 / ok!=true / status=degraded 且未放行 / build SHA 不匹配）；2 参数错误。
 */

/** 判定一次探活响应是否健康（纯函数，供测试） */
export function evaluateHealth({ httpStatus, body }, { allowDegraded = false, expectedBuildSha = null } = {}) {
  if (httpStatus !== 200) return { ok: false, reason: `http_${httpStatus}` };
  if (!body || typeof body !== "object") return { ok: false, reason: "body_not_json_object" };
  if (body.ok !== true) return { ok: false, reason: "ok_not_true" };
  if (body.status === "degraded" && !allowDegraded) return { ok: false, reason: "status_degraded" };
  if (body.status !== "ok" && body.status !== "degraded") return { ok: false, reason: "status_unknown" };
  if (expectedBuildSha) {
    const actual = typeof body.build?.sha === "string" ? body.build.sha.trim().toLowerCase() : "";
    if (!actual) return { ok: false, reason: "build_sha_missing" };
    // 前缀匹配前先验格式：脏值如 "<期望前缀>evil" 不是 commit SHA，不得靠 startsWith 蒙混过关
    if (!/^[0-9a-f]{7,40}$/.test(actual)) return { ok: false, reason: "build_sha_malformed" };
    if (!actual.startsWith(expectedBuildSha.toLowerCase())) return { ok: false, reason: "build_sha_mismatch" };
  }
  return { ok: true, reason: body.status };
}

/**
 * 事件里回显的 URL 脱敏：只留 origin+path。
 * HEALTH_PROBE_URL / --url 若含 userinfo 或 query token，原样输出会进
 * workflow 日志，并被 health-probe.yml 嵌进告警 issue 正文——等于公开密钥。
 */
export function redactProbeUrl(raw) {
  try {
    const u = new URL(raw);
    return `${u.origin}${u.pathname}`;
  } catch {
    return "(invalid-url)";
  }
}

export const USAGE =
  "用法: node scripts/health-probe.mjs [--url https://www.58q8.com/api/health] " +
  "[--retries 3] [--timeout-ms 10000] [--interval-ms 5000] [--allow-degraded] " +
  "[--expect-build-sha <7-40位提交 SHA>]";

export function parseArgs(argv) {
  const args = {
    url: process.env.HEALTH_PROBE_URL ?? "https://www.58q8.com/api/health",
    retries: 3,
    timeoutMs: 10_000,
    intervalMs: 5_000,
    allowDegraded: false,
    expectedBuildSha: null,
  };
  const valueFor = (flag, index) => {
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`${flag} 缺少参数值`);
    return value;
  };
  const integerFor = (flag, value, min, max) => {
    if (!/^-?\d+$/.test(value)) throw new Error(`${flag} 必须是整数`);
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < min || number > max) {
      throw new Error(`${flag} 必须在 ${min}–${max} 之间`);
    }
    return number;
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--url") {
      args.url = valueFor(a, i++);
      let parsed;
      try { parsed = new URL(args.url); } catch { throw new Error("--url 必须是有效的 HTTP(S) URL"); }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("--url 只允许 HTTP(S) 协议");
    } else if (a === "--retries") args.retries = integerFor(a, valueFor(a, i++), 1, 20);
    else if (a === "--timeout-ms") args.timeoutMs = integerFor(a, valueFor(a, i++), 100, 120_000);
    else if (a === "--interval-ms") args.intervalMs = integerFor(a, valueFor(a, i++), 0, 60_000);
    else if (a === "--allow-degraded") args.allowDegraded = true;
    else if (a === "--expect-build-sha") {
      const value = valueFor(a, i++);
      if (!/^[0-9a-f]{7,40}$/i.test(value)) throw new Error("--expect-build-sha 必须是 7–40 位十六进制 commit SHA");
      args.expectedBuildSha = value.toLowerCase();
    } else if (a === "--help" || a === "-h") {
      return { ...args, help: true };
    } else {
      throw new Error(`未知参数: ${a}（--help 查看用法）`);
    }
  }
  let defaultUrl;
  try { defaultUrl = new URL(args.url); } catch { throw new Error("HEALTH_PROBE_URL 必须是有效的 HTTP(S) URL"); }
  if (defaultUrl.protocol !== "http:" && defaultUrl.protocol !== "https:") throw new Error("HEALTH_PROBE_URL 只允许 HTTP(S) 协议");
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
    const verdict = evaluateHealth(last, { allowDegraded: args.allowDegraded, expectedBuildSha: args.expectedBuildSha });
    if (verdict.ok) return { ok: true, attempt, ...last, reason: verdict.reason };
    if (attempt < args.retries && args.intervalMs > 0) await sleep(args.intervalMs);
    last = { ...last, reason: verdict.reason };
  }
  return { ok: false, attempt: args.retries, ...last };
}

const isMain = process.argv[1] && process.argv[1].endsWith("health-probe.mjs");
if (isMain) {
  let args;
  try {
    args = parseArgs(process.argv);
  } catch (err) {
    // 参数错误按文档退出 2、无栈：未捕获抛栈退出 1 会被 workflow 误判为健康告警
    console.error(`[health-probe] ${err.message}`);
    console.error(USAGE);
    process.exit(2);
  }
  if (args.help) {
    // --help 只打用法绝不探活（此前 help 标志被忽略，会真探生产站）
    console.log(USAGE);
    process.exit(0);
  }
  const result = await runProbe(args);
  const event = {
    event: result.ok ? "health_probe_ok" : "health_probe_failed",
    url: redactProbeUrl(args.url),
    attempts: result.attempt,
    httpStatus: result.httpStatus,
    reason: result.reason,
    expectedBuildSha: args.expectedBuildSha,
    actualBuildSha: typeof result.body?.build?.sha === "string" ? result.body.build.sha : null,
    latencyMs: result.latencyMs,
    at: new Date().toISOString(),
  };
  console.log(JSON.stringify(event));
  process.exit(result.ok ? 0 : 1);
}
