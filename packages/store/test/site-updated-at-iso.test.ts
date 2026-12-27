import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, Repository } from "../src/index.ts";
import { rowToSite } from "../src/repository/dialect.ts";

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("sites.updated_at TEXT ISO 时间戳归一（sitemap lastmod 失真修复）", () => {
  it("rowToSite 正确解析 ISO 字符串 updated_at/created_at（不再变 NaN）", () => {
    const iso = "2026-12-02T10:42:03.512Z";
    const expectedMs = Date.parse(iso);
    const site = rowToSite({
      id: "iso-site-1",
      slug: "deepseek",
      url: "https://chat.deepseek.com",
      title: "DeepSeek",
      status: "active",
      enabled: 1,
      created_at: 1791819092397,
      updated_at: iso,
    });
    expect(site.updatedAt).toBe(expectedMs);
    expect(Number.isFinite(site.updatedAt)).toBe(true);
    expect(site.createdAt).toBe(1791819092397);
  });

  it("SQLite listTagsWithCounts 混存整数与 ISO 文本 updated_at 时取真实最大值", async () => {
    const dir = mkdtempSync(join(tmpdir(), "navhub-tag-lastmod-"));
    tempDirs.push(dir);
    const db = await openDb({ dialect: "sqlite", sqlitePath: join(dir, "test.db") });
    try {
      const repo = new Repository(db);
      const olderIso = "2026-11-01T00:00:00.000Z";
      const newerIso = "2026-12-02T10:42:03.512Z";
      const newerMs = Date.parse("2026-12-10T00:00:00.000Z");
      const midMs = Date.parse("2026-11-15T00:00:00.000Z");

      const cat = await repo.createCategory({ title: "ISO时间戳测试类" });
      await repo.run(
        "INSERT INTO tags (id, name, slug, group_name, created_at) VALUES (?, ?, ?, ?, ?), (?, ?, ?, ?, ?)",
        ["t-mix-num", "混合数新", "mix-num", "topic", 1000, "t-mix-iso", "混合文新", "mix-iso", "topic", 1000],
      );
      await repo.run(
        "INSERT INTO sites (id, url, title, category_id, status, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', 1, ?, ?), (?, ?, ?, ?, 'active', 1, ?, ?), (?, ?, ?, ?, 'active', 1, ?, ?)",
        [
          "s-old-iso", "https://old-iso.example", "OldISO", cat.id, 2000, olderIso,
          "s-new-num", "https://new-num.example", "NewNum", cat.id, 2000, newerMs,
          "s-new-iso", "https://new-iso.example", "NewISO", cat.id, 2000, newerIso,
        ],
      );
      await repo.run(
        "INSERT INTO site_tags (site_id, tag_id) VALUES (?, ?), (?, ?), (?, ?), (?, ?)",
        [
          "s-old-iso", "t-mix-num",
          "s-new-num", "t-mix-num",
          "s-old-iso", "t-mix-iso",
          "s-new-iso", "t-mix-iso",
        ],
      );
      // 另外插入一个只有中位整数时间戳的站点挂到 t-mix-iso，确保较新 ISO 胜出且不为 NaN
      await repo.run(
        "INSERT INTO sites (id, url, title, category_id, status, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', 1, ?, ?)",
        ["s-mid-num", "https://mid-num.example", "MidNum", cat.id, 2000, midMs],
      );
      await repo.run("INSERT INTO site_tags (site_id, tag_id) VALUES (?, ?)", ["s-mid-num", "t-mix-iso"]);

      const tags = await repo.listTagsWithCounts(1);
      const mixNum = tags.find((t) => t.slug === "mix-num");
      const mixIso = tags.find((t) => t.slug === "mix-iso");
      expect(mixNum?.updatedAt).toBe(newerMs);
      expect(mixIso?.updatedAt).toBe(Date.parse(newerIso));
    } finally {
      await db.close();
    }
  });
});
