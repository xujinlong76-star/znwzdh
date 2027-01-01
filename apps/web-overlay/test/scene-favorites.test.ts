/**
 * 场景收藏（本机 localStorage 版）的纯函数守卫。
 *
 * 锁三件事：
 *  1. toggle 是幂等的：重复点同一场景只会在「有/无」之间切换，不会重复入列；
 *  2. 坏 JSON / 非数组 / 非字符串项一律收敛为空或少项，不抛异常（隐私模式不能白屏）；
 *  3. 顺序保留：新收藏追加在尾部，列表顺序稳定，避免卡片一跳一跳。
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

import {
  isSceneFavoritesStorageEventKey,
  mergeFavoriteIds,
  mergeLocalFavoritesIntoServer,
  normalizeFavoriteIds,
  parseFavoriteIds,
  queueServerFavorite,
  readFavoriteIds,
  toggleFavoriteId,
  writeFavoriteIds,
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

  it("合并请求飞行期间本机被改动，以本机为准，不用旧服务端列表覆盖", async () => {
    const store = new Map<string, string>([
      ["navhub.scene-favorites.v1", JSON.stringify(["write-novel"])],
    ]);
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value),
      },
    });
    let resolveFetch: ((value: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolveFetch = resolve;
          }),
      ),
    );
    try {
      const merging = mergeLocalFavoritesIntoServer();
      // 模拟请求飞行期间用户又收藏了一条
      writeFavoriteIds(["write-novel", "make-ppt"]);
      resolveFetch?.(
        new Response(JSON.stringify({ items: ["make-drama"] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
      const merged = await merging;
      expect(merged).toEqual(["write-novel", "make-ppt"]);
      expect(readFavoriteIds()).toEqual(["write-novel", "make-ppt"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("scene favorites storage 接线守卫", () => {
  it("scenes-explorer 用 isSceneFavoritesStorageEventKey 判定，不再 if (e.key) 全挡", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const src = readFileSync(
      resolve(here, "../src/components/scenes/scenes-explorer.tsx"),
      "utf8",
    );
    expect(src).toContain("isSceneFavoritesStorageEventKey(e.key)");
    expect(src).not.toContain("if (e.key) return");
  });
});
