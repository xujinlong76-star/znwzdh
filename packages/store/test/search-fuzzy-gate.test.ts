/**
 * 搜索过度纠错 / FTS 弱命中门控（2026-12-27 公网复测实证）。
 *
 * 背景：不存在词在公网返回不相关站，零结果态与多引擎入口被假阳性挡住：
 *  1. 「不存在词甲乙丙丁戊」被中文子串纠正改成「不存在行甲乙丙丁戊」
 *     （2 字标题「在行」在 9 字查询里窗口距离 1 即成立），FTS 只凭
 *     「在行」一个二元组命中在行 zaih.com；
 *  2. 「xyzabc不存在站12345」无纠正，FTS 二元组 OR 只凭数字前缀
 *     「12345」命中天天基金域名 1234567.com.cn 即返回。
 *
 * 锁：长查询只覆盖 ≤1 个查询词元的 FTS 命中按零结果处理；真错别字
 * （简厉 → 简历）与真长查询（多词元覆盖）不受影响。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { SqliteFtsStore } from "../src/fts.ts";
import { SearchEngine } from "../src/search.ts";

let db: Db;
let repo: Repository;
let engine: SearchEngine;
const ids: Record<string, string> = {};

beforeAll(async () => {
  db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
  const fts = new SqliteFtsStore(db.sqlite as never);
  fts.init(false);
  repo = new Repository(db);
  const cat = await repo.createCategory({ title: "门控测试" });
  const seeds: Array<[string, string, string, string]> = [
    ["zaih", "在行", "https://www.zaih.com/", "果壳网出品的约见各行业资深总监进行一对一行业认知深聊的知识社交平台"],
    ["fund", "天天基金", "https://www.1234567.com.cn", "东方财富旗下基金交易平台，申购费率低至一折"],
    ["jianli", "简历", "https://jianli.example.com/", "在线简历模板制作工具"],
    ["weather", "中国天气网", "https://weather.com.cn", "全国天气预报查询"],
  ];
  for (const [key, title, url, description] of seeds) {
    const site = await repo.createSite({ title, url, description, categoryId: cat.id, source: "seed" });
    ids[key] = site.id;
  }
  engine = new SearchEngine({ db, repo, fts, vectors: null, embed: null });
});

afterAll(async () => {
  await db.close();
});

describe("搜索过度纠错 / FTS 弱命中门控", () => {
  it("不存在词甲乙丙丁戊：不纠正到在行，零结果", async () => {
    const result = await engine.search({ q: "不存在词甲乙丙丁戊", limit: 10, disablePersonal: true });
    expect(result.hits).toHaveLength(0);
    expect(result.correction).toBeUndefined();
  });

  it("xyzabc不存在站12345：数字前缀弱命中天天基金被门控，零结果", async () => {
    const result = await engine.search({ q: "xyzabc不存在站12345", limit: 10, disablePersonal: true });
    expect(result.hits).toHaveLength(0);
  });

  it("zxqwkjplmn：纯乱码保持零结果", async () => {
    const result = await engine.search({ q: "zxqwkjplmn", limit: 10, disablePersonal: true });
    expect(result.hits).toHaveLength(0);
  });

  it("真错别字 简厉 → 简历 仍纠正", async () => {
    const result = await engine.search({ q: "简厉", limit: 10, disablePersonal: true });
    expect(result.hits.map((h) => h.siteId)).toContain(ids.jianli);
    expect(result.correction).toMatchObject({ original: "简厉", corrected: "简历", reason: "chinese-typo" });
  });

  it("真长查询多词元覆盖不受门控：免费简历模板制作 → 简历", async () => {
    const result = await engine.search({ q: "免费简历模板制作", limit: 10, disablePersonal: true });
    expect(result.hits.map((h) => h.siteId)).toContain(ids.jianli);
  });

  it("真长查询 天气预报查询 → 中国天气网", async () => {
    const result = await engine.search({ q: "天气预报查询", limit: 10, disablePersonal: true });
    expect(result.hits.map((h) => h.siteId)).toContain(ids.weather);
  });

  it("短查询不受门控：天天基金 / 1234567 仍命中", async () => {
    const byName = await engine.search({ q: "天天基金", limit: 10, disablePersonal: true });
    expect(byName.hits.map((h) => h.siteId)).toContain(ids.fund);
    const byDomain = await engine.search({ q: "1234567", limit: 10, disablePersonal: true });
    expect(byDomain.hits.map((h) => h.siteId)).toContain(ids.fund);
  });
});
