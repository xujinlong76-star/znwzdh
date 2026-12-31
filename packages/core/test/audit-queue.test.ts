/**
 * 体检任务队列的契约测试（不触网）。
 *
 * 断点续跑是这里最贵的性质：一次体检最多 200 次外链请求，崩溃后重头再来
 * 既慢又对目标站不礼貌。测试用「注入的探针」把「已测过的 URL 不会被再测」
 * 这件事变成可断言的事实，而不是靠人工观察日志。
 */
import { mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { backoffDelayMs, drainAuditJob, openAuditQueue, tallyKind, type AuditJobResult } from "../src/audit-queue.ts";
import { setFileStore } from "../src/file-store.ts";

/** core 已零 IO：测试在临时目录上注入 fs 实现（等价于 apps/api 的生产实现）。 */
setFileStore({
  read: (p) => readFile(p, "utf8"),
  writeAtomic: async (p, data) => {
    const tmp = `${p}.${process.pid}.tmp`;
    await writeFile(tmp, data, "utf8");
    await rename(tmp, p);
  },
});

const dirs: string[] = [];

async function tempFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "audit-queue-test-"));
  dirs.push(dir);
  return join(dir, "jobs.json");
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

function seqIds(): () => string {
  let n = 0;
  return () => `job-${++n}`;
}

describe("结论归类", () => {
  it("只有 ok/blocked/parked 各自计数，其余统一算 broken（待复检）", () => {
    expect(tallyKind("ok")).toBe("ok");
    expect(tallyKind("blocked")).toBe("blocked");
    expect(tallyKind("parked")).toBe("suspicious");
    expect(tallyKind("dead")).toBe("broken");
    expect(tallyKind("unverified")).toBe("broken");
    expect(tallyKind("server-error")).toBe("broken");
  });
});

describe("入队与领取", () => {
  it("入队后是 pending，claim 后变 running 且 attempt +1", async () => {
    const file = await tempFile();
    const queue = await openAuditQueue(file, { newId: seqIds(), now: () => 1_000 });
    const job = await queue.enqueue({ slug: "pack-a", urls: ["https://a.com", "https://b.com"] });
    expect(job.state).toBe("pending");
    expect(job.progress).toMatchObject({ cursor: 0, total: 2, ok: 0, broken: 0 });

    const claimed = await queue.claim();
    expect(claimed?.id).toBe("job-1");
    expect(claimed?.state).toBe("running");
    expect(claimed?.attempt).toBe(1);

    expect(await queue.claim()).toBeNull();
  });

  it("先入队的先领取（FIFO）", async () => {
    let t = 1;
    const file = await tempFile();
    const queue = await openAuditQueue(file, { newId: seqIds(), now: () => t++ });
    await queue.enqueue({ slug: "first", urls: ["https://a.com"] });
    await queue.enqueue({ slug: "second", urls: ["https://b.com"] });
    expect((await queue.claim())?.slug).toBe("first");
    expect((await queue.claim())?.slug).toBe("second");
  });

  it("URL 列表在入队时固定（后续改动入参不影响任务）", async () => {
    const file = await tempFile();
    const queue = await openAuditQueue(file, { newId: seqIds() });
    const urls = ["https://a.com"];
    const job = await queue.enqueue({ slug: "p", urls });
    urls.push("https://b.com");
    expect(job.urls).toEqual(["https://a.com"]);
  });
});

