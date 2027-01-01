#!/usr/bin/env node
/**
 * 部署后把站点 URL 批量推送给 IndexNow（Bing / Yandex / Naver / Seznam 共用端点）。
 *
 * 用法：
 *   NAVHUB_INDEXNOW_KEY=<8-128位字母数字> NAVHUB_SITE_URL=https://your.site node scripts/indexnow.mjs
 *   node scripts/indexnow.mjs --base=https://your.site --dry-run
 *   node scripts/indexnow.mjs --sitemap=https://your.site/sitemap.xml --skip-key-check
 *
 * 前置条件：`{base}/indexnow-key.txt` 必须可公开访问且内容等于 key——该路由
 * 运行时读站点 env NAVHUB_INDEXNOW_KEY 返回 key（见 docs/INDEXNOW-OPS.md §1），
 * 与 workflow 在用的 scripts/indexnow-submit.mjs 口径一致。构建期注入才生成的
 * `/{key}.txt` 形态不再使用：按运维文档部署（只配运行时 env）时它不存在。
 * 脚本默认先做这项校验，失败会打印放置说明并退出——宁可不推，也不能推一批
 * 因 key 校验失败而全部 403 的 URL。
 *
 * sitemap 为 index 形态时逐片展开子片再推送（子片须同源、失败整轮不推）。
 * 退出码：0 = 成功（或 dry-run）；1 = 配置/校验/提交失败。
 */

const MAX_BATCH = 10_000; // IndexNow 单请求上限
const DEFAULT_ENDPOINT = "https://api.indexnow.org/indexnow";
// 无超时的 fetch 会永久挂住：key 文件/ sitemap 所在站点半死（accept 但不应答）时，
// 部署后作业既不成功也不失败，只是不再返回。CI 上就是 6 小时白等。
const TIMEOUT_MS = (() => {
  const raw = Number(process.env.INDEXNOW_TIMEOUT_MS ?? 20_000);
  return Number.isFinite(raw) && raw >= 1_000 ? Math.min(raw, 120_000) : 20_000;
})();

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--") && !a.includes("=")));
// 取 --name=value 形式的命令行参数，缺失返回 null
const valueOf = (name) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};

// 打印错误并退出 1
function fail(message) {
  console.error(`✖ ${message}`);
  process.exit(1);
}

// 参数白名单 fail-closed：本脚本默认真推送，唯一刹车是精确匹配的 --dry-run。
// 未知参数若静默忽略，--dryrun 拼错、--help、--base 空格形式都会绕过刹车
// 直接把全站 URL 推给 IndexNow——宁可报错退出，也不能误推（与姊妹脚本
// indexnow-submit.mjs 的 parseIndexNowSubmitArgs 同口径）。
const KNOWN_FLAGS = new Set(["--dry-run", "--skip-key-check"]);
const KNOWN_VALUES = new Set(["base", "sitemap"]);
if (args.includes("--help") || args.includes("-h")) {
  console.log(
    "用法：node scripts/indexnow.mjs [--base=https://your.site] [--sitemap=<url>] [--dry-run] [--skip-key-check]",
  );
  process.exit(0);
}
const seenValues = new Set();
for (const arg of args) {
  if (KNOWN_FLAGS.has(arg)) continue;
  const valueMatch = /^--([a-z-]+)=(.*)$/.exec(arg);
  if (valueMatch && KNOWN_VALUES.has(valueMatch[1])) {
    if (!valueMatch[2]) fail(`参数 --${valueMatch[1]}= 缺少取值`);
    if (seenValues.has(valueMatch[1])) fail(`参数 --${valueMatch[1]}= 重复给出，只保留一个`);
    seenValues.add(valueMatch[1]);
    continue;
  }
  fail(`未知参数：${arg}（合法参数：--dry-run、--skip-key-check、--base=<url>、--sitemap=<url>；取值须用 = 形式）`);
}

const base = (valueOf("base") ?? process.env.NAVHUB_SITE_URL ?? "").trim().replace(/\/+$/, "");
const key = (process.env.NAVHUB_INDEXNOW_KEY || process.env.INDEXNOW_KEY || "").trim();
const dryRun = flags.has("--dry-run");
const skipKeyCheck = flags.has("--skip-key-check");

