#!/usr/bin/env node
/**
 * 运行时 SEO 审计：对部署后的真实响应做收录底线检查。
 *
 * 用法：
 *   node scripts/seo-audit.mjs                       # 默认 http://localhost:3000，抽样 20 条
 *   node scripts/seo-audit.mjs --base=https://nav.example --limit=40
 *   node scripts/seo-audit.mjs --base=https://nav.example --all   # 全量（生产发布后）
 *   node scripts/seo-audit.mjs --json                # 机器可读输出（CI 用）
 *   node scripts/seo-audit.mjs --retries=2           # 超时/网络错误重试（默认 2）
 *
 * 检查项：
 *   - robots.txt 可访问且声明 Sitemap（且不再输出 Yandex Host）；
 *   - sitemap.xml 可解析，抽样页面均 200、无跳转；
 *   - 每页 title / description / canonical / lang / 唯一 h1 齐全；
 *   - 跨页 title 与 description 重复检测（同一文案覆盖多页 = 模板没落到页面，或该合并）；
 *   - sitemap 页面不得声明 noindex；canonical 与 og:url 同源同路径；
 *   - sitemap 页面必须带完整 OG（image/type/site_name/locale/url），
 *     og:image 指向本机地址或本机端口与页面不一致时报错
 *     （Next 缺 metadataBase 时用 http://localhost:3000 兜底，会烤进产物）；
 *   - JSON-LD 可解析、声明 schema.org、@type 齐全、列表 position 连续、无 aggregateRating；
 *   - 站内链接闭环：首页 → /category/，站点详情 → 其他 /site/，分类页 → /site/；
 *   - /feed.xml 返回 RSS 且 Content-Type 正确；
 *   - 伪造的详情 URL 逐族必须真 404（软 404 回归检查，探针表见 lib buildSoft404Probes）。
 *
 * `--all` 对 dev 只用于冒烟：dev 的 20 条超时已证明它不适合当全量门禁。
 *
 * 退出码：0 = 全部通过；1 = 有问题（--no-fail 可只报告不失败）。
 * `--json` 与退出码同时生效：JSON 走 stdout，进程码照旧，CI 可以直接判。
 *
 * summary 字段口径：`failed` 只数「没拿到 HTTP 200 的页」，
 * 有 finding 的页数在 `pagesWithIssues`，问题总条数在 issues.length。
 */

import {
  analyzeHtml,
  auditPageDetailed,
  isSitemapIndex,
  buildSoft404Probes,
  normalizeUrl,
  parseSitemapLocs,
  pickSample,
} from "./lib/seo-audit.mjs";

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--") && !a.includes("=")));
// 取 --name=value 形式的命令行参数值；没给返回 null。
const valueOf = (name) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};

const base = (valueOf("base") ?? process.env.NAVHUB_SITE_URL ?? "http://localhost:3000")
  .trim()
  .replace(/\/+$/, "");
const all = flags.has("--all");
const limit = all ? Infinity : Math.max(1, Number(valueOf("limit") ?? 20) || 20);
const json = flags.has("--json");
const noFail = flags.has("--no-fail");
const skip404 = flags.has("--skip-404-check");
const timeout = Number(process.env.SEO_AUDIT_TIMEOUT_MS ?? 15000);
const concurrency = Math.max(1, Number(valueOf("concurrency") ?? 4) || 4);
const retries = Math.min(5, Math.max(0, Number(valueOf("retries") ?? 2) || 0));
const ua = `NavHub-SEO-Audit/1.2 (+${base})`;

try {
  new URL(base);
} catch {
  console.error(`✖ --base 不是合法 URL：${base}`);
  process.exit(1);
}

