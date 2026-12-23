#!/usr/bin/env node
/**
 * 部署后收录验收（只读）：重部署后跑一条命令，核对「新版本真的上线了、
 * 收录回路口径没被部署改坏」。全部匿名 GET，不登录、不推送、不提交、
 * 不需要任何密钥；站长验证 meta 与 IndexNow key 只报有无/格式，不回显值。
 *
 * 用法：
 *   node scripts/seo-postdeploy-check.mjs
 *   node scripts/seo-postdeploy-check.mjs --expect-build-sha=<main 的 SHA>
 *   node scripts/seo-postdeploy-check.mjs --base=https://www.58q8.com --json
 *   node scripts/seo-postdeploy-check.mjs --skip-videos   # 跳过 7MB+ 的 videos sitemap
 *
 * 与 scripts/seo-audit.mjs 的分工：seo-audit 查页面级收录底线
 * （抽样 sitemap 页的 title/OG/JSON-LD），本脚本查部署身份与回路
 * （apex 跳转、build SHA、canonical/og 同源、robots 双 sitemap、
 * sitemap 同 host 与规模、/search noindex、验证 meta/GA 有无、
 * IndexNow key 路由、llms.txt、软 404）。部署后两个都跑。
 *
 * 退出码：0 = 硬项全过（可带警告）；1 = 有硬项失败；
 * 2 = 网络层无法判定（重试后仍抓不到，不把抖动误判成部署失败）。
 */

import {
  analyzeSitemap,
  evaluateApexRedirect,
  evaluateCanonical,
  evaluateHealth,
  evaluateIndexNowKeyRoute,
  evaluateOgUrl,
  extractHeadSignals,
  hasNoindex,
  normalizeOrigin,
  parseRobots,
  parseSitemapIndex,
  SITEMAP_MAX_BYTES,
  summarize,
  VERIFICATION_METAS,
} from "./lib/seo-postdeploy-check.mjs";

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--") && !a.includes("=")));
const valueOf = (name) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};

const base = normalizeOrigin(valueOf("base") ?? process.env.NAVHUB_SITE_URL ?? "https://www.58q8.com");
const apex = normalizeOrigin(valueOf("apex") ?? "https://58q8.com");
const expectBuildSha = valueOf("expect-build-sha");
const jsonOut = flags.has("--json");
const skipVideos = flags.has("--skip-videos");
const timeoutMs = Math.min(120_000, Math.max(1_000, Number(valueOf("timeout-ms") ?? 20_000) || 20_000));
const minSitemapUrls = Math.max(1, Number(valueOf("min-sitemap-urls") ?? 100) || 100);

if (!base) {
  console.error("✖ --base 必须是合法 http(s) origin");
  process.exit(2);
}
if (expectBuildSha && !/^[0-9a-f]{7,40}$/i.test(expectBuildSha)) {
  console.error("✖ --expect-build-sha 必须是 7–40 位十六进制 SHA");
  process.exit(2);
}

const checks = [];
const add = (name, level, detail) => checks.push({ name, level, detail });

/** 只读 GET：手动跟随由调用方决定；网络错误重试 2 次后抛给上层判 exit 2 */
async function get(url, { redirect = "follow" } = {}) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const started = Date.now();
      const res = await fetch(url, {
        redirect,
        signal: AbortSignal.timeout(timeoutMs),
        headers: { "user-agent": "znwzdh-seo-postdeploy-check/1.0" },
      });
      const body = await res.text();
      return { status: res.status, headers: res.headers, body, ms: Date.now() - started };
    } catch (err) {
      lastError = err;
      if (attempt < 2) await new Promise((r) => setTimeout(r, 1_000 * (attempt + 1)));
    }
  }
  throw lastError;
}

