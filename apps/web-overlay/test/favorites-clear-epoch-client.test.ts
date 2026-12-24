/**
 * 收藏 clear_epoch 客户端②守卫（198 契约 5 / 守卫 6）。
 *
 * 真实旧错：其它设备清除云端收藏后，本机离线改动回连仍被当普通脏条目
 * 重推（或本地旧条目被增量合并保留），清除被回灌复活；清除文案笼统、
 * prune 无收藏域，用户以为清干净其实没清。
 *
 * 契约：sync 带已见 clearEpoch；响应 epoch 变大 → 丢弃 outbox/脏集合/
 * 冲突队列、清本地收藏与文件夹、cursor 归零全量拉、更新已见、明示通知，
 * 绝不自动重推旧条目。文案含「其它设备」与「不可恢复/先导出」要点。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import { describeSyncBanner } from "../src/lib/favorites-sync-copy";
import { createFavoritesSyncEngine } from "../src/lib/favorites-sync-engine";
import { createFavoritesPush } from "../src/lib/favorites-sync-adapter";
import { readOutbox, writeConflicts } from "../src/lib/favorites-sync-outbox";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(hit, "utf8");
}

const originalFetch = globalThis.fetch;
const globals = globalThis as unknown as { window?: unknown; localStorage?: unknown };
let lastStore: Record<string, string> = {};

function installStorage(entries: Record<string, string>): void {
  const store: Record<string, string> = { ...entries };
  lastStore = store;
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
  globals.window = { localStorage, addEventListener: () => {}, removeEventListener: () => {} };
}

function localItems(siteIds: string[]): string {
  return JSON.stringify(
    siteIds.map((siteId) => ({
      siteId,
      title: "站点 " + siteId,
      href: "https://example.com/" + siteId,
      createdAt: 1,
      updatedAt: 5000,
    })),
  );
}

interface FetchCall {
  url: string;
  body: Record<string, unknown>;
}

/** 按序应答的 fetch 替身（用尽重复最后一项） */
function stubFetchBodies(bodies: string[]): FetchCall[] {
  const calls: FetchCall[] = [];
  let i = 0;
  globalThis.fetch = (async (input: unknown, init?: { body?: string }) => {
    calls.push({ url: String(input), body: JSON.parse(init?.body ?? "{}") as Record<string, unknown> });
    const body = bodies[Math.min(i, bodies.length - 1)];
    i++;
    return { ok: true, status: 200, text: async () => body } as unknown as Response;
  }) as typeof fetch;
  return calls;
}

function syncBody(opts: {
  applied?: number;
  version?: number;
  clearEpoch?: number;
  epochRejected?: number;
  items?: Array<{ siteId: string; deletedAt?: number | null }>;
  folders?: Array<{ id: string; name: string; sort: number; createdAt: number }>;
}): string {
  return JSON.stringify({
    ok: true,
    applied: opts.applied ?? 0,
    skipped: 0,
    skippedSiteIds: [],
    version: opts.version ?? 999,
    ...(opts.clearEpoch !== undefined ? { clearEpoch: opts.clearEpoch } : {}),
    ...(opts.epochRejected !== undefined ? { epochRejected: opts.epochRejected } : {}),
    items: (opts.items ?? []).map((item) => ({
      siteId: item.siteId,
      folderId: null,
      note: null,
      createdAt: 1,
      updatedAt: 6000,
      deletedAt: item.deletedAt ?? null,
      site: item.deletedAt ? null : { url: "https://example.com/" + item.siteId, title: "站点 " + item.siteId },
    })),
    folders: opts.folders ?? [],
  });
}

async function freshSyncModule(): Promise<typeof import("../src/hooks/useFavorites")> {
  vi.resetModules();
  return import("../src/hooks/useFavorites");
}

const DIRTY_KEY = "navhub.favorites.dirty.v1";
const CURSOR_KEY = "navhub.favorites.sync.v1.user-1";
const EPOCH_KEY = "navhub.favorites.sync.v1.user-1.clearEpoch";

afterEach(() => {
  globalThis.fetch = originalFetch;
  delete globals.window;
  delete globals.localStorage;
  lastStore = {};
});

