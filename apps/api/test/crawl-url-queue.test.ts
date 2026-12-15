import { beforeEach, describe, expect, it, vi } from "vitest";
let handleCrawlUrlQueue: typeof import("../src/jobs/tasks/crawl-url-queue.task.ts").handleCrawlUrlQueue;

const mocks = vi.hoisted(() => ({ guardedFetch: vi.fn() }));
vi.mock("@navhub/ai", () => ({ guardedFetch: mocks.guardedFetch }));

function makeContext(rows: Array<Record<string, unknown>>, claimSucceeds = true, existingEvidence: Record<string, unknown> = {}, completionSucceeds = true) {
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  const ctx = {
    config: { fetch: { timeoutMs: 5000, maxBytes: 2_000_000, maxRedirects: 5, allowPrivateNetworks: false, userAgent: "NavHubBot/1.0" } },
    repo: {
      raw: vi.fn(async (sql: string, params: unknown[] = []) => {
        statements.push({ sql, params });
        if (sql.includes("attempts = attempts + 1") && sql.includes("RETURNING attempts")) {
          return claimSucceeds ? [{ attempts: 1 }] : [];
        }
        if (sql.includes("UPDATE crawl_tasks SET status = 'done'") && sql.includes("RETURNING id")) {
          return completionSucceeds ? [{ id: params[1] }] : [];
        }
        if (sql.includes("SELECT evidence_json FROM site_discovery_candidates")) {
          return [{ evidence_json: JSON.stringify(existingEvidence) }];
        }
        if (sql.includes("SELECT COUNT(*) AS total FROM crawl_tasks")) return [{ total: 0 }];
        return sql.includes("FROM crawl_tasks") ? rows : [];
      }),
      run: vi.fn(async (sql: string, params: unknown[] = []) => { statements.push({ sql, params }); }),
      recordEvent: vi.fn(async () => {}),
    },
  };
  return { ctx, statements };
}
const run = {
  signal: new AbortController().signal, runToken: "run-token", shouldStop: () => false,
} as never;