describe("断点续跑", () => {
  it("跑完的 URL 不会再被测一次（崩溃后从 cursor 继续）", async () => {
    const file = await tempFile();
    let now = 1_000;
    const queue = await openAuditQueue(file, { newId: seqIds(), now: () => now });
    const job = await queue.enqueue({ slug: "p", urls: ["https://a.com", "https://b.com", "https://c.com"] });
    const claimed = await queue.claim();
    expect(claimed).not.toBeNull();

    const probed: string[] = [];
    const probe = async (url: string): Promise<AuditJobResult> => {
      probed.push(url);
      return { kind: "ok", status: 200 };
    };

    // 第一次：只跑一条就「进程被杀」
    await drainAuditJob(queue, claimed!, probe, { batchSize: 1, shouldStop: () => probed.length >= 1 });
    expect(probed).toEqual(["https://a.com"]);
    expect(claimed!.progress.cursor).toBe(1);
    expect(claimed!.state).toBe("running");

    // 模拟重启：重新打开队列，僵死任务被视为 pending 后可继续
    now = 1_000 + 120_000;
    const reopened = await openAuditQueue(file, { now: () => now });
    const revived = await reopened.recoverStale(60_000);
    expect(revived).toEqual(["job-1"]);

    const resumed = await reopened.claim();
    expect(resumed?.progress.cursor).toBe(1);
    await drainAuditJob(reopened, resumed!, probe, { batchSize: 10 });

    // 只补测了剩下两条，a.com 没有被重复请求
    expect(probed).toEqual(["https://a.com", "https://b.com", "https://c.com"]);
    expect(resumed?.state).toBe("done");
    expect(resumed?.progress).toMatchObject({ cursor: 3, ok: 3, broken: 0 });
  });

  it("中途保存的进度能被重新打开读到（落盘真实生效）", async () => {
    const file = await tempFile();
    const queue = await openAuditQueue(file, { newId: seqIds(), now: () => 5 });
    const job = await queue.enqueue({ slug: "p", urls: ["https://a.com", "https://b.com"] });
    const claimed = await queue.claim();
    await drainAuditJob(queue, claimed!, async () => ({ kind: "dead", status: 404 }), {
      batchSize: 1,
      shouldStop: () => claimed!.progress.cursor >= 1,
    });

    const reopened = await openAuditQueue(file, { now: () => 6 });
    const persisted = await reopened.get(job.id);
    expect(persisted?.progress.cursor).toBe(1);
    expect(persisted?.results[0]).toEqual({ kind: "dead", status: 404 });
  });

  it("未超时的 running 任务不会被回收（避免抢跑正在运行的任务）", async () => {
    let now = 1_000;
    const file = await tempFile();
    const queue = await openAuditQueue(file, { newId: seqIds(), now: () => now });
    await queue.enqueue({ slug: "p", urls: ["https://a.com"] });
    await queue.claim();
    now = 1_000 + 10_000;
    expect(await queue.recoverStale(60_000)).toEqual([]);
    expect(await queue.claim()).toBeNull();
  });
});

describe("失败与容量", () => {
  it("fail 记录错误且状态为 failed（错误文案截断到 300 字）", async () => {
    const file = await tempFile();
    const queue = await openAuditQueue(file, { newId: seqIds() });
    const job = await queue.enqueue({ slug: "p", urls: ["https://a.com"] });
    const failed = await queue.fail(job.id, "x".repeat(400));
    expect(failed?.state).toBe("failed");
    expect(failed?.error?.length).toBe(300);
  });

  it("超过 maxJobs 时优先淘汰最旧的已完成任务，待跑的不会被丢", async () => {
    let t = 1;
    const file = await tempFile();
    const queue = await openAuditQueue(file, { newId: seqIds(), now: () => t++, maxJobs: 2 });
    const first = await queue.enqueue({ slug: "a", urls: [] });
    await queue.fail(first.id, "boom");
    await queue.enqueue({ slug: "b", urls: [] });
    await queue.enqueue({ slug: "c", urls: [] });
    const left = await queue.list();
    expect(left).toHaveLength(2);
    expect(left.map((j) => j.slug).sort()).toEqual(["b", "c"]);
  });

  it("文件损坏时隔离原文后空队列启动，不静默覆盖", async () => {
    const file = await tempFile();
    await writeFile(file, "not json at all", "utf8");
    const queue = await openAuditQueue(file, { now: () => 42 });
    expect(await queue.list()).toEqual([]);
    // 原文留底可恢复；新任务落盘只写正式文件，隔离文件不被动
    expect(await readFile(`${file}.corrupt-42`, "utf8")).toBe("not json at all");
    await queue.enqueue({ slug: "p", urls: ["https://a.com"] });
    expect(await readFile(`${file}.corrupt-42`, "utf8")).toBe("not json at all");
  });

  it("jobs 条目形状非法时整文件隔离，不静默丢弃坏条目", async () => {
    const file = await tempFile();
    const raw = JSON.stringify({ version: 1, jobs: [{ id: "x" }] });
    await writeFile(file, raw, "utf8");
    const queue = await openAuditQueue(file, { now: () => 7 });
    expect(await queue.list()).toEqual([]);
    expect(await readFile(`${file}.corrupt-7`, "utf8")).toBe(raw);
  });

  it("文件不存在时空队列首启，不产生隔离文件", async () => {
    const file = await tempFile();
    const queue = await openAuditQueue(file, { now: () => 9 });
    expect(await queue.list()).toEqual([]);
    const names = await readdir(join(file, ".."));
    expect(names.filter((n) => n.includes(".corrupt-"))).toEqual([]);
  });

  it("落盘不残留临时文件", async () => {
    const file = await tempFile();
    const queue = await openAuditQueue(file, { newId: seqIds() });
    await queue.enqueue({ slug: "p", urls: ["https://a.com"] });
    const names = await readdir(join(file, ".."));
    expect(names.filter((n) => n.endsWith(".tmp"))).toEqual([]);
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ version: 1 });
  });
});

