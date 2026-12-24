import { beforeEach, describe, expect, it, vi } from "vitest";
let handleCrawlSources: typeof import("../src/jobs/tasks/crawl-sources.task.ts").handleCrawlSources;

const mocks = vi.hoisted(() => ({ guardedFetch: vi.fn(), upsertSiteDiscoveryCandidate: vi.fn() }));
const { guardedFetch, upsertSiteDiscoveryCandidate } = mocks;
vi.mock("@navhub/ai", () => ({ guardedFetch: mocks.guardedFetch }));
vi.mock("@navhub/store", () => ({ upsertSiteDiscoveryCandidate: mocks.upsertSiteDiscoveryCandidate }));

function makeContext(rows: Array<Record<string, unknown>>, claimSucceeds = true) {
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  const ctx = {
    config: { fetch: { timeoutMs: 5000, maxBytes: 2_000_000, maxRedirects: 5, allowPrivateNetworks: false, userAgent: "NavHubTest" } },
    repo: {
      raw: vi.fn(async (sql: string, params: unknown[] = []) => {
        statements.push({ sql, params });
        if (sql.startsWith("SELECT id,url,kind,interval_ms,priority,next_run_at FROM crawl_sources")) return rows;
        if (sql.startsWith("SELECT id FROM site_discovery_candidates")) return [];
        return [];
      }),
      run: vi.fn(async (sql: string, params: unknown[] = []) => { statements.push({ sql, params }); }),
      runCount: vi.fn(async (sql: string, params: unknown[] = []) => {
        statements.push({ sql, params });
        return claimSucceeds ? 1 : 0;
      }),
      recordEvent: vi.fn(async () => {}),
    },
  };
  return { ctx, statements };
}
const run = { signal: new AbortController().signal, shouldStop: () => false } as { signal: AbortSignal; shouldStop(): boolean };
const robots404 = (host: string) => ({ status: 404, finalUrl: "https://" + host + "/robots.txt", truncated: false, body: "" });

