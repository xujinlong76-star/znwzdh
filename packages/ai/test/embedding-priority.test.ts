/**
 * Embedding 双优先级调度（后端升级 §5.2）：
 *  - 调度器单元语义：interactive 抢占排队中的 background、同优先级 FIFO、
 *    在途上限、background 老化防饿死、失败释放槽位；
 *  - 服务级时序：background 长批次在途时提交 interactive，interactive
 *    先于剩余 background 批次项被派发并完成；缓存命中不进调度队列。
 *
 * 服务级用例沿用 embedding-extra.test.ts 的 transformers mock：
 * extractor 按文本挂起（deferred），由测试逐个放行，时序全确定、无定时器竞态。
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { mockEnv, mockPipeline } = vi.hoisted(() => ({
  mockEnv: {} as Record<string, unknown>,
  mockPipeline: vi.fn(),
}));

vi.mock("@huggingface/transformers", () => ({
  pipeline: mockPipeline,
  env: mockEnv,
}));

// isolate:false 卫生：mock 实例驻留模块缓存，不清理会带偏同 worker 后续文件。
afterAll(() => {
  vi.resetModules();
});

import {
  createEmbeddingPriorityScheduler,
  createEmbeddingService,
} from "../src/embedding.ts";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** 让微任务队列跑完一轮（派发/续跑都是微任务，不需要真实定时器）。 */
async function flushMicrotasks(rounds = 20) {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

describe("createEmbeddingPriorityScheduler", () => {
  it("interactive 抢占排队中的 background：先派发、先完成", async () => {
    const scheduler = createEmbeddingPriorityScheduler({ maxInFlight: 2 });
    const started: string[] = [];
    const completed: string[] = [];
    const gates = new Map<string, Deferred<string>>();
    const job = (name: string) => () => {
      started.push(name);
      const gate = deferred<string>();
      gates.set(name, gate);
      return gate.promise.then((v) => {
        completed.push(name);
        return v;
      });
    };

    const bg1 = scheduler.submit("background", job("bg-1"));
    const bg2 = scheduler.submit("background", job("bg-2"));
    const bg3 = scheduler.submit("background", job("bg-3"));
    const bg4 = scheduler.submit("background", job("bg-4"));
    await flushMicrotasks();
    // 在途上限 2：只有 bg-1、bg-2 被派发，其余排队
    expect(started).toEqual(["bg-1", "bg-2"]);
    expect(scheduler.snapshot()).toMatchObject({ inFlight: 2, backgroundQueued: 2, interactiveQueued: 0 });

    const live = scheduler.submit("interactive", job("live"));
    await flushMicrotasks();
    // 槽位满时 interactive 也只能排队，但排在 background 之前
    expect(started).toEqual(["bg-1", "bg-2"]);
    expect(scheduler.snapshot()).toMatchObject({ interactiveQueued: 1, backgroundQueued: 2 });

    gates.get("bg-1")!.resolve("bg-1");
    await flushMicrotasks();
    // bg-1 释放槽位后，先派发 interactive，而不是排队更久的 bg-3
    expect(started).toEqual(["bg-1", "bg-2", "live"]);

    gates.get("live")!.resolve("live");
    await flushMicrotasks();
    expect(completed).toEqual(["bg-1", "live"]);
    // interactive 已完成时，bg-3 刚被派发、bg-4 还在排队
    expect(started).toEqual(["bg-1", "bg-2", "live", "bg-3"]);

    gates.get("bg-2")!.resolve("bg-2");
    gates.get("bg-3")!.resolve("bg-3");
    await flushMicrotasks();
    gates.get("bg-4")!.resolve("bg-4");
    await expect(Promise.all([bg1, bg2, bg3, bg4, live])).resolves.toEqual([
      "bg-1",
      "bg-2",
      "bg-3",
      "bg-4",
      "live",
    ]);
    expect(completed.indexOf("live")).toBeLessThan(completed.indexOf("bg-3"));
    expect(completed.indexOf("live")).toBeLessThan(completed.indexOf("bg-4"));
  });

  it("无 interactive 时 background 按 FIFO 正常消化", async () => {
    const scheduler = createEmbeddingPriorityScheduler({ maxInFlight: 2 });
    const started: string[] = [];
    const gates = new Map<string, Deferred<number>>();
    const job = (name: string, value: number) => () => {
      started.push(name);
      const gate = deferred<number>();
      gates.set(name, gate);
      return gate.promise;
    };
    const all = Promise.all([
      scheduler.submit("background", job("a", 1)),
      scheduler.submit("background", job("b", 2)),
      scheduler.submit("background", job("c", 3)),
      scheduler.submit("background", job("d", 4)),
    ]);
    await flushMicrotasks();
    expect(started).toEqual(["a", "b"]);
    gates.get("b")!.resolve(2);
    await flushMicrotasks();
    expect(started).toEqual(["a", "b", "c"]);
    gates.get("a")!.resolve(1);
    await flushMicrotasks();
    expect(started).toEqual(["a", "b", "c", "d"]);
    gates.get("c")!.resolve(3);
    gates.get("d")!.resolve(4);
    await expect(all).resolves.toEqual([1, 2, 3, 4]);
  });

  it("同优先级内保持 FIFO：interactive 之间不乱序", async () => {
    const scheduler = createEmbeddingPriorityScheduler({ maxInFlight: 1 });
    const started: string[] = [];
    const gates = new Map<string, Deferred<string>>();
    const job = (name: string) => () => {
      started.push(name);
      const gate = deferred<string>();
      gates.set(name, gate);
      return gate.promise;
    };
    const p1 = scheduler.submit("interactive", job("i-1"));
    const p2 = scheduler.submit("interactive", job("i-2"));
    const p3 = scheduler.submit("interactive", job("i-3"));
    await flushMicrotasks();
    expect(started).toEqual(["i-1"]);
    gates.get("i-1")!.resolve("i-1");
    await flushMicrotasks();
    expect(started).toEqual(["i-1", "i-2"]);
    gates.get("i-2")!.resolve("i-2");
    await flushMicrotasks();
    expect(started).toEqual(["i-1", "i-2", "i-3"]);
    gates.get("i-3")!.resolve("i-3");
    await expect(Promise.all([p1, p2, p3])).resolves.toEqual(["i-1", "i-2", "i-3"]);
  });

  it("background 老化：等待超过 agingMs 的队首 background 先于 interactive 派发（防饿死）", async () => {
    let now = 1_000;
    const scheduler = createEmbeddingPriorityScheduler({ maxInFlight: 1, agingMs: 500, now: () => now });
    const started: string[] = [];
    const gates = new Map<string, Deferred<string>>();
    const job = (name: string) => () => {
      started.push(name);
      const gate = deferred<string>();
      gates.set(name, gate);
      return gate.promise;
    };
    const first = scheduler.submit("background", job("bg-first"));
    const waiting = scheduler.submit("background", job("bg-waiting"));
    await flushMicrotasks();
    expect(started).toEqual(["bg-first"]);

    // bg-waiting 已等待 600ms（> agingMs），此时 interactive 到达
    now += 600;
    const live = scheduler.submit("interactive", job("live"));
    gates.get("bg-first")!.resolve("bg-first");
    await flushMicrotasks();
    // 老化的 background 先派发，interactive 随后——background 不会被无限推迟
    expect(started).toEqual(["bg-first", "bg-waiting"]);
    gates.get("bg-waiting")!.resolve("bg-waiting");
    await flushMicrotasks();
    expect(started).toEqual(["bg-first", "bg-waiting", "live"]);
    gates.get("live")!.resolve("live");
    await expect(Promise.all([first, waiting, live])).resolves.toEqual(["bg-first", "bg-waiting", "live"]);
  });

  it("run 抛错时 submit 拒绝且槽位释放，后续任务照常派发", async () => {
    const scheduler = createEmbeddingPriorityScheduler({ maxInFlight: 1 });
    const started: string[] = [];
    const failing = scheduler.submit("interactive", async () => {
      started.push("bad");
      throw new Error("推理失败");
    });
    const next = scheduler.submit("background", async () => {
      started.push("next");
      return "ok";
    });
    await expect(failing).rejects.toThrow("推理失败");
    await expect(next).resolves.toBe("ok");
    expect(started).toEqual(["bad", "next"]);
    expect(scheduler.snapshot()).toMatchObject({ inFlight: 0, interactiveQueued: 0, backgroundQueued: 0 });
  });
});

describe("createEmbeddingService 双优先级（服务级时序）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const k of Object.keys(mockEnv)) delete mockEnv[k];
  });

  it("background 长批次在途时，interactive 先于剩余批次项派发并完成", async () => {
    const called: string[] = [];
    const gates = new Map<string, Deferred<{ data: number[] }>>();
    const extractor = vi.fn((text: string) => {
      called.push(text);
      const gate = deferred<{ data: number[] }>();
      gates.set(text, gate);
      return gate.promise;
    });
    mockPipeline.mockResolvedValue(extractor);

    const svc = createEmbeddingService({ useWorker: false, dim: 2 });
    const batchTexts = ["bg-1", "bg-2", "bg-3", "bg-4", "bg-5", "bg-6", "bg-7", "bg-8"];
    const completed: string[] = [];
    const batch = svc.encodeBatch(batchTexts, { priority: "background" }).then((vecs) => {
      completed.push("batch-done");
      return vecs;
    });
    await flushMicrotasks(40);
    // 批次前 2 条已派发进推理（在途上限默认 2，线64 缺口一由 4 降为 2：
    // 2 核机 4 路 ONNX 并发只会抢核；断言随新默认改写，意图不变——
    // interactive 仍须先于排队中的 background 派发），其余排队/未取走
    expect(called).toEqual(["bg-1", "bg-2"]);

    const live = svc.encode("live-query", { priority: "interactive" }).then((v) => {
      completed.push("live");
      return v;
    });
    await flushMicrotasks(40);
    // 槽位全满：interactive 排队等待，不抢已在推理中的那一条
    expect(called).toEqual(["bg-1", "bg-2"]);

    gates.get("bg-1")!.resolve({ data: [0.1, 0.2] });
    await flushMicrotasks(40);
    // 第一个槽位释放后，interactive 先于排队中的 bg-3/bg-4 被派发
    expect(called).toEqual(["bg-1", "bg-2", "live-query"]);

    gates.get("live-query")!.resolve({ data: [0.3, 0.4] });
    await flushMicrotasks(40);
    expect(completed).toEqual(["live"]);
    // interactive 完成时，bg-3 刚派发、bg-4… 还没进推理
    expect(called).toContain("bg-3");
    expect(called).not.toContain("bg-4");

    // 放行其余批次项（新派发的逐轮放行），批次按原序收尾
    for (let round = 0; round < 10; round++) {
      for (const gate of gates.values()) gate.resolve({ data: [0.5, 0.6] });
      await flushMicrotasks(40);
    }
    const vecs = await batch;
    await live;
    expect(vecs).toHaveLength(8);
    expect(completed).toEqual(["live", "batch-done"]);
    expect(called).toEqual(["bg-1", "bg-2", "live-query", "bg-3", "bg-4", "bg-5", "bg-6", "bg-7", "bg-8"]);
    await svc.close?.();
  });

  it("默认 priority 不变：不带 opts 的 encode/encodeBatch 照常工作，缓存命中不重复推理", async () => {
    const extractor = vi.fn(async () => ({ data: [0.25, 0.25] }));
    mockPipeline.mockResolvedValue(extractor);
    const svc = createEmbeddingService({ useWorker: false, dim: 2 });
    const vec = await svc.encode("Hello");
    expect(Array.from(vec)).toEqual([0.25, 0.25]);
    const vec2 = await svc.encode("hello", { priority: "background" });
    expect(vec2).toBe(vec);
    expect(extractor).toHaveBeenCalledTimes(1);
    const batch = await svc.encodeBatch(["a", "b"]);
    expect(batch).toHaveLength(2);
    await svc.close?.();
  });

  it("同文本并发：inflight 去重只推理一次，后到者复用同一结果", async () => {
    const gate = deferred<{ data: number[] }>();
    const extractor = vi.fn(() => gate.promise);
    mockPipeline.mockResolvedValue(extractor);
    const svc = createEmbeddingService({ useWorker: false, dim: 2 });
    const p1 = svc.encode("same-text", { priority: "background" });
    const p2 = svc.encode("same-text", { priority: "interactive" });
    await flushMicrotasks(40);
    expect(extractor).toHaveBeenCalledTimes(1);
    gate.resolve({ data: [0.7, 0.8] });
    const [v1, v2] = await Promise.all([p1, p2]);
    expect(v2).toBe(v1);
    await svc.close?.();
  });
});
