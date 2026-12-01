/**
 * 写路径 canonical 化回归测试（S0 / T1 / T2）。
 *
 * 来源：2026-12-01 14:22 轮 W2 复审 §6（S0、T1、T2），15:22 轮 W2 任务。
 * 背景：F3 只归一了读/合并入口，写路径仍用原始 siteId——
 *   - 登录批量同步的 ops 生成用原始 siteId：持有旧 id 本地行的设备每次改动
 *     都会把旧行推回云端，云端双行永不清；
 *   - 匿名逐条路径 `addFavorite(identity, f.siteId)` 同样原始 siteId；
 *   - skipped-restore 的 canonical 化（F3 代码已做）没有任何新增测试锁定。
 * 本文件锁定 W1 在同轮实现的 S0 修复的对外契约：
 *   T2：ops 生成与匿名逐条写 canonical id；旧 id 行发出 remove op / 墓碑清理；
 *   T1：服务端跳过 canonical op 时，skipped-restore 仍按 canonical id 找回
 *       本机改动（U-371 保护不因 id 不一致失效），脏标记保留可重试。
 *
 * 注意：本文件写在 W1 实现落定之前，6 条用例在修复前均为红（断言失败），
 * 修复后应全绿。红的原因必须是下面的断言本身，而不是脚手架错误。
 * 镜像：本文件须与 apps/web/test/favorites-sync-canonical.test.ts
 * 逐字节一致（vitest 只收 apps/web/test/**，check-web-overlay 会拦漂移）。
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { syncFavoritesToCloud } from "../src/hooks/useFavorites";

/** remove.bg 旧导航 id → Pixlr Remove BG（MOVED_SITE_ID_ALIASES 的唯一一条） */
const OLD_ID = "nav-03b44480b539";
const NEW_ID = "nav-6f5f8bed5bfb";

interface FetchCall {
  method: string;
  url: string;
  body?: string;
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
  globals.window = {
    localStorage,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
}

function localItemsDetailed(
  entries: Array<{ siteId: string; note?: string; createdAt?: number; updatedAt?: number }>,
): string {
  return JSON.stringify(
    entries.map((e) => ({
      siteId: e.siteId,
      title: "站点 " + e.siteId,
      href: "https://example.com/" + e.siteId,
      note: e.note,
      createdAt: e.createdAt ?? 1000,
      updatedAt: e.updatedAt,
    })),
  );
}

const DIRTY_KEY = "navhub.favorites.dirty.v1";
const CURSOR_KEY = "navhub.favorites.sync.v1.user-1";

/** 取一个「刚挂载」的模块实例：内存脏集合为空，只认 localStorage 里的脏标记 */
async function mountedModule(): Promise<typeof import("../src/hooks/useFavorites")> {
  vi.resetModules();
  return import("../src/hooks/useFavorites");
}

/** 按序应答的 fetch 替身；seq 用尽后重复最后一项 */
function stubFetch(seq: Array<number | "network">, bodies: Record<number, string> = {}): FetchCall[] {
  const calls: FetchCall[] = [];
  let i = 0;
  globalThis.fetch = (async (input: unknown, init?: { method?: string; body?: string }) => {
    calls.push({ method: (init?.method ?? "GET").toUpperCase(), url: String(input), body: init?.body });
    const next = seq.length === 0 ? 200 : seq[Math.min(i, seq.length - 1)];
    i++;
    if (next === "network") throw new TypeError("fetch failed");
    return {
      ok: next >= 200 && next < 300,
      status: next,
      text: async () => bodies[next] ?? "",
    } as unknown as Response;
  }) as typeof fetch;
  return calls;
}

/** 登录态 + 本地收藏 + 脏标记（可指定游标走增量路径） */
function signedInWithDirty(
  entries: Array<{ siteId: string; note?: string; createdAt?: number; updatedAt?: number }>,
  dirty: string[],
  cursor?: string,
): void {
  installStorage({
    "navhub.userId": "user-1",
    "navhub.favorites.v1": localItemsDetailed(entries),
    [DIRTY_KEY]: JSON.stringify(dirty),
    ...(cursor === undefined ? {} : { [CURSOR_KEY]: cursor }),
  });
}

/** 匿名态 + 本地收藏 */
function anonUser(siteIds: string[]): void {
  installStorage({
    "navhub.anonId": "anon-11111111-2222-3333-4444-555555555555",
    "navhub.favorites.v1": localItemsDetailed(siteIds.map((siteId) => ({ siteId }))),
  });
}

/**
 * 批量同步回执构造器：applied / skipped / skippedSiteIds 显式可控，
 * items 可带墓碑（deletedAt + site:null）。
 */
function syncBody(opts: {
  applied: number;
  skipped: number;
  skippedSiteIds: string[];
  items: Array<{ siteId: string; note?: string | null; updatedAt?: number; deletedAt?: number | null }>;
  version?: number;
}): string {
  return JSON.stringify({
    ok: true,
    applied: opts.applied,
    skipped: opts.skipped,
    skippedSiteIds: opts.skippedSiteIds,
    truncatedNotes: 0,
    version: opts.version ?? 999,
    items: opts.items.map((item) => ({
      siteId: item.siteId,
      folderId: null,
      note: item.note ?? null,
      createdAt: 1000,
      updatedAt: item.updatedAt ?? 1700000060000,
      deletedAt: item.deletedAt ?? null,
      site: item.deletedAt
        ? null
        : { url: "https://example.com/" + item.siteId, title: "站点 " + item.siteId },
    })),
    folders: [],
  });
}

const EMPTY_CLOUD = JSON.stringify({ items: [], folders: [] });

/** 所有发往批量端点的 ops 之并（实现可能分片/分批，断言不依赖分片方式） */
function batchOps(calls: FetchCall[]): Array<{ op: string; siteId: string }> {
  return calls
    .filter((c) => c.url.includes("/api/me/favorites/sync"))
    .flatMap((c) => (JSON.parse(c.body ?? "{}") as { ops: Array<{ op: string; siteId: string }> }).ops ?? []);
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  delete globals.window;
  delete globals.localStorage;
  lastStore = {};
});

