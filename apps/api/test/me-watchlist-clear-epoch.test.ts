import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { signIdentity } from "../src/identity-signature.ts";

/**
 * 追剧清单清除（209 派单包单 B 预实施，叠 215 单 A）：
 * - prune 新增 watchlist 域：同事务软删全部条目（墓碑供其它端同步删除）
 *   + 物理删 drama_check_states（集数基线是个人数据，清除后不留残留）
 *   + 审计 user.watchlist_clear；收藏域不受影响（域独立）。
 * - sync 线形按 243 收藏 clear_epoch 契约预留：请求可选 clearEpoch
 *   （结构非法整批 400，不静默降级成 0），响应恒带 clearEpoch +
 *   epochRejected。243 的 user_sync_state.clear_epoch 列合入前本域
 *   epoch 恒 0、epochRejected 恒 0（未启用门控，离线旧设备仍可能以
 *   LWW 复活——缺口登记，门控接线在 243 合入后同法补 domain=
 *   'watchlist' 行）；客户端不得据恒 0 值做丢弃决策。
 */
const SECRET = "test-secret-please-rotate";
const USER = "github:u-watch-clear";
const OTHER = "github:u-watch-clear-other";

const base = {
  mode: "lite" as const,
  embedding: {
    model: "Xenova/bge-small-zh-v1.5",
    endpoint: "https://hf-mirror.com",
    dtype: "q8",
    dim: 512,
    enabled: false,
  },
  llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
  fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
  corsOrigins: ["*"],
};

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

const headersFor = (identity: string) => ({
  "x-navhub-user-id": identity,
  "x-navhub-identity-signature": signIdentity(SECRET, identity),
});

const KEY_A = "nav-hongguo::甲剧";
const KEY_B = "nav-hongguo::乙剧";

function addOp(key: string, title: string, at: number) {
  return {
    op: "add",
    key,
    title,
    platformSiteId: "nav-hongguo",
    platformTitle: "红果短剧",
    playUrl: "https://www.hongguo.com",
    episode: 3,
    priority: "normal",
    cadence: { kind: "weekly", weekdays: [2, 4] },
    remind: true,
    lastProgressAt: at,
    createdAt: at,
    at,
  };
}

async function sync(identity: string, payload: Record<string, unknown>) {
  return app.inject({
    method: "POST",
    url: "/api/me/watchlist/sync",
    headers: headersFor(identity),
    payload,
  });
}

