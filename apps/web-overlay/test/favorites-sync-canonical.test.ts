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
 *
 * 2026-12-01 16:22 轮补齐（W4 复审的测试缺口 T-G1/T-G2/T-G3 + P1 回归）：
 *   T-G1：回包守卫触发路径（增量回包里本站清理墓碑 + add 同批时本地行被放回）；
 *         ② 为 S-G1 加固——同批另有 canonical 墓碑（他设备真删）时守卫不放回。
 *   T-G2：已删行的双 remove（登录批量 ops 含 remove(旧 id) + remove(canonical)）。
 *   T-G3：跨设备增量丢行 P0（applyFavoriteDelta 直测）：[add(NEW), tombstone(OLD)]
 *         存活；[tombstone(OLD), tombstone(NEW)] 删除；本地 NEW 行 + 单条旧 id
 *         墓碑也存活。
 *   S3（2026-12-01 17:22 轮）：同批双 add 合并不把本地 updatedAt 当水位——
 *         toCloudRow 不带 updatedAt（本机 Date.now() 写入，不可当水位），水位回退
 *         createdAt，云端行几乎总赢（①）；平局 canonical 行优先仍成立（②）。
 *   P1：匿名删除已迁移收藏（toggleFavoriteSite 取消旧 id 行）须 DELETE 旧 id
 *       与 canonical id 各一次，否则云端 NEW 行下次同步复活。
 * 红/绿预期（2026-12-01 16:22 轮 W1 修前实测为准，见 worker 笔记）：
 *   T-G1①、T-G2、T-G3② 在 15:22 轮 W1 已落地的实现上已是绿——它们锁的是
 *   已有行为，不是新修；T-G1②、T-G3①、T-G3③、P1 在 W1 修前为红。
 * 已知冲突：T-G3③ 与 `favorites-sync.test.ts`“旧 id 墓碑删掉已归一到新 id 的
 * 本地行”一条直接矛盾——后者锁的是 P0 易丢行为，W1 修 P0 时必须同步改掉
 * 那条旧用例（本文件不碰它）。
 * 镜像：本文件须与 apps/web/test/favorites-sync-canonical.test.ts
 * 逐字节一致（vitest 只收 apps/web/test/**，check-web-overlay 会拦漂移）。
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { applyFavoriteDelta, syncFavoritesToCloud } from "../src/hooks/useFavorites";
import { mergeCloudRows } from "../src/lib/favorites-merge";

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
    // 引擎 ensure 会广播 navhub_favorites_engine_ready（见 useFavorites.ts），
    // 假 window 必须提供 dispatchEvent，否则首个引擎入口即抛错。
    dispatchEvent: () => true,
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

describe("T-G1：回包守卫触发路径（S0 回包守卫回归）", () => {
  /** 本次 remove op 的 at：Date.now 钉死，墓碑 updatedAt 与之相等才算「本站清理的墓碑」 */
  const FIXED_NOW = 1700000100000;

  it("① 增量回包里本站清理墓碑 + add 同批：本地行被放回，不静默丢失", async () => {
    // 本机刚推 add(NEW) + remove(OLD)：服务端按 updated_at 升序回包，
    // 墓碑恒排在 add 之后；applyFavoriteDelta 会先建行再按墓碑删行，
    // 回包守卫须把本机仍持有的这行（改写为 canonical id）放回原位。
    signedInWithDirty([{ siteId: OLD_ID, note: "旧备注", createdAt: 1000, updatedAt: 5000 }], [OLD_ID], "100");
    const { syncFavoritesToCloud: sync } = await mountedModule();
    stubFetch([200], {
      200: syncBody({
        applied: 2,
        skipped: 0,
        skippedSiteIds: [],
        items: [
          { siteId: NEW_ID, note: "旧备注", updatedAt: 1700000060000 },
          { siteId: OLD_ID, deletedAt: 900, updatedAt: FIXED_NOW },
        ],
        version: 200,
      }),
    });
    const spy = vi.spyOn(Date, "now").mockReturnValue(FIXED_NOW);
    try {
      const r = await sync();
      expect(r.ok).toBe(true);
      // 本站清理的墓碑不计入「另一台设备删除」
      expect(r.remoteRemoved).toBe(0);
      expect(r.nextItems?.map((i) => i.siteId)).toEqual([NEW_ID]);
      expect(r.nextItems?.[0]?.note).toBe("旧备注");
      expect(lastStore[DIRTY_KEY]).toBe("[]");
    } finally {
      spy.mockRestore();
    }
  });

  it("② S-G1 加固：同批另有 canonical 墓碑（他设备真删）时守卫不放回", async () => {
    // 与①同一批回包，但另一台设备同时删了该收藏（canonical 墓碑也在批里）：
    // 这是真删除意图，守卫放回会把已删收藏复活，必须不放回。
    signedInWithDirty([{ siteId: OLD_ID, note: "旧备注", createdAt: 1000, updatedAt: 5000 }], [OLD_ID], "100");
    const { syncFavoritesToCloud: sync } = await mountedModule();
    stubFetch([200], {
      200: syncBody({
        applied: 3,
        skipped: 0,
        skippedSiteIds: [],
        items: [
          { siteId: NEW_ID, note: "旧备注", updatedAt: 1700000060000 },
          { siteId: OLD_ID, deletedAt: 900, updatedAt: FIXED_NOW },
          { siteId: NEW_ID, deletedAt: 1700000200000, updatedAt: 1700000200000 },
        ],
        version: 200,
      }),
    });
    const spy = vi.spyOn(Date, "now").mockReturnValue(FIXED_NOW);
    try {
      const r = await sync();
      expect(r.ok).toBe(true);
      expect(r.remoteRemoved).toBe(1);
      expect(r.nextItems).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("T-G2：已删行的双 remove（登录批量）", () => {
  it("本地已删的迁移行：ops 同时含 remove(旧 id) + remove(canonical)，新设备不复活", async () => {
    // 脏集合里有已不在本地列表的旧 id：只删旧 id 会让新设备首次全量同步
    // 时把云端新 id 行拉回来复活——两个都删。
    signedInWithDirty([{ siteId: "x", note: "其它", createdAt: 1000, updatedAt: 4000 }], [OLD_ID], "100");
    const { syncFavoritesToCloud: sync } = await mountedModule();
    const calls = stubFetch([200], {
      200: syncBody({ applied: 2, skipped: 0, skippedSiteIds: [], items: [], version: 200 }),
    });
    const r = await sync();
    expect(r.ok).toBe(true);

    const ops = batchOps(calls);
    // 已删的迁移行只产生两个 remove，不产生任何 add
    expect(ops.filter((o) => o.op === "add")).toEqual([]);
    expect(ops.filter((o) => o.op === "remove" && o.siteId === OLD_ID)).toHaveLength(1);
    expect(ops.filter((o) => o.op === "remove" && o.siteId === NEW_ID)).toHaveLength(1);
    expect(r.nextItems?.map((i) => i.siteId)).toEqual(["x"]);
    expect(lastStore[DIRTY_KEY]).toBe("[]");
  });
});

describe("T-G3：跨设备增量丢行 P0（applyFavoriteDelta 直测）", () => {
  const oldLocal = {
    siteId: OLD_ID,
    title: "Remove.bg",
    href: "https://remove.bg/",
    createdAt: 100,
    note: "本地备注",
  };
  const newLocal = {
    siteId: NEW_ID,
    title: "Pixlr Remove BG",
    href: "https://pixlr.com/remove-background/",
    createdAt: 200,
  };

  it("① [add(NEW), tombstone(OLD)]：同批只有旧 id 墓碑时收藏存活", async () => {
    // 设备 B 的增量游标滤掉了 add（at 是本地旧 updatedAt），只拉到 OLD 墓碑；
    // 服务端按 updated_at 升序回包，墓碑恒排在 add 之后。没有 canonical
    // 墓碑同批出现时，旧 id 墓碑只是迁移清理，不能删 canonical 行。
    const updated = applyFavoriteDelta([oldLocal], [
      {
        id: "fav-new",
        siteId: NEW_ID,
        folderId: null,
        note: "云端备注",
        createdAt: 200,
        updatedAt: 500,
        site: { title: "Pixlr Remove BG", url: "https://pixlr.com/remove-background/" } as unknown as Parameters<
          typeof applyFavoriteDelta
        >[1][number]["site"],
      },
      {
        id: "fav-old",
        siteId: OLD_ID,
        folderId: null,
        note: null,
        createdAt: 100,
        updatedAt: 900,
        deletedAt: 900,
        site: null,
      },
    ]);
    expect(updated).toHaveLength(1);
    expect(updated[0]?.siteId).toBe(NEW_ID);
    expect(updated[0]?.note).toBe("云端备注");
  });

  it("② [tombstone(OLD), tombstone(NEW)]：双墓碑同批时真删除，收藏删除", async () => {
    // 真删除的写路径一定同时推 remove(旧 id) + remove(canonical)：
    // 同批出现 canonical 墓碑，旧 id 墓碑才有删 canonical 行的效力。
    const updated = applyFavoriteDelta([oldLocal], [
      {
        id: "fav-old",
        siteId: OLD_ID,
        folderId: null,
        note: null,
        createdAt: 100,
        updatedAt: 900,
        deletedAt: 900,
        site: null,
      },
      {
        id: "fav-new",
        siteId: NEW_ID,
        folderId: null,
        note: null,
        createdAt: 200,
        updatedAt: 950,
        deletedAt: 950,
        site: null,
      },
    ]);
    expect(updated).toEqual([]);
  });

  it("③ 本地 NEW 行 + 单条旧 id 墓碑：没有 canonical 墓碑时不删行", async () => {
    const updated = applyFavoriteDelta([newLocal], [
      {
        id: "fav-old",
        siteId: OLD_ID,
        folderId: null,
        note: null,
        createdAt: 100,
        updatedAt: 900,
        deletedAt: 900,
        site: null,
      },
    ]);
    expect(updated).toHaveLength(1);
    expect(updated[0]?.siteId).toBe(NEW_ID);
  });
});

describe("S3：同批双 add 合并不把本地 updatedAt 当水位", () => {
  // blunt 取舍（1522-W6 §2.1 定稿已接受）：
  // (a) 水位回退到 createdAt 后云端行几乎总赢，服务端赢会反向丢掉本地刚改完、还没推上去的真新编辑；
  // (b) 同批双 add 先新后旧到达时，后到的旧值行会赢（水位只看 createdAt，旧值行 updatedAt 更大也压不住）。
  const localRow = {
    siteId: OLD_ID,
    title: "Remove.bg",
    href: "https://remove.bg/",
    createdAt: 100,
    note: "本地备注",
  };
  /** 本机偏快时钟写入的 updatedAt：已推上云端，又随增量回包，比任何真值都“新” */
  const SKEWED_FUTURE = 9_999_999_999_999;
  /** 另一台设备上的真实新改动：比偏快时钟的旧值旧，但比真实时间新 */
  const CLOUD_NEW_AT = 1_700_000_600_000;
  const pixlrSite = {
    title: "Pixlr Remove BG",
    url: "https://pixlr.com/remove-background/",
  } as unknown as Parameters<typeof applyFavoriteDelta>[1][number]["site"];

  it("① 本机时钟未来值 vs 云端新值：云端赢，改动不丢", async () => {
    // 同批两次 add：先是带偏快时钟 updatedAt 的旧值回包，再是云端新值。
    // 修前：toCloudRow 把偏快 updatedAt 原样带进 pickWinner，旧值压住新值，
    // 云端新备注静默丢失。修后：本地行不带 updatedAt，水位回退 createdAt，
    // 云端新值赢。
    const updated = applyFavoriteDelta([localRow], [
      {
        id: "fav-echo",
        siteId: NEW_ID,
        folderId: null,
        note: "本地旧值",
        createdAt: 200,
        updatedAt: SKEWED_FUTURE,
        site: pixlrSite,
      },
      {
        id: "fav-new",
        siteId: NEW_ID,
        folderId: null,
        note: "云端新值",
        createdAt: 200,
        updatedAt: CLOUD_NEW_AT,
        site: pixlrSite,
      },
    ]);
    expect(updated).toHaveLength(1);
    expect(updated[0]?.siteId).toBe(NEW_ID);
    expect(updated[0]?.note).toBe("云端新值");
    // U-371：胜者（云端新行）的更新时刻带回本地，成为本条新水位。
    expect(updated[0]?.updatedAt).toBe(CLOUD_NEW_AT);
  });

  it("② 平局时 canonical 行优先仍成立", async () => {
    // 两行水位相同（updatedAt 均为 200）：pickWinner 平局裁决取 canonical 行，
    // 与到达顺序无关。直接测 mergeCloudRows：旧 id 行在前也不能赢。
    const merged = mergeCloudRows(NEW_ID, [
      {
        siteId: OLD_ID,
        folderId: null,
        note: "旧站值",
        createdAt: 200,
        updatedAt: 200,
        site: { title: "Remove.bg", url: "https://remove.bg/" },
      },
      {
        siteId: NEW_ID,
        folderId: null,
        note: "云端新值",
        createdAt: 200,
        updatedAt: 200,
        site: { title: "Pixlr Remove BG", url: "https://pixlr.com/remove-background/" },
      },
    ]);
    expect(merged?.siteId).toBe(NEW_ID);
    expect(merged?.note).toBe("云端新值");
    expect(merged?.title).toBe("Pixlr Remove BG");
    expect(merged?.href).toBe("https://pixlr.com/remove-background/");
  });
});

describe("P1：匿名删除已迁移收藏不再复活", () => {
  it("toggle 取消旧 id 收藏：DELETE 旧 id 与 canonical id 各一次", async () => {
    // 匿名路径没有登录批量双 remove 兜底：只 DELETE 已墓碑的旧 id 行
    // （changes=0，仍回 200），云端 NEW 行纹丝不动，下次同步复活。
    // 删旧 id 行时必须同时 DELETE canonical id。
    anonUser([OLD_ID]);
    const mod = await mountedModule();
    const calls = stubFetch([200], { 200: EMPTY_CLOUD });
    const after = await mod.toggleFavoriteSite({
      siteId: OLD_ID,
      title: "Remove.bg",
      href: "https://remove.bg/",
    });
    expect(after).toBe(false);
    expect(mod.__getSharedFavoritesForTests()).toEqual([]);

    const deletes = calls.filter((c) => c.method === "DELETE");
    expect(deletes.map((c) => c.url).sort()).toEqual(
      ["/api/hub/favorites/" + NEW_ID, "/api/hub/favorites/" + OLD_ID].sort(),
    );
  });
});