describe("T2：写路径按 canonical id（S0 回归）", () => {
  it("① 登录批量 ops：旧 id 本地行只产生 canonical add + 一次旧 id remove（墓碑清理）", async () => {
    signedInWithDirty([{ siteId: OLD_ID, note: "旧备注", createdAt: 1000, updatedAt: 5000 }], [OLD_ID]);
    const { syncFavoritesToCloud: sync } = await mountedModule();
    const calls = stubFetch([200], {
      200: syncBody({
        applied: 2,
        skipped: 0,
        skippedSiteIds: [],
        items: [{ siteId: NEW_ID, note: "旧备注" }],
      }),
    });
    const r = await sync();
    expect(r.ok).toBe(true);

    const ops = batchOps(calls);
    const adds = ops.filter((o) => o.op === "add");
    // add 只写 canonical id：旧行绝不能再以 add 被推回云端（复活源头）
    expect(adds.length).toBeGreaterThanOrEqual(1);
    expect(adds.every((o) => o.siteId === NEW_ID)).toBe(true);
    expect(adds.some((o) => o.siteId === OLD_ID)).toBe(false);
    // 旧 id 行发出一次 remove op：云端旧行就此清理，不再靠本地合并兜底
    const removes = ops.filter((o) => o.op === "remove" && o.siteId === OLD_ID);
    expect(removes).toHaveLength(1);

    // 全量合并后本地只剩一行 canonical id
    expect(r.nextItems?.map((i) => i.siteId)).toEqual([NEW_ID]);
    // 两条 op 都被确认：脏标记清干净，下次同步不再重推
    expect(lastStore[DIRTY_KEY]).toBe("[]");
  });

  it("② 登录批量 ops：本地旧 + 新双行并存时不复活旧行", async () => {
    signedInWithDirty(
      [
        { siteId: OLD_ID, note: "旧备注", createdAt: 1000, updatedAt: 5000 },
        { siteId: NEW_ID, note: "新备注", createdAt: 2000, updatedAt: 3000 },
      ],
      [OLD_ID, NEW_ID],
    );
    const { syncFavoritesToCloud: sync } = await mountedModule();
    const calls = stubFetch([200], {
      200: syncBody({
        applied: 2,
        skipped: 0,
        skippedSiteIds: [],
        items: [{ siteId: NEW_ID, note: "新备注" }],
      }),
    });
    const r = await sync();
    expect(r.ok).toBe(true);

    const ops = batchOps(calls);
    const adds = ops.filter((o) => o.op === "add");
    expect(adds.length).toBeGreaterThanOrEqual(1);
    // 双行也不许出现以旧 id 为 siteId 的 add（否则云端旧行复活）
    expect(adds.every((o) => o.siteId === NEW_ID)).toBe(true);
    const removes = ops.filter((o) => o.op === "remove" && o.siteId === OLD_ID);
    expect(removes).toHaveLength(1);

    expect(r.nextItems?.map((i) => i.siteId)).toEqual([NEW_ID]);
    expect(lastStore[DIRTY_KEY]).toBe("[]");
  });

  it("③ 匿名逐条：add 只推 canonical id，绝不推旧 id", async () => {
    anonUser([OLD_ID]);
    const calls = stubFetch([200, 200, 200], { 200: EMPTY_CLOUD });
    const r = await syncFavoritesToCloud();
    expect(r.ok).toBe(true);
    expect(r.pushed).toBe(1);

    // addFavorite 经 hubUrl 去掉 /api 前缀：实际打到 /api/hub/favorites
    const posts = calls.filter((c) => c.method === "POST" && c.url.includes("/api/hub/favorites"));
    expect(posts.length).toBeGreaterThanOrEqual(1);
    const pushedIds = posts.map((c) => (JSON.parse(c.body ?? "{}") as { siteId: string }).siteId);
    expect(pushedIds.every((id) => id === NEW_ID)).toBe(true);
    expect(pushedIds).not.toContain(OLD_ID);
    // 匿名不得打批量端点（会 401）
    expect(calls.every((c) => !c.url.includes("/api/me/favorites/sync"))).toBe(true);
  });

  it("④ 匿名逐条：旧 id 行发出 DELETE 清理（墓碑）", async () => {
    anonUser([OLD_ID]);
    const calls = stubFetch([200, 200, 200], { 200: EMPTY_CLOUD });
    const r = await syncFavoritesToCloud();
    expect(r.ok).toBe(true);

    const deletes = calls.filter((c) => c.method === "DELETE");
    expect(deletes).toHaveLength(1);
    expect(deletes[0]?.url).toBe("/api/hub/favorites/" + OLD_ID);
  });
});

