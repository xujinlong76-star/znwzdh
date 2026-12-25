#!/usr/bin/env node
/**
 * 分面预算 7 天 nginx access log 只读脱敏统计（W956 §1.2 → W981）
 *
 * 口径：
 *  - 只读解析 nginx combined/common access log（或运维导出的 JSONL POST body 样本），
 *    仅统计服务端返回 200 的合法请求的分面预算分位数与超阈计数；400 单独计数。
 *  - 五项预算与 packages/core/src/facets.ts 同源：键数、每键值数、键长、值长、
 *    JSON 长度（字符串形态取原始长度，对象/f_* 形态取 JSON.stringify 长度）。
 *  - 对比两档阈值：现行 20/200/50/100/500000 与 W887 §三建议收紧 8/50/32/64/64000。
 *  - **脱敏硬保证**：输出只有聚合数字与路由形态，绝不打印原始 URL、客户端 IP、
 *    请求体、参数值或任何 token/key/secret/Authorization 头；只读取 facets 与 f_* 参数，
 *    其他查询参数（含凭据）在解析前直接丢弃。无生产样本时输出 NO_PRODUCTION_SAMPLES，
 *    不编造分布数字。
 *
 * 用法：
 *   node scripts/collect-facet-log-stats.mjs --input /var/log/nginx/access.log \
 *     [--input /var/log/nginx/access.log.1] [--post-body-log /path/post-samples.jsonl] \
 *     [--json-out /tmp/facet-stats.json] [--max-lines 5000000]
 *   node scripts/collect-facet-log-stats.mjs   # 无样本 → NO_PRODUCTION_SAMPLES
 */
import { createReadStream, existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { resolve, join } from "node:path";

const CURRENT = { keys: 20, valuesPerKey: 200, keyLen: 50, valueLen: 100, jsonLen: 500_000 };
const TIGHTENED = { keys: 8, valuesPerKey: 50, keyLen: 32, valueLen: 64, jsonLen: 64_000 };
const CONTROLLED_KEYS = new Set([
  "pricing", "platform", "form", "language", "scene", "feature", "access", "lang",
]);
/** 在解析前即丢弃的敏感查询参数名（子串匹配，大小写不敏感）。 */
const SENSITIVE_PARAM_MARKERS = ["token", "key", "secret", "auth", "password", "session", "cookie", "credential"];
const TARGET_PREFIX = "/api/";
const TARGET_PATHS = new Set(["/api/search", "/api/sites", "/api/facets"]);

function parseArgs(argv) {
  const opts = { inputs: [], postBodyLogs: [], jsonOut: null, maxLines: 5_000_000 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") { opts.help = true; continue; }
    if (a === "--input" || a === "--post-body-log" || a === "--json-out" || a === "--max-lines") {
      const v = argv[++i];
      if (!v) throw new Error(`缺少 ${a} 的参数`);
      if (a === "--input") opts.inputs.push(v);
      else if (a === "--post-body-log") opts.postBodyLogs.push(v);
      else if (a === "--json-out") opts.jsonOut = resolve(v);
      else opts.maxLines = Number(v);
      continue;
    }
    throw new Error(`未知参数：${a}`);
  }
  if (!Number.isFinite(opts.maxLines) || opts.maxLines < 1) throw new Error("--max-lines 必须是正整数");
  return opts;
}

function expandInputs(paths) {
  const out = [];
  for (const p of paths) {
    if (!existsSync(p)) continue;
    const st = statSync(p);
    if (st.isDirectory()) {
      for (const name of readdirSync(p).sort()) {
        const full = join(p, name);
        if (statSync(full).isFile()) out.push(full);
      }
    } else if (st.isFile()) out.push(p);
  }
  return out;
}

/** 提取 nginx combined/common 的 status 与 request 字段；绝不返回原始行。 */
function parseNginxLine(line) {
  const m = /^\S+\s+\S+\s+\S+\s+\[[^\]]+\]\s+"([^"]*)"\s+(\d{3})\s+(\S+)/.exec(line);
  if (!m) return null;
  return { request: m[1], status: Number(m[2]) };
}

function parseRequestField(request) {
  const parts = request.trim().split(/\s+/);
  if (parts.length < 2) return null;
  const method = parts[0].toUpperCase();
  const target = parts[1];
  const qIdx = target.indexOf("?");
  const path = qIdx >= 0 ? target.slice(0, qIdx) : target;
  const query = qIdx >= 0 ? target.slice(qIdx + 1) : "";
  return { method, path, query };
}