describe("handleCrawlSources", () => {
  beforeEach(async () => {
    vi.resetModules();
    ({ handleCrawlSources } = await import("../src/jobs/tasks/crawl-sources.task.ts"));
    guardedFetch.mockReset();
    upsertSiteDiscoveryCandidate.mockReset();
  });

  it("抓取 RSS 后只写待审核候选，并更新来源下次运行时间", async () => {
    const { ctx, statements } = makeContext([{ id: "src-1", url: "https://example.com/feed.xml", kind: "rss", interval_ms: 3_600_000 }]);
    guardedFetch.mockResolvedValueOnce(robots404("example.com")).mockResolvedValueOnce({
      status: 200, finalUrl: "https://example.com/feed.xml", truncated: false,
      body: '<rss><channel><item><title>新工具</title><link>https://example.com/tool</link><description>工具介绍</description></item></channel></rss>',
    });
    upsertSiteDiscoveryCandidate.mockResolvedValue({ id: "candidate-1" });
    const summary = await handleCrawlSources(ctx as never, run as never, { now: () => 1000 });
    expect(summary).toMatchObject({ sources: 1, succeeded: 1, failed: 0, discovered: 1 });
    expect(upsertSiteDiscoveryCandidate).toHaveBeenCalledTimes(1);
    const queueInsert = statements.find((entry) => entry.sql.includes("INSERT INTO crawl_tasks"));
    expect(queueInsert).toBeDefined();
    expect(JSON.parse(String(queueInsert?.params[5])).candidateId).toBe("candidate-1");
    expect(upsertSiteDiscoveryCandidate.mock.calls[0]?.[1]).toMatchObject({
      url: "https://example.com/tool", title: "新工具", description: "工具介绍", source: "crawl:src-1",
    });
    expect(statements.some((entry) => entry.sql.includes("last_status = ?") && entry.params.includes("ok"))).toBe(true);
    expect(guardedFetch.mock.calls[0]?.[1]).toMatchObject({ maxRedirects: 0 });
    expect(guardedFetch.mock.calls[1]?.[1]).toMatchObject({ maxRedirects: 0 });
    expect(guardedFetch.mock.calls[1]?.[2]).toMatchObject({ signal: run.signal });
  });

  it("跨域重定向在逐跳 robots 检查完成前必须失败关闭", async () => {
    const { ctx, statements } = makeContext([{ id: "redirect", url: "https://source.example/feed.xml", kind: "rss", interval_ms: 3_600_000 }]);
    guardedFetch.mockResolvedValueOnce(robots404("source.example"))
      // guardedFetch(maxRedirects: 0) 对 301/302/303/307/308 会拒绝并抛错，
      // 不会把 302 当成普通响应返回；这里模拟真实出口行为。
      .mockRejectedValueOnce(new Error("重定向次数超过 0 次"));
    await expect(handleCrawlSources(ctx as never, run as never, { now: () => 1000 }))
      .rejects.toThrow("已安排 JobRunner 退避重试");
    expect(guardedFetch).toHaveBeenCalledTimes(2);
    expect(guardedFetch.mock.calls[1]?.[1]).toMatchObject({ maxRedirects: 0 });
    expect(upsertSiteDiscoveryCandidate).not.toHaveBeenCalled();
    expect(statements.some((entry) => entry.sql.includes("last_status = ?") && entry.params.includes("error"))).toBe(true);
  });

  it("同域名 robots 规则缓存必须按每个目标路径重新判定", async () => {
    const { ctx } = makeContext([
      { id: "public", url: "https://same.example/public/feed.xml", kind: "rss", interval_ms: 3_600_000 },
      { id: "private", url: "https://same.example/private/feed.xml", kind: "rss", interval_ms: 3_600_000 },
    ]);
    guardedFetch.mockResolvedValueOnce({
      status: 200, finalUrl: "https://same.example/robots.txt", truncated: false,
      body: "User-agent: *\nDisallow: /private\n",
    }).mockResolvedValueOnce({
      status: 200, finalUrl: "https://same.example/public/feed.xml", truncated: false,
      body: '<rss><channel><item><title>公开工具</title><link>https://same.example/public/tool</link></item></channel></rss>',
    });
    upsertSiteDiscoveryCandidate.mockResolvedValue({});
    const summary = await handleCrawlSources(ctx as never, run as never, { now: () => 1000 });
    expect(summary).toMatchObject({ sources: 2, succeeded: 1, failed: 0, robotsDenied: 1, discovered: 1 });
    expect(guardedFetch).toHaveBeenCalledTimes(2);
    expect(upsertSiteDiscoveryCandidate).toHaveBeenCalledTimes(1);
  });

  it("来源抓取失败记录错误并安排短退避，不中断本轮", async () => {
    const { ctx, statements } = makeContext([
      { id: "bad", url: "https://bad.example/feed", kind: "rss", interval_ms: 3_600_000 },
      { id: "good", url: "https://good.example/feed", kind: "rss", interval_ms: 3_600_000 },
    ]);
    guardedFetch.mockResolvedValueOnce(robots404("bad.example"))
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce(robots404("good.example"))
      .mockResolvedValueOnce({
        status: 200, finalUrl: "https://good.example/feed", truncated: false,
        body: '<rss><channel><item><title>有效</title><link>https://good.example/item</link></item></channel></rss>',
      });
    upsertSiteDiscoveryCandidate.mockResolvedValue({});
    await expect(handleCrawlSources(ctx as never, run as never, { now: () => 1000 }))
      .rejects.toThrow("已安排 JobRunner 退避重试");
    expect(statements.some((entry) => entry.sql.includes("last_status = ?") && entry.params.includes("error"))).toBe(true);
    expect(ctx.repo.recordEvent).toHaveBeenCalledWith("crawl_source_error", expect.any(Object));
  });

  it("robots.txt 明确禁止时不抓取来源，并记录 robots_denied", async () => {
    const { ctx, statements } = makeContext([{ id: "blocked", url: "https://blocked.example/private/feed", kind: "rss", interval_ms: 3_600_000 }]);
    guardedFetch.mockResolvedValueOnce({
      status: 200, finalUrl: "https://blocked.example/robots.txt", truncated: false,
      body: "User-agent: *\nDisallow: /private\n",
    });
    const summary = await handleCrawlSources(ctx as never, run as never, { now: () => 1000 });
    expect(summary.robotsDenied).toBe(1);
    expect(guardedFetch).toHaveBeenCalledTimes(1);
    expect(statements.some((entry) => entry.sql.includes("last_status = ?") && entry.params.includes("robots_denied"))).toBe(true);
    expect(upsertSiteDiscoveryCandidate).not.toHaveBeenCalled();
  });

  it("Sitemap 子文件跨域重定向必须拒绝，不能跳过目标 robots 检查", async () => {
    const { ctx } = makeContext([{ id: "index-redirect", url: "https://root.example/sitemap.xml", kind: "sitemap", interval_ms: 3_600_000 }]);
    guardedFetch.mockResolvedValueOnce(robots404("root.example"))
      .mockResolvedValueOnce({
        status: 200, finalUrl: "https://root.example/sitemap.xml", truncated: false,
        body: "<sitemapindex><sitemap><loc>https://child.example/child.xml</loc></sitemap></sitemapindex>",
      })
      .mockResolvedValueOnce(robots404("child.example"))
      // maxRedirects: 0 时真实 guardedFetch 会抛出重定向超限错误。
      .mockRejectedValueOnce(new Error("重定向次数超过 0 次"));
    await expect(handleCrawlSources(ctx as never, run as never, { now: () => 1000 }))
      .rejects.toThrow("已安排 JobRunner 退避重试");
    expect(guardedFetch).toHaveBeenCalledTimes(4);
    expect(guardedFetch.mock.calls[3]?.[1]).toMatchObject({ maxRedirects: 0 });
    expect(upsertSiteDiscoveryCandidate).not.toHaveBeenCalled();
  });

  it("Sitemap index 跨域子表也必须遵守子域 robots.txt", async () => {
    const { ctx } = makeContext([{ id: "index", url: "https://root.example/sitemap.xml", kind: "sitemap", interval_ms: 3_600_000 }]);
    guardedFetch.mockResolvedValueOnce(robots404("root.example"))
      .mockResolvedValueOnce({
        status: 200, finalUrl: "https://root.example/sitemap.xml", truncated: false,
        body: "<sitemapindex><sitemap><loc>https://other.example/child.xml</loc></sitemap></sitemapindex>",
      })
      .mockResolvedValueOnce({
        status: 200, finalUrl: "https://other.example/robots.txt", truncated: false,
        body: "User-agent: *\nDisallow: /\n",
      });
    const summary = await handleCrawlSources(ctx as never, run as never, { now: () => 1000 });
    expect(summary.robotsDenied).toBe(1);
    expect(guardedFetch).toHaveBeenCalledTimes(3);
    expect(upsertSiteDiscoveryCandidate).not.toHaveBeenCalled();
  });

  it("源级认领失败（另一管线/副本已抢占）时跳过该源不抓取", async () => {
    const { ctx } = makeContext(
      [{ id: "src-1", url: "https://example.com/feed.xml", kind: "rss", interval_ms: 3_600_000, next_run_at: 500 }],
      false,
    );
    const summary = await handleCrawlSources(ctx as never, run as never, { now: () => 1000 });
    expect(summary).toMatchObject({ sources: 1, succeeded: 0, skipped: 1, discovered: 0 });
    expect(guardedFetch).not.toHaveBeenCalled();
  });

  it("毒丸条目隔离：单条候选写入失败不拖垮整源，源按 partial 收尾", async () => {
    const { ctx, statements } = makeContext([{ id: "src-1", url: "https://example.com/feed.xml", kind: "rss", interval_ms: 604_800_000, next_run_at: 500 }]);
    guardedFetch.mockResolvedValueOnce(robots404("example.com")).mockResolvedValueOnce({
      status: 200, finalUrl: "https://example.com/feed.xml", truncated: false,
      body: '<rss><channel><item><title>坏条目</title><link>https://example.com/bad</link></item><item><title>好条目</title><link>https://example.com/good</link></item></channel></rss>',
    });
    upsertSiteDiscoveryCandidate
      .mockRejectedValueOnce(new Error("poison"))
      .mockResolvedValueOnce({ id: "candidate-good" });
    const summary = await handleCrawlSources(ctx as never, run as never, { now: () => 1000 });
    expect(summary).toMatchObject({ sources: 1, succeeded: 1, failed: 0, discovered: 1 });
    const finalUpdate = statements.filter((entry) => entry.sql.includes("last_status = ?")).at(-1);
    expect(finalUpdate?.params).toContain("partial");
    // partial 不推进整周期（7 天）：next_run_at 只推 1 小时
    expect(finalUpdate?.params).toContain(1000 + 3_600_000);
  });
});
