/**
 * 短剧页重试守卫（2026-12-10 58q8 巡检：重试无反应）。
 *
 * 根因（修复前）：useDramaData 只有 loading/failed/ready 三态、没有
 * reload 出口；failed 后 effect 依赖 [url] 不再变化，请求永不重发；
 * 三个失败区（真榜单 / 开播日历 / 热门剧）只渲染「刷新页面再试」
 * 文案、没有任何可点的重试按钮——用户点了没反应、也无从重试。
 *
 * 本文件钉死修复后的链路（先红后绿：修复前按钮与 reload 均不存在）：
 *  1. 取数核心：失败后失效缓存能重发请求，成功后 TTL 内复用、失效后重发；
 *  2. 渲染：failed 与空快照两态都渲染真实 <button>重试</button>；
 *  3. 接线（源码守卫，本仓库无 jsdom）：按钮 onClick 直绑 unified.reload，
 *     hook 的 reload 必须失效缓存 + 回到 loading + 推进 attempt 重跑 effect；
 *  4. 路由错误边界的既有重试（error.tsx → RouteError onClick={reset}）不回归。
 */
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DramaRankingsSection } from "../src/components/drama-rankings-section";
import { DramaCalendarSection } from "../src/components/drama-calendar-section";
import {
  fetchDramaJsonOnce,
  invalidateDramaDataCache,
  type DramaDataState,
} from "../src/hooks/useDramaData";
import type { DramaUnifiedResponse } from "../src/lib/drama-unified";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(hit, "utf8");
}

vi.mock("@/hooks/useWatchlist", () => ({
  useWatchlist: () => ({
    ready: true,
    entries: [],
    storageBlocked: null,
    isWatching: () => false,
    findByTitle: () => undefined,
    findByPlatformAndTitle: () => undefined,
    add: () => null,
    addReserved: () => null,
    setEpisode: () => false,
    update: () => false,
    dismissToday: () => false,
    remove: () => undefined,
    replaceAll: () => false,
    resetLocal: () => ({ backedUp: true }),
  }),
}));

afterAll(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const EMPTY: DramaUnifiedResponse = { ok: true, status: "empty", snapshotDate: null, total: 0, items: [] };

function failedState(reload: () => void): DramaDataState<DramaUnifiedResponse> {
  return { kind: "failed", reload };
}

function emptyState(reload: () => void): DramaDataState<DramaUnifiedResponse> {
  return { kind: "ready", data: EMPTY, reload };
}

describe("取数核心：失效缓存后请求真的重发", () => {
  it("首次失败后 invalidate 再取：第二次请求真的发出并成功", async () => {
    const url = "/api/hub/drama/unified?retry-guard-fail";
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls += 1;
        if (calls === 1) return { ok: false, status: 503, body: null, json: async () => ({}) };
        return { ok: true, status: 200, body: null, json: async () => ({ ok: true }) };
      }),
    );
    await expect(fetchDramaJsonOnce(url)).rejects.toThrow("HTTP 503");
    expect(calls).toBe(1);
    invalidateDramaDataCache(url);
    await expect(fetchDramaJsonOnce(url)).resolves.toEqual({ ok: true });
    expect(calls).toBe(2);
  });

  it("成功后 TTL 内复用同一请求，invalidate 后重发（reload 的缓存语义）", async () => {
    const url = "/api/hub/drama/unified?retry-guard-cache";
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls += 1;
        return { ok: true, status: 200, body: null, json: async () => ({ n: calls }) };
      }),
    );
    await expect(fetchDramaJsonOnce(url)).resolves.toEqual({ n: 1 });
    await expect(fetchDramaJsonOnce(url)).resolves.toEqual({ n: 1 });
    expect(calls).toBe(1);
    invalidateDramaDataCache(url);
    await expect(fetchDramaJsonOnce(url)).resolves.toEqual({ n: 2 });
    expect(calls).toBe(2);
  });
});

describe("失败 / 空快照渲染真实重试按钮", () => {
  it("真榜单 failed：有 <button>重试</button>，不再只有「刷新页面再试」文案", () => {
    const html = renderToString(
      createElement(DramaRankingsSection, { unified: failedState(() => {}), onSequelNavigate: () => {} }),
    );
    expect(html).toContain("真榜单这次没加载出来");
    expect(html).toMatch(/<button[^>]*>[\s\S]*?重试[\s\S]*?<\/button>/);
  });

  it("开播日历 failed：有 <button>重试</button>", () => {
    const html = renderToString(createElement(DramaCalendarSection, { unified: failedState(() => {}) }));
    expect(html).toContain("开播日历这次没加载出来");
    expect(html).toMatch(/<button[^>]*>[\s\S]*?重试[\s\S]*?<\/button>/);
  });

  it("真榜单空快照：诚实空态 + 重试按钮（快照落库后可原地重拉）", () => {
    const html = renderToString(
      createElement(DramaRankingsSection, { unified: emptyState(() => {}), onSequelNavigate: () => {} }),
    );
    expect(html).toContain("真榜单暂无数据");
    expect(html).toMatch(/<button[^>]*>[\s\S]*?重试[\s\S]*?<\/button>/);
  });

  it("开播日历空快照：诚实空态 + 重试按钮", () => {
    const html = renderToString(createElement(DramaCalendarSection, { unified: emptyState(() => {}) }));
    expect(html).toContain("开播日历暂无数据");
    expect(html).toMatch(/<button[^>]*>[\s\S]*?重试[\s\S]*?<\/button>/);
  });
});

describe("重试接线（源码守卫）", () => {
  it("hook 的 reload：失效缓存 + 回到 loading + 推进 attempt 重跑 effect", () => {
    const hook = overlaySource("src/hooks/useDramaData.ts");
    expect(hook).toContain("reload");
    expect(hook).toContain("invalidateDramaDataCache(url)");
    expect(hook).toMatch(/setAttempt\(/);
    expect(hook).toMatch(/\}, \[url, attempt\]\)/);
    expect(hook).toMatch(/setState\(\{ kind: "loading" \}\)/);
  });

  it("三区重试按钮两跳绑死：区内 onRetry={unified.reload}、按钮 onClick={onRetry}", () => {
    expect(overlaySource("src/components/drama-rankings-section.tsx")).toContain("onRetry={unified.reload}");
    expect(overlaySource("src/components/drama-calendar-section.tsx")).toContain("onRetry={unified.reload}");
    expect(overlaySource("src/components/drama-content.tsx")).toContain("onRetry={unified.reload}");
    expect(overlaySource("src/components/drama-retry-button.tsx")).toContain("onClick={onRetry}");
  });

  it("DramaDataState 类型层强制 reload：漏绑按钮在编译期就红", () => {
    const hook = overlaySource("src/hooks/useDramaData.ts");
    expect(hook).toMatch(/reload: \(\) => void/);
  });

  it("路由错误边界既有重试不回归：error.tsx 传 reset、RouteError onClick={reset}", () => {
    expect(overlaySource("src/app/drama/error.tsx")).toContain("reset={reset}");
    expect(overlaySource("src/components/route-error.tsx")).toContain("onClick={reset}");
  });
});
