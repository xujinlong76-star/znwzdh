import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BOOT_STAGES, bootLog } from "../src/boot.ts";

const mainSrc = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
const contextSrc = readFileSync(new URL("../src/context.ts", import.meta.url), "utf8");
const bootSrc = readFileSync(new URL("../src/boot.ts", import.meta.url), "utf8");

describe("boot 分段计时（fix/api-coldstart-1223 提交1）", () => {
  it("bootLog 输出统一格式 [navhub-boot] <段> <ms>ms", () => {
    const lines: string[] = [];
    bootLog("open-db", Date.now() - 42, (line) => lines.push(line));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\[navhub-boot\] open-db \d+ms$/);
  });

  it("context.ts 覆盖 openDb/向量/FTS/LinUCB/refreshLlm 各段", () => {
    for (const stage of ["open-db", "sites-vector", "plugins-vector", "fts", "linucb", "refresh-llm"]) {
      expect(BOOT_STAGES).toContain(stage);
      expect(contextSrc, `context.ts 缺 boot 段 ${stage}`).toContain(`"${stage}"`);
    }
  });

  it("main.ts 覆盖 createContext/buildServer/listen 段, audit/taps/seed 段在后台链计时", () => {
    // 提交2 后 audit/taps/seed 移入 listen 后串行链, 其 boot 计时由
    // boot.ts 的链包装器统一打点, main.ts 只传步骤函数。
    for (const stage of ["create-context", "build-server", "listen"]) {
      expect(BOOT_STAGES).toContain(stage);
      expect(mainSrc, `main.ts 缺 boot 段 ${stage}`).toContain(`"${stage}"`);
    }
    for (const stage of ["audit", "taps", "seed"]) {
      expect(BOOT_STAGES).toContain(stage);
      expect(bootSrc, `boot.ts 链缺 boot 段 ${stage}`).toContain(`run("${stage}"`);
      expect(mainSrc, `main.ts 未把 ${stage} 步传给后台链`).toContain(`${stage}:`);
    }
  });
});

import { runPostListenBoot, waitForBackground } from "../src/boot.ts";

describe("listen 后后台串行链（提交2）", () => {
  it("顺序 audit→taps→seed→runner, 串行不并行", async () => {
    const order: string[] = [];
    const step = (name: string, ms: number) => async () => {
      order.push(`${name}:start`);
      await new Promise((r) => setTimeout(r, ms));
      order.push(`${name}:end`);
    };
    await runPostListenBoot({
      audit: step("audit", 15),
      taps: step("taps", 1),
      seed: step("seed", 10),
      startRunner: () => order.push("runner:start"),
    });
    expect(order).toEqual([
      "audit:start", "audit:end",
      "taps:start", "taps:end",
      "seed:start", "seed:end",
      "runner:start",
    ]);
  });

  it("慢 seed 不阻塞 listen: listen 先完成(ready 先 200)", async () => {
    let seedDone = false;
    const chain = runPostListenBoot({
      audit: async () => {},
      taps: async () => {},
      seed: async () => { await new Promise((r) => setTimeout(r, 60)); seedDone = true; },
      startRunner: () => {},
    });
    // 模拟 main: 先 listen 再 kick 后台链且不 await
    const listenResult = await Promise.resolve("listening");
    expect(listenResult).toBe("listening");
    expect(seedDone).toBe(false);
    await chain;
    expect(seedDone).toBe(true);
  });

  it("seed 失败仍启动 runner 且链不 reject", async () => {
    const order: string[] = [];
    await expect(runPostListenBoot({
      audit: async () => { order.push("audit"); },
      taps: async () => { order.push("taps"); },
      seed: async () => { order.push("seed"); throw new Error("seed boom"); },
      startRunner: () => order.push("runner"),
    })).resolves.toBeUndefined();
    expect(order).toEqual(["audit", "taps", "seed", "runner"]);
  });

  it("audit 失败不阻断后续 taps/seed/runner", async () => {
    const order: string[] = [];
    await runPostListenBoot({
      audit: async () => { throw new Error("audit boom"); },
      taps: async () => { order.push("taps"); },
      seed: async () => { order.push("seed"); },
      startRunner: () => order.push("runner"),
    });
    expect(order).toEqual(["taps", "seed", "runner"]);
  });

  it("shutdown 等后台链: 链完成则等到, 永不完成则超时不挂死", async () => {
    let done = false;
    const fast = (async () => { await new Promise((r) => setTimeout(r, 20)); done = true; })();
    await waitForBackground(fast, 1000);
    expect(done).toBe(true);
    const never = new Promise<void>(() => {});
    const t0 = Date.now();
    await waitForBackground(never, 30);
    expect(Date.now() - t0).toBeLessThan(500);
    await waitForBackground(null, 30);
  });

  it("main.ts: app.listen 在后台链启动之前, runner.start 只在链内", () => {
    const listenIdx = mainSrc.indexOf("await app.listen");
    const chainIdx = mainSrc.indexOf("runPostListenBoot(");
    expect(listenIdx).toBeGreaterThanOrEqual(0);
    expect(chainIdx).toBeGreaterThan(listenIdx);
    // listen 期间收到停机信号则不再 kick 后台链（fresh 复核 ISSUE-2）
    expect(mainSrc).toContain("backgroundChain = shuttingDown ? null : runPostListenBoot(");
    const runnerStarts = [...mainSrc.matchAll(/runner\.start\(\)/g)];
    expect(runnerStarts).toHaveLength(1);
    expect(runnerStarts[0].index!).toBeGreaterThan(listenIdx);
  });
});