if (!base) fail("缺少站点地址：用 --base=https://your.site 或设置 NAVHUB_SITE_URL");
if (!/^https?:\/\/[^/?#\s]+$/i.test(base)) fail(`站点地址必须是纯 origin（当前：${base}）`);
if (!/^[A-Za-z0-9-]{8,128}$/.test(key)) {
  fail("NAVHUB_INDEXNOW_KEY（或兼容别名 INDEXNOW_KEY）必须是 8-128 位字母/数字/连字符（IndexNow 协议要求）");
}

const baseUrl = new URL(base);
const host = baseUrl.host;
const keyLocation = `${base}/indexnow-key.txt`;
const sitemapUrl = valueOf("sitemap") ?? `${base}/sitemap.xml`;
const endpoint = process.env.INDEXNOW_ENDPOINT ?? DEFAULT_ENDPOINT;

// 解码 XML 实体（&amp;/&lt;/&gt;/&quot;/&apos;）
function decodeXml(text) {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

/**
 * keyLocation 已是固定路径 /indexnow-key.txt，不再含 key 原文；但报错文本可能
 * 带上站点返回内容等含 key 的片段，统一打码防凭据进 CI 日志。
 */
function redact(text) {
  return key ? String(text).split(key).join("<key>") : String(text);
}

// 有界读响应文本：上限 maxBytes，超限显式抛错，绝不静默截断——
// 此前 sitemap 也套 64KB 上限，超限部分被 cancel 丢弃且无告警，
// 大站 sitemap（MB 级）只解析到前一小段 URL，其余永不推送。
async function readLimitedText(res, maxBytes) {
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
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(`响应超过 ${maxBytes} 字节上限，已中止读取（拒绝静默截断）`);
      }
      out += decoder.decode(value, { stream: true });
    }
    out += decoder.decode();
  } finally { reader.releaseLock(); }
  return out;
}