/** 将 path 归一为路由形态（只留静态路由 ID，不回显任何客户端 ID/URL）。 */
function surfaceOf(method, path) {
  if (!path.startsWith(TARGET_PREFIX)) return null;
  let norm = path.split("?")[0];
  if (/^\/api\/v1\//.test(norm)) norm = "/api/" + norm.slice("/api/v1/".length);
  if (norm === "/api/search") return `${method} /api/search`;
  if (norm === "/api/facets") return `${method} /api/facets`;
  if (norm === "/api/sites") return `${method} /api/sites`;
  if (/^\/api\/sites\/[^/]+\/facets$/.test(norm)) return `${method} /api/sites/:id/facets`;
  if (/^\/api\/sites\/[^/]+$/.test(norm)) return `${method} /api/sites/:id`;
  return TARGET_PATHS.has(norm) ? `${method} ${norm}` : null;
}

function safeQueryParams(query) {
  const params = new URLSearchParams(query);
  const facetsCandidates = [];
  const historical = {};
  for (const [k, v] of params.entries()) {
    const lower = k.toLowerCase();
    if (SENSITIVE_PARAM_MARKERS.some((marker) => lower.includes(marker))) continue;
    if (lower === "facets") facetsCandidates.push({ raw: v, stringForm: true });
    else if (/^f_[a-z0-9_-]{1,64}$/i.test(k)) historical[k.slice(2)] = v;
  }
  return { facetsCandidates, historical };
}

function valuesOf(rawValue) {
  const arr = Array.isArray(rawValue)
    ? rawValue
    : typeof rawValue === "string"
      ? rawValue.split(",")
      : rawValue === null || rawValue === undefined
        ? []
        : [rawValue];
  return arr
    .filter((v) => typeof v === "string" || typeof v === "number")
    .map((v) => String(v).trim().toLowerCase())
    .filter(Boolean);
}

/** 从 facets 候选与历史 f_* 参数提取预算指标；解析失败返回 null。 */
function extractBudget(facetsCandidates, historical, postBodyFacets) {
  const parsedObjects = [];
  let stringJsonLen = 0;
  let parseErrors = 0;
  for (const c of facetsCandidates) {
    if (c.raw.length > 2_000_000) { parseErrors++; continue; }
    let obj;
    try {
      obj = JSON.parse(c.raw);
      if (typeof obj === "string") obj = JSON.parse(obj);
    } catch {
      parseErrors++;
      continue;
    }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) { parseErrors++; continue; }
    parsedObjects.push(obj);
    if (c.stringForm) stringJsonLen = Math.max(stringJsonLen, c.raw.length);
  }
  if (postBodyFacets && typeof postBodyFacets === "object" && !Array.isArray(postBodyFacets)) {
    parsedObjects.push(postBodyFacets);
  }
  const merged = {};
  for (const obj of parsedObjects) {
    for (const [k, v] of Object.entries(obj)) merged[k] = v;
  }
  for (const [k, v] of Object.entries(historical)) merged[k] = v;
  const entries = Object.entries(merged);
  if (entries.length === 0) return { metrics: null, parseErrors };
  let keys = entries.length;
  let valuesPerKey = 0;
  let keyLen = 0;
  let valueLen = 0;
  let uncontrolledKeys = 0;
  for (const [k, v] of entries) {
    const cleanKey = k.trim().toLowerCase();
    keyLen = Math.max(keyLen, cleanKey.length);
    if (!CONTROLLED_KEYS.has(cleanKey)) uncontrolledKeys++;
    const vals = valuesOf(v);
    valuesPerKey = Math.max(valuesPerKey, vals.length);
    for (const val of vals) valueLen = Math.max(valueLen, val.length);
  }
  const jsonLen = stringJsonLen || JSON.stringify(merged).length;
  return {
    metrics: { keys, valuesPerKey, keyLen, valueLen, jsonLen },
    uncontrolledKeys,
    parseErrors,
  };
}

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  const rank = Math.min(sorted.length, Math.max(1, Math.ceil((p / 100) * sorted.length)));
  return sorted[rank - 1];
}

function summary(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    count: sorted.length,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted.length ? sorted[sorted.length - 1] : null,
  };
}

function emptySurface() {
  const budgets = {};
  for (const k of Object.keys(CURRENT)) budgets[k] = [];
  return { status200: 0, status400: 0, facetRequests200: 0, uncontrolledKeyRequests200: 0, parseErrors: 0, budgets };
}

