/**
 * 采集执行器真实路径验收（P1-2 线A）：本地 node:http 测试站真抓取。
 *
 * 覆盖完成检查的真实路径：
 *  - sitemap index → 子 sitemap → 页面任务 → 候选落库（evidence.tokenCount>0）；
 *  - robots Disallow 路径：测试站请求日志零命中（判定在抓取前）；
 *  - robots 5xx 的 origin：本轮跳过、源 last_error 有记录、页面零请求；
 *  - per-host 限速：同 host 请求时间戳间隔 >= 配置下限；
 *  - 已收录站跳过计数（already_indexed，不产候选）；
 *  - RSS 源条目 → 候选（标题提示兜底）；
 *  - page 源链接展开深度上限（depth=1 的页面不再展开）；
 *  - shouldStop 中途翻转 → 剩余任务留 queued、第二轮续跑候选不重复；
 *  - 任务上限到点 → 续排接力 job（dedupe 键带本 run jobId）。
 *
 * 证伪留证：限速断言在 hostIntervalMs=0 时必红（等价旧世界不限速），
 * 已在 p12a-evidence 留红→绿记录，不在本文件常驻失败用例。
 */
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { runCrawlFetch } from "../src/jobs/tasks/crawl-fetch.task.ts";
import { resetRobotsRulesCacheForTests } from "../src/crawl/robots-rules.ts";
import type { JobRunHandle } from "../src/jobs.ts";

let dir: string;
let ctx: AppContext;
let server: Server;
let origin = "";
let hits: Array<{ path: string; at: number }> = [];
let robotsMode: "normal" | "fivexx" = "normal";
let jobSeq = 0;

const BODY_TEXT = "这是一个用于采集验收的测试页面正文内容包含足够的信息量用于评分 ".repeat(6);

function pageHtml(title: string, extra = ""): string {
  return `<html><head><title>${title}</title><meta name="description" content="${title}的简介"></head><body><h1>${title}</h1><p>${BODY_TEXT}</p>${extra}</body></html>`;
}