// 抓 URL 文本：带超时，超时或连接失败抛错并说明原因；非 2xx 抛错
async function fetchText(url, init, maxBytes = 64 * 1024) {
  let res;
  try {
    // 默认不跟随重定向：key 校验必须用规范 URL 直取 /indexnow-key.txt，
    // 3xx 直接按失败报（apex→www 之类跳转说明 base 口径不对）。调用方
    // 可在 init 里显式传 redirect: 'follow' 覆盖（如 sitemap）。
    res = await fetch(url, { redirect: 'manual', ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    // 超时/连接失败原本只报 "This operation was aborted"，读不出是慢还是断
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      throw new Error(`${redact(url)} 在 ${TIMEOUT_MS}ms 内无响应（可用 INDEXNOW_TIMEOUT_MS 调整）`);
    }
    throw error;
  }
  if (!res.ok) throw new Error(`${redact(url)} → HTTP ${res.status}`);
  return readLimitedText(res, maxBytes);
}

console.log(`IndexNow · host=${host} · endpoint=${endpoint}${dryRun ? " · DRY RUN" : ""}`);

if (!dryRun && !skipKeyCheck) {
  try {
    const body = (await fetchText(keyLocation, { headers: { "cache-control": "no-cache" } })).trim();
    if (body !== key) {
      fail(
        `key 校验失败：${redact(keyLocation)} 返回的内容与 INDEXNOW_KEY 不一致。\n` +
          `  给站点配运行时 env NAVHUB_INDEXNOW_KEY（与此处同一 key）使 /indexnow-key.txt 返回该 key 后再运行；\n` +
          `  如果 key 由网关注入、脚本无法读取，可加 --skip-key-check。`,
      );
    }
    console.log(`✓ key 校验通过：${redact(keyLocation)}`);
  } catch (error) {
    fail(`key 文件不可访问：${error.message}\n  先给站点配运行时 env NAVHUB_INDEXNOW_KEY，使 /indexnow-key.txt 返回 key 本身。`);
  }
}

// 提取 XML 里全部 <loc> 文本（实体解码 + 去空白）
function parseLocs(xml) {
  return [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map((m) => decodeXml(m[1]).trim());
}

// sitemap index 形态判定：根元素为 <sitemapindex> 时 <loc> 是子片地址而非页面。
// 本站 /sitemap.xml 已是 18 子片 index（#844）；不展开就只会把子片 URL 推给
// IndexNow 并报成功，页面 URL 全部漏推（与 #1407 修的 indexnow-submit 同类，
// 本脚本是 pnpm seo:indexnow 入口、此前未覆盖）。
function isSitemapIndex(xml) {
  return /<sitemapindex[\s>]/i.test(xml);
}

const MAX_SITEMAP_SHARDS = 256; // 子片数量上限，防异常 index 把推送拖成无界抓取
const MAX_SITEMAP_DEPTH = 3; // index 嵌套深度上限（正常站点只有一层）

// 递归收集页面 URL：urlset 直接取同源 loc；index 逐片展开。
// 子片必须是同源 http(s) 地址——sitemap 内容不可信，异源子片既可能把抓取
// 引到第三方（SSRF 面），其页面也进不了 IndexNow 的同 host urlList；
// 异源/非法子片、子片抓取失败、嵌套过深、环路一律抛错 fail-closed：
// 宁可整轮不推并报错，也不部分推送后报成功（假覆盖）。
async function collectSitemapUrls(url, depth, visited, stats) {
  if (visited.has(url)) throw new Error(`sitemap 子片环路：${redact(url)}`);
  visited.add(url);
  // sitemap 可达 MB 级：给 32MB 上限（仍防无限响应），超限显式失败而非截断解析
  const xml = await fetchText(url, { redirect: 'follow' }, 32 * 1024 * 1024);
  const locs = parseLocs(xml);
  if (!isSitemapIndex(xml)) {
    return locs.filter((raw) => {
      try {
        const parsed = new URL(raw);
        // IndexNow 只接受提交 host 下的 URL；跨域条目直接丢弃
        return parsed.origin === baseUrl.origin && (parsed.protocol === "https:" || parsed.protocol === "http:");
      } catch {
        return false;
      }
    });
  }
  if (depth >= MAX_SITEMAP_DEPTH) {
    throw new Error(`sitemap index 嵌套超过 ${MAX_SITEMAP_DEPTH} 层：${redact(url)}`);
  }
  if (locs.length > MAX_SITEMAP_SHARDS) {
    throw new Error(`sitemap index 子片数 ${locs.length} 超过上限 ${MAX_SITEMAP_SHARDS}：${redact(url)}`);
  }
  const pages = [];
  for (const shard of locs) {
    let parsed;
    try {
      parsed = new URL(shard);
    } catch {
      throw new Error(`sitemap index 含非法子片地址：${redact(shard)}`);
    }
    if (parsed.origin !== baseUrl.origin || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) {
      throw new Error(`sitemap index 含异源子片（拒绝抓取）：${redact(shard)}`);
    }
    stats.shards += 1;
    pages.push(...(await collectSitemapUrls(parsed.href, depth + 1, visited, stats)));
  }
  return pages;
}

let urls;
const sitemapStats = { shards: 0 };
try {
  urls = await collectSitemapUrls(sitemapUrl, 0, new Set(), sitemapStats);
} catch (error) {
  fail(`读取 sitemap 失败：${error.message}`);
}
if (sitemapStats.shards > 0) {
  console.log(`· sitemap 为 index 形态，已展开 ${sitemapStats.shards} 个子片`);
}

// 同一 URL 在 sitemap 里重复出现时只提交一次
urls = [...new Set(urls)];
if (urls.length === 0) fail(`sitemap 中没有 ${host} 下的 URL：${sitemapUrl}`);

console.log(`· sitemap 解析到 ${urls.length} 条同源 URL`);
if (dryRun) {
  console.log("· 前 5 条：" + urls.slice(0, 5).join("\n           "));
  console.log("✓ dry-run 完成，未提交");
  process.exit(0);
}

let submitted = 0;
for (let offset = 0; offset < urls.length; offset += MAX_BATCH) {
  const batch = urls.slice(offset, offset + MAX_BATCH);
  let res;
  try {
    res = await fetch(endpoint, {
      method: "POST",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({ host, key, keyLocation, urlList: batch }),
    });
  } catch (error) {
    const why = error?.name === "TimeoutError" || error?.name === "AbortError"
      ? `${endpoint} 在 ${TIMEOUT_MS}ms 内无响应`
      : `${endpoint} 请求失败：${error.message}`;
    fail(`提交中断（已提交 ${submitted}/${urls.length}）：${why}`);
  }
  // 200 = 已接收；202 = 已接收、key 待校验（IndexNow 规范）
  if (res.status !== 200 && res.status !== 202) {
    const detail = (await res.text().catch(() => "")).slice(0, 500);
    fail(`提交失败：HTTP ${res.status}${detail ? ` · ${detail}` : ""}`);
  }
  submitted += batch.length;
  console.log(`✓ 已提交 ${submitted}/${urls.length}（HTTP ${res.status}）`);
}

console.log("完成。搜索引擎抓取计划由其自身决定，通常数小时到数天内生效。");