describe("clear_epoch 客户端：响应 epoch 变大 → 丢弃队列全量重拉，绝不重推", () => {
  it("离线脏条目被 epoch 拒绝：本地只剩清除后云端全集，脏集合清空，已见 epoch 落盘", async () => {
    installStorage({
      "navhub.userId": "user-1",
      "navhub.favorites.v1": localItems(["a", "b"]),
      [DIRTY_KEY]: JSON.stringify(["a", "b"]),
      [CURSOR_KEY]: "100",
    });
    const calls = stubFetchBodies([
      // 首请求：带旧 epoch 推脏，服务端整批拒绝 + 回墓碑增量
      syncBody({
        applied: 0,
        version: 200,
        clearEpoch: 1,
        epochRejected: 2,
        items: [
          { siteId: "a", deletedAt: 6000 },
          { siteId: "b", deletedAt: 6000 },
        ],
      }),
      // cursor 归零全量拉：清除后另一台设备新收藏的 c + 新文件夹
      syncBody({
        applied: 0,
        version: 210,
        clearEpoch: 1,
        epochRejected: 0,
        items: [{ siteId: "c" }],
        folders: [{ id: "f1", name: "新夹", sort: 0, createdAt: 1 }],
      }),
    ]);
    const { syncFavoritesToCloud } = await freshSyncModule();
    const r = (await syncFavoritesToCloud()) as unknown as Record<string, unknown> & {
      nextItems: Array<{ siteId: string }> | null;
      cloudFolders: Array<{ id: string }> | null;
    };

    // 协议：首请求带已见 epoch（从未见过 = 0），全量拉带新 epoch 且 ops 为空
    expect(calls[0].body.clearEpoch).toBe(0);
    expect(calls.length).toBe(2);
    expect(calls[1].body.ops).toEqual([]);
    expect(calls[1].body.since).toBe(0);
    expect(calls[1].body.clearEpoch).toBe(1);

    expect(r.ok).toBe(true);
    expect(r.epochReset).toBe(true);
    expect(r.epochRejected).toBe(2);
    expect(r.clearEpoch).toBe(1);
    // 本地旧条目 a/b 不保留、不重推；只剩清除后云端全集 c 与新文件夹
    expect(r.nextItems?.map((i) => i.siteId)).toEqual(["c"]);
    expect(r.cloudFolders?.map((f) => f.id)).toEqual(["f1"]);
    expect(lastStore[DIRTY_KEY]).toBe("[]");
    expect(lastStore[EPOCH_KEY]).toBe("1");
    expect(lastStore[CURSOR_KEY]).toBe("210");

    // 页面把 nextItems 落盘后再次同步：旧条目绝不自动重推
    lastStore["navhub.favorites.v1"] = localItems(["c"]);
    const calls2 = stubFetchBodies([
      syncBody({ applied: 0, version: 210, clearEpoch: 1, epochRejected: 0, items: [{ siteId: "c" }] }),
    ]);
    const r2 = (await syncFavoritesToCloud()) as unknown as Record<string, unknown>;
    expect(calls2[0].body.ops).toEqual([]);
    expect(calls2[0].body.clearEpoch).toBe(1);
    expect(r2.epochReset).toBeFalsy();
  });

  it("epoch 相等时正常同步不误伤；旧服务端不回 epoch 时行为不变", async () => {
    installStorage({
      "navhub.userId": "user-1",
      "navhub.favorites.v1": localItems(["a"]),
      [DIRTY_KEY]: JSON.stringify(["a"]),
      [CURSOR_KEY]: "100",
      [EPOCH_KEY]: "1",
    });
    stubFetchBodies([syncBody({ applied: 1, version: 300, clearEpoch: 1, epochRejected: 0, items: [{ siteId: "a" }] })]);
    const { syncFavoritesToCloud } = await freshSyncModule();
    const r = (await syncFavoritesToCloud()) as unknown as Record<string, unknown> & {
      nextItems: Array<{ siteId: string }> | null;
    };
    expect(r.ok).toBe(true);
    expect(r.epochReset).toBeFalsy();
    expect(r.nextItems?.map((i) => i.siteId)).toEqual(["a"]);
    expect(lastStore[EPOCH_KEY]).toBe("1");

    // 旧服务端（①未部署）：响应无 clearEpoch，不得触发重置或清本地
    installStorage({
      "navhub.userId": "user-1",
      "navhub.favorites.v1": localItems(["a"]),
      [DIRTY_KEY]: JSON.stringify(["a"]),
      [CURSOR_KEY]: "100",
    });
    stubFetchBodies([syncBody({ applied: 1, version: 300, items: [{ siteId: "a" }] })]);
    const mod2 = await freshSyncModule();
    const r2 = (await mod2.syncFavoritesToCloud()) as unknown as Record<string, unknown> & {
      nextItems: Array<{ siteId: string }> | null;
    };
    expect(r2.ok).toBe(true);
    expect(r2.epochReset).toBeFalsy();
    expect(r2.nextItems?.map((i) => i.siteId)).toEqual(["a"]);
  });

  it("引擎收到 epochReset：outbox 与冲突队列整体丢弃，不再重推", async () => {
    installStorage({});
    Object.defineProperty(globalThis, "navigator", {
      value: { onLine: true },
      writable: true,
      configurable: true,
    });
    await writeConflicts([
      {
        conflictId: "ec-x",
        itemId: "x",
        itemTitle: "x",
        conflictType: "edit_vs_delete",
        divergedFields: ["deleted"],
        baseSnapshot: null,
        localSnapshot: null,
        remoteSnapshot: null,
        localUpdatedAtMs: 1,
        remoteUpdatedAtMs: 2,
        remoteRevision: 1,
      },
    ]);
    let pushCalls = 0;
    const engine = createFavoritesSyncEngine({
      isAuthed: () => true,
      push: async () => {
        pushCalls++;
        return { ok: true, epochReset: true, clearEpoch: 2, epochRejected: 1 } as { ok: boolean };
      },
    });
    await engine.enqueue({
      itemId: "a",
      op: "upsert",
      baseRevision: 0,
      changedFields: ["title"],
      payload: { title: "a" },
      updatedAtMs: 5000,
    });
    await engine.enqueue({
      itemId: "b",
      op: "upsert",
      baseRevision: 0,
      changedFields: ["title"],
      payload: { title: "b" },
      updatedAtMs: 5000,
    });
    await engine.flush();
    expect(pushCalls).toBe(1);
    expect(engine.snapshot().pendingCount).toBe(0);
    expect(engine.snapshot().conflicts).toEqual([]);
    expect(await readOutbox()).toEqual([]);
    // 再次 flush 不得把旧条目重推上去
    await engine.flush();
    expect(pushCalls).toBe(1);
    engine.stop();
  });

  it("适配器带已见 epoch 发请求；响应 epoch 变大时回报 epochReset 且不应用旧增量", async () => {
    installStorage({});
    const calls = stubFetchBodies([
      syncBody({ applied: 0, version: 200, clearEpoch: 3, epochRejected: 1, items: [{ siteId: "a", deletedAt: 6000 }] }),
    ]);
    let appliedRemote = false;
    let resetEpoch: number | null = null;
    const push = createFavoritesPush({
      getSince: () => 100,
      setSince: () => {},
      applyRemote: () => {
        appliedRemote = true;
      },
      getClearEpoch: () => 1,
      onEpochReset: (epoch: number) => {
        resetEpoch = epoch;
      },
    } as Parameters<typeof createFavoritesPush>[0]);
    const result = (await push([
      {
        mutationId: "m1",
        itemId: "a",
        op: "upsert",
        baseRevision: 0,
        changedFields: ["title", "url"],
        payload: { title: "a", folderId: null, note: null },
        updatedAtMs: 5000,
        retryCount: 0,
      },
    ])) as unknown as Record<string, unknown>;
    expect(calls[0].body.clearEpoch).toBe(1);
    expect(result.ok).toBe(true);
    expect(result.epochReset).toBe(true);
    expect(result.clearEpoch).toBe(3);
    expect(result.epochRejected).toBe(1);
    expect(resetEpoch).toBe(3);
    expect(appliedRemote).toBe(false);
  });
});

