import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import {
  claimCrawlTasks,
  completeCrawlTask,
  countCrawlTasksByStatus,
  countDueCrawlTasks,
  enqueueCrawlTasks,
  reclaimExpiredCrawlLeases,
  type CrawlTaskPayload,
} from "../src/repository/crawl-tasks.ts";
import {
  claimCrawlSource,
  getCrawlSource,
  listDueCrawlSources,
  markCrawlSourceRun,
} from "../src/repository/crawl-sources.ts";

/**
 * P1-2 线A 守卫：crawl_tasks 队列状态机。
 * 不变量：canonical 去重、host 串行认领、租约过期回收、attempts 耗尽
 * dead_letter、deferred 不消耗尝试、CAS 回写防旧执行体覆盖。
 */
describe("采集任务队列 crawl_tasks", () => {
  let db: Db;
  let repo: Repository;
  beforeEach(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
  });
  afterEach(async () => { await db.close(); });

  const payload = (over: Partial<CrawlTaskPayload> = {}): CrawlTaskPayload => ({
    taskKind: "page", sourceId: "src-1", sourceKind: "sitemap", depth: 0, ...over,
  });
  const task = (url: string, over: Record<string, unknown> = {}) => ({
    url, canonicalUrl: url, host: new URL(url).host, source: "src-1",
    payload: payload(), now: 1000, ...over,
  });

  it("入队按 canonical_url 去重：同 URL 二次入队不新建行", async () => {
    const first = await enqueueCrawlTasks(repo, [
      task("https://a.example.com/1"), task("https://a.example.com/2"),
    ]);
    const second = await enqueueCrawlTasks(repo, [
      task("https://a.example.com/1"), task("https://a.example.com/3"),
    ]);
    expect(first).toBe(2);
    expect(second).toBe(1);
    expect(await countDueCrawlTasks(repo, 1000)).toBe(3);
  });

  it("host 串行认领：同 host 两任务只认领一条，不同 host 可并行认领", async () => {
    await enqueueCrawlTasks(repo, [
      task("https://a.example.com/1"), task("https://a.example.com/2"),
      task("https://b.example.com/1"), task("https://b.example.com/2"),
    ]);
    const claimed = await claimCrawlTasks(repo, { owner: "run-1", limit: 10, leaseMs: 60_000, now: 1000 });
    expect(claimed).toHaveLength(2);
    expect(new Set(claimed.map((t) => t.host)).size).toBe(2);
    expect(claimed.every((t) => t.status === "running" && t.attempts === 1)).toBe(true);
    // 已有 running 的 host 不再认领第二条
    const again = await claimCrawlTasks(repo, { owner: "run-2", limit: 10, leaseMs: 60_000, now: 1000 });
    expect(again).toHaveLength(0);
    // 一条完成后同 host 下一条可认领
    const aTask = claimed.find((t) => t.host === "a.example.com")!;
    expect(await completeCrawlTask(repo, aTask.id, "run-1", { kind: "done" }, 1001)).toBe(true);
    const next = await claimCrawlTasks(repo, { owner: "run-2", limit: 10, leaseMs: 60_000, now: 1002 });
    expect(next).toHaveLength(1);
    expect(next[0]!.url).toBe("https://a.example.com/2");
  });

  it("优先级高者先认领", async () => {
    await enqueueCrawlTasks(repo, [
      task("https://a.example.com/low", { priority: 0 }),
      task("https://b.example.com/high", { priority: 5 }),
    ]);
    const claimed = await claimCrawlTasks(repo, { owner: "run-1", limit: 1, leaseMs: 60_000, now: 1000 });
    expect(claimed[0]!.url).toBe("https://b.example.com/high");
  });

  it("retry 退避排期；attempts 耗尽自动 dead_letter", async () => {
    await enqueueCrawlTasks(repo, [task("https://a.example.com/1", { maxAttempts: 2 })]);
    const [t1] = await claimCrawlTasks(repo, { owner: "run-1", limit: 1, leaseMs: 60_000, now: 1000 });
    expect(await completeCrawlTask(repo, t1!.id, "run-1",
      { kind: "retry", error: "HTTP 500", retryAt: 5000 }, 1100)).toBe(true);
    // 退避未到不可认领
    expect(await claimCrawlTasks(repo, { owner: "run-1", limit: 1, leaseMs: 60_000, now: 4999 })).toHaveLength(0);
    const [t2] = await claimCrawlTasks(repo, { owner: "run-1", limit: 1, leaseMs: 60_000, now: 5000 });
    expect(t2!.attempts).toBe(2);
    expect(await completeCrawlTask(repo, t2!.id, "run-1",
      { kind: "retry", error: "HTTP 500", retryAt: 9000 }, 5100)).toBe(true);
    const counts = await countCrawlTasksByStatus(repo);
    expect(counts.dead_letter).toBe(1);
    expect(await countDueCrawlTasks(repo, 999_999)).toBe(0);
  });

  it("deferred 不消耗尝试次数（robots 本轮不可用）", async () => {
    await enqueueCrawlTasks(repo, [task("https://a.example.com/1", { maxAttempts: 1 })]);
    const [t1] = await claimCrawlTasks(repo, { owner: "run-1", limit: 1, leaseMs: 60_000, now: 1000 });
    expect(t1!.attempts).toBe(1);
    await completeCrawlTask(repo, t1!.id, "run-1",
      { kind: "deferred", error: "robots 5xx", retryAt: 2000 }, 1100);
    const [t2] = await claimCrawlTasks(repo, { owner: "run-1", limit: 1, leaseMs: 60_000, now: 2000 });
    // deferred 已退回计数：第二次认领后 attempts 仍为 1，不会被误判耗尽
    expect(t2!.attempts).toBe(1);
  });

  it("租约过期回收：未耗尽扫回 queued，耗尽直接 dead_letter", async () => {
    await enqueueCrawlTasks(repo, [
      task("https://a.example.com/1", { maxAttempts: 3 }),
      task("https://b.example.com/1", { maxAttempts: 1 }),
    ]);
    const claimed = await claimCrawlTasks(repo, { owner: "run-1", limit: 10, leaseMs: 1000, now: 1000 });
    expect(claimed).toHaveLength(2);
    // 租约未过期不回收
    expect(await reclaimExpiredCrawlLeases(repo, 1500)).toEqual({ requeued: 0, deadLettered: 0 });
    // 过期后：a（attempts=1<3）回 queued，b（attempts=1>=1）dead_letter
    expect(await reclaimExpiredCrawlLeases(repo, 2001)).toEqual({ requeued: 1, deadLettered: 1 });
    const counts = await countCrawlTasksByStatus(repo);
    expect(counts.queued).toBe(1);
    expect(counts.dead_letter).toBe(1);
  });

  it("分流认领：url-queue 管线任务（source=crawl:<id>）不被本消费者认领/计数/回收", async () => {
    await enqueueCrawlTasks(repo, [task("https://a.example.com/1")]);
    // 直接插一条 url-queue 管线任务（payload 无 taskKind）
    await repo.run(
      `INSERT INTO crawl_tasks (id,url,canonical_url,host,source,payload_json,status,priority,attempts,max_attempts,next_run_at,created_at,updated_at)
       VALUES ('foreign-1','https://b.example.com/1','https://b.example.com/1','b.example.com','crawl:src-9','{"candidateId":"c1"}','queued',99,0,6,1000,1000,1000)`,
    );
    await repo.run(
      `INSERT INTO crawl_tasks (id,url,canonical_url,host,source,payload_json,status,priority,attempts,max_attempts,next_run_at,lease_owner,lease_expires_at,created_at,updated_at)
       VALUES ('foreign-2','https://c.example.com/1','https://c.example.com/1','c.example.com','crawl:src-9','{"candidateId":"c2"}','running',99,6,6,1000,'other',500,1000,1000)`,
    );
    const claimed = await claimCrawlTasks(repo, { owner: "run-1", limit: 10, leaseMs: 60_000, now: 1000 });
    expect(claimed.map((t) => t.url)).toEqual(["https://a.example.com/1"]);
    expect(claimed[0]!.payload?.pipeline).toBe("crawl_fetch");
    expect(await countDueCrawlTasks(repo, 1000)).toBe(0);
    // 过期租约回收不碰 foreign running 行（attempts 已耗尽也不 dead_letter）
    expect(await reclaimExpiredCrawlLeases(repo, 2000)).toEqual({ requeued: 0, deadLettered: 0 });
    const counts = await countCrawlTasksByStatus(repo);
    expect(counts.queued).toBe(1);
    expect(counts.running).toBe(2);
  });

  it("CAS 回写：旧执行体（owner 不符）回写失败，不覆盖新状态", async () => {
    await enqueueCrawlTasks(repo, [task("https://a.example.com/1")]);
    const [t1] = await claimCrawlTasks(repo, { owner: "run-1", limit: 1, leaseMs: 1000, now: 1000 });
    // 租约过期被 run-2 接管
    const [t2] = await claimCrawlTasks(repo, { owner: "run-2", limit: 1, leaseMs: 60_000, now: 2001 });
    expect(t2!.id).toBe(t1!.id);
    expect(await completeCrawlTask(repo, t1!.id, "run-1", { kind: "done" }, 2100)).toBe(false);
    expect(await completeCrawlTask(repo, t2!.id, "run-2", { kind: "hold_for_review", error: "SSRF 拦截" }, 2200)).toBe(true);
    const counts = await countCrawlTasksByStatus(repo);
    expect(counts.hold_for_review).toBe(1);
  });
});

