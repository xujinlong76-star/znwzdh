/**
 * AI 找站超时与取消（P1-⑥）：
 *
 * 实测根因：POST /api/ai/find 平时约 6 秒，但长尾曾到 73 秒（服务端 LLM
 * 预算 120 秒）；面板原来是裸 fetch、全程禁用按钮、无取消无超时——
 * 70 秒转圈看起来就是卡死。本文件分两层覆盖：
 *  1. fetchWithTimeout 真行为（node 可跑，无需挂载组件）：超时掐断、
 *     用户取消、正常返回、网络异常四种结局各走一遍；
 *  2. 面板接线源码守卫（仓库 vitest 是 node 环境、无 jsdom，组件无法
 *     挂载；与 skin-picker.test.ts 同款做法）：取消按钮、加载状态文案、
 *     超时重试、卸载清理必须在位。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchWithTimeout } from "../src/lib/fetch-with-timeout";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayRoot(): string {
  const candidates = [resolve(HERE, ".."), resolve(HERE, "..", "..", "web-overlay")];
  const isOverlayDir = (p: string) => {
    const s = p.replace(/\\/g, "/");
    return s.includes("/web-overlay/") || s.endsWith("/web-overlay");
  };
  const hit = candidates.find((p) => isOverlayDir(p) && existsSync(p));
  if (!hit) throw new Error("无法定位 web-overlay 根目录（候选：" + candidates.join(" | ") + "）");
  return hit;
}

const ROOT = overlayRoot();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

/** 永不 resolve 的 mock fetch：只在 signal abort 时按真实 fetch 拒绝 */
function hangingFetch(): typeof fetch {
  const fn = (_input: unknown, init?: { signal?: AbortSignal }): Promise<Response> =>
    new Promise((_resolve, reject) => {
      const signal = init?.signal;
      if (!signal) return; // 无 signal 就一直挂着，超时臂会掐断
      if (signal.aborted) {
        reject(new DOMException("This operation was aborted", "AbortError"));
        return;
      }
      signal.addEventListener(
        "abort",
        () => reject(new DOMException("This operation was aborted", "AbortError")),
        { once: true },
      );
    });
  return fn as unknown as typeof fetch;
}

describe("fetchWithTimeout 真行为", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("正常返回：透传 response，不留计时器", async () => {
    const fakeResponse = { ok: true, status: 200 } as Response;
    const mockFetch = vi.fn(async () => fakeResponse);
    const handle = fetchWithTimeout("https://example.invalid/x", { timeoutMs: 1000 }, mockFetch);
    const outcome = await handle.promise;
    expect(outcome).toEqual({ kind: "ok", response: fakeResponse });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("超时：到点掐断并返回 timeout，不报成网络错误", async () => {
    const handle = fetchWithTimeout("https://example.invalid/x", { timeoutMs: 1000 }, hangingFetch());
    const outcomeP = handle.promise;
    await vi.advanceTimersByTimeAsync(1000);
    const outcome = await outcomeP;
    expect(outcome).toEqual({ kind: "timeout" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("超时前返回就不算超时：快于时限的响应正常走 ok", async () => {
    const fakeResponse = { ok: true, status: 200 } as Response;
    const mockFetch = vi.fn(async () => fakeResponse);
    const handle = fetchWithTimeout("https://example.invalid/x", { timeoutMs: 1000 }, mockFetch);
    await vi.advanceTimersByTimeAsync(999);
    const outcome = await handle.promise;
    expect(outcome).toEqual({ kind: "ok", response: fakeResponse });
  });

  it("用户取消：cancel() 后返回 aborted，不是 timeout 也不是 error", async () => {
    const handle = fetchWithTimeout("https://example.invalid/x", { timeoutMs: 30_000 }, hangingFetch());
    const outcomeP = handle.promise;
    handle.cancel();
    const outcome = await outcomeP;
    expect(outcome).toEqual({ kind: "aborted" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("网络异常：原样透传 error，不误判成超时或取消", async () => {
    const boom = new Error("boom");
    const mockFetch = vi.fn(async () => {
      throw boom;
    });
    const handle = fetchWithTimeout("https://example.invalid/x", { timeoutMs: 1000 }, mockFetch);
    const outcome = await handle.promise;
    expect(outcome).toEqual({ kind: "error", error: boom });
  });
});

describe("AiFinderPanel 接线源码守卫", () => {
  const panel = read("src/components/ai/ai-finder-panel.tsx");

  it("找站走 fetchWithTimeout，超时 30 秒", () => {
    expect(panel).toContain("import { fetchWithTimeout } from '@/lib/fetch-with-timeout'");
    expect(panel).toContain("const FINDER_TIMEOUT_MS = 30_000");
    expect(panel).toContain("timeoutMs: FINDER_TIMEOUT_MS");
  });

  it("加载时有取消按钮：点它真的掐断本次请求", () => {
    expect(panel).toContain("取消");
    expect(panel).toContain("runHandleRef.current?.cancel()");
    // 取消按钮只在加载时出现，且不是 submit（否则会再触发一次提交）
    expect(panel).toMatch(/\{loading \? \(\s*<button\s*type="button"/);
  });

  it("加载时给出明确状态：等了几秒、上限几秒都写出来", () => {
    expect(panel).toContain('role="status"');
    expect(panel).toContain("正在为你找站");
    expect(panel).toContain("已等待");
    expect(panel).toContain("秒会自动停止");
  });

  it("超时与失败都有「再试一次」，且重跑的是上一次提交", () => {
    expect(panel).toContain("再试一次");
    expect(panel).toContain("lastRunRef.current = { query: q, sceneId }");
    expect(panel).toContain("void run(last.query, last.sceneId)");
    expect(panel).toContain("找站超时了");
  });

  it("取消不是故障：不进红色错误区，只留中性说明", () => {
    expect(panel).toContain("已取消本次找站");
    expect(panel).toContain("setCancelNote('已取消本次找站");
  });

  it("卸载清理：组件卸载时中断进行中的请求", () => {
    expect(panel).toContain("runHandleRef.current?.cancel()");
    // 卸载 effect 与取消按钮共用同一路 cancel，不存在「一个能停一个只是样子」
    const cancels = panel.match(/runHandleRef\.current\?\.cancel\(\)/g) ?? [];
    expect(cancels.length).toBeGreaterThanOrEqual(2);
  });

  it("其余禁用行为不变：加载时场景按钮与提交按钮仍禁用", () => {
    expect(panel).toContain("disabled={loading || !query.trim()}");
    expect(panel).toContain("disabled={loading}");
  });
});
