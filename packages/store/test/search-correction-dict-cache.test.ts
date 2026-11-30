/**
 * W8-05：搜索零结果路径——纠正词典进程内存缓存 + 写时失效 + 纠正后重跑上限 1 次。
 *
 * 锁：
 * 1. 零结果只建一次词典：连续两次零结果搜索，词典 SQL（站点 5 列 + 标签名）
 *    只执行一次构建（2 条）；第二次命中 60s 进程内存缓存，不再读库；
 * 2. 写时失效：invalidateCorrectionDictionary() 后，下一次零结果搜索重建词典；
 * 3. Repository 写钩子：repo.createSite 成功后触发 onSiteOrTagWrite，下一次
 *    零结果搜索重建词典（端到端：context.ts 把钩子挂到 engine 的失效方法上）；
 * 4. 纠正后重跑上限 1 次：typo + 错类目时只留 correction 横幅，不再放宽找回
 *    （此前纠正后另有「放宽过滤」「模糊」两次重跑，会把错类目的站带回）。
 *
 * 词典 SQL 的计数口径：只数两条词典专属语句（站点 pinyin_full 读 + 标签名读），
 * 通道召回的其它查询不进计数。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { SearchEngine } from "../src/search.ts";

let db: Db;
let repo: Repository;
let engine: SearchEngine;
let dictSqls = 0;

beforeAll(async () => {
  db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
  repo = new Repository(db);
  const cat = await repo.createCategory({ title: "纠正词典缓存测试" });
  for (const [title, url] of [
    ["知乎", "https://www.zhihu.com/"],
    ["哔哩哔哩", "https://www.bilibili.com/"],
    ["GitHub", "https://github.com/"],
    // 与 search-correction.test.ts 同款种子：githxb 对 GitHub/Githab 同距才歧义，
    // 否则单候选会直接纠正、零结果断言不成立。
    ["简历", "https://jianli.example.com/"],
    ["Githab", "https://githab.example.com/"],
  ] as const) {
    await repo.createSite({ url, title, categoryId: cat.id, description: "纠正词典缓存测试站点" });
  }
  // 只数词典专属 SQL：站点 5 列读（列序 id, title, url——通道查询是
  // id, url, title, description，不进计数）+ 标签名读。
  const sqlite = db.sqlite!;
  const origPrepare = sqlite.prepare.bind(sqlite);
  (sqlite as unknown as { prepare: unknown }).prepare = (sql: string, ...rest: unknown[]) => {
    if (sql.includes("SELECT id, title, url, pinyin_full AS pinyinfull") || sql.includes("SELECT name FROM tags LIMIT 5000")) dictSqls++;
    return (origPrepare as (...args: unknown[]) => unknown)(sql, ...rest);
  };
  engine = new SearchEngine({ db, repo, fts: null, vectors: null, embed: null });
});

afterAll(async () => {
  await db.close();
});

describe("纠正词典进程内存缓存", () => {
  it("连续两次零结果搜索只建一次词典（2 条 SQL：站点 + 标签）", async () => {
    const first = await engine.search({ q: "zhihhu", limit: 10, disablePersonal: true });
    expect(first.correction?.corrected).toBe("知乎");
    expect(dictSqls).toBe(2);
    const second = await engine.search({ q: "zhihhu", limit: 10, disablePersonal: true });
    expect(second.correction?.corrected).toBe("知乎");
    expect(dictSqls).toBe(2);
  });

  it("invalidateCorrectionDictionary() 后下一次零结果搜索重建词典", async () => {
    engine.invalidateCorrectionDictionary();
    const result = await engine.search({ q: "githxb", limit: 10, disablePersonal: true });
    expect(result.hits).toHaveLength(0);
    expect(result.didYouMean).toBeTruthy();
    expect(dictSqls).toBe(4);
  });

  it("Repository 写方法触发 onSiteOrTagWrite：建站后下一次零结果搜索重建词典", async () => {
    repo.onSiteOrTagWrite = () => engine.invalidateCorrectionDictionary();
    const cat = await repo.createCategory({ title: "写失效测试" });
    await repo.createSite({
      url: "https://example.com/",
      title: "写失效测试站点",
      categoryId: cat.id,
      description: "写失效测试",
    });
    const before = dictSqls;
    await engine.search({ q: "zhihhu", limit: 10, disablePersonal: true });
    expect(dictSqls).toBe(before + 2);
  });
});

describe("纠正后重跑上限 1 次", () => {
  it("typo + 错类目：只留 correction，不放宽找回（此前第二次重跑会带回）", async () => {
    const emptyCat = await repo.createCategory({ title: "空类目" });
    const result = await engine.search({
      q: "zhihhu",
      limit: 10,
      disablePersonal: true,
      categoryId: emptyCat.id,
    });
    expect(result.correction).toEqual({ original: "zhihhu", corrected: "知乎", reason: "pinyin-typo" });
    expect(result.hits).toHaveLength(0);
  });
});
