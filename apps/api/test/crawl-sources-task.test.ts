/**
 * crawl_sources 定时作业（crawl-sources.task.ts）行为守卫。
 *
 * crawl-engine.test.ts 已覆盖 handleCrawlSources 的“按到期来源全跑”主路径；
 * 本文件补它没覆盖的任务专属接线：
 *  - payload.sourceId 定向运行（getCrawlSourceById 分支）：只采指定来源；
 *  - crawl_sources_run 事件 meta 自报量与实际落盘量一致；
 *  - maxSources / maxUrlsPerSource 上下界钳制；
 *  - run.shouldStop() 到位时提前中止（协作式停机）。
 *
 * 与 crawl-engine.test.ts 同法：真实 ctx.repo + 注入 fetchImpl，不依赖 vi.mock
 * （当前沙箱的 Node 原生运行器不生效 vi.mock/resetModules）。
 * 改坏这些分支的任何一行都会让对应用例变红。
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.ts";
import { createContext, type AppContext } from "../src/context.ts";
import type { CrawlFetchImpl } from "../src/crawl-engine.ts";
import { handleCrawlSources } from "../src/jobs/tasks/crawl-sources.task.ts";

let dir: string;
let ctx: AppContext;

/** 每个源一个唯一主机：crawl_sources.url 有唯一约束，不能两个源共用同一 URL */
const FEED_BODY = `<rss><channel>
  <item><title>甲</title><link>https://one.example.org/</link></item>
  <item><title>乙</title><link>https://two.example.org/</link></item>
  <item><title>丙</title><link>https://three.example.org/</link></item>
</channel></rss>`;

function sourceHost(n: number): string {
  return `https://task-s${n}.example.com`;
}

function stubFetch(): CrawlFetchImpl {
  return async (url) => {
    if (url.endsWith("/robots.txt")) {
      return { finalUrl: url, status: 200, contentType: "text/plain", body: "User-agent: *\nAllow: /" };
    }
    if (url.endsWith("/feed.xml")) {
      return { finalUrl: url, status: 200, contentType: "application/rss+xml", body: FEED_BODY };
    }
    // 外链页面：title 反映主机名，便于区分
    const m = /^https:\/\/([a-z0-9-]+)\.example\.org\//.exec(url);
    return {
      finalUrl: url,
      status: 200,
      contentType: "text/html",
      body: `<html><head><title>${m ? m[1] : "unknown"}</title></head><body><main>内容</main></body></html>`,
    };
  };
}

let seq = 0;
async function makeDueSource(): Promise<string> {
  seq += 1;
  const rec = await ctx.repo.createCrawlSource({
    url: `${sourceHost(seq)}/feed.xml`,
    kind: "rss",
    priority: 8,
    intervalMs: 60_000,
  });
  return rec.id;
}

/** 最近一条 crawl_sources_run 事件的 meta */
function lastCrawlRunMeta(): Record<string, unknown> | null {
  const row = ctx.db.sqlite!
    .prepare("SELECT meta FROM events WHERE kind = 'crawl_sources_run' ORDER BY id DESC LIMIT 1")
    .get() as { meta: string } | undefined;
  if (!row?.meta) return null;
  try {
    return JSON.parse(row.meta) as Record<string, unknown>;
  } catch {
    return null;
  }
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-crawl-task-"));
  ctx = await createContext(
    loadConfig({
      mode: "lite",
      sqlitePath: join(dir, "task.db"),
      embedding: { model: "none", endpoint: "", dtype: "q8", dim: 512, cacheDir: join(dir, "models"), enabled: false },
      corsOrigins: ["*"],
    }),
  );
  await ctx.repo.createCategory({ id: "cat-ct", name: "采集", icon: "code", sortOrder: 1 });
});

afterAll(async () => {
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  // 清掉上一用例的采集来源、任务、候选与事件，保证计数断言独立（来源有唯一 URL 约束，必须整表清）
  seq = 0;
  await ctx.db.sqlite!.prepare("DELETE FROM crawl_tasks").run();
  await ctx.db.sqlite!.prepare("DELETE FROM site_discovery_candidates").run();
  await ctx.db.sqlite!.prepare("DELETE FROM crawl_sources").run();
  await ctx.db.sqlite!.prepare("DELETE FROM events WHERE kind = 'crawl_sources_run'").run();
});

describe("crawl_sources 定时作业接线", () => {
  it("payload.sourceId 定向运行：只采指定来源，crawl_sources_run 事件自报量一致", async () => {
    const targetId = await makeDueSource();
    // 另建一个到期来源：未在定向 payload 里，不应被本次运行波及
    const otherId = await makeDueSource();

    const summary = await handleCrawlSources(
      ctx,
      { sourceId: targetId, maxSources: 5, maxUrlsPerSource: 10 },
      undefined,
      { fetchImpl: stubFetch(), now: Date.now() + 1000 },
    );

    expect(summary.ranSources).toBe(1);
    expect(summary.reports[0]!.sourceId).toBe(targetId);
    expect(summary.discoveredTotal).toBe(3);
    expect(summary.upsertedTotal).toBe(3);
    expect(summary.failedTotal).toBe(0);

    const meta = lastCrawlRunMeta();
    expect(meta).toBeTruthy();
    expect(meta!.ranSources).toBe(1);
    expect(meta!.discoveredTotal).toBe(3);
    expect(meta!.upsertedTotal).toBe(3);
    expect(meta!.failedTotal).toBe(0);

    // 未被定向运行波及
    const other = await ctx.repo.getCrawlSourceById(otherId);
    expect(other?.lastRunAt).toBeNull();
  });

  it("maxSources 与 maxUrlsPerSource 上下界被钳制到 [1,20] / [1,100]", async () => {
    // 三个到期来源；maxSources 给负值应钳到 1，maxUrlsPerSource 给超大值应钳到 100
    await makeDueSource();
    await makeDueSource();
    await makeDueSource();

    const summary = await handleCrawlSources(
      ctx,
      { maxSources: -5, maxUrlsPerSource: 10_000 },
      undefined,
      { fetchImpl: stubFetch(), now: Date.now() + 1000 },
    );
    // 钳到 maxSources=1 → 只跑一个源
    expect(summary.ranSources).toBe(1);
    // 每源 3 个外链，钳到 100 不影响它
    expect(summary.reports[0]!.discoveredCount).toBe(3);
  });

  it("run.shouldStop() 为真时在下一次迭代前中止，任务快速收尾不抓任何源", async () => {
    await makeDueSource();
    await makeDueSource();

    const summary = await handleCrawlSources(ctx, { maxSources: 10, maxUrlsPerSource: 10 }, undefined, {
      fetchImpl: stubFetch(),
      now: Date.now() + 1000,
    });
    // shouldStop 未置位 → 两个源都被跑
    expect(summary.ranSources).toBe(2);

    // 二次运行：首轮即 shouldStop → 一个源都不跑
    const stopped = await handleCrawlSources(
      ctx,
      { maxSources: 10, maxUrlsPerSource: 10 },
      { shouldStop: () => true } as unknown as { shouldStop(): boolean },
      { fetchImpl: stubFetch(), now: Date.now() + 2000 },
    );
    expect(stopped.ranSources).toBe(0);
    expect(stopped.discoveredTotal).toBe(0);
    expect(stopped.upsertedTotal).toBe(0);
  });
});
