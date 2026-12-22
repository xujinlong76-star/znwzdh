/**
 * 收藏连点云端写串行化回归测试（台账 E6，每小时维护 2026-12-22 04:28）。
 *
 * 背景：toggleFavoriteSite 本地态同步翻转，但云端 add/remove 是两个
 * 独立请求。连点两次（收藏→取消）时后发的 DELETE 可能先于 POST
 * 落地，云端留下一行本地已取消的收藏，下次同步复活。
 * 修复：同一 canonicalId 的云端写排成串行链，前一个 settle 后才发
 * 下一个；不同站点互不阻塞。
 * 镜像：本文件须与 apps/web/test/favorites-toggle-serialize.test.ts
 * 逐字节一致（vitest 只收 apps/web/test/**，check-web-overlay 会拦漂移）。
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const originalFetch = globalThis.fetch;
const globals = globalThis as unknown as { window?: unknown; localStorage?: unknown };

function installStorage(entries: Record<string, string>): void {
  const store: Record<string, string> = { ...entries };
  const localStorage = {
    getItem: (k: string) => (k in store ? store[k] : null),
    setItem: (k: string, v: string) => {
      store[k] = String(v);
    },
    removeItem: (k: string) => {
      delete store[k];
    },
  };
  globals.localStorage = localStorage;
  globals.window = {
    localStorage,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
}

async function mountedModule(): Promise<typeof import("../src/hooks/useFavorites")> {
  vi.resetModules();
  return import("../src/hooks/useFavorites");
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  delete globals.window;
  delete globals.localStorage;
});

describe("E6：收藏连点云端写串行化", () => {
  it("POST 未落地时连点取消：DELETE 不抢先，顺序与点击一致", async () => {
    installStorage({
      "navhub.anonId": "anon-11111111-2222-3333-4444-555555555555",
      "navhub.favorites.v1": "[]",
    });
    const mod = await mountedModule();

    const sent: string[] = [];
    let releasePost: (() => void) | null = null;
    globalThis.fetch = (async (input: unknown, init?: { method?: string }) => {
      const method = (init?.method ?? "GET").toUpperCase();
      sent.push(method + " " + String(input));
      if (method === "POST") {
        await new Promise<void>((resolve) => {
          releasePost = resolve;
        });
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ items: [], folders: [] }),
      } as unknown as Response;
    }) as typeof fetch;

    const site = { siteId: "nav-aaa", title: "站点A", href: "https://example.com/a" };
    const first = mod.toggleFavoriteSite(site); // 收藏，POST 挂起
    const second = mod.toggleFavoriteSite(site); // 立刻取消
    // 让微任务跑完：DELETE 若未串行化，此时已经发出
    await new Promise((r) => setTimeout(r, 20));
    expect(sent.filter((s) => s.startsWith("DELETE"))).toEqual([]);
    expect(sent.filter((s) => s.startsWith("POST"))).toHaveLength(1);

    (releasePost as (() => void) | null)?.();
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(false);
    const writes = sent.filter((s) => s.startsWith("POST") || s.startsWith("DELETE"));
    expect(writes[0]).toContain("POST");
    expect(writes[1]).toContain("DELETE");
    expect(mod.__getSharedFavoritesForTests()).toEqual([]);
  });

  it("不同站点的云端写互不阻塞", async () => {
    installStorage({
      "navhub.anonId": "anon-11111111-2222-3333-4444-555555555555",
      "navhub.favorites.v1": "[]",
    });
    const mod = await mountedModule();

    let releaseFirst: (() => void) | null = null;
    let posts = 0;
    globalThis.fetch = (async (_input: unknown, init?: { method?: string; body?: string }) => {
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "POST") {
        posts++;
        if (posts === 1) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ items: [], folders: [] }),
      } as unknown as Response;
    }) as typeof fetch;

    const a = mod.toggleFavoriteSite({ siteId: "nav-aaa", title: "A", href: "https://example.com/a" });
    const b = mod.toggleFavoriteSite({ siteId: "nav-bbb", title: "B", href: "https://example.com/b" });
    // B 不等 A 的 POST，先完成
    await expect(b).resolves.toBe(true);
    (releaseFirst as (() => void) | null)?.();
    await expect(a).resolves.toBe(true);
  });
});