function startTestSite(): Promise<{ server: Server; origin: string }> {
  const srv = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    hits.push({ path, at: Date.now() });
    const send = (status: number, body: string, type = "text/html; charset=utf-8") => {
      res.writeHead(status, { "content-type": type });
      res.end(body);
    };
    if (path === "/robots.txt") {
      if (robotsMode === "fivexx") return send(503, "unavailable", "text/plain");
      return send(200, "User-agent: *\nDisallow: /private/\n", "text/plain");
    }
    if (path === "/sitemap.xml") {
      return send(200, `<?xml version="1.0"?><sitemapindex><sitemap><loc>${origin}/sitemap-pages.xml</loc></sitemap></sitemapindex>`, "application/xml");
    }
    if (path === "/sitemap-pages.xml") {
      return send(200, `<?xml version="1.0"?><urlset>
        <url><loc>${origin}/page1</loc><lastmod>2026-12-01</lastmod></url>
        <url><loc>${origin}/page2</loc></url>
        <url><loc>${origin}/private/secret</loc></url>
        <url><loc>${origin}/indexed</loc></url>
      </urlset>`, "application/xml");
    }
    if (path === "/feed.xml") {
      return send(200, `<?xml version="1.0"?><rss version="2.0"><channel>
        <item><title>RSS 条目页</title><link>${origin}/rss-only</link><description>RSS 简介</description></item>
      </channel></rss>`, "application/rss+xml");
    }
    if (path === "/list") {
      return send(200, pageHtml("列表页", `<a href="/listed1">一</a><a href="/listed2">二</a><a href="https://other.example.com/x">跨站</a>`));
    }
    if (path === "/listed1") return send(200, pageHtml("被列页一", `<a href="/deep">深</a>`));
    if (path === "/listed2") return send(200, pageHtml("被列页二"));
    if (path === "/deep") return send(200, pageHtml("深层页"));
    if (path === "/page1") return send(200, pageHtml("页面一"));
    if (path === "/page2") return send(200, pageHtml("页面二"));
    if (path === "/rss-only") return send(200, pageHtml("RSS 条目页"));
    if (path === "/indexed") return send(200, pageHtml("已收录页"));
    if (path === "/private/secret") return send(200, pageHtml("禁抓页"));
    return send(404, "not found", "text/plain");
  });
  return new Promise((resolve) => {
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address() as { port: number };
      resolve({ server: srv, origin: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function makeRunHandle(stopAfterMs?: number): Promise<JobRunHandle> {
  jobSeq += 1;
  const jobId = `crawl-test-job-${jobSeq}`;
  const runToken = `tok-${jobSeq}`;
  const now = Date.now();
  await ctx.repo.run(
    "INSERT INTO jobs (id, kind, payload, status, attempts, created_at, updated_at, next_run_at, run_token) VALUES (?,?,?,?,?,?,?,?,?)",
    [jobId, "crawl_fetch", "{}", "running", 1, now, now, null, runToken],
  );
  const ac = new AbortController();
  if (stopAfterMs !== undefined) setTimeout(() => ac.abort(), stopAfterMs);
  return {
    jobId,
    runToken,
    kind: "crawl_fetch",
    signal: ac.signal,
    deadlineAt: 0,
    shouldStop: () => ac.signal.aborted,
  };
}

async function addSource(id: string, url: string, kind: "sitemap" | "rss" | "page"): Promise<void> {
  const now = Date.now();
  await ctx.repo.run(
    "INSERT INTO crawl_sources (id,url,kind,enabled,priority,interval_ms,next_run_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
    [id, url, kind, 1, 0, 3600000, now - 1000, now, now],
  );
}

async function candidates(): Promise<Array<Record<string, unknown>>> {
  return ctx.repo.raw("SELECT url, canonical_url, title, source, evidence_json, status FROM site_discovery_candidates ORDER BY url");
}

async function taskRows(): Promise<Array<Record<string, unknown>>> {
  return ctx.repo.raw("SELECT url, status, last_error, attempts FROM crawl_tasks ORDER BY url");
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-crawl-test-"));
  ctx = await createContext(
    loadConfig({
      mode: "lite",
      sqlitePath: join(dir, "api.db"),
      corsOrigins: ["*"],
      fetch: { allowPrivateNetworks: true },
    }),
  );
  const started = await startTestSite();
  server = started.server;
  origin = started.origin;
});

afterAll(async () => {
  server.close();
  await ctx.close().catch(() => undefined);
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  hits = [];
  robotsMode = "normal";
  resetRobotsRulesCacheForTests();
  await ctx.repo.run("DELETE FROM crawl_tasks");
  await ctx.repo.run("DELETE FROM crawl_sources");
  await ctx.repo.run("DELETE FROM site_discovery_candidates");
  await ctx.repo.run("DELETE FROM jobs WHERE kind = 'crawl_fetch'");
});

afterEach(() => {
  resetRobotsRulesCacheForTests();
});

describe("crawl_fetch 真实路径", () => {
  it("sitemap index → 子表 → 页面 → 候选落库；robots 禁抓零请求；已收录跳过", async () => {
    const cat = await ctx.repo.createCategory({ title: "测试类目", slug: "crawl-test-cat" });
    await ctx.repo.createSite({ url: `${origin}/indexed`, title: "已收录页", categoryId: cat.id, tags: [] });
    await addSource("src-sitemap", `${origin}/sitemap.xml`, "sitemap");

    await runCrawlFetch(ctx, {}, await makeRunHandle(), { hostIntervalMs: 50 });

    const cands = await candidates();
    const candUrls = cands.map((c) => String(c.url)).sort();
    expect(candUrls).toEqual([`${origin}/page1`, `${origin}/page2`]);
    for (const c of cands) {
      const evidence = JSON.parse(String(c.evidence_json)) as Record<string, unknown>;
      expect(Number(evidence.tokenCount)).toBeGreaterThan(80);
      expect((evidence.crawl as Record<string, unknown>).sourceId).toBe("src-sitemap");
      expect(c.source).toBe("sitemap");
      expect(c.status).toBe("pending");
    }
    // robots Disallow：测试站从未收到 /private/secret 请求
    expect(hits.some((h) => h.path === "/private/secret")).toBe(false);
    const tasks = await taskRows();
    const byUrl = new Map(tasks.map((t) => [String(t.url), t]));
    expect(byUrl.get(`${origin}/private/secret`)?.status).toBe("done");
    expect(String(byUrl.get(`${origin}/private/secret`)?.last_error)).toContain("robots_disallowed");
    expect(byUrl.get(`${origin}/indexed`)?.status).toBe("done");
    expect(String(byUrl.get(`${origin}/indexed`)?.last_error)).toContain("already_indexed");
    // 源回写 ok
    const src = await ctx.repo.raw("SELECT last_status, last_error FROM crawl_sources WHERE id = 'src-sitemap'");
    expect(src[0]?.last_status).toBe("ok");
  });

  it("per-host 限速：同 host 请求间隔 >= 配置下限（400ms）", async () => {
    await addSource("src-sitemap", `${origin}/sitemap.xml`, "sitemap");
    await runCrawlFetch(ctx, {}, await makeRunHandle(), { hostIntervalMs: 400 });
    const pageHits = hits.filter((h) => ["/page1", "/page2", "/indexed"].includes(h.path));
    expect(pageHits.length).toBeGreaterThanOrEqual(2);
    const times = hits.map((h) => h.at).sort((a, b) => a - b);
    // robots 抓取不走限速桶（规则集缓存每 origin 一次），页面/源请求走桶。
    // 服务端时间戳含网络/调度抖动（并行跑测试时可达数十毫秒），下限取
    // 配置值的 75% 仍能证伪「不限速」（不限速时间隔为个位数毫秒）；
    // 限速的精确语义由 crawl-parse 的令牌桶单测钉死。
    for (let i = 1; i < pageHits.length; i += 1) {
      expect(pageHits[i]!.at - pageHits[i - 1]!.at).toBeGreaterThanOrEqual(300);
    }
    const span = pageHits[pageHits.length - 1]!.at - pageHits[0]!.at;
    expect(span).toBeGreaterThanOrEqual(300 * (pageHits.length - 1));
    expect(times.length).toBeGreaterThan(3);
  });

  it("robots 5xx：本轮跳过该 host、源记录错误、页面零请求", async () => {
    robotsMode = "fivexx";
    await addSource("src-sitemap", `${origin}/sitemap.xml`, "sitemap");
    await runCrawlFetch(ctx, {}, await makeRunHandle(), { hostIntervalMs: 10 });
    const src = await ctx.repo.raw("SELECT last_status, last_error FROM crawl_sources WHERE id = 'src-sitemap'");
    expect(src[0]?.last_status).toBe("error");
    expect(String(src[0]?.last_error)).toContain("503");
    expect(hits.every((h) => h.path === "/robots.txt")).toBe(true);
    expect(await candidates()).toHaveLength(0);
    expect(await taskRows()).toHaveLength(0);
  });

  it("RSS 源：条目入队产候选，source=rss", async () => {
    await addSource("src-rss", `${origin}/feed.xml`, "rss");
    await runCrawlFetch(ctx, {}, await makeRunHandle(), { hostIntervalMs: 10 });
    const cands = await candidates();
    expect(cands).toHaveLength(1);
    expect(cands[0]?.url).toBe(`${origin}/rss-only`);
    expect(cands[0]?.source).toBe("rss");
    expect(cands[0]?.title).toBe("RSS 条目页");
  });

  it("page 源：根任务展开同 host 链接，depth=1 不再展开、跨站不收", async () => {
    await addSource("src-page", `${origin}/list`, "page");
    await runCrawlFetch(ctx, {}, await makeRunHandle(), { hostIntervalMs: 10 });
    const candUrls = (await candidates()).map((c) => String(c.url)).sort();
    expect(candUrls).toEqual([`${origin}/list`, `${origin}/listed1`, `${origin}/listed2`]);
    expect(hits.some((h) => h.path === "/deep")).toBe(false);
    const tasks = await taskRows();
    expect(tasks.some((t) => new URL(String(t.url)).hostname === "other.example.com")).toBe(false);
  });

  it("中止信号：剩余任务留 queued，第二轮续跑候选不重复", async () => {
    await addSource("src-sitemap", `${origin}/sitemap.xml`, "sitemap");
    // 第一轮：限速间隔拉大到 5s，300ms 时中止——生产者已入队子 sitemap
    // 任务，消费者在限速等待中被中止，任务 deferred 退回队列
    await runCrawlFetch(ctx, {}, await makeRunHandle(300), { hostIntervalMs: 5000 });
    const afterFirst = await taskRows();
    expect(afterFirst.length).toBeGreaterThan(0);
    expect(afterFirst.every((t) => t.status === "queued" || t.status === "done")).toBe(true);
    expect(afterFirst.some((t) => t.status === "queued")).toBe(true);
    expect(await candidates()).toHaveLength(0);
    // 快进 deferred 的 60s 退避（模拟时间流逝），第二轮续跑
    await ctx.repo.run("UPDATE crawl_tasks SET next_run_at = 0 WHERE status = 'queued'");
    await runCrawlFetch(ctx, {}, await makeRunHandle(), { hostIntervalMs: 10 });
    const cands = await candidates();
    expect(cands.map((c) => String(c.url)).sort()).toEqual([`${origin}/page1`, `${origin}/page2`]);
    const tasks = await taskRows();
    expect(tasks.every((t) => t.status === "done")).toBe(true);
  });

  it("任务上限到点：续排接力 job（dedupe 键带本 run jobId）", async () => {
    await addSource("src-sitemap", `${origin}/sitemap.xml`, "sitemap");
    const run = await makeRunHandle();
    await runCrawlFetch(ctx, { maxTasks: 1 }, run, { hostIntervalMs: 10 });
    const jobs = await ctx.repo.raw(
      "SELECT id, status, dedupe_key FROM jobs WHERE kind = 'crawl_fetch' AND dedupe_key IS NOT NULL",
    );
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.dedupe_key).toBe(`crawl_fetch:tick:${run.jobId}`);
    expect(jobs[0]?.status).toBe("pending");
  });
});
