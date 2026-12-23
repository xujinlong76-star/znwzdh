#!/usr/bin/env node
/**
 * 百度普通收录主动推送：把 sitemap 里的本站 URL 批量推给百度
 * （IndexNow 不覆盖百度，中文站的百度发现此前只能手动交 sitemap）。
 *
 * 用法（部署上线、百度站长验证完成、拿到准入密钥后）：
 *   # 先对账（默认 dry-run，无需 token，只读 sitemap，不发推送请求）：
 *   NAVHUB_SITE_URL=https://www.58q8.com node scripts/baidu-push.mjs
 *   # 真推（token 只从环境变量读，绝不写进仓库/日志）：
 *   NAVHUB_SITE_URL=https://www.58q8.com NAVHUB_BAIDU_PUSH_TOKEN=<准入密钥> \
 *     node scripts/baidu-push.mjs --push
 *   # 只推增量文件（逐行 URL，如新上架工具页），避免全量重推烧配额：
 *   ... node scripts/baidu-push.mjs --push --urls-file=urls.txt
 *
 * 口径（#844）：
 * - 默认 dry-run：打印 sitemap 条数、同 host 过滤计数、分批计划与样本。
 * - 真推逐批（单次上限 2000 条）记录 success/remain/not_same_site/not_valid；
 *   remain=0 或任一批失败立即停，不继续烧配额。
 * - 推送成功 ≠ 收录：success 只表示百度收到，收录读数看搜索资源平台后台。
 * - site 参数取 NAVHUB_SITE_URL 的 host，必须与 canonical host、百度后台
 *   登记站点一致，否则整批 not_same_site。
 * - 退出码：0 = dry-run 完成或全部批次成功；1 = 配置/取数/推送失败。
 */

import { readFile } from "node:fs/promises";
import {
  BAIDU_BATCH_LIMIT,
  buildPushUrl,
  chunkUrls,
  filterPushUrls,
  parsePushResponse,
  parseSitemapLocs,
  redactToken,
  summarizeBatches,
} from "./lib/baidu-push.mjs";
import { isSitemapIndexXml, parseSitemapIndexChildUrls } from "./lib/indexnow-submit.mjs";

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--") && !a.includes("=")));
const valueOf = (name) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};

const origin = (valueOf("base") ?? process.env.NAVHUB_SITE_URL ?? "").trim().replace(/\/+$/, "");
const token = (process.env.NAVHUB_BAIDU_PUSH_TOKEN ?? "").trim();
const push = flags.has("--push");
const urlsFile = valueOf("urls-file");
const endpoint = process.env.BAIDU_PUSH_ENDPOINT ?? undefined; // 测试注入用，生产勿设
const timeoutMs = (() => {
  const raw = Number(process.env.BAIDU_PUSH_TIMEOUT_MS ?? 20_000);
  return Number.isFinite(raw) && raw >= 1_000 ? Math.min(raw, 120_000) : 20_000;
})();

function fail(message) {
  console.error(`✖ ${redactToken(message, token)}`);
  process.exit(1);
}

if (!/^https?:\/\/[^/?#\s]+$/i.test(origin)) {
  fail("缺少或非法的站点地址：用 --base=https://www.58q8.com 或设置 NAVHUB_SITE_URL（纯 origin）");
}
if (push && !token) {
  fail("真推缺少 NAVHUB_BAIDU_PUSH_TOKEN（百度搜索资源平台「普通收录」准入密钥，只从环境变量读）");
}

// 有界读响应文本：超限显式抛错，绝不静默截断（大 sitemap MB 级）。
async function readLimitedText(res, maxBytes) {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let total = 0;
  let out = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error(`响应超过 ${maxBytes} 字节上限，已中止（不静默截断）`);
    }
    out += decoder.decode(value, { stream: true });
  }
  out += decoder.decode();
  return out;
}

async function fetchText(url, init) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  return { status: res.status, ok: res.ok, text: await readLimitedText(res, 32 * 1024 * 1024) };
}

