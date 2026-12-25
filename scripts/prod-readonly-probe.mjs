#!/usr/bin/env node
/**
 * 生产只读巡检探针（#W987）：纯 Node 原生只读 GET，不触碰生产配置/服务器/数据库。
 *
 * 覆盖两个生产域名 × 7 条核心路由：
 *   www.58q8.com（主域）、www.shanyanghu.com
 *   /、/api/health、/api/health?strict=1、/sitemap.xml、/feed.xml、/brief、/drama
 *
 * 输出：状态码 / 字节 / 耗时 / 脱敏判定（PASS | DEGRADED | UNKNOWN）。
 * 对不可达或 5xx 一律如实标 DEGRADED，绝不宣称已修复；不打印任何密钥/Token/.env 内容，
 * URL 中 userinfo / 敏感 query 一律由 safeText() 脱敏。
 *
 * 用法：
 *   node scripts/prod-readonly-probe.mjs
 *   node scripts/prod-readonly-probe.mjs --json
 *   node scripts/prod-readonly-probe.mjs --timeout-ms=15000
 *   node scripts/prod-readonly-probe.mjs --site=https://www.58q8.com
 *
 * 退出码：0 = PASS（全部 200 且无降级标识）；1 = DEGRADED（不可达 / 4xx / 5xx / 降级标识）；
 *         2 = 参数错误。
 */
const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--") && !a.includes("=")));
const valueOf = (name) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};
const jsonOut = flags.has("--json");
const timeoutMs = Math.min(120_000, Math.max(1_000, Number(valueOf("timeout-ms")) || 20_000));

const DEFAULT_SITES = ["https://www.58q8.com", "https://www.shanyanghu.com"];
const ROUTES = [
  "/",
  "/api/health",
  "/api/health?strict=1",
  "/sitemap.xml",
  "/feed.xml",
  "/brief",
  "/drama",
];
const SENSITIVE_QUERY = /(?:token|key|secret|password|auth|credential)/i;

/** 输出任何字符串前过这道闸：绝不回显 URL 凭证或敏感参数值。 */
function safeText(value) {
  return String(value ?? "")
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s?@]+@/gi, "$1***REDACTED***@")
    .replace(/([?&])([^=&]+?)=(?:(?!&|#)\S+)/gi, (m, sep, key) =>
      SENSITIVE_QUERY.test(key) ? `${sep}${key}=***REDACTED***` : m);
}

/** 规范 origin 校验：纯 http(s) origin、无 userinfo/凭证/路径。 */
function parseSite(raw) {
  const value = String(raw ?? "").trim();
  if (/@/.test(value)) return { ok: false, reason: "含 userinfo/凭证（已脱敏，禁止）" };
  let url;
  try { url = new URL(value); } catch { return { ok: false, reason: "不是合法 URL" }; }
  if (!/^https?:$/.test(url.protocol)) return { ok: false, reason: "协议不是 http(s)" };
  if ((url.pathname && url.pathname !== "/") || url.search || url.hash || url.username || url.password) {
    return { ok: false, reason: "必须是纯 origin（无路径/query/凭证）" };
  }
  return { ok: true, origin: url.origin, host: url.host.toLowerCase() };
}

function verdictOf(path, status, bytes, body) {
  const reasons = [];
  if (status === 0) reasons.push("网络不可达/超时（DEGRADED，不宣称已修复）");
  else if (status >= 500) reasons.push(`HTTP ${status}（5xx，DEGRADED）`);
  else if (status >= 400) reasons.push(`HTTP ${status}（4xx，DEGRADED）`);
  else if (status !== 200) reasons.push(`HTTP ${status}（非 200，DEGRADED）`);
  if (bytes === 0) reasons.push("0 字节响应");

  if (status === 200 && bytes > 0) {
    const head = body.slice(0, 4096);
    if (/degradedCatalog\s*[:=]\s*true|降级横幅|数据降级/i.test(head)) {
      reasons.push("HTML 含降级标识（degradedCatalog=true / 降级横幅）");
    }
    if (path === "/api/health" || path === "/api/health?strict=1") {
      try {
        const j = JSON.parse(body);
        if (j && j.ok === false) reasons.push("health.ok=false");
        if (j && Array.isArray(j.warnings) && j.warnings.length > 0) {
          reasons.push(`health.warnings=${j.warnings.length}（仅提示）`);
        }
      } catch {
        reasons.push("health 响应非 JSON");
      }
    }
    if (path === "/sitemap.xml" && !/<(?:sitemapindex|urlset)[\s>]/i.test(body)) {
      reasons.push("sitemap.xml 非 sitemapindex/urlset");
    }
    if (path === "/feed.xml" && !/<(?:feed|rss)[\s>]/i.test(body)) {
      reasons.push("feed.xml 非 RSS/Atom");
    }
  }
  // health.warnings 单列提示，不单独构成降级
  const hard = reasons.filter((r) => !r.includes("仅提示"));
  return { verdict: hard.length === 0 ? "PASS" : "DEGRADED", reasons };
}

async function get(url) {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method: "GET",
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { "user-agent": "znwzdh-prod-readonly-probe/1.0 (readonly)" },
    });
    const body = await res.text();
    return {
      status: res.status,
      bytes: Buffer.byteLength(body),
      ms: Date.now() - started,
      body,
      location: res.headers.get("location"),
    };
  } catch (err) {
    return {
      status: 0,
      bytes: 0,
      ms: Date.now() - started,
      body: "",
      error: safeText(err?.message ?? err),
    };
  }
}