describe("幂等提交", () => {
  it("同一批 URL 重复提交只排一个任务（重复的返回原任务并标 deduplicated）", async () => {
    const file = await tempFile();
    const queue = await openAuditQueue(file, { newId: seqIds() });
    const first = await queue.enqueue({ slug: "p", urls: ["https://a.com", "https://b.com"] });
    const again = await queue.enqueue({ slug: "p", urls: ["https://b.com", "https://a.com"] });
    expect(again.id).toBe(first.id);
    expect(again.deduplicated).toBe(true);
    expect(await queue.list()).toHaveLength(1);
  });

  it("URL 集合不同（或 slug 不同）就不算重复", async () => {
    const file = await tempFile();
    const queue = await openAuditQueue(file, { newId: seqIds() });
    await queue.enqueue({ slug: "p", urls: ["https://a.com"] });
    const other = await queue.enqueue({ slug: "p", urls: ["https://a.com", "https://c.com"] });
    const otherSlug = await queue.enqueue({ slug: "q", urls: ["https://a.com"] });
    expect(other.deduplicated).toBeUndefined();
    expect(otherSlug.deduplicated).toBeUndefined();
    expect(await queue.list()).toHaveLength(3);
  });

  it("任务完成后再提交同样的批次会重新排队（重跑是有意的）", async () => {
    const file = await tempFile();
    const queue = await openAuditQueue(file, { newId: seqIds() });
    const first = await queue.enqueue({ slug: "p", urls: ["https://a.com"] });
    const claimed = await queue.claim();
    await drainAuditJob(queue, claimed!, async () => ({ kind: "ok", status: 200 }), { batchSize: 5 });
    expect((await queue.get(first.id))?.state).toBe("done");

    const rerun = await queue.enqueue({ slug: "p", urls: ["https://a.com"] });
    expect(rerun.id).not.toBe(first.id);
    expect(rerun.deduplicated).toBeUndefined();
  });
});

describe("取消与重试", () => {
  it("取消 pending 任务后不再被领取", async () => {
    const file = await tempFile();
    const queue = await openAuditQueue(file, { newId: seqIds() });
    const job = await queue.enqueue({ slug: "p", urls: ["https://a.com"] });
    const canceled = await queue.cancel(job.id);
    expect(canceled?.state).toBe("canceled");
    expect(await queue.claim()).toBeNull();
  });

  it("已完成的任务不能被取消（避免把结果抹掉）", async () => {
    const file = await tempFile();
    const queue = await openAuditQueue(file, { newId: seqIds() });
    const job = await queue.enqueue({ slug: "p", urls: ["https://a.com"] });
    const claimed = await queue.claim();
    await drainAuditJob(queue, claimed!, async () => ({ kind: "ok", status: 200 }), { batchSize: 5 });
    expect(await queue.cancel(job.id)).toBeNull();
    expect((await queue.get(job.id))?.state).toBe("done");
  });

  it("重试保留已有进度（续跑而不是重头），超过轮次上限则拒绝", async () => {
    const file = await tempFile();
    const queue = await openAuditQueue(file, { newId: seqIds() });
    const job = await queue.enqueue({ slug: "p", urls: ["https://a.com", "https://b.com"] });
    const claimed = await queue.claim();
    claimed!.progress.cursor = 1;
    claimed!.results[0] = { kind: "ok", status: 200 };
    await queue.save(claimed!);
    await queue.fail(job.id, "boom");

    const retried = await queue.retry(job.id, 3);
    expect(retried?.state).toBe("pending");
    expect(retried?.progress.cursor).toBe(1);
    expect(retried?.error).toBeUndefined();
    // 重试进入退避窗口：此刻领取不到（到期后才能领），这是「不连续砸站点」的保证
    expect(retried?.nextRunAt).toBeGreaterThan(Date.now());
    expect(await queue.claim()).toBeNull();

    const exhausted = await queue.retry(job.id, 1);
    expect(exhausted).toBeNull();
  });
});

