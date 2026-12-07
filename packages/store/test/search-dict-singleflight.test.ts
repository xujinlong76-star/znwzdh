import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb, Repository, SearchEngine } from "@navhub/store";

describe("SearchEngine 词典刷新 SingleFlight（Wave 1 §5.1）", () => {
  let closeDb: (() => Promise<void>) | null = null;

  afterEach(async () => {
    if (closeDb) {
      await closeDb();
      closeDb = null;
    }
  });

  it("并发冷查触发词典构建时，同义词与纠错词典各只查库一次（无惊群）", async () => {
    const db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    closeDb = () => db.close();
    const repo = new Repository(db);
    await repo.createCategory({ id: "cat-1", anchor: "cat-1", title: "开发工具" });
    await repo.createSite({
      id: "site-1",
      url: "https://github.com",
      title: "GitHub",
      description: "代码托管平台",
      categoryId: "cat-1",
    });

    const engine = new SearchEngine({ db, repo, fts: null, vectors: null, embed: null });
    const prepareSpy = vi.spyOn(db.sqlite!, "prepare");

    // 10 个并发拼写错误搜索同时撞冷词典
    const results = await Promise.all(
      Array.from({ length: 10 }, () => engine.search({ q: "githbu" })),
    );
    for (const r of results) {
      expect(r.correction?.corrected.toLowerCase()).toContain("github");
    }

    // 统计查 tag_aliases（同义词表）与纠错全表 SELECT sites 的次数：SingleFlight 必须合并为 1 次
    const aliasQueries = prepareSpy.mock.calls.filter(([sql]) => String(sql).includes("FROM tag_aliases"));
    const dictSiteQueries = prepareSpy.mock.calls.filter(([sql]) =>
      String(sql).includes("SELECT id, title, url, pinyin_full AS pinyinfull"),
    );
    expect(aliasQueries.length).toBe(1);
    expect(dictSiteQueries.length).toBe(1);

    // 后续热查在 data_version 未变时 0 次词典重建
    await engine.search({ q: "githbu" });
    const dictSiteQueriesAfter = prepareSpy.mock.calls.filter(([sql]) =>
      String(sql).includes("SELECT id, title, url, pinyin_full AS pinyinfull"),
    );
    expect(dictSiteQueriesAfter.length).toBe(1);
  });

  it("data_version 递增后立即感知新站点，纠错词典自动刷新", async () => {
    const db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    closeDb = () => db.close();
    const repo = new Repository(db);
    await repo.createCategory({ id: "cat-1", anchor: "cat-1", title: "AI" });
    await repo.createSite({
      id: "site-1",
      url: "https://openai.com",
      title: "OpenAI",
      categoryId: "cat-1",
    });

    const engine = new SearchEngine({ db, repo, fts: null, vectors: null, embed: null });
    // 预热词典到 v1
    await engine.search({ q: "openaai" });

    // 新增站点触发 data_version 递增
    await repo.createSite({
      id: "site-2",
      url: "https://anthropic.com",
      title: "Anthropic",
      categoryId: "cat-1",
    });
    const res = await engine.search({ q: "anthropci" });
    expect(res.correction?.corrected.toLowerCase()).toBe("anthropic");
  });
});
