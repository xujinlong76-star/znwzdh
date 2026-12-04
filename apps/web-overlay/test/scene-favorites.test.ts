/**
 * 场景收藏（本机 localStorage 版）的纯函数守卫。
 *
 * 锁三件事：
 *  1. toggle 是幂等的：重复点同一场景只会在「有/无」之间切换，不会重复入列；
 *  2. 坏 JSON / 非数组 / 非字符串项一律收敛为空或少项，不抛异常（隐私模式不能白屏）；
 *  3. 顺序保留：新收藏追加在尾部，列表顺序稳定，避免卡片一跳一跳。
 */
import { describe, expect, it, vi } from "vitest";

import {
  isSceneFavoritesStorageEventKey,
  mergeFavoriteIds,
  normalizeFavoriteIds,
  parseFavoriteIds,
  queueServerFavorite,
  toggleFavoriteId,
} from "../src/components/scenes/scene-favorites";

describe("scene favorites", () => {
  it("toggle 加入与移除", () => {
    expect(toggleFavoriteId([], "write-novel")).toEqual(["write-novel"]);
    expect(toggleFavoriteId(["write-novel"], "write-novel")).toEqual([]);
  });

  it("toggle 保留既有顺序、忽略空 id", () => {
    expect(toggleFavoriteId(["make-ppt"], "write-novel")).toEqual(["make-ppt", "write-novel"]);
    expect(toggleFavoriteId(["make-ppt"], "  ")).toEqual(["make-ppt"]);
  });

  it("重复点同一场景不会产生重复项", () => {
    let ids: string[] = [];
    ids = toggleFavoriteId(ids, "make-drama");
    ids = toggleFavoriteId(ids, "make-drama");
    expect(ids).toEqual([]);
  });

  it("坏数据收敛为空数组", () => {
    expect(parseFavoriteIds(null)).toEqual([]);
    expect(parseFavoriteIds("not-json")).toEqual([]);
    expect(parseFavoriteIds('{"a":1}')).toEqual([]);
  });

  it("去重并过滤非字符串项", () => {
    expect(parseFavoriteIds('["a",1,null,"a"," b ",""]')).toEqual(["a", "b"]);
  });

  it("storage 事件只认收藏键与 clear，不被别模块的本地状态触发", () => {
    expect(isSceneFavoritesStorageEventKey(null)).toBe(true);
    expect(isSceneFavoritesStorageEventKey("navhub.scene-favorites.v1")).toBe(true);
    expect(isSceneFavoritesStorageEventKey("navhub:theme")).toBe(false);
    expect(isSceneFavoritesStorageEventKey("")).toBe(false);
  });
});

describe("scene favorites 跨端合并", () => {
  it("本机在前、服务端在后，重复只留一份", () => {
    expect(mergeFavoriteIds(["make-ppt", "write-novel"], ["write-novel", "make-drama"])).toEqual([
      "make-ppt",
      "write-novel",
      "make-drama",
    ]);
  });

  it("服务端 items 形态异常时收敛为合法短 id 列表", () => {
    expect(normalizeFavoriteIds([" make-ppt ", "", 3, null])).toEqual(["make-ppt"]);
    expect(normalizeFavoriteIds({ items: ["a"] })).toEqual([]);
    expect(normalizeFavoriteIds(undefined)).toEqual([]);
  });

  it("连续点击的账号写请求串行，不会并发后被旧响应覆盖", async () => {
    let active = 0;
    let maxActive = 0;
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        calls.push(`${init?.method ?? "GET"} ${url}`);
        await new Promise((resolve) => setTimeout(resolve, 20));
        active -= 1;
        return new Response(JSON.stringify({ items: ["make-ppt"] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }),
    );
    try {
      await Promise.all([
        queueServerFavorite("make-ppt", true),
        queueServerFavorite("make-ppt", false),
      ]);
      expect(maxActive).toBe(1);
      expect(calls[0]).toContain("POST");
      expect(calls[1]).toContain("DELETE");
      expect(calls[1]).toContain("make-ppt");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
