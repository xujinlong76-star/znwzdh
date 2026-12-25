#!/usr/bin/env node
/**
 * sitemap 分片部署前只读检查 + NAVHUB_SITE_URL 配置核查（#W904）。
 *
 * 全部匿名 GET / 本地只读样本，不登录、不写生产、不触发部署/CI、不打印任何凭证。
 * 依据 main 898b606c 的 sitemap 实现：
 *   - apps/web-overlay/src/app/sitemap.xml/route.ts：只认 configuredSiteOrigin()（NAVHUB_SITE_URL），
 *     缺配置或取数失败回 503，不缓存不完整 index。
 *   - apps/web-overlay/src/app/sitemap/[shard]/route.ts：片名 ^[a-z0-9][a-z0-9-]*$，
 *     core/taxonomy s-maxage=300，其余 3600。
 *   - apps/web-overlay/src/lib/seo/sitemap-shards.ts：MAX_SHARD_ENTRIES=1000，
 *     族 core / sites-{rootSlug} / taxonomy / plugins（超限按哈希分桶再顺序切分）。
 *   - apps/web-overlay/src/lib/seo/sitemap-server.ts：sites 必须 status=active；
 *     无中枢构建期仅产 core 静态占位（~69 loc 级降级特征）；运行期失败抛错回 503 /
 *     last-good 快照（18s deadline，见 sitemap-deadline.ts）。
 *
 * 用法：
 *   node scripts/sitemap-precheck.mjs --check
 *   node scripts/sitemap-precheck.mjs --check --base=https://www.58q8.com --apex=https://58q8.com
 *   node scripts/sitemap-precheck.mjs --check --min-shards=2 --min-loc=100 --json
 *   node scripts/sitemap-precheck.mjs --check --offline --index-file=<index.xml> --shard-dir=<dir>
 *
 * 退出码语义：
 *   0 = PASS（配置口径、域名跳转、index/子片数量、loc 下限与站点/分类覆盖全通过）
 *   1 = DEGRADED / FAIL（500/503/0B/旧单文件/69 loc 静态占位/覆盖不足/破 1000 上限/口径不符）
 *   2 = 参数错误、离线样本不可读或网络层无法判定（不把网络抖动误报成代码失败）
 */

import { readFileSync, existsSync } from "node:fs";
import { resolve, basename } from "node:path";

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--") && !a.includes("=")));
const valueOf = (name) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};
const numOf = (name, fallback) => {
  const n = Number(valueOf(name));
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
};

const MAX_SHARD_ENTRIES = 1000;
const MIN_SHARDS = numOf("min-shards", 2);
const MIN_LOC = numOf("min-loc", 100);
const MIN_SITE_LOCS = numOf("min-site-locs", 100);
const MIN_CATEGORY_LOCS = numOf("min-category-locs", 10);
const DEGRADED_LOC_THRESHOLD = numOf("degraded-loc-threshold", 69);
const TIMEOUT_MS = numOf("timeout-ms", 30_000);

const checks = [];
const add = (id, level, detail) => checks.push({ id, level, detail });

/** 输出任何字符串前都过这道闸：绝不回显 URL 中的 userinfo / token / 密钥。 */
function safeText(value) {
  return String(value ?? "")
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s?@]+@/gi, "$1***REDACTED***@")
    .replace(/(?:\?|&)(?:token|key|secret|password|auth)=[^&\s]+/gi, "$1$2=***REDACTED***");
}

/** 纯 origin 校验：https、无路径/query/hash、无 userinfo/凭证。 */
function parseOrigin(raw, name) {
  const value = String(raw ?? "").trim();
  if (!value) return { ok: false, reason: `${name} 为空` };
  if (/@/.test(value)) return { ok: false, reason: `${name} 含 userinfo/凭证（已脱敏，禁止写入配置）` };
  let url;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, reason: `${name} 不是合法 URL` };
  }
  if (!/^https?:$/.test(url.protocol)) return { ok: false, reason: `${name} 协议不是 http(s)` };
  if (url.pathname !== "/" && url.pathname !== "") return { ok: false, reason: `${name} 必须是纯 origin（不带路径）` };
  if (url.search || url.hash || url.username || url.password) {
    return { ok: false, reason: `${name} 必须是纯 origin（不带 query/hash/凭证）` };
  }
  return { ok: true, origin: url.origin, host: url.host.toLowerCase() };
}

