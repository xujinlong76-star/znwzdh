import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BOOT_PHASES,
  BOOT_PHASE_REGISTRY,
  bootVerdict,
  createBootTimer,
  runPostListenBoot,
  waitForBackground,
} from "../src/boot.ts";
import { createContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

const mainSrc = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
const contextSrc = readFileSync(new URL("../src/context.ts", import.meta.url), "utf8");
const bootSrc = readFileSync(new URL("../src/boot.ts", import.meta.url), "utf8");

const LINE_RE =
  /^\[navhub-boot(-post)?\] phase=[a-z_]+ event=(end|progress) dur_ms=\d+ cum_ms=\d+ ok=[01]( [a-z_]+=[A-Za-z0-9._:-]+)*$/;
const SUMMARY_RE =
  /^\[navhub-boot\] phase=summary event=end cum_ms=\d+ slowest=[a-z_]+:\d+ budget_ms=180000 verdict=(ok|warn|critical)$/;

function phasesOf(lines: string[]): string[] {
  return lines
    .filter((l) => l.includes("event=end"))
    .map((l) => /phase=([a-z_]+)/.exec(l)![1]);
}

describe("boot 分段日志规格（㊼ G1-G8，2026-12-24）", () => {
  it("G1 分段完整性：空库 createContext + build/listen/summary 九段各一行、顺序固定", async () => {
    const lines: string[] = [];
    const timer = createBootTimer({ log: (l) => lines.push(l) });
    timer.start();
    const ctx = await createContext(
      loadConfig({ mode: "lite", sqlitePath: ":memory:", embedding: { enabled: false } }),
      timer,
    );
    try {
      await timer.phase("build_server", async () => {});
      await timer.phase("listen", async (report) => report({ port: 8787 }));
      timer.summary();
    } finally {
      await ctx.close();
    }
    expect(phasesOf(lines)).toEqual([...BOOT_PHASES]);
    expect(new Set(phasesOf(lines)).size).toBe(BOOT_PHASES.length);
    const summary = lines[lines.length - 1];
    expect(summary).toMatch(SUMMARY_RE);
    const cum = Number(/cum_ms=(\d+)/.exec(summary)![1]);
    const durSum = lines
      .filter((l) => l.includes("dur_ms="))
      .reduce((s, l) => s + Number(/dur_ms=(\d+)/.exec(l)![1]), 0);
    // cum 为自入口累计，须覆盖各段 dur 之和（5% 容差防取整）
    expect(cum * 1.05).toBeGreaterThanOrEqual(durSum);
    expect(lines.length).toBeLessThanOrEqual(20);
  }, 60_000);

  it("G2 失败必打点：段抛错打 ok=0 err=类名 并原样上抛，后续段无行", async () => {
    const lines: string[] = [];
    const timer = createBootTimer({ log: (l) => lines.push(l) });
    timer.start();
    class MigrationBoom extends Error {}
    await expect(
      timer.phase("migrations", async () => {
        throw new MigrationBoom("secret detail must not leak");
      }),
    ).rejects.toBeInstanceOf(MigrationBoom);
    expect(lines.some((l) => l.includes("phase=migrations") && l.includes("ok=0") && l.includes("err=MigrationBoom"))).toBe(true);
    expect(lines.join("\n")).not.toContain("secret detail");
    expect(phasesOf(lines)).toEqual(["process_start", "migrations"]);
  });

  it("G3 格式守卫：k=v 无空格、无连接串/凭据字样，敏感计数键丢弃、值净化", async () => {
    const lines: string[] = [];
    const timer = createBootTimer({ log: (l) => lines.push(l) });
    timer.start();
    await timer.phase("open_db", async (report) =>
      report({ db_bytes: 123, password: "hunter2", note: "a b://x" } as never),
    );
    timer.summary();
    for (const line of lines.slice(0, -1)) expect(line).toMatch(LINE_RE);
    expect(lines[lines.length - 1]).toMatch(SUMMARY_RE);
    const joined = lines.join("\n");
    expect(joined).not.toContain("://");
    expect(joined).not.toMatch(/password|secret|token/i);
    expect(joined).not.toContain("hunter2");
    expect(joined).toContain("db_bytes=123");
  });

  it("G4 预算判定：60/120s 三档边界与 slowest 选取", async () => {
    expect(bootVerdict(60_000)).toBe("ok");
    expect(bootVerdict(60_001)).toBe("warn");
    expect(bootVerdict(120_000)).toBe("warn");
    expect(bootVerdict(120_001)).toBe("critical");
    let now = 0;
    const lines: string[] = [];
    const timer = createBootTimer({ log: (l) => lines.push(l), now: () => now });
    timer.start();
    await timer.phase("open_db", async () => { now += 5_000; });
    await timer.phase("vector_rehydrate", async () => { now += 70_000; });
    timer.summary();
    expect(lines[lines.length - 1]).toContain("slowest=vector_rehydrate:70000");
    expect(lines[lines.length - 1]).toContain("verdict=warn");
    expect(lines[lines.length - 1]).toContain("cum_ms=75000");
  });

  it("G5 心跳：长段每 15s progress、上限 12、结束后清除定时器", async () => {
    let tick: (() => void) | null = null;
    let cleared = false;
    const lines: string[] = [];
    const timer = createBootTimer({
      log: (l) => lines.push(l),
      heartbeatMs: 15_000,
      setIntervalFn: (fn) => { tick = fn; return 1 as never; },
      clearIntervalFn: () => { cleared = true; },
    });
    timer.start();
    let release!: () => void;
    const pending = timer.phase("vector_rehydrate", () => new Promise<void>((r) => { release = r; }));
    expect(tick).not.toBeNull();
    for (let i = 0; i < 15; i++) tick!();
    const progress = lines.filter((l) => l.includes("event=progress"));
    expect(progress.length).toBe(12);
    for (const l of progress) expect(l).toContain("phase=vector_rehydrate");
    release();
    await pending;
    expect(cleared).toBe(true);
  });

  it("G6 listen 前新增 await 守卫：登记表与源码打点同源、main 顶层 await 清单锁定", () => {
    const srcByFile: Record<string, string> = { "main.ts": mainSrc, "context.ts": contextSrc, "boot.ts": bootSrc };
    for (const entry of BOOT_PHASE_REGISTRY) {
      const src = srcByFile[entry.file];
      expect(src, `登记表文件未知 ${entry.file}`).toBeDefined();
      expect(src.split(entry.token).length - 1, `${entry.phase} 打点 ${entry.token} 出现次数`).toBe(entry.occurrences ?? 1);
    }
    expect(BOOT_PHASE_REGISTRY.map((e) => e.phase)).toEqual([...BOOT_PHASES]);
    // main.ts listen 前顶层 await 只允许已登记三处；新增未打点 await 在此红。
    const beforeListen = mainSrc.slice(0, mainSrc.indexOf("timer.phase(\"listen\""));
    const awaits = [...beforeListen.matchAll(/^const .* = await ([A-Za-z.]+)\(/gm)].map((m) => m[1]);
    expect(awaits).toEqual(["createContext", "timer.phase"]); // buildServer 在 timer.phase("build_server") 内
    expect(mainSrc).toContain("await timer.phase(\"listen\"");
  });

  // G7 生产量级冷启动：无 311MB fixture 时 skip 并在报告记 INCONCLUSIVE，不假绿。
  const fixture = process.env.NAVHUB_BOOT_COLDSTART_FIXTURE;
  it.skipIf(!fixture)("G7 opt-in：生产量级 fixture 存在（冷启动计时手动/夜间跑）", () => {
    expect(existsSync(fixture!)).toBe(true);
  });

  it("G8 post 段不阻塞：summary 先于 post 行、post 用独立前缀且不计 budget", async () => {
    const lines: string[] = [];
    const timer = createBootTimer({ log: (l) => lines.push(l) });
    timer.start();
    await timer.phase("listen", async (report) => report({ port: 8787 }));
    timer.summary();
    let seedDone = false;
    const chain = runPostListenBoot(
      {
        audit: async () => {},
        taps: async () => {},
        seed: async () => { await new Promise((r) => setTimeout(r, 40)); seedDone = true; },
        startRunner: () => {},
      },
      { log: (l) => lines.push(l) },
    );
    // listen/summary 已打出时 seed 尚未完成（ready 先 200，锁 #1417）
    expect(seedDone).toBe(false);
    expect(lines.some((l) => l.includes("phase=summary"))).toBe(true);
    await chain;
    const summaryIdx = lines.findIndex((l) => l.includes("phase=summary"));
    const postIdx = lines.findIndex((l) => l.startsWith("[navhub-boot-post]"));
    expect(postIdx).toBeGreaterThan(summaryIdx);
    expect(phasesOf(lines.filter((l) => l.startsWith("[navhub-boot-post]")))).toEqual([
      "audit", "taps", "seed", "post_listen",
    ]);
  });
});

describe("listen 后后台串行链（既有语义保持）", () => {
  it("顺序 audit→taps→seed→runner, 串行不并行", async () => {
    const order: string[] = [];
    const step = (name: string, ms: number) => async () => {
      order.push(`${name}:start`);
      await new Promise((r) => setTimeout(r, ms));
      order.push(`${name}:end`);
    };
    await runPostListenBoot(
      {
        audit: step("audit", 15),
        taps: step("taps", 1),
        seed: step("seed", 10),
        startRunner: () => order.push("runner:start"),
      },
      { log: () => {} },
    );
    expect(order).toEqual([
      "audit:start", "audit:end",
      "taps:start", "taps:end",
      "seed:start", "seed:end",
      "runner:start",
    ]);
  });

  it("seed/audit 失败仍启动 runner 且链不 reject，失败段 ok=0", async () => {
    const order: string[] = [];
    const lines: string[] = [];
    await expect(runPostListenBoot(
      {
        audit: async () => { order.push("audit"); throw new Error("audit boom"); },
        taps: async () => { order.push("taps"); },
        seed: async () => { order.push("seed"); throw new Error("seed boom"); },
        startRunner: () => order.push("runner"),
      },
      { log: (l) => lines.push(l) },
    )).resolves.toBeUndefined();
    expect(order).toEqual(["audit", "taps", "seed", "runner"]);
    expect(lines.some((l) => l.includes("phase=audit") && l.includes("ok=0"))).toBe(true);
    expect(lines.some((l) => l.includes("phase=seed") && l.includes("ok=0"))).toBe(true);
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

  it("main.ts: listen 在后台链启动之前, runner.start 只在链内, summary 在 listen 后链前", () => {
    const listenIdx = mainSrc.indexOf("await timer.phase(\"listen\"");
    const summaryIdx = mainSrc.indexOf("timer.summary()");
    const chainIdx = mainSrc.indexOf("runPostListenBoot(");
    expect(listenIdx).toBeGreaterThanOrEqual(0);
    expect(summaryIdx).toBeGreaterThan(listenIdx);
    expect(chainIdx).toBeGreaterThan(summaryIdx);
    expect(mainSrc).toContain("backgroundChain = shuttingDown ? null : runPostListenBoot(");
    const runnerStarts = [...mainSrc.matchAll(/runner\.start\(\)/g)];
    expect(runnerStarts).toHaveLength(1);
    expect(runnerStarts[0].index!).toBeGreaterThan(listenIdx);
  });
});