describe("Crawl URL 队列消费者", () => {
  beforeEach(async () => {
    vi.resetModules();
    ({ handleCrawlUrlQueue } = await import("../src/jobs/tasks/crawl-url-queue.task.ts"));
    mocks.guardedFetch.mockReset();
  });

  it("未取得任务租约时不访问 robots.txt 或落地页", async () => {
    const { ctx } = makeContext([{
      id: "task-race", url: "https://race.example/page", canonical_url: "race.example/page",
      host: "race.example", source: "crawl:source-1", payload_json: JSON.stringify({ candidateId: "candidate-x" }),
      attempts: 0, max_attempts: 6,
    }], false);
    const result = await handleCrawlUrlQueue(ctx as never, run, { now: () => 1000 });
    expect(result).toMatchObject({ selected: 1, completed: 0, skipped: 1 });
    expect(mocks.guardedFetch).not.toHaveBeenCalled();
  });

  it("抓取落地页并保存正文指纹和补充元数据", async () => {
    const { ctx, statements } = makeContext([{
      id: "task-1", url: "https://example.com/tool", canonical_url: "example.com/tool",
      host: "example.com", source: "crawl:source-1",
      payload_json: JSON.stringify({ candidateId: "candidate-1", sourceId: "source-1" }),
      attempts: 0, max_attempts: 6,
    }], true, { sourceKind: "sitemap", discoveryFingerprint: "original-discovery-proof" });
    mocks.guardedFetch.mockResolvedValueOnce({
      status: 404, finalUrl: "https://example.com/robots.txt", truncated: false, body: "",
    }).mockResolvedValueOnce({
      status: 200, finalUrl: "https://example.com/tool", truncated: false,
      contentType: "text/html", bytes: 120,
      body: "<html><head><title>工具页面</title><meta name=\"description\" content=\"工具介绍\"></head></html>",
    });
    const result = await handleCrawlUrlQueue(ctx as never, run, { now: () => 1000 });
    expect(result).toMatchObject({ selected: 1, completed: 1, retried: 0, failed: 0 });
    const candidateUpdate = statements.find((item) => item.sql.includes("UPDATE site_discovery_candidates"));
    expect(candidateUpdate?.params[0]).toBe("工具页面");
    expect(candidateUpdate?.params[1]).toBe("工具介绍");
    // 候选证据写入必须与当前有效租约绑定；过期 worker 不得覆盖新 worker 的证据。
    expect(candidateUpdate?.sql).toContain("EXISTS (");
    expect(candidateUpdate?.sql).toContain("lease_owner = ?");
    expect(candidateUpdate?.sql).toContain("lease_expires_at > ?");
    expect(candidateUpdate?.params.slice(-3)).toEqual(["task-1", "run-token", 1000]);
    const savedEvidence = JSON.parse(String(candidateUpdate?.params[2]));
    expect(savedEvidence.contentFingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(savedEvidence).toMatchObject({ sourceKind: "sitemap", discoveryFingerprint: "original-discovery-proof" });
    const completedUpdate = statements.find((item) => item.sql.includes("SET status = 'done'"));
    expect(completedUpdate?.sql).toContain("lease_expires_at > ?");
    expect(completedUpdate?.params.slice(-2)).toEqual(["run-token", 1000]);
  });

  it("完成更新未命中有效租约时不把其他 Worker 的完成状态计入 summary", async () => {
    const { ctx } = makeContext([{
      id: "expired-before-complete", url: "https://lease.example/page", canonical_url: "lease.example/page",
      host: "lease.example", source: "crawl:source-1", payload_json: JSON.stringify({ candidateId: "candidate-x" }), attempts: 0, max_attempts: 6,
    }], true, {}, false);
    mocks.guardedFetch.mockResolvedValueOnce({
      status: 404, finalUrl: "https://lease.example/robots.txt", truncated: false, body: "",
    }).mockResolvedValueOnce({
      status: 200, finalUrl: "https://lease.example/page", truncated: false,
      contentType: "text/html", bytes: 80, body: "<html><title>页面</title></html>",
    });
    const result = await handleCrawlUrlQueue(ctx as never, run, { now: () => 1000 });
    expect(result).toMatchObject({ selected: 1, completed: 0, skipped: 1, retried: 0, failed: 0 });
  });

  it("同域名 robots 规则缓存必须按每个队列 URL 路径重新判定", async () => {
    const { ctx } = makeContext([
      { id: "public", url: "https://same.example/public/page", canonical_url: "same.example/public/page", host: "same.example", source: "crawl:source-1", payload_json: JSON.stringify({ candidateId: "candidate-x" }), attempts: 0, max_attempts: 6 },
      { id: "private", url: "https://same.example/private/page", canonical_url: "same.example/private/page", host: "same.example", source: "crawl:source-1", payload_json: JSON.stringify({ candidateId: "candidate-x" }), attempts: 0, max_attempts: 6 },
    ]);
    mocks.guardedFetch.mockResolvedValueOnce({
      status: 200, finalUrl: "https://same.example/robots.txt", truncated: false,
      body: "User-agent: *\nDisallow: /private\n",
    }).mockResolvedValueOnce({
      status: 200, finalUrl: "https://same.example/public/page", truncated: false,
      contentType: "text/html", bytes: 80, body: "<html><title>公开页面</title></html>",
    });
    const result = await handleCrawlUrlQueue(ctx as never, run, { now: () => 1000 });
    expect(result).toMatchObject({ selected: 2, completed: 1, robotsDenied: 1, retried: 0, failed: 0 });
    expect(mocks.guardedFetch).toHaveBeenCalledTimes(2);
  });

  it("robots.txt 重定向必须失败关闭，不能在未检查目标规则时继续", async () => {
    const { ctx } = makeContext([{
      id: "robots-redirect", url: "https://redirect.example/page", canonical_url: "redirect.example/page",
      host: "redirect.example", source: "crawl:source-1", payload_json: JSON.stringify({ candidateId: "candidate-x" }), attempts: 0, max_attempts: 6,
    }]);
    mocks.guardedFetch.mockRejectedValueOnce(new Error("重定向次数超过 0 次"));
    const result = await handleCrawlUrlQueue(ctx as never, run, { now: () => 1000 });
    expect(result.retried).toBe(1);
    expect(mocks.guardedFetch).toHaveBeenCalledTimes(1);
    expect(mocks.guardedFetch.mock.calls[0]?.[1]).toMatchObject({ maxRedirects: 0 });
  });

  it("临时网络失败时清除租约并安排指数退避", async () => {
    const { ctx, statements } = makeContext([{
      id: "task-2", url: "https://retry.example/page", canonical_url: "retry.example/page",
      host: "retry.example", source: "crawl:source-1", payload_json: JSON.stringify({ candidateId: "candidate-x" }),
      attempts: 0, max_attempts: 6,
    }]);
    mocks.guardedFetch.mockResolvedValueOnce({
      status: 404, finalUrl: "https://retry.example/robots.txt", truncated: false, body: "",
    }).mockRejectedValueOnce(new Error("timeout"));
    const result = await handleCrawlUrlQueue(ctx as never, run, { now: () => 1000 });
    expect(result.retried).toBe(1);
    const retry = statements.find((item) => item.sql.includes("SET status = ?, next_run_at"));
    expect(retry?.params[0]).toBe("queued");
    expect(retry?.params[1]).toBe(61_000);
  });

  it("robots.txt 禁止抓取时终止任务，不请求落地页", async () => {
    const { ctx, statements } = makeContext([{
      id: "task-3", url: "https://blocked.example/private/page", canonical_url: "blocked.example/private/page",
      host: "blocked.example", source: "crawl:source-1", payload_json: JSON.stringify({ candidateId: "candidate-x" }),
      attempts: 0, max_attempts: 6,
    }]);
    mocks.guardedFetch.mockResolvedValueOnce({
      status: 200, finalUrl: "https://blocked.example/robots.txt", truncated: false,
      body: "User-agent: *\nDisallow: /private\n",
    });
    const result = await handleCrawlUrlQueue(ctx as never, run, { now: () => 1000 });
    expect(result.robotsDenied).toBe(1);
    expect(mocks.guardedFetch).toHaveBeenCalledTimes(1);
    expect(statements.some((item) => item.sql.includes("status = 'dead_letter'") && item.params.includes("robots.txt 不允许抓取"))).toBe(true);
  });

  it("确定性失败（404）直接 dead_letter，不烧满重试次数", async () => {
    const { ctx, statements } = makeContext([{
      id: "task-404", url: "https://gone.example/page", canonical_url: "gone.example/page",
      host: "gone.example", source: "crawl:source-1",
      payload_json: JSON.stringify({ candidateId: "candidate-404" }),
      attempts: 0, max_attempts: 6,
    }]);
    mocks.guardedFetch.mockResolvedValueOnce({
      status: 404, finalUrl: "https://gone.example/robots.txt", truncated: false, body: "",
    }).mockResolvedValueOnce({
      status: 404, finalUrl: "https://gone.example/page", truncated: false, body: "",
    });
    const result = await handleCrawlUrlQueue(ctx as never, run, { now: () => 1000 });
    expect(result).toMatchObject({ selected: 1, completed: 0, retried: 0, failed: 1 });
    const terminal = statements.find((item) => item.sql.includes("SET status = ?, next_run_at"));
    expect(terminal?.params[0]).toBe("dead_letter");
  });

  it("payload 缺 candidateId 明确 dead_letter 且不发抓取请求（不静默 completed）", async () => {
    const { ctx, statements } = makeContext([{
      id: "task-foreign", url: "https://foreign.example/page", canonical_url: "foreign.example/page",
      host: "foreign.example", source: "crawl:source-1", payload_json: "{}",
      attempts: 0, max_attempts: 6,
    }]);
    const result = await handleCrawlUrlQueue(ctx as never, run, { now: () => 1000 });
    expect(result).toMatchObject({ selected: 1, completed: 0, failed: 1 });
    expect(mocks.guardedFetch).not.toHaveBeenCalled();
    expect(statements.some((item) => item.sql.includes("status = 'dead_letter'") && item.params.some((x) => String(x).includes("candidateId")))).toBe(true);
  });

  it("认领 SQL 只认领本管线任务（source 前缀分流，F2-01）", async () => {
    const { ctx, statements } = makeContext([]);
    await handleCrawlUrlQueue(ctx as never, run, { now: () => 1000 });
    const select = statements.find((item) => item.sql.includes("FROM crawl_tasks") && item.sql.includes("ORDER BY"));
    expect(select?.sql).toContain("source LIKE 'crawl:%'");
  });
});