function extractLoc(xml) {
  const out = [];
  for (const m of String(xml ?? "").matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)) out.push(m[1]);
  return out;
}

function sameHost(url, host) {
  try {
    return new URL(url).host.toLowerCase() === host;
  } catch {
    return false;
  }
}

/** 离线只读样本：不发起任何网络请求。 */
async function readOffline(indexFile, shardDir) {
  if (!indexFile || !existsSync(indexFile)) {
    console.error("✖ --offline 需要存在的 --index-file=<path>");
    process.exit(2);
  }
  const indexXml = readFileSync(indexFile, "utf8");
  if (!/<sitemapindex[\s>]/i.test(indexXml)) {
    const kind = /<urlset[\s>]/i.test(indexXml) ? "urlset 单文件（旧版/降级回退，如 69 loc 静态占位）" : "非 sitemap XML";
    add("sitemap-index-format", "degraded", `离线样本返回 ${kind}，非分片 index`);
    return null;
  }
  const locs = extractLoc(indexXml);
  const shards = [];
  for (const loc of locs) {
    const name = basename(loc).replace(/\.xml$/, "");
    const p = resolve(shardDir || ".", `${name}.xml`);
    if (!existsSync(p)) {
      add("offline-shard", "fail", `缺少离线子片样本 ${safeText(name)}.xml`);
      continue;
    }
    shards.push({ name, xml: readFileSync(p, "utf8"), source: loc });
  }
  return { indexStatus: 200, indexXml, indexBytes: Buffer.byteLength(indexXml), shards };
}

/** 在线只读 GET：redirect=manual 用于 apex，其余默认 follow；单次瞬时抖动重试 1 次。 */
async function get(url, { redirect = "follow" } = {}) {
  let lastError;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await fetch(url, {
        redirect,
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { "user-agent": "znwzdh-sitemap-precheck/1.0 (readonly)" },
      });
      const body = await res.text();
      return {
        status: res.status,
        location: res.headers.get("location"),
        contentType: res.headers.get("content-type"),
        cacheControl: res.headers.get("cache-control"),
        body,
        bytes: Buffer.byteLength(body),
      };
    } catch (err) {
      lastError = err;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw lastError;
}