async function* lineStream(file, maxLines) {
  const rl = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
  let n = 0;
  try {
    for await (const line of rl) {
      if (++n > maxLines) break;
      yield line;
    }
  } finally {
    rl.close();
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log("用法：node scripts/collect-facet-log-stats.mjs [--input <log|dir> ...] [--post-body-log <jsonl> ...] [--json-out <path>] [--max-lines N]");
    return;
  }
  const inputs = expandInputs(opts.inputs);
  const postInputs = expandInputs(opts.postBodyLogs);
  if (inputs.length === 0 && postInputs.length === 0) {
    console.log(JSON.stringify({
      status: "NO_PRODUCTION_SAMPLES",
      note: "无生产样本、待运维采集；未编造任何流量分布数字。按 deliverables/security/分面预算7天取数操作说明-1225.md 采集 7 天 nginx access log 后以 --input 传入。",
      redaction: { rawUrlsPrinted: false, credentialParamsStripped: true, keyNamesPrinted: false },
    }, null, 2));
    return;
  }

  const surfaces = new Map();
  const getSurface = (key) => {
    if (!surfaces.has(key)) surfaces.set(key, emptySurface());
    return surfaces.get(key);
  };
  let linesRead = 0;
  let matchedRequests = 0;

  for (const file of inputs) {
    for await (const line of lineStream(file, opts.maxLines)) {
      linesRead++;
      const parsed = parseNginxLine(line);
      if (!parsed) continue;
      const req = parseRequestField(parsed.request);
      if (!req) continue;
      const surface = surfaceOf(req.method, req.path);
      if (!surface) continue;
      matchedRequests++;
      const bucket = getSurface(surface);
      if (parsed.status === 400) { bucket.status400++; continue; }
      if (parsed.status !== 200) continue;
      bucket.status200++;
      const { facetsCandidates, historical } = safeQueryParams(req.query);
      const { metrics, uncontrolledKeys, parseErrors } = extractBudget(facetsCandidates, historical, null);
      bucket.parseErrors += parseErrors;
      if (!metrics) continue;
      bucket.facetRequests200++;
      if (uncontrolledKeys > 0) bucket.uncontrolledKeyRequests200++;
      for (const [k, v] of Object.entries(metrics)) bucket.budgets[k].push(v);
    }
  }

  // JSONL POST body 样本：{ "status": 200, "path": "/api/search", "body": { "facets": {...} } }
  for (const file of postInputs) {
    for await (const line of lineStream(file, opts.maxLines)) {
      linesRead++;
      let rec;
      try { rec = JSON.parse(line); } catch { continue; }
      const surface = surfaceOf(String(rec.method || "POST").toUpperCase(), String(rec.path || ""));
      if (!surface) continue;
      matchedRequests++;
      const bucket = getSurface(surface);
      if (Number(rec.status) === 400) { bucket.status400++; continue; }
      if (Number(rec.status) !== 200) continue;
      bucket.status200++;
      const body = rec.body && typeof rec.body === "object" ? rec.body : {};
      const { facetsCandidates, historical } = safeQueryParams(String(rec.query || ""));
      const facetsObj = body.facets && typeof body.facets === "object" && !Array.isArray(body.facets)
        ? body.facets
        : null;
      const { metrics, uncontrolledKeys } = extractBudget(facetsCandidates, historical, facetsObj);
      if (!metrics) continue;
      bucket.facetRequests200++;
      if (uncontrolledKeys > 0) bucket.uncontrolledKeyRequests200++;
      for (const [k, v] of Object.entries(metrics)) bucket.budgets[k].push(v);
    }
  }

  const reportSurfaces = {};
  const overall = emptySurface();
  for (const [name, b] of [...surfaces.entries()].sort()) {
    const budgets = {};
    for (const [k, vals] of Object.entries(b.budgets)) {
      budgets[k] = {
        ...summary(vals),
        exceedTightened: vals.filter((v) => v > TIGHTENED[k]).length,
        exceedCurrent: vals.filter((v) => v > CURRENT[k]).length,
      };
      overall.budgets[k].push(...vals);
    }
    reportSurfaces[name] = {
      status200: b.status200,
      status400: b.status400,
      facetRequests200: b.facetRequests200,
      uncontrolledKeyRequests200: b.uncontrolledKeyRequests200,
      parseErrors: b.parseErrors,
      budgets,
    };
    overall.status200 += b.status200;
    overall.status400 += b.status400;
    overall.facetRequests200 += b.facetRequests200;
    overall.uncontrolledKeyRequests200 += b.uncontrolledKeyRequests200;
    overall.parseErrors += b.parseErrors;
  }
  const overallBudgets = {};
  for (const [k, vals] of Object.entries(overall.budgets)) {
    overallBudgets[k] = {
      ...summary(vals),
      exceedTightened: vals.filter((v) => v > TIGHTENED[k]).length,
      exceedCurrent: vals.filter((v) => v > CURRENT[k]).length,
    };
  }
  const result = {
    status: "OK",
    generatedAt: new Date().toISOString(),
    inputCount: inputs.length + postInputs.length,
    linesRead,
    matchedRequests,
    status200: overall.status200,
    status400: overall.status400,
    facetRequests200: overall.facetRequests200,
    uncontrolledKeyRequests200: overall.uncontrolledKeyRequests200,
    thresholds: { current: CURRENT, tightened: TIGHTENED },
    note: "status200 的 exceedTightened 即合法请求被收紧阈值误杀的上界估计；管理/写入面（PUT /api/sites/:id/facets 与带管理身份的 GET /api/sites）需结合身份日志确认零合法超阈。",
    overallBudgets,
    surfaces: reportSurfaces,
    redaction: {
      rawUrlsPrinted: false,
      clientIpsPrinted: false,
      credentialParamsStripped: true,
      keyNamesPrinted: false,
      valuesPrinted: false,
    },
  };
  const text = JSON.stringify(result, null, 2);
  console.log(text);
  if (opts.jsonOut) writeFileSync(opts.jsonOut, text, "utf8");
}

main().catch((err) => {
  console.error("[collect-facet-log-stats] 参数或读取错误：" + (err?.message ?? String(err)));
  process.exit(2);
});
