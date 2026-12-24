/**
 * 语义通道超时/熔断/降级守卫（线64 缺口一第一+三层，线72 实施）。
 *
 * 旧行为：channelSemantic 无界 await embed，embed 挂起则整请求挂起
 * （BFF 30s 兜底）；catch 只处理抛错、不处理永不返回。本文件锁：
 * embed 子预算超时降级词法结果并透出 degraded 标记、deadline=0 关闭、
 * 队列满降级、熔断（20 样本窗口、≥10 样本失败率 >50% 开 30s、
 * 半开单探针、失败翻倍封顶 120s）、mode=semantic 降级不冒充零结果。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { SearchEngine, type SearchEngineOptions } from "../src/search.ts";
import { hashSiteId, MemoryVectorStore } from "../src/vector/index.ts";

const DIM = 2;
const QUERY_VEC = new Float32Array([1, 0]);
const Q = "timeoutprobe";

let db: Db;
let repo: Repository;
let vectors: MemoryVectorStore;
let lexicalSiteId: string;

beforeAll(async () => {
  db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
  repo = new Repository(db);
  const cat = await repo.createCategory({ title: "超时测试" });
  const site = await repo.createSite({
    url: "https://timeoutprobe.example.com",
    title: "timeoutprobe 词法命中站",
    categoryId: cat.id,
  });
  lexicalSiteId = site.id;
  vectors = new MemoryVectorStore(DIM);
  await vectors.upsert([{ key: hashSiteId(site.id), siteId: site.id, vector: QUERY_VEC }]);
});

afterAll(async () => {
  await db.close();
});

function engine(
  embed: (text: string, opts?: { deadlineAt?: number }) => Promise<Float32Array>,
  opts: SearchEngineOptions = {},
) {
  return new SearchEngine(
    { db, repo, fts: null, vectors, embed },
    { semanticDeadlineMs: 160, embedDeadlineMs: 80, searchSoftDeadlineMs: 1_000, ...opts },
  );
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("语义通道 deadline 降级", () => {
  it("embed 永不返回：deadline 内返回词法结果 + semanticDegraded=timeout", async () => {
    const e = engine(() => new Promise<Float32Array>(() => {}));
    const started = Date.now();
    const result = await e.search({ q: Q, limit: 10, disablePersonal: true });
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(800);
    expect(result.hits.map((h) => h.siteId)).toContain(lexicalSiteId);
    expect(result.channelTimings?.semanticDegraded).toBe("timeout");
    expect(result.degradedChannels).toEqual(["semantic"]);
  });

  it("embed 慢于子预算（80ms）：同样超时降级，不等它回来", async () => {
    const e = engine(async () => { await sleep(400); return QUERY_VEC; });
    const started = Date.now();
    const result = await e.search({ q: Q, limit: 10, disablePersonal: true });
    expect(Date.now() - started).toBeLessThan(350);
    expect(result.channelTimings?.semanticDegraded).toBe("timeout");
    expect(result.hits.map((h) => h.siteId)).toContain(lexicalSiteId);
  });

  it("embed 收到 deadlineAt（排队截止透传调度器）", async () => {
    let seenDeadlineAt: number | undefined;
    const before = Date.now();
    const e = engine(async (_text, opts) => { seenDeadlineAt = opts?.deadlineAt; return QUERY_VEC; });
    const result = await e.search({ q: Q, limit: 10, disablePersonal: true });
    expect(result.channelTimings?.semanticDegraded).toBeUndefined();
    expect(seenDeadlineAt).toBeGreaterThanOrEqual(before + 70);
    expect(seenDeadlineAt).toBeLessThanOrEqual(Date.now() + 90);
  });

  it("deadline=0 关闭：慢 embed 仍被等待、语义命中正常、无降级标记（子预算一并关）", async () => {
    const e = engine(
      async () => { await sleep(60); return QUERY_VEC; },
      // 子预算给 10ms 也不能生效：semanticDeadlineMs=0 是整体回滚开关
      { semanticDeadlineMs: 0, embedDeadlineMs: 10, searchSoftDeadlineMs: 0 },
    );
    const result = await e.search({ q: Q, limit: 10, disablePersonal: true });
    expect(result.channelTimings?.semanticDegraded).toBeUndefined();
    expect(result.degradedChannels).toBeUndefined();
    expect(result.channelsUsed).toContain("semantic");
  });

  it("队列满错误降级为 queue-full（与 timeout 区分透出）", async () => {
    const e = engine(async () => {
      throw Object.assign(new Error("embedding queue full"), { code: "embedding_queue_full" });
    });
    const result = await e.search({ q: Q, limit: 10, disablePersonal: true });
    expect(result.channelTimings?.semanticDegraded).toBe("queue-full");
    expect(result.degradedChannels).toEqual(["semantic"]);
    expect(result.hits.map((h) => h.siteId)).toContain(lexicalSiteId);
  });

  it("普通 embed 抛错降级为 error，词法结果照常", async () => {
    const e = engine(async () => { throw new Error("model unavailable"); });
    const result = await e.search({ q: Q, limit: 10, disablePersonal: true });
    expect(result.channelTimings?.semanticDegraded).toBe("error");
    expect(result.hits.map((h) => h.siteId)).toContain(lexicalSiteId);
  });

  it("mode=semantic 超时：空结果 + degraded 标记，不触发纠错/建议冒充零结果", async () => {
    const e = engine(() => new Promise<Float32Array>(() => {}));
    const result = await e.search({ q: Q, limit: 10, mode: "semantic", disablePersonal: true });
    expect(result.hits).toEqual([]);
    expect(result.channelTimings?.semanticDegraded).toBe("timeout");
    expect(result.degradedChannels).toEqual(["semantic"]);
    expect(result.didYouMean).toBeUndefined();
    expect(result.correction).toBeUndefined();
    expect(result.fallback).toBeUndefined();
  });
});

describe("语义熔断器", () => {
  it("失败率 >50%（≥10 样本）打开：后续请求不调用 embed、planner=circuit-open；30s 后探针成功关闭", async () => {
    let now = 1_000_000;
    let calls = 0;
    let failing = true;
    const e = engine(
      async () => { calls++; if (failing) throw new Error("boom"); return QUERY_VEC; },
      { now: () => now },
    );
    for (let i = 0; i < 10; i++) {
      const r = await e.search({ q: Q, limit: 10, disablePersonal: true });
      expect(r.channelTimings?.semanticDegraded).toBe("error");
    }
    expect(calls).toBe(10);
    // 熔断打开：不再入队/embed，词法照常
    const open = await e.search({ q: Q, limit: 10, disablePersonal: true });
    expect(calls).toBe(10);
    expect(open.channelTimings?.semanticDegraded).toBe("circuit-open");
    expect(open.planner).toBe("circuit-open");
    expect(open.hits.map((h) => h.siteId)).toContain(lexicalSiteId);
    expect(e.getSemanticCircuitState().state).toBe("open");
    // 29s 内仍打开
    now += 29_000;
    await e.search({ q: Q, limit: 10, disablePersonal: true });
    expect(calls).toBe(10);
    // 30s 后半开探针：成功则关闭，后续正常调用
    now += 1_001;
    failing = false;
    const probe = await e.search({ q: Q, limit: 10, disablePersonal: true });
    expect(calls).toBe(11);
    expect(probe.channelTimings?.semanticDegraded).toBeUndefined();
    expect(e.getSemanticCircuitState().state).toBe("closed");
    await e.search({ q: Q, limit: 10, disablePersonal: true });
    expect(calls).toBe(12);
  });

  it("探针失败：打开时长翻倍（30s→60s），封顶 120s", async () => {
    let now = 2_000_000;
    let calls = 0;
    const e = engine(
      async () => { calls++; throw new Error("boom"); },
      { now: () => now },
    );
    for (let i = 0; i < 10; i++) await e.search({ q: Q, limit: 10, disablePersonal: true });
    expect(calls).toBe(10);
    now += 30_001;
    await e.search({ q: Q, limit: 10, disablePersonal: true }); // 探针失败 → 开 60s
    expect(calls).toBe(11);
    now += 30_001; // 只过 30s，仍在 60s 窗口内
    const stillOpen = await e.search({ q: Q, limit: 10, disablePersonal: true });
    expect(calls).toBe(11);
    expect(stillOpen.channelTimings?.semanticDegraded).toBe("circuit-open");
    now += 30_001; // 累计 60s+，探针再失败 → 开 120s
    await e.search({ q: Q, limit: 10, disablePersonal: true });
    expect(calls).toBe(12);
    now += 119_000;
    await e.search({ q: Q, limit: 10, disablePersonal: true });
    expect(calls).toBe(12);
    now += 1_001; // 120s 到期探针；再失败仍封顶 120s（不是 240s）
    await e.search({ q: Q, limit: 10, disablePersonal: true });
    expect(calls).toBe(13);
    now += 120_001;
    await e.search({ q: Q, limit: 10, disablePersonal: true });
    expect(calls).toBe(14);
  });

  it("失败率 ≤50% 不打开（成功样本稀释）", async () => {
    let calls = 0;
    const e = engine(async () => {
      calls++;
      if (calls % 2 === 0) throw new Error("boom");
      return QUERY_VEC;
    });
    for (let i = 0; i < 12; i++) await e.search({ q: Q, limit: 10, disablePersonal: true });
    expect(calls).toBe(12); // 每次都真调用，未被熔断短路
    expect(e.getSemanticCircuitState().state).toBe("closed");
  });
});
