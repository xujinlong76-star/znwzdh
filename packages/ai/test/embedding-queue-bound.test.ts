/**
 * embedding 调度器有界队列守卫（线64 缺口一第二层，线72 实施）。
 *
 * 旧行为：maxInFlight=4、双队列无上限、无排队截止 —— 机器人洪峰下
 * interactive 队列只增不减，后到请求排队时间无界，引擎层 race 超时也
 * 释放不了队列槽位。本文件锁：默认 2 在途、interactive 16 / background 64
 * 队列上限满时立即 reject、排队过期任务派发前丢弃且 run 不被调用。
 */
import { describe, expect, it } from "vitest";
import {
  createEmbeddingPriorityScheduler,
  EMBEDDING_BACKGROUND_QUEUE_MAX,
  EMBEDDING_INTERACTIVE_QUEUE_MAX,
  EMBEDDING_MAX_IN_FLIGHT,
} from "../src/embedding.ts";

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
async function flush(rounds = 20) {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

describe("embedding 调度器有界队列", () => {
  it("默认参数：maxInFlight=2、interactive 队列 16、background 队列 64", async () => {
    expect(EMBEDDING_MAX_IN_FLIGHT).toBe(2);
    expect(EMBEDDING_INTERACTIVE_QUEUE_MAX).toBe(16);
    expect(EMBEDDING_BACKGROUND_QUEUE_MAX).toBe(64);
    const scheduler = createEmbeddingPriorityScheduler();
    const gates: Array<ReturnType<typeof deferred<string>>> = [];
    const started: number[] = [];
    const jobs = [0, 1, 2].map((i) =>
      scheduler.submit("interactive", () => {
        started.push(i);
        const g = deferred<string>();
        gates.push(g);
        return g.promise;
      }),
    );
    await flush();
    expect(started).toEqual([0, 1]);
    expect(scheduler.snapshot()).toMatchObject({ inFlight: 2, interactiveQueued: 1 });
    gates[0]!.resolve("a");
    await flush();
    expect(started).toEqual([0, 1, 2]);
    gates[1]!.resolve("b");
    gates[2]!.resolve("c");
    await expect(Promise.all(jobs)).resolves.toEqual(["a", "b", "c"]);
  });

  it("interactive 队列满时立即 reject（queue-full），不排队等死", async () => {
    const scheduler = createEmbeddingPriorityScheduler({ maxInFlight: 1, interactiveQueueMax: 2 });
    const gate = deferred<string>();
    const running = scheduler.submit("interactive", () => gate.promise);
    const q1 = scheduler.submit("interactive", async () => "q1");
    const q2 = scheduler.submit("interactive", async () => "q2");
    await flush();
    expect(scheduler.snapshot()).toMatchObject({ inFlight: 1, interactiveQueued: 2 });
    let overflowRan = false;
    await expect(
      scheduler.submit("interactive", async () => { overflowRan = true; return "overflow"; }),
    ).rejects.toMatchObject({ code: "embedding_queue_full" });
    expect(overflowRan).toBe(false);
    gate.resolve("run");
    await expect(Promise.all([running, q1, q2])).resolves.toEqual(["run", "q1", "q2"]);
  });

  it("background 队列满时同样立即 reject，由调用方重试/丢弃", async () => {
    const scheduler = createEmbeddingPriorityScheduler({ maxInFlight: 1, backgroundQueueMax: 1 });
    const gate = deferred<string>();
    const running = scheduler.submit("background", () => gate.promise);
    const q1 = scheduler.submit("background", async () => "q1");
    await flush();
    await expect(scheduler.submit("background", async () => "overflow"))
      .rejects.toMatchObject({ code: "embedding_queue_full" });
    gate.resolve("run");
    await expect(Promise.all([running, q1])).resolves.toEqual(["run", "q1"]);
  });

  it("排队过期任务派发前丢弃：run 不被调用、reject queue-expired", async () => {
    let now = 1_000;
    const scheduler = createEmbeddingPriorityScheduler({ maxInFlight: 1, now: () => now });
    const gate = deferred<string>();
    const running = scheduler.submit("interactive", () => gate.promise);
    let expiredRan = false;
    const expired = scheduler.submit(
      "interactive",
      async () => { expiredRan = true; return "expired"; },
      { deadlineAt: 1_500 },
    );
    const expiredAssertion = expect(expired).rejects.toMatchObject({ code: "embedding_queue_expired" });
    await flush();
    now = 2_000; // 排队期间越过 deadline
    gate.resolve("run");
    await expiredAssertion;
    expect(expiredRan).toBe(false);
    await expect(running).resolves.toBe("run");
    expect(scheduler.snapshot()).toMatchObject({ inFlight: 0, interactiveQueued: 0 });
  });

  it("提交时已过期：立即 reject，run 不被调用（不占槽位）", async () => {
    const scheduler = createEmbeddingPriorityScheduler({ maxInFlight: 1, now: () => 5_000 });
    let ran = false;
    await expect(
      scheduler.submit("interactive", async () => { ran = true; return "x"; }, { deadlineAt: 4_999 }),
    ).rejects.toMatchObject({ code: "embedding_queue_expired" });
    expect(ran).toBe(false);
    expect(scheduler.snapshot()).toMatchObject({ inFlight: 0, interactiveQueued: 0 });
  });

  it("未过期任务正常派发（deadline 不误杀）", async () => {
    let now = 1_000;
    const scheduler = createEmbeddingPriorityScheduler({ maxInFlight: 1, now: () => now });
    const gate = deferred<string>();
    const running = scheduler.submit("interactive", () => gate.promise);
    const queued = scheduler.submit("interactive", async () => "ok", { deadlineAt: 9_000 });
    now = 2_000;
    gate.resolve("run");
    await expect(Promise.all([running, queued])).resolves.toEqual(["run", "ok"]);
  });
});