const report = {
  base,
  checkedAt: new Date().toISOString(),
  results: [],
  issues: [],
  summary: {
    sitemapUrls: 0,
    /** sitemap index 的子片数；urlset 形态为 0。sitemapUrls 恒为展开后的页面数。 */
    sitemapShards: 0,
    pages: 0,
    /** 真正没拿到 HTTP 200 的页（状态码非 200 或请求异常）；2026-10-22 之前这个字段
     *  被写成 issues.length，于是「1109 个问题」在报告里长成像「1109 页打不开」，
     *  而实测 1126 页全部 200。字段名保留（有外部消费者），语义已改成 HTTP 失败数。 */
    failed: 0,
    /** 有至少一条 finding 的页数 —— 原先被错当成 failed 的那个量 */
    pagesWithIssues: 0,
    metaIssues: 0,
    canonicalIssues: 0,
    robotsIssues: 0,
    ogMissing: 0,
    jsonLdInvalid: 0,
    internalLinkMissing: 0,
    titleDuplicateGroups: 0,
    descriptionDuplicateGroups: 0,
    /** description 长度分布，只记账不判失败：长度是否要收窄是内容决定，不是技术闸门 */
    descriptionTooShort: 0,
    descriptionTooLong: 0,
    fetchRetries: 0,
    durationMs: 0,
  },
};
// 普通日志：--json 模式下不打印，只留 JSON 输出。
const log = (...parts) => {
  if (!json) console.log(...parts);
};
// 记一条 SEO 问题：同时进报告 issues 并打印。
const issue = (scope, message) => {
  report.issues.push({ scope, message });
  log(`✖ ${scope}: ${message}`);
};

// 睡指定毫秒（重试退避用）。
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 有界读响应文本：上限 maxBytes，超限截断（SSRF-27）。
const readLimitedText = async (res, maxBytes) => {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let total = 0;
  let out = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) { await reader.cancel(); break; }
      out += decoder.decode(value, { stream: true });
    }
    out += decoder.decode();
  } finally { reader.releaseLock(); }
  return out;
};

// 单次抓取：跟随跳转、超时即断；返回状态码、最终 URL、Content-Type 与正文。
// 重定向保持跟随是故意的：SEO 审计要的就是最终 URL（finalUrl 入报告）；
// 正文上限 5MB，超限截断。
async function fetchOnce(url) {
  const res = await fetch(url, {
    headers: { "user-agent": ua, accept: "text/html,application/xml,text/plain,*/*" },
    redirect: "follow",
    signal: AbortSignal.timeout(timeout),
  });
  return {
    status: res.status,
    finalUrl: res.url,
    contentType: res.headers.get("content-type") ?? "",
    body: await readLimitedText(res, 5 * 1024 * 1024),
  };
}

/** fetch 抛出的只有超时/网络错误；HTTP 4xx/5xx 不重试，交给上层报状态码 */
async function fetchText(url) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchOnce(url);
    } catch (error) {
      if (attempt >= retries) throw error;
      report.summary.fetchRetries++;
      await sleep(200 + Math.floor(Math.random() * 301));
    }
  }
}

const started = Date.now();
log(`SEO audit · ${base}${all ? "（全量）" : `（抽样 ${limit} 条）`}`);
if (all && /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(base)) {
  log("提示：dev 全量只作冒烟，不作发布门禁");
}

/* ------------------------------ 固定检查 ------------------------------ */

try {
  const robots = await fetchText(`${base}/robots.txt`);
  if (robots.status !== 200) {
    issue("/robots.txt", `HTTP ${robots.status}`);
  } else {
    if (!/^sitemap:\s*\S+/im.test(robots.body)) issue("/robots.txt", "未声明 Sitemap");
    if (/^host:\s*\S+/im.test(robots.body)) issue("/robots.txt", "仍输出 Yandex 私有的 Host 指令");
    report.results.push({ url: `${base}/robots.txt`, status: robots.status, kind: "robots" });
    log(`✓ robots.txt（HTTP ${robots.status}）`);
  }
} catch (error) {
  issue("/robots.txt", `请求失败：${error.message}`);
}

try {
  const feed = await fetchText(`${base}/feed.xml`);
  if (feed.status !== 200) {
    issue("/feed.xml", `HTTP ${feed.status}`);
  } else {
    if (!/application\/rss\+xml/i.test(feed.contentType)) {
      issue("/feed.xml", `Content-Type 为 ${feed.contentType || "(空)"}，应为 application/rss+xml`);
    }
    if (!/<rss\b/i.test(feed.body) || !/<channel>/i.test(feed.body)) issue("/feed.xml", "响应不是 RSS 2.0");
    report.results.push({ url: `${base}/feed.xml`, status: feed.status, kind: "feed" });
    log(`✓ feed.xml（HTTP ${feed.status}, ${feed.contentType}）`);
  }
} catch (error) {
  issue("/feed.xml", `请求失败：${error.message}`);
}

