#!/usr/bin/env node
/**
 * 快讯第二批选题 · 来源只读核验（2026-12-08）
 *
 * 做的事：
 *  1) 只读打开 data/navhub.db，核对 news_items 现存行数与 Schema；
 *  2) 对每条选题的原文 URL 发一次 GET，记录 HTTP 状态、最终地址、页面标题与页面内发布时间；
 *  3) 与选题表里的 RSS 发布时间比对，输出 PASS/FAIL。
 *
 * 不做的事：不写数据库、不调用投稿/审核 API、不改源码。
 */
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const Database = require("../../apps/api/node_modules/better-sqlite3");

const DB_PATH = fileURLToPath(new URL("../../data/navhub.db", import.meta.url));
const OUT = fileURLToPath(new URL("./news-source-audit-2026-12-08.json", import.meta.url));

const candidates = [
  ["openai-cryptography", "OpenAI News", "https://openai.com/index/joint-statement-recent-advances-cryptography/", "2026-12-05T09:00:00Z"],
  ["openai-california", "OpenAI News", "https://openai.com/index/expanding-ai-access-california-government/", "2026-12-04T16:00:00Z"],
  ["openai-alignment", "OpenAI News", "https://openai.com/index/how-we-measure-alignment/", "2026-12-03T12:00:00Z"],
  ["deepmind-cellgemma", "Google DeepMind", "https://deepmind.google/blog/cellgemma-predicting-cell-responses-to-help-accelerate-cancer-research/", "2026-12-01T17:01:46Z"],
  ["deepmind-antigravity-science", "Google DeepMind", "https://deepmind.google/blog/scientific-data-curation-citation-verification-with-google-antigravity/", "2026-12-01T16:58:29Z"],
  ["hf-qwen4", "Hugging Face", "https://huggingface.co/blog/qwen4", "2026-12-04T00:00:00Z"],
  ["hf-molmo3", "Hugging Face", "https://huggingface.co/blog/allenai/molmo3", "2026-12-03T15:55:32Z"],
  ["hf-harness-adapters", "Hugging Face", "https://huggingface.co/blog/harness-adapters-for-all", "2026-12-07T00:00:00Z"],
  ["github-copilot-fusion", "GitHub Blog", "https://github.blog/ai-and-ml/copilot-fusion-1-among-coding-agents-at-one-third-the-cost/", "2026-12-07T16:54:29Z"],
  ["github-secure-ai-code", "GitHub Blog", "https://github.blog/security/application-security/how-do-you-build-securely-when-ai-is-writing-more-of-the-code/", "2026-12-02T18:30:34Z"],
  ["github-private-vuln", "GitHub Blog", "https://github.blog/security/vulnerability-research/private-vulnerability-reporting-is-reshaping-open-source-security-on-github/", "2026-11-30T16:00:00Z"],
  ["cloudflare-quantum-leap", "Cloudflare Blog", "https://blog.cloudflare.com/project-quantum-leap/", "2026-12-03T12:13:29Z"],
  ["cloudflare-varlock", "Cloudflare Blog", "https://blog.cloudflare.com/varlock-joins-cloudflare/", "2026-12-02T14:00:00Z"],
  ["vercel-workflow-rate-limit", "Vercel Changelog", "https://vercel.com/changelog/workflow-sdk-adds-durable-rate-limits", "2026-12-08T01:00:00Z"],
  ["vercel-sandbox-stream", "Vercel Changelog", "https://vercel.com/changelog/stream-a-vercel-sandbox-desktop-to-your-browser-or-chat-client", "2026-12-07T05:00:00Z"],
  ["supabase-storage-versioning", "Supabase Blog", "https://supabase.com/blog/storage-versioning", "2026-12-07T07:00:00Z"],
  ["supabase-post-quantum", "Supabase Blog", "https://supabase.com/blog/post-quantum-cryptography-and-your-supabase-project", "2026-12-04T07:00:00Z"],
  ["apple-app-store-awards", "Apple Newsroom", "https://www.apple.com/newsroom/2026/12/apple-reveals-the-winners-of-the-2026-app-store-awards/", "2026-12-03T13:59:23Z"],
  ["apple-podcasts-replay", "Apple Newsroom", "https://www.apple.com/newsroom/2026/11/apple-podcasts-reveals-the-top-shows-of-2026-and-introduces-replay/", "2026-11-30T15:59:04Z"],
  ["nvidia-open-models", "NVIDIA Blog", "https://blogs.nvidia.com/blog/neurips-open-models-research/", "2026-12-07T22:09:17Z"],
  ["techcrunch-doordash-instinct", "TechCrunch", "https://techcrunch.com/2026/12/07/instinct-and-doordash-team-up-for-agent-led-deliveries/", "2026-12-07T23:21:34Z"],
  ["verge-roman-telescope", "The Verge", "https://www.theverge.com/science/1051726/nasa-roman-space-telescope-photos", "2026-12-07T23:46:01Z"],
  ["qbitai-zkvm", "量子位", "https://www.qbitai.com/2026/12/515845.html", "2026-12-07T09:22:45Z"],
  ["infoq-arm-opencloudos", "InfoQ 中文", "https://www.infoq.cn/article/4zlJkqCU4hYoyeEkPNZE", "2026-12-07T19:00:32Z"],
  ["infoq-nextjs-cache", "InfoQ 中文", "https://www.infoq.cn/article/afl2A0B3rOfQhBHYWBDZ", "2026-12-07T16:00:00Z"],
  ["microsoft-docs-agents", "Microsoft DevBlogs", "https://devblogs.microsoft.com/blog/do-inconsistent-docs-hurt-ai-coding-agents/", "2026-11-25T11:46:06Z"],
];

