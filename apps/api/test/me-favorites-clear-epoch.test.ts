import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { signIdentity } from "../src/identity-signature.ts";

/**
 * 收藏 clear_epoch 防回灌守卫（198 派单包①服务端，206 线）。
 * 旧代码必红：无 epoch 列/字段、prune 无 favorites 域、清除不删文件夹，
 * 离线设备以清除后时间戳推 add 即可覆盖墓碑复活。
 */
const SECRET = "test-secret-please-rotate";
const base = {
  mode: "lite" as const,
  embedding: { model: "Xenova/bge-small-zh-v1.5", endpoint: "https://hf-mirror.com", dtype: "q8", dim: 512, enabled: false },
  llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
  fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
  corsOrigins: ["*"],
};

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let catId = "";
let seq = 0;

const headersFor = (identity: string) => ({
  "x-navhub-user-id": identity,
  "x-navhub-identity-signature": signIdentity(SECRET, identity),
});

async function makeSite(): Promise<string> {
  seq += 1;
  return (await ctx.repo.createSite({ url: `https://epoch-${seq}.example.com`, title: `epoch ${seq}`, categoryId: catId })).id;
}

async function sync(identity: string, payload: Record<string, unknown>) {
  const res = await app.inject({ method: "POST", url: "/api/me/favorites/sync", headers: headersFor(identity), payload });
  return { status: res.statusCode, body: res.json() as Record<string, any> };
}