if (!skip404) {
  const probes = buildSoft404Probes(Date.now());
  const outcomes = await Promise.all(
    probes.map(async (probe) => {
      const url = `${base}${probe.path}`;
      try {
        const res = await fetchText(url);
        return { probe, url, status: res.status };
      } catch (error) {
        return { probe, url, status: null, error };
      }
    }),
  );
  let probeFailures = 0;
  for (const { probe, url, status, error } of outcomes) {
    if (error) {
      probeFailures++;
      issue("软 404", `${probe.family} 探测请求失败：${error.message}`);
      continue;
    }
    report.results.push({ url, status, kind: "404-probe", family: probe.family });
    if (status !== 404) {
      probeFailures++;
      issue(
        "软 404",
        probe.layer === "syntax"
          ? `${url} 返回 ${status}（语法层恒 404，期望 404，真回归）`
          : `${url} 返回 ${status}（期望 404；若中枢降级 fail-open 亦会如此，先查中枢健康再判闸失效）`,
      );
    }
  }
  if (probeFailures === 0) log(`✓ 伪造详情逐族返回真 404（${probes.length} 族）`);
}

/* ------------------------------ sitemap 抽样 ------------------------------ */

let sample = [];
try {
  const sitemap = await fetchText(`${base}/sitemap.xml`);
  if (sitemap.status !== 200) {
    issue("/sitemap.xml", `HTTP ${sitemap.status}`);
  } else {
    let locs = parseSitemapLocs(sitemap.body);
    if (isSitemapIndex(sitemap.body)) {
      // index 形态：locs 是子片地址不是页面。逐片展开再抽样；任一片失败
      // 记 issue 并继续其余片，不静默拿残缺清单冒充全量，也不递归展开
      // 嵌套 index（协议不允许，出现即站点配置错误）。
      const shards = locs.slice(0, 256);
      if (locs.length > shards.length) {
        issue("/sitemap.xml", `子片 ${locs.length} 片超过审计上限 256，只展开前 256 片`);
      }
      report.summary.sitemapShards = shards.length;
      const perShard = await mapPool(shards, concurrency, async (shardUrl) => {
        try {
          const shard = await fetchText(shardUrl);
          if (shard.status !== 200) {
            issue(shardUrl, `sitemap 子片 HTTP ${shard.status}`);
            return [];
          }
          if (isSitemapIndex(shard.body)) {
            issue(shardUrl, "sitemap 子片仍是 index（嵌套），未展开");
            return [];
          }
          return parseSitemapLocs(shard.body);
        } catch (error) {
          issue(shardUrl, `sitemap 子片请求失败：${error.message}`);
          return [];
        }
      });
      locs = [...new Set(perShard.flat())];
    }
    if (locs.length === 0) issue("/sitemap.xml", "未解析到任何 URL");
    sample = pickSample(locs, limit);
    log(
      `✓ sitemap.xml（${report.summary.sitemapShards ? `${report.summary.sitemapShards} 子片展开 ` : ""}${locs.length} 条 URL，${all ? "全量" : "抽样"} ${sample.length} 条）`,
    );
    report.summary.sitemapUrls = locs.length;
  }
} catch (error) {
  issue("/sitemap.xml", `请求失败：${error.message}`);
}

// 限流并发池：size 个 worker 并行跑，返回结果按输入顺序排列。
async function mapPool(items, size, worker) {
  const results = new Array(items.length);
  let next = 0;
  // 取下一个待处理项跑 worker，直到取完（池内单个 worker 的循环）。
  async function run() {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, run));
  return results;
}

