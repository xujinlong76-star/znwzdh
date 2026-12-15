/**
 * 垂直页 AbortController 覆盖（Wave 3 §6.3）：参数快速切换 / 卸载时，在途请求
 * 必须被真正取消，旧结果不得覆盖新结果，主动取消不得触发降级提示。
 *
 * 背景：site-detail-view / similar-sites-explorer / similar-hub-client /
 * plugin-market-board / video-content 此前只用 `let cancelled = false` 挡
 * setState——请求本身不取消：快速切换站点时旧请求继续占连接、继续耗服务端，
 * 且降级回调在取消后仍可能把「请求被中断」写成故障提示。本文件钉三件事：
 *   1. 行为：helper 收到调用方 signal 后，abort 能掐断在途 fetch；
 *   2. 竞态：先发的慢请求被 abort 后只回兜底值，绝不交付陈旧数据；
 *   3. 语义：调用方主动取消静默（不触发 onDegraded），超时/真失败仍触发。
 * 最后以源码守卫钉住五个垂直组件都接了 AbortController 且旧 cancelled 旗标退役。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { dirname, resolve } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  fetchPlugins,
  fetchSimilar,
  fetchSite,
  fetchSiteSimilarInsights,
} from "@/lib/navhub-api";
import { readSignal } from "@/lib/navhub-api/core";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return hit;
}

function codeOnly(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

/** 可控 fetch：每个 URL 一条 deferred；signal abort 时按真 fetch 语义 reject AbortError。 */
function installDeferredFetch() {
  const pending = new Map<string, { resolve: (v: unknown) => void; signal?: AbortSignal }>();
  const seenSignals: Array<AbortSignal | undefined> = [];
  const fetchMock = vi.fn((input: unknown, init?: { signal?: AbortSignal }) => {
    const url = String(input);
    seenSignals.push(init?.signal);
    return new Promise((resolvePromise, rejectPromise) => {
      pending.set(url, { resolve: resolvePromise as (v: unknown) => void, signal: init?.signal });
      init?.signal?.addEventListener("abort", () => {
        const err = new Error("The operation was aborted");
        err.name = "AbortError";
        rejectPromise(err);
      });
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  const respond = (urlPart: string, body: unknown) => {
    for (const [url, entry] of pending) {
      if (url.includes(urlPart)) {
        entry.resolve({
          ok: true,
          status: 200,
          text: async () => JSON.stringify(body),
          json: async () => body,
        });
        return;
      }
    }
    throw new Error("没有等到请求: " + urlPart + "（已见: " + [...pending.keys()].join(", ") + "）");
  };
  return { pending, seenSignals, respond };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("行为：调用方 abort 能掐断在途请求且不触发降级提示", () => {
  it("fetchSite：abort 后回 null，onDegraded 不被调用，fetch 收到的 signal 随之 aborted", async () => {
    const { seenSignals, respond } = installDeferredFetch();
    const onDegraded = vi.fn();
    const ctrl = new AbortController();
    const promise = fetchSite("site-a", onDegraded, ctrl.signal);
    // 等 fetch 真正发出再 abort（模拟用户快速切走）
    await vi.waitFor(() => expect(seenSignals.length).toBe(1));
    ctrl.abort();
    await expect(promise).resolves.toBeNull();
    expect(onDegraded).not.toHaveBeenCalled();
    expect(seenSignals[0]?.aborted).toBe(true);
    // 迟到的响应不得再交付（fetch 已 reject，respond 只是兜底防悬挂）
    void respond;
  });

  it("fetchPlugins：abort 后回空兜底且不触发降级提示", async () => {
    const { seenSignals } = installDeferredFetch();
    const onDegraded = vi.fn();
    const ctrl = new AbortController();
    const promise = fetchPlugins({ q: "x" }, onDegraded, ctrl.signal);
    await vi.waitFor(() => expect(seenSignals.length).toBe(1));
    ctrl.abort();
    const res = await promise;
    expect(res.items).toEqual([]);
    expect(res.total).toBe(0);
    expect(onDegraded).not.toHaveBeenCalled();
  });

  it("fetchSiteSimilarInsights：abort 后回 null 且不触发降级提示", async () => {
    const { seenSignals } = installDeferredFetch();
    const onDegraded = vi.fn();
    const ctrl = new AbortController();
    const promise = fetchSiteSimilarInsights("site-a", { limit: 48 }, onDegraded, ctrl.signal);
    await vi.waitFor(() => expect(seenSignals.length).toBe(1));
    ctrl.abort();
    await expect(promise).resolves.toBeNull();
    expect(onDegraded).not.toHaveBeenCalled();
  });

  it("真失败（非取消）仍触发降级提示：超时语义不被静默吞掉", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const err = new Error("The operation timed out");
        err.name = "TimeoutError";
        throw err;
      }),
    );
    const onDegraded = vi.fn();
    const ctrl = new AbortController(); // 未 abort：失败来自超时一路
    await expect(fetchSimilar("site-a", 6, onDegraded, ctrl.signal)).resolves.toEqual([]);
    expect(onDegraded).toHaveBeenCalledTimes(1);
  });
});

describe("竞态：先发的慢请求被取消后不得交付陈旧数据", () => {
  it("快速切换 A→B：A 被 abort 只回兜底，B 正常交付新数据", async () => {
    const { seenSignals, respond } = installDeferredFetch();
    const ctrlA = new AbortController();
    const promiseA = fetchSite("site-a", undefined, ctrlA.signal);
    // 用户立刻切到 B：旧 effect cleanup abort A，新 effect 发 B
    ctrlA.abort();
    const ctrlB = new AbortController();
    const promiseB = fetchSite("site-b", undefined, ctrlB.signal);
    await vi.waitFor(() => expect(seenSignals.length).toBe(2));
    respond("sites/site-b", { id: "site-b", title: "B 站" });
    await expect(promiseB).resolves.toMatchObject({ id: "site-b" });
    // A 即使「迟到」，也只能拿到兜底 null，绝不把 A 的数据写回页面
    await expect(promiseA).resolves.toBeNull();
  });
});

describe("readSignal：调用方信号与读超时合并，任一路都能掐断", () => {
  it("调用方 abort ⇒ 合并信号 aborted", () => {
    const ctrl = new AbortController();
    const merged = readSignal(ctrl.signal);
    expect(merged).toBeDefined();
    expect(merged?.aborted).toBe(false);
    ctrl.abort();
    expect(merged?.aborted).toBe(true);
  });

  it("无调用方信号时仍有超时信号（旧行为不回退）", () => {
    const merged = readSignal(undefined);
    // 老浏览器无 AbortSignal.timeout 时允许 undefined；有则必须是未触发的信号
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
      expect(merged).toBeDefined();
      expect(merged?.aborted).toBe(false);
    }
  });
});

describe("源码守卫：五个垂直组件都接 AbortController，旧 cancelled 旗标退役", () => {
  const verticalFiles = [
    "src/components/site-detail-view.tsx",
    "src/components/similar-sites-explorer.tsx",
    "src/components/similar-hub-client.tsx",
    "src/components/plugin-market-board.tsx",
    "src/components/video-content.tsx",
    // 同型垂直页（/compare、/graph）：同为参数驱动取数页，一并钉住
    "src/components/compare-view.tsx",
    "src/components/ecosystem-graph.tsx",
  ];

  for (const rel of verticalFiles) {
    it(`${rel}：建 controller、cleanup abort、把 signal 传进取数`, () => {
      const code = codeOnly(readFileSync(overlayFile(rel), "utf8"));
      expect(code).toContain("new AbortController()");
      expect(code).toMatch(/\.abort\(\)/);
      // signal 必须真的传进取数调用，而不是建了不用
      expect(code).toMatch(/\.signal/);
      // 旧旗标退役：只挡 setState 不取消请求的写法不许回来
      expect(code).not.toContain("let cancelled = false");
    });
  }
});