async function liveCount(identity: string): Promise<number> {
  return (await ctx.repo.listFavorites(identity)).length;
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-epoch-"));
  ctx = await createContext(loadConfig({ ...base, sqlitePath: join(dir, "epoch.db"), identitySecret: SECRET, identitySignatureStrict: false }));
  app = await buildServer(ctx);
  await app.ready();
  catId = (await ctx.repo.createCategory({ title: "epoch 测试" })).id;
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("clear_epoch 防回灌（198①）", () => {
  it("守卫1 离线编辑复活：清除后旧 epoch 推 add 全拒、pull 照常、响应带 clearEpoch=1", async () => {
    const user = "github:u-epoch-1";
    const [a, b, c] = [await makeSite(), await makeSite(), await makeSite()];
    const now = Date.now();
    const first = await sync(user, { ops: [
      { op: "add", siteId: a, at: now }, { op: "add", siteId: b, at: now + 1 }, { op: "add", siteId: c, at: now + 2 },
    ], since: 0 });
    expect(first.body.applied).toBe(3);
    expect(first.body.clearEpoch).toBe(0);

    const cleared = await app.inject({ method: "DELETE", url: "/api/favorites", headers: headersFor(user) });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json()).toMatchObject({ ok: true, removed: 3, clearEpoch: 1 });
    expect(await liveCount(user)).toBe(0);

    // B 离线编辑：at 在清除之后、无 clearEpoch（旧客户端视为 0）
    const replay = await sync(user, { ops: [
      { op: "add", siteId: a, note: "离线改的", at: Date.now() + 60_000 },
      { op: "add", siteId: b, at: Date.now() + 60_001 },
    ], since: 0 });
    expect(replay.status).toBe(200);
    expect(replay.body.applied).toBe(0);
    expect(replay.body.epochRejected).toBe(2);
    expect(replay.body.clearEpoch).toBe(1);
    expect(await liveCount(user)).toBe(0);
    // pull 照常：墓碑增量仍下发，客户端据此收敛
    expect(replay.body.items.filter((i: any) => i.deletedAt != null)).toHaveLength(3);
  });

  it("守卫2 墓碑 purge 后复活：物理清空回收站后旧 add 仍被 epoch 拒", async () => {
    const user = "github:u-epoch-2";
    const a = await makeSite();
    await sync(user, { ops: [{ op: "add", siteId: a, at: Date.now() }], since: 0 });
    await app.inject({ method: "DELETE", url: "/api/favorites", headers: headersFor(user) });
    const purged = await app.inject({ method: "DELETE", url: "/api/me/favorites/trash", headers: headersFor(user), payload: { confirm: true } });
    expect(purged.statusCode).toBe(200);
    expect(await ctx.repo.listTrashedFavorites(user)).toHaveLength(0);

    const replay = await sync(user, { ops: [{ op: "add", siteId: a, at: Date.now() + 60_000 }], since: 0, clearEpoch: 0 });
    expect(replay.body.applied).toBe(0);
    expect(replay.body.epochRejected).toBe(1);
    expect(replay.body.clearEpoch).toBe(1);
    expect(await liveCount(user)).toBe(0);
  });

  it("守卫3 prune favorites 域：200、收藏与文件夹清零、epoch+1", async () => {
    const user = "github:u-epoch-3";
    const a = await makeSite();
    await ctx.repo.createFavoriteFolder(user, "我的夹");
    await sync(user, { ops: [{ op: "add", siteId: a, at: Date.now() }], since: 0 });
    const res = await app.inject({ method: "POST", url: "/api/me/prune", headers: headersFor(user), payload: { domains: ["favorites"] } });
    expect(res.statusCode).toBe(200);
    const body = res.json() as Record<string, any>;
    expect(body.pruned.favorites).toBe(1);
    expect(body.clearEpoch).toBe(1);
    expect(await liveCount(user)).toBe(0);
    expect(await ctx.repo.listFavoriteFolders(user)).toHaveLength(0);
  });

  it("守卫4 正常路径不误伤：epoch 相等照常增删、清除后新 epoch 重收藏、pull-only 学 epoch、水位不改 epoch", async () => {
    const user = "github:u-epoch-4";
    const [a, b] = [await makeSite(), await makeSite()];
    const now = Date.now();
    let r = await sync(user, { ops: [{ op: "add", siteId: a, at: now }], since: 0, clearEpoch: 0 });
    expect(r.body).toMatchObject({ applied: 1, clearEpoch: 0, epochRejected: 0 });
    r = await sync(user, { ops: [{ op: "update", siteId: a, note: "改备注", at: now + 1000 }], since: 0, clearEpoch: 0 });
    expect(r.body.applied).toBe(1);

    await app.inject({ method: "DELETE", url: "/api/favorites", headers: headersFor(user) });
    // pull-only 学习新 epoch
    r = await sync(user, { ops: [], since: 0 });
    expect(r.body).toMatchObject({ applied: 0, clearEpoch: 1, epochRejected: 0 });
    // 新 epoch 下重新收藏成功
    r = await sync(user, { ops: [{ op: "add", siteId: b, at: Date.now() + 2000 }], since: 0, clearEpoch: 1 });
    expect(r.body).toMatchObject({ applied: 1, clearEpoch: 1 });
    expect(await liveCount(user)).toBe(1);
    // 同步成功水位写入不得触碰 clear_epoch（recordSyncSuccess upsert）
    const row = (await ctx.repo.raw("SELECT clear_epoch FROM user_sync_state WHERE identity = ? AND domain = 'favorites'", [user]))[0];
    expect(Number(row?.clear_epoch)).toBe(1);
  });

  it("守卫5 并发清除单调性：两次并发清除 epoch 恰 +2、无 500、收藏 0", async () => {
    const user = "github:u-epoch-5";
    const a = await makeSite();
    await sync(user, { ops: [{ op: "add", siteId: a, at: Date.now() }], since: 0 });
    const [r1, r2] = await Promise.all([
      app.inject({ method: "DELETE", url: "/api/favorites", headers: headersFor(user) }),
      app.inject({ method: "DELETE", url: "/api/favorites", headers: headersFor(user) }),
    ]);
    expect([r1.statusCode, r2.statusCode]).toEqual([200, 200]);
    expect([r1.json().clearEpoch, r2.json().clearEpoch].sort()).toEqual([1, 2]);
    expect(await liveCount(user)).toBe(0);
    const pull = await sync(user, { ops: [], since: 0 });
    expect(pull.body.clearEpoch).toBe(2);
  });

  it("注销触发点：deleteUserData 后 epoch 墓碑保留且 +1，同 identity 旧 ops 被拒", async () => {
    const user = "github:u-epoch-6";
    const a = await makeSite();
    await sync(user, { ops: [{ op: "add", siteId: a, at: Date.now() }], since: 0 });
    await ctx.repo.deleteUserData(user);
    expect(await liveCount(user)).toBe(0);
    const replay = await sync(user, { ops: [{ op: "add", siteId: a, at: Date.now() + 60_000 }], since: 0 });
    expect(replay.body.applied).toBe(0);
    expect(replay.body.epochRejected).toBe(1);
    expect(replay.body.clearEpoch).toBe(1);
  });
});