const titles = [];
const descriptions = [];
await mapPool(sample, concurrency, async (url) => {
  try {
    const res = await fetchText(url);
    const redirected = normalizeUrl(res.finalUrl, url) !== normalizeUrl(url, url);
    if (res.status !== 200) {
      issue(url, `HTTP ${res.status}`);
      report.summary.failed++;
      report.results.push({ url, status: res.status, kind: "page" });
      return;
    }
    if (redirected) issue(url, `发生跳转 → ${res.finalUrl}（sitemap 应直接列出最终地址）`);
    if (!/text\/html/i.test(res.contentType)) {
      issue(url, `Content-Type 为 ${res.contentType || "(空)"}，不是 HTML`);
      report.summary.failed++;
      return;
    }
    const page = analyzeHtml(res.body, url);
    const problems = auditPageDetailed(page);
    for (const problem of problems) issue(url, problem.message);
    const kinds = new Set(problems.map((problem) => problem.kind));
    if (problems.length > 0) report.summary.pagesWithIssues++;
    if (kinds.has("meta")) report.summary.metaIssues++;
    if (kinds.has("canonical")) report.summary.canonicalIssues++;
    if (kinds.has("robots")) report.summary.robotsIssues++;
    if (kinds.has("og")) report.summary.ogMissing++;
    if (kinds.has("jsonld")) report.summary.jsonLdInvalid++;
    if (kinds.has("links")) report.summary.internalLinkMissing++;
    if (page.title) titles.push({ url, title: page.title });
    if (typeof page.description === "string" && page.description.trim()) {
      descriptions.push({ url, description: page.description.trim() });
      // 阈值来源：本轮实测 description 长度 8~160（中位 51）。<20 是「一句话都没说清」，
      // >80 在 CJK 下必然被 Google 摘要截断。两个都只记账，不当闸门。
      if (page.description.trim().length < 20) report.summary.descriptionTooShort++;
      if (page.description.trim().length > 80) report.summary.descriptionTooLong++;
    }
    report.results.push({
      url,
      status: res.status,
      kind: "page",
      title: page.title,
      description: page.description,
      canonical: page.canonical,
      h1Count: page.h1Count,
      jsonLdCount: page.jsonLd.length,
      issues: problems.length,
      issueKinds: [...kinds],
    });
    log(`${problems.length ? "✖" : "✓"} ${url}${page.title ? ` · ${page.title}` : ""}`);
  } catch (error) {
    issue(url, `请求失败：${error.message}`);
    report.summary.failed++;
    report.results.push({ url, status: null, kind: "page", error: error.message });
  }
});

// 抽样页共享同一 title = 重复标题问题（方案验收表的硬指标）
const byTitle = new Map();
for (const item of titles) {
  const list = byTitle.get(item.title) ?? [];
  list.push(item.url);
  byTitle.set(item.title, list);
}
for (const [title, urls] of byTitle) {
  if (urls.length > 1) issue("重复 title", `「${title}」被 ${urls.length} 个页面共享：${urls.slice(0, 5).join(" | ")}`);
}
// description 同理：一个 description 覆盖多页 = 模板没落到页面上，
// 或这些页本来就该合并（实测 2 对详情页指向同一外部站点，title 与 description 都同）
const byDescription = new Map();
for (const item of descriptions) {
  const list = byDescription.get(item.description) ?? [];
  list.push(item.url);
  byDescription.set(item.description, list);
}
for (const [description, urls] of byDescription) {
  if (urls.length > 1) {
    report.summary.descriptionDuplicateGroups++;
    issue("重复 description", `「${description.slice(0, 60)}」被 ${urls.length} 个页面共享：${urls.slice(0, 5).join(" | ")}`);
  }
}
report.summary.titleDuplicateGroups = [...byTitle.values()].filter((urls) => urls.length > 1).length;

report.summary.pages = sample.length;
report.summary.durationMs = Date.now() - started;

if (json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(
    `\n${report.issues.length === 0 ? "✓" : "✖"} 完成：${sample.length} 个页面，${report.issues.length} 个问题，HTTP 失败 ${report.summary.failed} 页，${report.summary.durationMs}ms`,
  );
  console.log(
    `meta ${report.summary.metaIssues} · canonical ${report.summary.canonicalIssues} · robots ${report.summary.robotsIssues} · OG ${report.summary.ogMissing} · JSON-LD ${report.summary.jsonLdInvalid} · 内链 ${report.summary.internalLinkMissing} · 重复 title ${report.summary.titleDuplicateGroups} · 重复 description ${report.summary.descriptionDuplicateGroups} · 重试 ${report.summary.fetchRetries}`,
  );
  console.log(
    `description 过短(<20) ${report.summary.descriptionTooShort} · 超长(>80) ${report.summary.descriptionTooLong}（只记账，不作闸门）`,
  );
}

process.exit(report.issues.length > 0 && !noFail ? 1 : 0);