describe("采集源到期扫描 crawl_sources", () => {
  let db: Db;
  let repo: Repository;
  beforeEach(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
    await repo.run(
      "INSERT INTO crawl_sources (id,url,kind,enabled,priority,interval_ms,next_run_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
      ["s1", "https://a.example.com/sitemap.xml", "sitemap", 1, 0, 3600000, 1000, 0, 0],
    );
    await repo.run(
      "INSERT INTO crawl_sources (id,url,kind,enabled,priority,interval_ms,next_run_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
      ["s2", "https://b.example.com/feed", "rss", 1, 5, 3600000, 1000, 0, 0],
    );
    await repo.run(
      "INSERT INTO crawl_sources (id,url,kind,enabled,priority,interval_ms,next_run_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
      ["s3", "https://c.example.com/list", "page", 0, 9, 3600000, 1000, 0, 0],
    );
    await repo.run(
      "INSERT INTO crawl_sources (id,url,kind,enabled,priority,interval_ms,next_run_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
      ["s4", "https://d.example.com/sitemap.xml", "sitemap", 1, 9, 3600000, 999999, 0, 0],
    );
  });
  afterEach(async () => { await db.close(); });

  it("只返回 enabled 且到期者，优先级高者先", async () => {
    const due = await listDueCrawlSources(repo, { now: 2000 });
    expect(due.map((s) => s.id)).toEqual(["s2", "s1"]);
  });

  it("markCrawlSourceRun 回写状态与下次运行时间", async () => {
    await markCrawlSourceRun(repo, "s1", {
      lastRunAt: 5000, lastStatus: "ok", lastError: null, nextRunAt: 3605000,
    });
    const s1 = await getCrawlSource(repo, "s1");
    expect(s1).toMatchObject({ lastRunAt: 5000, lastStatus: "ok", lastError: null, nextRunAt: 3605000 });
    expect((await listDueCrawlSources(repo, { now: 6000 })).map((s) => s.id)).toEqual(["s2"]);
  });
  it("claimCrawlSource CAS：只有一个赢家，租约到期后可再认领", async () => {
    const s2 = (await listDueCrawlSources(repo, { now: 2000 })).find((x) => x.id === "s2")!;
    expect(await claimCrawlSource(repo, "s2", s2.nextRunAt, 2000 + 1_800_000, 2000)).toBe(true);
    // 输家拿旧 next_run_at 抢占失败
    expect(await claimCrawlSource(repo, "s2", s2.nextRunAt, 2000 + 1_800_000, 2000)).toBe(false);
    // 租约期内不再到期
    expect((await listDueCrawlSources(repo, { now: 3000 })).map((x) => x.id)).not.toContain("s2");
    // 租约到期后重新到期（崩溃自愈，不埋整周期）
    expect((await listDueCrawlSources(repo, { now: 2000 + 1_800_000 })).map((x) => x.id)).toContain("s2");
  });
});