describe("T1：skipped-restore 按 canonical id（F3 未覆盖）", () => {
  it("① 被跳过的 canonical add：本机改动不被云端覆盖，脏标记保留可重试", async () => {
    // 本地旧 id 行刚改过备注；服务端跳过的是 canonical id 的 add op
    // （服务端回执的 skippedSiteIds 跟 ops 走，ops 已 canonical 化）。
    signedInWithDirty([{ siteId: OLD_ID, note: "A版备注", createdAt: 1000, updatedAt: 5000 }], [OLD_ID]);
    const { syncFavoritesToCloud: sync } = await mountedModule();
    stubFetch([200], {
      200: syncBody({
        applied: 0,
        skipped: 1,
        skippedSiteIds: [NEW_ID],
        items: [{ siteId: NEW_ID, note: "B版备注" }],
      }),
    });
    const r = await sync();
    expect(r.ok).toBe(true);
    expect(r.applied).toBe(0);
    expect(r.skipped).toBe(1);
    // 被跳过的本机改动不被云端 B 版覆盖：用户还能看到自己的 A 版
    expect(r.nextItems).toHaveLength(1);
    expect(r.nextItems?.[0]?.note).toBe("A版备注");
    // 被跳过的 op 不清脏：即使同批的旧 id remove op 已被应用，
    // 脏标记也必须保留——否则这次改动下次不再重推，等于静默丢失
    expect(lastStore[DIRTY_KEY]).toBe(JSON.stringify([OLD_ID]));
  });

  it("② 被跳过的 canonical add + 云端墓碑删行：本机改动仍放回 nextItems", async () => {
    // 增量路径（游标 100）：另一台设备删了该收藏（墓碑），且本机改动被跳过——
    // 两件事叠加时，墓碑不能把本机未确认的改动从界面上抹掉。
    signedInWithDirty([{ siteId: OLD_ID, note: "A版备注", createdAt: 1000, updatedAt: 5000 }], [OLD_ID], "100");
    const { syncFavoritesToCloud: sync } = await mountedModule();
    stubFetch([200], {
      200: syncBody({
        applied: 0,
        skipped: 1,
        skippedSiteIds: [NEW_ID],
        items: [{ siteId: OLD_ID, deletedAt: 900 }],
        version: 200,
      }),
    });
    const r = await sync();
    expect(r.ok).toBe(true);
    expect(r.remoteRemoved).toBe(1);
    expect(r.nextItems).toHaveLength(1);
    expect(r.nextItems?.[0]?.note).toBe("A版备注");
    expect(lastStore[DIRTY_KEY]).toBe(JSON.stringify([OLD_ID]));
  });
});