async function main() {
  const rawSites = valueOf("site") ? [valueOf("site")] : DEFAULT_SITES;
  const sites = rawSites.map(parseSite);
  const bad = sites.find((s) => !s.ok);
  if (bad) {
    console.error(`✖ 非法站点 origin：${safeText(bad.reason)}`);
    process.exit(2);
  }

  const results = [];
  const checks = [];
  for (const site of sites) {
    for (const path of ROUTES) {
      const url = `${site.origin}${path}`;
      const r = await get(url);
      const v = verdictOf(path, r.status, r.bytes, r.body);
      const row = {
        site: site.host,
        path,
        status: r.status,
        bytes: r.bytes,
        ms: r.ms,
        verdict: v.verdict,
        reasons: v.reasons,
        ...(r.error ? { error: r.error } : {}),
      };
      results.push(row);
      checks.push(row);
    }
  }

  const pass = results.filter((r) => r.verdict === "PASS").length;
  const degraded = results.filter((r) => r.verdict === "DEGRADED").length;
  const overall = degraded > 0 ? "DEGRADED" : "PASS";
  const exitCode = degraded > 0 ? 1 : 0;

  const report = {
    overall,
    exitCode,
    checkedAt: new Date().toISOString(),
    timeoutMs,
    counts: { total: results.length, pass, degraded },
    results,
  };
  if (jsonOut) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log("=== 生产只读巡检（纯 GET，不触碰生产配置/服务器/数据库）===");
    for (const r of results) {
      const mark = r.verdict === "PASS" ? "✓" : "✖";
      console.log(`${mark} [${r.site}${r.path}] HTTP=${r.status} BYTES=${r.bytes} MS=${r.ms} VERDICT=${r.verdict}` +
        (r.reasons.length ? ` | ${safeText(r.reasons.join("；"))}` : ""));
    }
    console.log(`\nOVERALL=${overall} EXIT=${exitCode}（pass=${pass}, degraded=${degraded}, total=${results.length}）`);
    console.log("说明：DEGRADED 仅表示本次只读探测的现网状态，不构成修复宣称。");
  }
  process.exit(exitCode);
}

main().catch((err) => {
  console.error(`✖ 参数/运行错误：${safeText(err?.message ?? err)}`);
  process.exit(2);
});