function decode(s) {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/\s+/g, " ")
    .trim();
}

function meta(html, patterns) {
  for (const p of patterns) {
    const m = html.match(p);
    if (m?.[1]) return decode(m[1]);
  }
  return "";
}

function extract(html) {
  // OpenAI 页面的 article:published_time 是旧版本时间；页面可见署名日期才是当前发布日。
  const plain = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, "\n")
    .replace(/&nbsp;/g, " ");
  const visibleDate =
    plain.match(/\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},\s+2026\b/)?.[0] ?? "";
  return {
    title: meta(html, [/<title[^>]*>([\s\S]*?)<\/title>/i, /property=["']og:title["'][^>]*content=["']([^"']+)["']/i]),
    description: meta(html, [
      /property=["']og:description["'][^>]*content=["']([^"']+)["']/i,
      /name=["']description["'][^>]*content=["']([^"']+)["']/i,
    ]),
    pagePublished: meta(html, [
      /property=["']article:published_time["'][^>]*content=["']([^"']+)["']/i,
      /"datePublished"\s*:\s*"([^"]+)"/i,
      /<time[^>]*datetime=["']([^"']+)["']/i,
    ]),
    visibleDate: decode(visibleDate),
  };
}

const db = new Database(DB_PATH, { readonly: true, fileMustExist: true });
const counts = db
  .prepare("SELECT status, COUNT(*) AS n FROM news_items GROUP BY status ORDER BY status")
  .all();
const schema = db.prepare("PRAGMA table_info(news_items)").all();
const siteCount = db.prepare("SELECT COUNT(*) AS n FROM sites WHERE deleted_at IS NULL").get();
const domains = [...new Set(candidates.map(([, , url]) => new URL(url).host.replace(/^www\./, "")))];
const domainRows = domains.map((domain) => ({
  domain,
  sites: db.prepare("SELECT COUNT(*) AS n FROM sites WHERE deleted_at IS NULL AND url LIKE ?").get(`%${domain}%`).n,
}));
db.close();

const rows = [];
for (const [id, source, url, rssDate] of candidates) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 25000);
  const started = Date.now();
  try {
    const res = await fetch(url, {
      headers: { "user-agent": "Mozilla/5.0 (compatible; NavHub-news-source-check/1.0)", accept: "text/html" },
      redirect: "follow",
      signal: ctrl.signal,
    });
    const html = await res.text();
    const m = extract(html);
    const rssMs = Date.parse(rssDate);
    const pageMs = m.pagePublished ? Date.parse(m.pagePublished) : NaN;
    // OpenAI：以页面可见署名日期为准（meta 的 article:published_time 会停在旧版本）。
    const visibleIso = m.visibleDate ? new Date(`${m.visibleDate} 12:00:00 UTC`).toISOString() : "";
    const authoritative = source === "OpenAI News" && visibleIso ? visibleIso : m.pagePublished;
    const dateMatch = Number.isFinite(pageMs)
      ? authoritative === visibleIso
        ? visibleIso.slice(0, 10) === rssDate.slice(0, 10)
        : Math.abs(pageMs - rssMs) <= 86_400_000
      : visibleIso
        ? visibleIso.slice(0, 10) === rssDate.slice(0, 10)
        : null;
    rows.push({
      id,
      source,
      url,
      rssDate,
      rssMs,
      httpStatus: res.status,
      finalUrl: res.url,
      bytes: html.length,
      pageTitle: m.title,
      pageDescription: m.description,
      pagePublished: m.pagePublished || null,
      visibleDate: m.visibleDate || null,
      authoritativeDate: authoritative || null,
      dateMatch,
      latencyMs: Date.now() - started,
      pass: res.status >= 200 && res.status < 300 && m.title.length > 0 && dateMatch !== false,
    });
  } catch (err) {
    rows.push({ id, source, url, rssDate, rssMs: Date.parse(rssDate), httpStatus: 0, error: String(err?.message ?? err), pass: false });
  } finally {
    clearTimeout(timer);
  }
}

console.log("== DB READ-ONLY ==");
console.log("db:", DB_PATH);
console.log("sites(active):", siteCount);
console.log("news_items by status:", counts.length ? counts : [{ status: "(none)", n: 0 }]);
console.log("news_items columns:", schema.map((c) => c.name).join(","));
console.log("source domains in sites(active):", domainRows.map((d) => `${d.domain}=${d.sites}`).join(", "));

console.log("\n== SOURCE HTTP GET ==");
for (const r of rows) {
  console.log(
    `${r.pass ? "PASS" : "FAIL"} ${r.id} | ${r.source} | HTTP ${r.httpStatus} | rss ${r.rssDate} | page ${r.pagePublished ?? "-"} | ${r.pageTitle || r.error}`,
  );
  console.log(`  url: ${r.url}${r.finalUrl && r.finalUrl !== r.url ? ` -> ${r.finalUrl}` : ""}`);
  if (r.pageDescription) console.log(`  desc: ${r.pageDescription.slice(0, 260)}`);
}

const passed = rows.filter((r) => r.pass).length;
const summary = {
  checkedAt: new Date().toISOString(),
  db: { path: DB_PATH, sitesActive: siteCount, newsItemsByStatus: counts, columns: schema.map((c) => c.name), sourceDomainsInSites: domainRows },
  total: rows.length,
  passed,
  failed: rows.length - passed,
  rows,
};
writeFileSync(OUT, JSON.stringify(summary, null, 2) + "\n", "utf8");
console.log(`\nSUMMARY total=${rows.length} passed=${passed} failed=${rows.length - passed} json=${OUT}`);
process.exit(passed === rows.length ? 0 : 1);