async function main() {
  if (!flags.has("--check")) {
    console.error("用法：node scripts/sitemap-precheck.mjs --check [--base=<origin>] [--offline --index-file=<path> --shard-dir=<dir>]");
    process.exit(2);
  }

  const rawBase = valueOf("base") ?? process.env.NAVHUB_SITE_URL ?? "https://www.58q8.com";
  const rawApex = valueOf("apex") ?? "https://58q8.com";
  const base = parseOrigin(rawBase, "NAVHUB_SITE_URL/--base");
  const apex = parseOrigin(rawApex, "--apex");
  if (!base.ok) {
    add("origin-config", "fail", safeText(base.reason));
    return finish();
  }
  if (!apex.ok) {
    add("apex-config", "fail", safeText(apex.reason));
    return finish();
  }
  add("origin-config", "pass", `纯 origin 口径合法（host=${base.host}，无路径/query/凭证）`);
  if (!flags.has("--offline")) {
    add("origin-canonical", base.host === "www.58q8.com" ? "pass" : "warn",
      `生产规范主域为 www.58q8.com，当前 ${base.host}${base.host === "www.58q8.com" ? "" : "（非生产主域）"}`);
  }

  let sample;
  if (flags.has("--offline")) {
    add("mode", "pass", "OFFLINE 只读样本（未发起网络请求）");
    sample = await readOffline(valueOf("index-file"), valueOf("shard-dir"));
    if (!sample) return finish();
  } else {
    // apex 301 → base 200（手动跟随，只看 Location 的 host，不回显原文）
    let apexCheck;
    try {
      apexCheck = await get(`${apex.origin}/?sitemap-precheck=1`, { redirect: "manual" });
    } catch (err) {
      add("network", "unknown", `apex 不可达：${safeText(err?.message ?? err)}`);
      return finish();
    }
    const locHost = (() => {
      try { return new URL(apexCheck.location || "").host.toLowerCase(); } catch { return ""; }
    })();
    const apexOk = (apexCheck.status === 301 || apexCheck.status === 308) && locHost === base.host;
    add("apex-redirect", apexOk ? "pass" : "fail",
      `apex HTTP ${apexCheck.status} → ${apexCheck.location ? `host=${locHost}` : "无 Location"}（期望 301/308 → ${base.host}）`);

    // 三项独立容错：首页慢/抖动不掩盖 sitemap 的真实判定。
    let home = null;
    let robotsRes = null;
    let indexRes = null;
    try { home = await get(`${base.origin}/`); }
    catch (err) { add("home-status", "unknown", `首页不可达：${safeText(err?.message ?? err)}`); }
    try { robotsRes = await get(`${base.origin}/robots.txt`); }
    catch (err) { add("robots-sitemap", "unknown", `robots.txt 不可达：${safeText(err?.message ?? err)}`); }
    try { indexRes = await get(`${base.origin}/sitemap.xml`, { redirect: "manual" }); }
    catch (err) { add("sitemap-index-status", "unknown", `sitemap.xml 不可达：${safeText(err?.message ?? err)}`); return finish(); }

    if (home) add("home-status", home.status === 200 ? "pass" : "fail", `首页 HTTP ${home.status}，${home.bytes}B`);
    if (robotsRes) {
      if (robotsRes.status === 200) {
        const declared = [...robotsRes.body.matchAll(/^\s*Sitemap:\s*(\S+)/gim)].map((m) => m[1]);
        const mainDeclared = declared.filter((u) => /\/sitemap\.xml$/i.test(u));
        add("robots-sitemap", mainDeclared.some((u) => u === `${base.origin}/sitemap.xml`) ? "pass" : "warn",
          `robots.txt 200，声明 ${declared.length} 条 Sitemap（主 sitemap ${mainDeclared.length} 条）`);
      } else {
        add("robots-sitemap", "warn", `robots.txt HTTP ${robotsRes.status}`);
      }
    }

    // index 响应判定：500 / 503 / 0B / urlset 都属降级
    if (indexRes.status !== 200 || indexRes.bytes === 0) {
      add("sitemap-index-status", "degraded",
        `sitemap.xml HTTP ${indexRes.status}，${indexRes.bytes}B（500/0B=冷生成失败；503=origin 缺失或取数失败刻意不缓存不完整版）`);
      return finish();
    }
    if (!/<sitemapindex[\s>]/i.test(indexRes.body)) {
      const kind = /<urlset[\s>]/i.test(indexRes.body) ? "urlset 单文件（旧版/降级回退）" : "非 sitemap XML";
      add("sitemap-index-format", "degraded", `sitemap.xml 返回 ${kind}，非分片 index`);
      return finish();
    }
    sample = {
      indexStatus: indexRes.status,
      indexBytes: indexRes.bytes,
      indexXml: indexRes.body,
      shards: [],
    };
    add("sitemap-index-status", "pass", `sitemap.xml HTTP 200，${indexRes.bytes}B，sitemapindex，CC=${safeText(indexRes.cacheControl || "-")}`);
  }

  // index 子片清单
  const indexLocs = extractLoc(sample.indexXml);
  const badHost = indexLocs.filter((u) => !sameHost(u, base.host));
  const badName = indexLocs.filter((u) => !/^([a-z0-9][a-z0-9-]*)\.xml$/i.test(basename(u)));
  const duplicates = indexLocs.length - new Set(indexLocs).size;
  const minShardsOk = indexLocs.length >= MIN_SHARDS;
  add("shard-count", minShardsOk ? "pass" : "degraded",
    `index 子片 ${indexLocs.length} 个（下限 ${MIN_SHARDS}；≤1 片属构建期静态占位降级）`);
  add("shard-host", badHost.length === 0 ? "pass" : "fail",
    `index 子片同 host=${base.host}：异 host ${badHost.length} 条`);
  add("shard-name", badName.length === 0 && duplicates === 0 ? "pass" : "fail",
    `片名合规且无重复（非法 ${badName.length}，重复 ${duplicates}）`);

  // 在线模式按需抓子片；离线模式用样本目录
  const shardResults = [];
  if (flags.has("--offline")) {
    for (const s of sample.shards) {
      shardResults.push({ name: s.name, status: 200, bytes: Buffer.byteLength(s.xml), xml: s.xml });
    }
  } else {
    for (const loc of indexLocs) {
      const name = basename(loc).replace(/\.xml$/, "");
      try {
        const r = await get(loc, { redirect: "manual" });
        shardResults.push({ name, status: r.status, bytes: r.bytes, xml: r.body });
      } catch (err) {
        shardResults.push({ name, status: 0, bytes: 0, xml: "", error: safeText(err?.message ?? err) });
      }
    }
  }

  const allLocs = [];
  const families = new Set();
  let shardErrors = 0;
  for (const s of shardResults) {
    families.add(s.name.replace(/-\d+(?:-\d+)?$/, ""));
    if (s.status !== 200 || s.bytes === 0 || !/<urlset[\s>]/i.test(s.xml)) {
      shardErrors += 1;
      add(`shard:${s.name}`, "degraded", `子片 HTTP ${s.status}，${s.bytes}B，非 urlset${s.error ? `（${s.error}）` : ""}`);
      continue;
    }
    const locs = extractLoc(s.xml);
    const foreign = locs.filter((u) => !sameHost(u, base.host));
    const over = locs.length > MAX_SHARD_ENTRIES;
    allLocs.push(...locs);
    add(`shard:${s.name}`, over || foreign.length ? "fail" : "pass",
      `HTTP 200，${s.bytes}B，${locs.length} loc（≤${MAX_SHARD_ENTRIES}），异 host ${foreign.length}`);
  }

  const uniqueLocs = new Set(allLocs);
  const totalLocs = uniqueLocs.size;
  const siteLocs = [...uniqueLocs].filter((u) => /\/site\/[^/?#]+/.test(u)).length;
  const categoryLocs = [...uniqueLocs].filter((u) => /\/category\/[^/?#]+/.test(u)).length;
  const hasCore = shardResults.some((s) => s.name === "core");
  const hasTaxonomy = shardResults.some((s) => s.name === "taxonomy" || s.name.startsWith("taxonomy-"));
  const hasSites = shardResults.some((s) => s.name.startsWith("sites-"));

  add("loc-total", totalLocs >= MIN_LOC && totalLocs > DEGRADED_LOC_THRESHOLD ? "pass" : "degraded",
    `去重后总 loc=${totalLocs}（下限 ${MIN_LOC}，降级阈值 ≤${DEGRADED_LOC_THRESHOLD}）`);
  add("shard-families", hasCore && hasTaxonomy && hasSites ? "pass" : "degraded",
    `core=${hasCore} taxonomy=${hasTaxonomy} sites-*=${hasSites}（族数 ${families.size}；缺族属静态占位降级）`);
  add("site-coverage", siteLocs >= MIN_SITE_LOCS ? "pass" : "degraded",
    `/site/ 详情 loc=${siteLocs}（下限 ${MIN_SITE_LOCS}；仅靠静态页会低于此值）`);
  add("category-coverage", categoryLocs >= MIN_CATEGORY_LOCS ? "pass" : "degraded",
    `/category/ 分类 loc=${categoryLocs}（下限 ${MIN_CATEGORY_LOCS}；分类门槛见 MIN_SITES_FOR_CATEGORY_INDEX）`);
  add("shard-errors", shardErrors === 0 ? "pass" : "degraded", `失败子片 ${shardErrors} 个`);

  return finish();
}

function finish() {
  const fail = checks.filter((c) => c.level === "fail").length;
  const degraded = checks.filter((c) => c.level === "degraded").length;
  const unknown = checks.filter((c) => c.level === "unknown").length;
  const verdict = unknown > 0 ? "UNKNOWN" : fail > 0 ? "FAIL" : degraded > 0 ? "DEGRADED" : "PASS";
  const exitCode = unknown > 0 ? 2 : fail > 0 || degraded > 0 ? 1 : 0;

  if (flags.has("--json")) {
    console.log(JSON.stringify({
      verdict,
      exitCode,
      counts: { fail, degraded, unknown, pass: checks.filter((c) => c.level === "pass").length },
      checks,
    }, null, 2));
  } else {
    for (const c of checks) {
      const mark = c.level === "pass" ? "✓" : c.level === "warn" ? "⚠" : c.level === "unknown" ? "?" : "✖";
      console.log(`${mark} [${c.id}] ${safeText(c.detail)}`);
    }
    console.log(`\nVERDICT=${verdict} EXIT=${exitCode}（fail=${fail}, degraded=${degraded}, unknown=${unknown}）`);
  }
  process.exit(exitCode);
}

main().catch((err) => {
  console.error(`✖ 网络层无法判定：${safeText(err?.message ?? err)}`);
  process.exit(2);
});