async function prune(identity: string, domains: string[]) {
  return app.inject({
    method: "POST",
    url: "/api/me/prune",
    headers: headersFor(identity),
    payload: { domains },
  });
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-watch-clear-"));
  ctx = await createContext(
    loadConfig({ ...base, sqlitePath: join(dir, "watch-clear.db"), identitySecret: SECRET, identitySignatureStrict: false }),
  );
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("追剧清除预实施（209 单 B，epoch 线形预留）", () => {
  it("sync 响应恒带 clearEpoch/epochRejected（pull-only 也带，预留期恒 0）", async () => {
    const now = Date.now();
    const res = await sync(USER, { ops: [addOp(KEY_A, "甲剧", now), addOp(KEY_B, "乙剧", now + 1)], since: 0 });
    expect(res.statusCode).toBe(200);
    const body = res.json() as Record<string, unknown>;
    expect(body.applied).toBe(2);
    expect(body.clearEpoch).toBe(0);
    expect(body.epochRejected).toBe(0);

    const pull = await sync(USER, { ops: [], since: 0 });
    const pullBody = pull.json() as Record<string, unknown>;
    expect(pullBody.clearEpoch).toBe(0);
    expect(pullBody.epochRejected).toBe(0);
  });

  it("请求带 clearEpoch=0 正常应用；结构非法（负数/小数）整批 400 不静默降级", async () => {
    const ok = await sync(USER, { ops: [], since: 0, clearEpoch: 0 });
    expect(ok.statusCode).toBe(200);
    const neg = await sync(USER, { ops: [], since: 0, clearEpoch: -1 });
    expect(neg.statusCode).toBe(400);
    const frac = await sync(USER, { ops: [], since: 0, clearEpoch: 1.5 });
    expect(frac.statusCode).toBe(400);
  });

  it("prune watchlist 域：条目软删为墓碑、check 基线物理删、审计落账、收藏不动", async () => {
    const now = Date.now();
    await ctx.repo.upsertDramaCheckState(USER, KEY_A, { latestEpisode: 70, lastCheckedAt: now, lastError: null }, now);
    await ctx.repo.run(
      "INSERT INTO favorites (id, user_id, site_id, created_at, updated_at, deleted_at) VALUES (?,?,?,?,?,NULL)",
      ["fav-keep-1", USER, "site-keep", now, now],
    );

    const res = await prune(USER, ["watchlist"]);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { ok: boolean; pruned: Record<string, number> };
    expect(body.ok).toBe(true);
    expect(body.pruned.watchlist).toBe(2);
    expect(body.pruned.watchlist_check_states).toBe(1);

    // 全量拉取只剩墓碑（其它端据此同步删除），活条目 0
    const full = await sync(USER, { ops: [], since: 0 });
    const items = (full.json() as { items: { key: string; deletedAt?: number | null }[] }).items;
    expect(items.filter((i) => (i.deletedAt ?? null) === null)).toHaveLength(0);
    expect(items).toHaveLength(2);

    // 集数基线已物理删（清除后不留个人残留、也不再触发通知比对）
    expect(await ctx.repo.getDramaCheckState(USER, KEY_A)).toBeNull();

    // 域独立：收藏行未被追剧清除触碰
    const fav = await ctx.repo.raw("SELECT deleted_at FROM favorites WHERE user_id = ?", [USER]);
    expect(fav).toHaveLength(1);
    expect(fav[0]?.deleted_at ?? null).toBeNull();

    // 审计同事务落账
    const audit = await ctx.repo.raw(
      "SELECT action FROM audit_logs WHERE actor = ? AND action = 'user.watchlist_clear'",
      [USER],
    );
    expect(audit).toHaveLength(1);
  });

  it("清除后重新追剧成功（epoch=0 预留期正常增删不误伤）；他人条目不受影响", async () => {
    const now = Date.now() + 5000;
    const otherAdd = await sync(OTHER, { ops: [addOp(KEY_A, "甲剧", now)], since: 0 });
    expect(otherAdd.statusCode).toBe(200);

    const reAdd = await sync(USER, { ops: [addOp(KEY_A, "甲剧", now + 1)], since: 0, clearEpoch: 0 });
    expect(reAdd.statusCode).toBe(200);
    const body = reAdd.json() as { applied: number; items: { key: string; deletedAt?: number | null }[] };
    expect(body.applied).toBe(1);
    const alive = body.items.filter((i) => (i.deletedAt ?? null) === null);
    expect(alive.map((i) => i.key)).toEqual([KEY_A]);

    const otherFull = await sync(OTHER, { ops: [], since: 0 });
    const otherItems = (otherFull.json() as { items: { deletedAt?: number | null }[] }).items;
    expect(otherItems.filter((i) => (i.deletedAt ?? null) === null)).toHaveLength(1);
  });

  it("prune 不含 watchlist 时追剧不动；重复 prune watchlist 幂等回 0", async () => {
    const res = await prune(USER, ["search_history"]);
    expect(res.statusCode).toBe(200);
    const full = await sync(USER, { ops: [], since: 0 });
    const items = (full.json() as { items: { deletedAt?: number | null }[] }).items;
    expect(items.filter((i) => (i.deletedAt ?? null) === null)).toHaveLength(1);

    const again = await prune(OTHER, ["watchlist"]);
    expect(again.statusCode).toBe(200);
    expect((again.json() as { pruned: Record<string, number> }).pruned.watchlist).toBe(1);
    const twice = await prune(OTHER, ["watchlist"]);
    expect(twice.statusCode).toBe(200);
    expect((twice.json() as { pruned: Record<string, number> }).pruned.watchlist).toBe(0);
  });
});