describe("重试退避", () => {
  it("退避区间为 1/5/15 分钟，且带 ±20% 抖动", () => {
    expect(backoffDelayMs(1, () => 0.5)).toBe(60_000);
    expect(backoffDelayMs(2, () => 0.5)).toBe(5 * 60_000);
    expect(backoffDelayMs(3, () => 0.5)).toBe(15 * 60_000);
    // 抖动边界：0 → 0.8x，1 → 1.2x
    expect(backoffDelayMs(1, () => 0)).toBe(48_000);
    expect(backoffDelayMs(1, () => 0.999)).toBeGreaterThan(71_000);
    // 超过三档后沿用最后一档，不会无限增长
    expect(backoffDelayMs(9, () => 0.5)).toBe(15 * 60_000);
  });

  it("重试后要等到退避到期才可领取", async () => {
    let now = 1_000_000;
    const file = await tempFile();
    const queue = await openAuditQueue(file, { newId: seqIds(), now: () => now });
    const job = await queue.enqueue({ slug: "p", urls: ["https://a.com"] });
    await queue.fail(job.id, "boom");
    const retried = await queue.retry(job.id, 3);
    expect(retried?.nextRunAt).toBeGreaterThan(now);

    // 还没到期：领取不到
    expect(await queue.claim()).toBeNull();
    // 到期后可以领取
    now = (retried?.nextRunAt ?? now) + 1;
    expect((await queue.claim())?.id).toBe(job.id);
  });
});

describe("并发落盘", () => {
  it("并发入队与并发保存全部成功，落盘文件含全部任务且可重读", async () => {
    const file = await tempFile();
    const queue = await openAuditQueue(file, { newId: seqIds(), now: () => 1_000 });
    // 入队与保存交错并发：生产上入队（POST /jobs）与后台 worker 的保存
    // 就是这样并发的；旧实现会因共用临时文件名在 rename 时 ENOENT 而 500。
    const enqueued = await Promise.all(
      Array.from({ length: 5 }, (_, i) => queue.enqueue({ slug: `race-${i}`, urls: [`https://race-${i}.example.com/x`] })),
    );
    expect(enqueued).toHaveLength(5);
    await Promise.all(
      enqueued.map((job) => queue.save({ ...job, state: "running" as const })),
    );
    await queue.enqueue({ slug: "race-late", urls: ["https://race-late.example.com/x"] });

    const listed = await queue.list();
    expect(listed.map((j) => j.slug).sort()).toEqual(
      ["race-0", "race-1", "race-2", "race-3", "race-4", "race-late"].sort(),
    );

    // 落盘快照完整：新开实例重读同一文件，任务一个不少（旧快照不许后落盘覆盖）。
    const reopened = await openAuditQueue(file, { newId: seqIds(), now: () => 1_000 });
    const reloaded = await reopened.list();
    expect(reloaded.map((j) => j.slug).sort()).toEqual(listed.map((j) => j.slug).sort());
    const raw = JSON.parse(await readFile(file, "utf8")) as { jobs: Array<{ slug: string }> };
    expect(raw.jobs).toHaveLength(6);
  });
});