describe("clear_epoch 文案守卫（198 §3：其它设备 + 不可恢复/先导出）", () => {
  it("epoch 重置通知明示其它设备清除与本机改动未上传", () => {
    const banner = describeSyncBanner({
      ok: true,
      epochReset: true,
      epochRejected: 2,
    } as Parameters<typeof describeSyncBanner>[0]);
    expect(banner.tone).toBe("success");
    expect(banner.text).toContain("其它设备");
    expect(banner.text).toContain("未上传");
  });

  it("/me/data prune 有收藏域且文案含两要点", () => {
    const page = overlaySource("src/app/me/data/page.tsx");
    expect(page).toContain("'favorites'");
    expect(page).toContain("其它设备");
    expect(page).toMatch(/不可恢复|先导出/);
  });

  it("/favorites 清除文案含两要点与旧设备只读收敛说明", () => {
    const page = overlaySource("src/app/favorites/page.tsx");
    const copy = overlaySource("src/lib/favorites-sync-copy.ts");
    // 清除文案常量在 favorites-clear-epoch.ts，页面渲染该常量
    const epochLib = overlaySource("src/lib/favorites-clear-epoch.ts");
    expect(page).toContain("FAVORITES_CLEAR_CLOUD_COPY");
    const both = page + copy + epochLib;
    expect(both).toContain("其它设备");
    expect(both).toMatch(/不可恢复|先导出/);
    expect(both).toMatch(/只读|不会再传上来/);
  });

  it("/privacy 二分明示：普通同步明文字段 vs E2EE 金库，不笼统称收藏已加密", () => {
    const page = overlaySource("src/app/privacy/page.tsx");
    expect(page).toContain("明文");
    expect(page).toContain("金库");
    expect(page).toMatch(/不可恢复/);
    expect(page).not.toContain("收藏内容在你的设备上加密后才上传");
  });
});
