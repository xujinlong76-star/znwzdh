import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildFtsQuery, buildPgTsQuery } from "@navhub/core";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { SearchEngine } from "../src/search.ts";

let db: Db;
let repo: Repository;
let search: SearchEngine;
let categoryId: string;

beforeAll(async () => {
  db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
  repo = new Repository(db);
  const category = await repo.createCategory({ title: "AI 搜索回归" });
  categoryId = category.id;
  search = new SearchEngine({ db, fts: null, vectors: null }, { earlyExitExactHits: 0 });
});

afterAll(async () => { await db.close(); });

async function add(title: string, url: string, tags: string[] = []) {
  return repo.createSite({ title, url, categoryId, tags });
}

describe("M1-2 搜索相关性：ai 词边界优先", () => {
  it("q=ai 的 Top-10 全是词边界 AI 工具，不被 Airbnb/Gmail 子串污染", async () => {
    const strongTitles = ["AI 助手", "AI 编程工具", "AI 图像生成", "AI 写作助手", "AI 音乐工具", "AI 视频工具", "AI 语音助手", "AI 数据分析", "AI 设计工具", "AI 翻译工具"];
    for (let i = 0; i < strongTitles.length; i++) await add(strongTitles[i]!, "https://ai-strong-" + i + ".example.com");
    const airbnb = await add("Airbnb", "https://www.airbnb.com");
    const gmail = await add("Gmail", "https://mail.google.com");
    db.sqlite!.prepare("UPDATE sites SET popularity_score = ? WHERE id = ?").run(999999, airbnb.id);
    db.sqlite!.prepare("UPDATE sites SET popularity_score = ? WHERE id = ?").run(999998, gmail.id);
    const result = await search.search({ q: "ai", limit: 10, disablePersonal: true, disableSemantic: true });
    const titles = result.hits.map((hit) => (db.sqlite!.prepare("SELECT title FROM sites WHERE id = ?").get(hit.siteId) as { title: string }).title);
    expect(titles).toHaveLength(10);
    expect(titles.every((title) => title.startsWith("AI "))).toBe(true);
    expect(titles).not.toContain("Airbnb");
    expect(titles).not.toContain("Gmail");
  });

  it("q=ai 的精确短词不走拼音通道，也不召回仅拼音命中的中文站", async () => {
    const pinyinOnly = await add("爱心工具", "https://aixin.example.com");
    const result = await search.search({ q: "ai", limit: 10, disablePersonal: true, disableSemantic: true });
    expect(result.hits.map((hit) => hit.siteId)).not.toContain(pinyinOnly.id);
    expect(result.channelsUsed).not.toContain("pinyin");
  });

  it("2 字符拉丁词的 SQLite/PG FTS 查询不追加前缀通配符", () => {
    expect(buildFtsQuery("ai")).toBe("\"ai\"");
    expect(buildPgTsQuery("ai")).toBe("'ai'");
    expect(buildFtsQuery("air")).toBe("\"air\"*");
    expect(buildPgTsQuery("air")).toBe("'air':*");
  });
});