// 取待推清单：--urls-file 逐行读，否则读本站两个 sitemap（与 IndexNow 同源）。
let locs;
if (urlsFile) {
  const raw = await readFile(urlsFile, "utf8").catch((e) => fail(`读 --urls-file 失败：${e.message}`));
  locs = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  console.log(`--urls-file 共 ${locs.length} 条`);
} else {
  const sitemaps = ["/sitemap.xml", "/videos/sitemap.xml"];
  locs = [];
  for (const path of sitemaps) {
    const { status, ok, text } = await fetchText(`${origin}${path}`).catch((e) =>
      fail(`GET ${path} 失败：${e.message}`),
    );
    if (!ok) fail(`GET ${path} -> HTTP ${status}，sitemap 不可达时不推送（先修部署）`);
    if (!isSitemapIndexXml(text)) {
      const found = parseSitemapLocs(text);
      console.log(`${path}：${found.length} 条`);
      locs.push(...found);
      continue;
    }
    // sitemap index（分片清单）：分片 XML 地址不是落地页，推了既没收录价值
    // 又占配额；真正要推的是子片里的页面 URL——展开一层子片收集。
    const { urls: children, droppedForeign, droppedInvalid } = parseSitemapIndexChildUrls(text, origin);
    if (droppedForeign > 0 || droppedInvalid > 0) {
      console.log(
        `${path}：sitemap index 展开时丢弃异 host ${droppedForeign} 条、非法 ${droppedInvalid} 条`,
      );
    }
    let count = 0;
    for (const child of children) {
      const childUrl = new URL(child);
      const childPath = `${childUrl.pathname}${childUrl.search}`;
      const childRes = await fetchText(`${origin}${childPath}`).catch((e) =>
        fail(`GET ${childPath} 失败：${e.message}`),
      );
      if (!childRes.ok) fail(`GET ${childPath} -> HTTP ${childRes.status}，子片不可达时不推送（先修部署）`);
      const found = parseSitemapLocs(childRes.text);
      count += found.length;
      locs.push(...found);
    }
    console.log(`${path}：sitemap index 展开 ${children.length} 个子片，共 ${count} 条`);
  }
}

const { urls, droppedCrossHost, droppedInvalid, duplicates } = filterPushUrls(locs, origin);
console.log(
  `待推 ${urls.length} 条（跨 host 丢弃 ${droppedCrossHost}、非法 ${droppedInvalid}、重复 ${duplicates}）`,
);
if (urls.length === 0) fail("待推清单为空：检查 sitemap 是否为空或 host 口径是否一致");

const batches = chunkUrls(urls, BAIDU_BATCH_LIMIT);
console.log(`分批计划：${batches.length} 批（单次上限 ${BAIDU_BATCH_LIMIT} 条）`);
console.log("样本:", urls.slice(0, 3).join(" | "));

if (!push) {
  console.log("[dry-run] 未发送任何推送请求。真推加 --push 并设置 NAVHUB_BAIDU_PUSH_TOKEN。");
  process.exit(0);
}

const pushUrl = buildPushUrl(origin, token, endpoint);
const results = [];
for (let i = 0; i < batches.length; i += 1) {
  const batch = batches[i];
  const { status, text } = await fetchText(pushUrl, {
    method: "POST",
    headers: { "content-type": "text/plain; charset=utf-8" },
    body: batch.join("\n"),
  }).catch((e) => fail(`第 ${i + 1} 批请求失败：${e.message}`));
  const result = parsePushResponse(status, text);
  results.push(result);
  if (result.ok) {
    console.log(
      `批次 ${i + 1}/${batches.length}：提交 ${batch.length}，success=${result.success}，` +
        `remain=${result.remain ?? "未知"}，not_same_site=${result.notSameSite.length}，not_valid=${result.notValid.length}`,
    );
  } else {
    console.error(`批次 ${i + 1}/${batches.length} 失败：${redactToken(result.error, token)}`);
    if (result.raw) console.error(redactToken(result.raw, token));
  }
  const summary = summarizeBatches(results);
  if (summary.shouldStop && i < batches.length - 1) {
    console.error(`已停：${summary.stopReason}，剩余 ${batches.length - i - 1} 批未推。`);
    break;
  }
}

const summary = summarizeBatches(results);
console.log(
  `汇总：success 合计 ${summary.totalSuccess}，remain=${summary.remain ?? "未知"}。` +
    "推送成功≠收录，收录读数以百度搜索资源平台后台为准。",
);
process.exit(summary.failed ? 1 : 0);
