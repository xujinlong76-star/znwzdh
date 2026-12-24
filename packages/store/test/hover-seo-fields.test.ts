/**
 * 悬停/SEO 文案新字段守卫（2026-12-24 方案A）。
 * 旧行为（无 hover_description/seo_description 列、无回填）下本文件必红：
 * 1. sites 表有两列，rowToSite 透传 hoverDescription/seoDescription；
 * 2. 迁移按域名回填 71 已映射站（只填 NULL，不覆盖已有编辑值），
 *    未匹配站不造站不灌，文案不含「待核」标记；
 * 3. 回滚只清本批灌入值，编辑改过的值保留。
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import {
  migrateHoverSeoFields,
  rollbackHoverSeoFields,
} from "../src/migrations/hover-seo-fields.ts";

let db: Db;
let repo: Repository;

beforeEach(async () => {
  db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
  repo = new Repository(db);
});

async function insertSite(url: string, title: string): Promise<string> {
  const id = randomUUID();
  const now = Date.now();
  const cat = await repo.createCategory({ title: `类-${title}` });
  await repo.run(
    "INSERT INTO sites (id, url, title, description, category_id, status, enabled, sort, weight, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
    [id, url, title, "短描述", cat.id, "active", 1, 0, 0, now, now],
  );
  return id;
}

describe("hover/seo 字段", () => {
  it("迁移按域名回填已映射站，rowToSite 透传，未匹配站不灌", async () => {
    const baidu = await insertSite("https://www.baidu.com", "百度搜索");
    const other = await insertSite("https://example.invalid", "未匹配站");
    const written = await migrateHoverSeoFields(db);
    expect(written).toBe(1);
    const site = await repo.getSite(baidu);
    expect(site?.hoverDescription).toContain("网页搜索");
    expect(site?.seoDescription).toContain("百度");
    expect(site?.hoverDescription).not.toContain("待核");
    expect(site?.description).toBe("短描述");
    const otherSite = await repo.getSite(other);
    expect(otherSite?.hoverDescription ?? null).toBeNull();
    expect(otherSite?.seoDescription ?? null).toBeNull();
  });

  it("只填 NULL：已有编辑值不覆盖；回滚只清本批值", async () => {
    const baidu = await insertSite("https://www.baidu.com", "百度搜索");
    const zhihu = await insertSite("https://www.zhihu.com", "知乎");
    await repo.run("UPDATE sites SET hover_description = ? WHERE id = ?", ["编辑手写", baidu]);
    await migrateHoverSeoFields(db);
    expect((await repo.getSite(baidu))?.hoverDescription).toBe("编辑手写");
    expect((await repo.getSite(zhihu))?.hoverDescription).toBeTruthy();
    await rollbackHoverSeoFields(db);
    expect((await repo.getSite(baidu))?.hoverDescription).toBe("编辑手写");
    expect((await repo.getSite(zhihu))?.hoverDescription ?? null).toBeNull();
    expect((await repo.getSite(zhihu))?.seoDescription ?? null).toBeNull();
  });

  it("打包守卫：文案静态导入内联，禁止运行时 readFileSync 读 JSON（esbuild 单文件部署无旁置文件）", () => {
    const src = readFileSync(new URL("../src/migrations/hover-seo-fields.ts", import.meta.url), "utf8");
    expect(src).not.toContain("readFileSync");
    expect(src).toMatch(/import\s+\w+\s+from\s+"\.\/hover-seo-copy-1224\.json"/);
  });
});
