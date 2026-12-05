/**
 * R96：图标代理磁盘缓存总量上限 + sweep + 30 天 TTL。
 *
 * 只测纯函数 / 临时目录里的 sweep，不碰真实 .cache/icons：
 *  - 超上限（条目数 / 总字节数）时最旧条目被淘汰，配对 .json 一起删；
 *  - 未超限时一个不删；
 *  - 过期判定按 .bin 的 mtime 计，超 30 天即过期（路由命中时重新抓取）；
 *  - 目录不存在时 sweep 不抛错、返回零结果。
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, utimesSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDiskIconCacheEntryExpired, sweepDiskIconCache } from "../src/routes/assets.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

function seedEntry(dir: string, hash: string, bytes: number, ageMs: number): void {
  writeFileSync(join(dir, `${hash}.bin`), Buffer.alloc(bytes, 0x89));
  writeFileSync(join(dir, `${hash}.json`), JSON.stringify({ contentType: "image/png", etag: `"${hash}"` }));
  const mtime = new Date(Date.now() - ageMs);
  utimesSync(join(dir, `${hash}.bin`), mtime, mtime);
  utimesSync(join(dir, `${hash}.json`), mtime, mtime);
}

describe("R96：磁盘图标缓存 sweep", () => {
  it("超条目上限时淘汰最旧条目，配对 .json 一起删，最新的保留", async () => {
    const dir = mkdtempSync(join(tmpdir(), "navhub-icons-"));
    try {
      seedEntry(dir, "aaa", 10, 3 * DAY_MS);
      seedEntry(dir, "bbb", 10, 2 * DAY_MS);
      seedEntry(dir, "ccc", 10, 1 * DAY_MS);
      const result = await sweepDiskIconCache(dir, { maxItems: 2, maxBytes: 1024 * 1024 });
      expect(result.removed).toBe(1);
      expect(result.kept).toBe(2);
      expect(result.freedBytes).toBe(10);
      expect(existsSync(join(dir, "aaa.bin"))).toBe(false);
      expect(existsSync(join(dir, "aaa.json"))).toBe(false);
      expect(existsSync(join(dir, "bbb.bin"))).toBe(true);
      expect(existsSync(join(dir, "ccc.bin"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("超字节上限时按 mtime 从最旧删起，直至回到上限内", async () => {
    const dir = mkdtempSync(join(tmpdir(), "navhub-icons-"));
    try {
      seedEntry(dir, "aaa", 100, 3 * DAY_MS);
      seedEntry(dir, "bbb", 100, 2 * DAY_MS);
      seedEntry(dir, "ccc", 100, 1 * DAY_MS);
      const result = await sweepDiskIconCache(dir, { maxItems: 5000, maxBytes: 250 });
      expect(result.removed).toBe(1);
      expect(result.kept).toBe(2);
      expect(result.totalBytes).toBe(200);
      expect(existsSync(join(dir, "aaa.bin"))).toBe(false);
      expect(existsSync(join(dir, "bbb.bin"))).toBe(true);
      expect(existsSync(join(dir, "ccc.bin"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("未超限时一个不删", async () => {
    const dir = mkdtempSync(join(tmpdir(), "navhub-icons-"));
    try {
      seedEntry(dir, "aaa", 10, 3 * DAY_MS);
      seedEntry(dir, "bbb", 10, 1 * DAY_MS);
      const result = await sweepDiskIconCache(dir, { maxItems: 5000, maxBytes: 500 * 1024 * 1024 });
      expect(result).toEqual({ removed: 0, freedBytes: 0, kept: 2, totalBytes: 20 });
      expect(readdirSync(dir)).toHaveLength(4);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("目录不存在时不抛错、返回零结果", async () => {
    const result = await sweepDiskIconCache(join(tmpdir(), "navhub-icons-missing-dir-xyz"));
    expect(result).toEqual({ removed: 0, freedBytes: 0, kept: 0, totalBytes: 0 });
  });
});

describe("R96：磁盘缓存 30 天 TTL 判定", () => {
  it("mtime 超 30 天即过期，30 天内不过期", () => {
    const now = Date.now();
    expect(isDiskIconCacheEntryExpired(now - 31 * DAY_MS, now)).toBe(true);
    expect(isDiskIconCacheEntryExpired(now - 29 * DAY_MS, now)).toBe(false);
    expect(isDiskIconCacheEntryExpired(now, now)).toBe(false);
  });

  it("非法 mtime 按过期处理（不直接回显来历不明的缓存）", () => {
    expect(isDiskIconCacheEntryExpired(NaN)).toBe(true);
    expect(isDiskIconCacheEntryExpired(0)).toBe(true);
    expect(isDiskIconCacheEntryExpired(-1)).toBe(true);
  });
});
