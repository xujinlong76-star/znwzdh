import { describe, expect, it } from "vitest";
import { buildBlob, mapTapRow, parseArgs, resolveDbPath } from "./rollback-plugin-taps.mjs";

/**
 * rollback-plugin-taps 守卫：--db 缺值/空串不得静默回落 env/默认库写入
 * （写错库假成功）；脏行数值不得以 NaN/null 静默落进 Blob。
 */

const argv = (...rest) => ["node", "scripts/rollback-plugin-taps.mjs", ...rest];

describe("parseArgs --db 缺值 fail-closed", () => {
  it("--db 为末尾参数（缺值）抛错", () => {
    expect(() => parseArgs(argv("--db"))).toThrow(/--db 缺少路径值/);
  });

  it("--db 空串/纯空白（变量未展开）抛错", () => {
    expect(() => parseArgs(argv("--db", ""))).toThrow(/--db 缺少路径值/);
    expect(() => parseArgs(argv("--db", "   "))).toThrow(/--db 缺少路径值/);
  });

  it("--db 后跟另一个参数抛错，不把 --dry-run 当路径", () => {
    expect(() => parseArgs(argv("--db", "--dry-run"))).toThrow(/--db 缺少路径值/);
  });

  it("正常 --db + --dry-run 解析不变，未知参数仍抛错", () => {
    expect(parseArgs(argv("--db", "/tmp/a.db", "--dry-run"))).toEqual({
      db: "/tmp/a.db",
      dryRun: true,
      help: false,
    });
    expect(() => parseArgs(argv("--bogus"))).toThrow(/未知参数/);
  });
});

describe("resolveDbPath 回落顺序", () => {
  it("显式 --db 只用它，不被 env 覆盖", () => {
    expect(resolveDbPath({ db: "/tmp/a.db" }, { NAVHUB_SQLITE_PATH: "/tmp/env.db" })).toBe("/tmp/a.db");
  });

  it("未给 --db 时 env 顺序不变（SQLITE_PATH 先于 DB_PATH）", () => {
    expect(resolveDbPath({ db: null }, { NAVHUB_SQLITE_PATH: "/tmp/s.db", NAVHUB_DB_PATH: "/tmp/d.db" })).toBe("/tmp/s.db");
    expect(resolveDbPath({ db: null }, { NAVHUB_DB_PATH: "/tmp/d.db" })).toBe("/tmp/d.db");
  });
});

const goodRow = {
  id: "tap-1",
  name: "源一",
  url: "https://example.com/feed.json",
  description: "",
  enabled: 0,
  plugin_count: 3,
  last_synced_at: null,
  created_at: 1000,
  updated_at: 2000,
};

describe("mapTapRow 脏行 fail-closed", () => {
  it("正常行映射与旧 Blob 形态一致（空 description/lastSyncedAt 省略键）", () => {
    expect(mapTapRow(goodRow)).toEqual({
      id: "tap-1",
      name: "源一",
      url: "https://example.com/feed.json",
      enabled: false,
      pluginCount: 3,
      createdAt: 1000,
      updatedAt: 2000,
    });
    expect(mapTapRow({ ...goodRow, description: "说明", last_synced_at: 1500, enabled: 1 })).toMatchObject({
      description: "说明",
      lastSyncedAt: 1500,
      enabled: true,
    });
  });

  it("enabled 存 TEXT 脏值不静默启用，抛错", () => {
    expect(() => mapTapRow({ ...goodRow, enabled: "abc" })).toThrow(/enabled 非 0\/1/);
    expect(() => mapTapRow({ ...goodRow, enabled: 2 })).toThrow(/enabled 非 0\/1/);
  });

  it("数值字段脏值不落 NaN/null，抛错", () => {
    expect(() => mapTapRow({ ...goodRow, plugin_count: "x" })).toThrow(/plugin_count 非有限数/);
    expect(() => mapTapRow({ ...goodRow, created_at: "abc" })).toThrow(/created_at 非有限数/);
    expect(() => mapTapRow({ ...goodRow, last_synced_at: "soon" })).toThrow(/last_synced_at 非有限数/);
  });

  it("id/name/url 非非空字符串抛错，不写 'null' 字面量", () => {
    expect(() => mapTapRow({ ...goodRow, id: null })).toThrow(/id 非非空字符串/);
    expect(() => mapTapRow({ ...goodRow, url: "  " })).toThrow(/url 非非空字符串/);
  });

  it("buildBlob 整批校验：任一脏行整批抛错", () => {
    expect(() => buildBlob([goodRow, { ...goodRow, id: "tap-2", enabled: "abc" }])).toThrow(/enabled/);
    expect(buildBlob([goodRow])).toHaveLength(1);
  });
});
