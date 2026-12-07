import { afterEach, describe, expect, it } from "vitest";
import { openDb, Repository } from "@navhub/store";
import {
  CACHE_STORE_KEY_PREFIX,
  DbKvCacheStore,
  MemoryCacheStore,
  createCacheStore,
} from "../src/cache-store.ts";

describe("CacheStore（Wave 1 §1 原子化与过期清扫）", () => {
  let closeDb: (() => Promise<void>) | null = null;

  afterEach(async () => {
    if (closeDb) {
      await closeDb();
      closeDb = null;
    }
  });

  async function makeRepo() {
    const db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    closeDb = () => db.close();
    return { db, repo: new Repository(db) };
  }

  it("MemoryCacheStore 支持 LRU、setIfAbsent 与固定窗口限流及 resetWindow", async () => {
    const store = new MemoryCacheStore(2);
    await store.set("a", 1, 10_000);
    await store.set("b", 2, 10_000);
    expect(await store.get<number>("a")).toBe(1);
    await store.set("c", 3, 10_000);
    // b 最久未用被淘汰
    expect(await store.get<number>("b")).toBeUndefined();
    expect(await store.get<number>("c")).toBe(3);

    expect(await store.setIfAbsent("nx", 10_000)).toBe(true);
    expect(await store.setIfAbsent("nx", 10_000)).toBe(false);

    expect(await store.incrementWindow("login:u1", 60_000, 2)).toEqual({ allowed: true, count: 1 });
    expect(await store.incrementWindow("login:u1", 60_000, 2)).toEqual({ allowed: true, count: 2 });
    expect(await store.incrementWindow("login:u1", 60_000, 2)).toEqual({ allowed: false, count: 2 });
    expect(await store.peekWindowCount("login:u1", 60_000)).toBe(2);
    await store.resetWindow("login:u1");
    expect(await store.peekWindowCount("login:u1", 60_000)).toBe(0);
  });

  it("DbKvCacheStore 单 SQL 原子窗口计数、setIfAbsent 与过期清扫闭环", async () => {
    const { repo } = await makeRepo();
    const store = new DbKvCacheStore(repo);

    // 1. setIfAbsent 原子占坑：第一次成功、第二次拒绝
    expect(await store.setIfAbsent("probe:1", 60_000)).toBe(true);
    expect(await store.setIfAbsent("probe:1", 60_000)).toBe(false);

    // 2. 单 SQL 固定窗口限流：1..3 放行，第 4/5 次拒绝且封顶 count=3
    expect(await store.incrementWindow("auth:u1", 60_000, 3)).toEqual({ allowed: true, count: 1 });
    expect(await store.incrementWindow("auth:u1", 60_000, 3)).toEqual({ allowed: true, count: 2 });
    expect(await store.incrementWindow("auth:u1", 60_000, 3)).toEqual({ allowed: true, count: 3 });
    expect(await store.incrementWindow("auth:u1", 60_000, 3)).toEqual({ allowed: false, count: 3 });
    expect(await store.incrementWindow("auth:u1", 60_000, 3)).toEqual({ allowed: false, count: 3 });

    // peekWindowCount & resetWindow 联动
    expect(await store.peekWindowCount("auth:u1", 60_000)).toBeGreaterThanOrEqual(3);
    await store.resetWindow("auth:u1", 60_000);
    expect(await store.peekWindowCount("auth:u1", 60_000)).toBe(0);

    // 3. 过期行统计与分批清扫：保留未过期键与非 cache:v1: 系统配置键
    const past = Date.now() - 10_000;
    const future = Date.now() + 60_000;
    await repo.setSystemState("non_cache_setting", { keep: true });
    await repo.setSystemStateWithExpiry(`${CACHE_STORE_KEY_PREFIX}rl:expired:1`, "5", past);
    await repo.setSystemStateWithExpiry(`${CACHE_STORE_KEY_PREFIX}rl:expired:2`, "2", past);
    await repo.setSystemStateWithExpiry(`${CACHE_STORE_KEY_PREFIX}rl:active:3`, "1", future);

    expect(await repo.countExpiredSystemStates(CACHE_STORE_KEY_PREFIX)).toBe(2);
    const pruned = await repo.pruneExpiredSystemStates(CACHE_STORE_KEY_PREFIX);
    expect(pruned).toBe(2);
    expect(await repo.countExpiredSystemStates(CACHE_STORE_KEY_PREFIX)).toBe(0);

    // 未过期键与普通系统配置完好无损
    expect(await repo.getSystemState("non_cache_setting")).toEqual({ keep: true });
    expect(await repo.getSystemState(`${CACHE_STORE_KEY_PREFIX}rl:active:3`)).toBe(1);
  });

  it("createCacheStore 按方言装配：sqlite→MemoryCacheStore，pg→DbKvCacheStore", async () => {
    const { repo } = await makeRepo();
    expect(createCacheStore(repo, "sqlite")).toBeInstanceOf(MemoryCacheStore);
    expect(createCacheStore(repo, "pg")).toBeInstanceOf(DbKvCacheStore);
  });
});