async function main() {
  // 1) apex → www 单跳永久跳转，保 path+query
  if (apex && apex !== base) {
    const probePath = "/?postdeploy-check=1";
    const res = await get(`${apex}${probePath}`, { redirect: "manual" });
    const verdict = evaluateApexRedirect({
      status: res.status,
      location: res.headers.get("location"),
      requestPath: probePath,
      expectedOrigin: base,
    });
    add("apex-redirect", verdict.ok ? "pass" : "fail", verdict.detail);
  }

  // 2) 首页：200、canonical 同源、og:url 同源（warn）、验证 meta/GA 有无（warn）
  const home = await get(`${base}/`);
  const homeBytes = Buffer.byteLength(home.body);
  add("home-status", home.status === 200 ? "pass" : "fail", `首页 ${home.status}，${homeBytes}B，${home.ms}ms`);
  if (homeBytes > 1024 * 1024) {
    add("home-payload", "warn", `首页 HTML ${homeBytes}B 超过 1MB，载荷预算需复核`);
  }
  const signals = extractHeadSignals(home.body);
  const canonical = evaluateCanonical(signals.canonicals, base);
  add("home-canonical", canonical.ok ? "pass" : "fail", canonical.detail);
  const og = evaluateOgUrl(signals.ogUrl, base);
  add("home-og-url", og.ok ? "pass" : "warn", og.detail);
  if (hasNoindex(signals.robotsMeta) || hasNoindex(home.headers.get("x-robots-tag"))) {
    add("home-indexable", "fail", "首页带 noindex，部署把首页关出索引了");
  } else {
    add("home-indexable", "pass", "首页无 noindex");
  }
  const present = VERIFICATION_METAS.filter((name) => signals.verification[name]);
  const absent = VERIFICATION_METAS.filter((name) => !signals.verification[name]);
  add(
    "verification-meta",
    absent.length === 0 ? "pass" : "warn",
    `站长验证 meta 已配置 ${present.length}/${VERIFICATION_METAS.length}` +
      (absent.length ? `，缺 ${absent.join(", ")}（DNS/文件验证是合法替代，缺 meta 不等于未验证）` : ""),
  );
  add("ga", signals.gaPresent ? "pass" : "warn", signals.gaPresent ? "GA 标签存在" : "首页未见 GA 标签（GTM/同意模式下原始 HTML 可能没有，仅提示）");

  // 3) health 与部署版本
  const healthRes = await get(`${base}/api/health`);
  let healthBody = null;
  try {
    healthBody = JSON.parse(healthRes.body);
  } catch {
    healthBody = null;
  }
  const health = evaluateHealth(healthRes.status === 200 ? healthBody : null, expectBuildSha);
  add("health-build", health.ok ? (expectBuildSha ? "pass" : "warn") : "fail", health.detail);

  // 4) robots.txt：不全站封禁 + 双 sitemap 同源声明
  const robotsRes = await get(`${base}/robots.txt`);
  const robots = parseRobots(robotsRes.body);
  if (robotsRes.status !== 200) {
    add("robots", "fail", `robots.txt 返回 ${robotsRes.status}`);
  } else if (robots.disallowsAll) {
    add("robots", "fail", "robots.txt 对 * 全站 Disallow: /");
  } else {
    const expected = [`${base}/sitemap.xml`, `${base}/videos/sitemap.xml`];
    const missing = expected.filter((url) => !robots.sitemaps.includes(url));
    const foreign = robots.sitemaps.filter((url) => normalizeOrigin(url) !== base);
    if (foreign.length > 0) add("robots-sitemap", "fail", `robots 声明了异 host sitemap：${foreign.join(", ")}`);
    else if (missing.length > 0) add("robots-sitemap", "warn", `robots 缺 sitemap 声明：${missing.join(", ")}`);
    else add("robots-sitemap", "pass", `robots 声明双 sitemap 且同源（共 ${robots.sitemaps.length} 条）`);
    add("robots", "pass", "robots.txt 200 且未全站封禁");
  }

  // 5) sitemap：条数下限、同 host、无重复/不可收录路径、规模上限
  for (const [name, path, min] of [
    ["sitemap", "/sitemap.xml", minSitemapUrls],
    ...(skipVideos ? [] : [["videos-sitemap", "/videos/sitemap.xml", 1]]),
  ]) {
    const res = await get(`${base}${path}`);
    if (res.status !== 200) {
      add(name, "fail", `${path} 返回 ${res.status}`);
      continue;
    }
    const bytes = Buffer.byteLength(res.body);
    const index = parseSitemapIndex(res.body, base);
    if (index.isIndex) {
      // index 的 <loc> 是子片不是落地页：逐片抓取校验，条数下限按
      // 子片落地 URL 总数计；异 host 子片已在 problems 登记且不抓取
      const problems = [...index.problems];
      let total = 0;
      let shardBytes = 0;
      for (const shard of index.shards) {
        let shardUrl;
        try {
          shardUrl = new URL(shard);
        } catch {
          continue;
        }
        if (shardUrl.origin !== base) continue;
        const shardRes = await get(shard);
        if (shardRes.status !== 200) {
          problems.push(`子片 ${shardUrl.pathname} 返回 ${shardRes.status}`);
          continue;
        }
        const shardSize = Buffer.byteLength(shardRes.body);
        shardBytes += shardSize;
        if (shardSize > SITEMAP_MAX_BYTES) {
          problems.push(`子片 ${shardUrl.pathname} ${shardSize}B 超过单文件 50MB 上限，需再分片`);
        }
        if (parseSitemapIndex(shardRes.body, base).isIndex) {
          problems.push(`子片 ${shardUrl.pathname} 本身是 sitemap index（协议不许嵌套）`);
          continue;
        }
        const shardStats = analyzeSitemap(shardRes.body, base);
        total += shardStats.count;
        for (const problem of shardStats.problems) {
          problems.push(`子片 ${shardUrl.pathname}：${problem}`);
        }
      }
      if (total < min) {
        problems.push(`${path} 子片合计仅 ${total} 条，低于下限 ${min}（疑似空库/取数失败降级）`);
      }
      add(
        name,
        problems.length === 0 ? "pass" : "fail",
        problems.length === 0
          ? `${path} index ${index.shards.length} 子片共 ${total} 条，${shardBytes}B，全同 host`
          : problems.join("；"),
      );
      continue;
    }
    const stats = analyzeSitemap(res.body, base);
    const problems = [...stats.problems];
    if (stats.count < min) problems.push(`${path} 仅 ${stats.count} 条，低于下限 ${min}（疑似空库/取数失败降级）`);
    if (bytes > SITEMAP_MAX_BYTES) problems.push(`${path} ${bytes}B 超过单文件 50MB 上限，需分片`);
    add(
      name,
      problems.length === 0 ? "pass" : "fail",
      problems.length === 0 ? `${path} ${stats.count} 条，${bytes}B，全同 host` : problems.join("；"),
    );
  }

  // 6) /search 必须 noindex（meta 或 X-Robots-Tag 任一）
  const search = await get(`${base}/search?q=postdeploy-check`);
  const searchNoindex = hasNoindex(extractHeadSignals(search.body).robotsMeta) || hasNoindex(search.headers.get("x-robots-tag"));
  add(
    "search-noindex",
    search.status === 200 && searchNoindex ? "pass" : "fail",
    search.status !== 200 ? `/search 返回 ${search.status}` : searchNoindex ? "/search 带 noindex" : "/search 可被收录（缺 noindex）",
  );

  // 7) IndexNow key 路由：未配置 warn，已配置但坏 fail，值不回显
  const keyRes = await get(`${base}/indexnow-key.txt`);
  const key = evaluateIndexNowKeyRoute(keyRes.status, keyRes.body);
  add("indexnow-key", key.state === "ok" ? "pass" : key.state === "unconfigured" ? "warn" : "fail", key.detail);

  // 8) llms.txt：只提示不设门（已判不做专项，搜索引擎不以它为收录信号）
  const llms = await get(`${base}/llms.txt`);
  const llmsOk = llms.status === 200 && llms.body.trimStart().startsWith("#");
  add("llms-txt", llmsOk ? "pass" : "warn", llmsOk ? `llms.txt 200，${Buffer.byteLength(llms.body)}B` : `llms.txt 返回 ${llms.status} 或非 Markdown（仅提示）`);

  // 9) 软 404：不存在路径必须真 404
  const missing = await get(`${base}/postdeploy-check-not-exist-${Date.now()}`, { redirect: "manual" });
  add("soft-404", missing.status === 404 ? "pass" : "fail", `不存在路径返回 ${missing.status}，期望真 404`);

  const summary = summarize(checks);
  if (jsonOut) {
    console.log(JSON.stringify({ base, apex, expectBuildSha, checkedAt: new Date().toISOString(), checks, summary }, null, 2));
  } else {
    for (const check of checks) {
      const mark = check.level === "pass" ? "✓" : check.level === "warn" ? "⚠" : "✖";
      console.log(`${mark} [${check.name}] ${check.detail}`);
    }
    console.log(`\n通过 ${summary.pass}，警告 ${summary.warn}，失败 ${summary.fail}（流量/收录读数无数据源，本脚本不估算）`);
  }
  process.exit(summary.exitCode);
}

main().catch((err) => {
  console.error(`✖ 网络层无法判定（重试后仍失败）：${err?.message ?? err}`);
  process.exit(2);
});
