/**
 * 199 派单包 A 单（=126 B）守卫：精选跨源去重单键 +「N源上榜」标注。
 * 204 E 单 G3 两条 it.todo 在此转真实断言（不改 204 文件；合并顺序
 * 204 先或同批，todo 由合并线删除/改写，本文件断言不删）。
 *
 * 口径（199 §4 A 单）：规范化标题单键（NFKC+去空白标点+小写，展示
 * 保留原文），同题异 URL 只留首现；同 URL 异标题同样合并（任务
 * ②包内口径）；sourceCount = 该热点在新鲜源全榜中出现的不同源数。
 * 载荷白名单 ⊆ {source,sourceName,rank,title,url,hotValue,hotLabel,
 * fetchedAt,sourceCount}——知乎 summary 不进精选载荷、不展摘要区。
 */
import { describe, expect, it } from "vitest";
import { assembleBriefPayload, normalizeBriefPickTitle } from "../src/brief/brief.ts";

const NOW = Date.now();

function entry(source: string, rank: number, title: string, url: string, extra: Record<string, unknown> = {}) {
  return {
    source,
    rank,
    title,
    url,
    hotValue: 1000 - rank,
    hotLabel: null,
    fetchedAt: NOW - 60_000,
    summary: "不应进精选载荷的摘要",
    ...extra,
  };
}

function fakeCtx(entries: ReturnType<typeof entry>[]) {
  return {
    repo: {
      listAllHotlistEntries: async () => entries,
      newestSites: async () => [],
    },
  } as never;
}

describe("A单 精选去重单键 + N源上榜（G3 真实断言）", () => {
  it("规范化标题：NFKC+去空白标点+小写", () => {
    expect(normalizeBriefPickTitle("ＡＩ 大模型，发布！")).toBe(normalizeBriefPickTitle("ai大模型发布"));
    expect(normalizeBriefPickTitle("  Hello   World ")).toBe("helloworld");
  });

  it("同题异URL（标点/全半角差异）只留首现 + sourceCount 标注，展示保留原文", async () => {
    const payload = await assembleBriefPayload(
      fakeCtx([
        entry("weibo", 1, "国产大模型，今日发布！", "https://weibo.example/1"),
        entry("baidu", 1, "国产大模型今日发布", "https://baidu.example/9"),
        entry("toutiao", 2, "国产大模型 今日发布。", "https://toutiao.example/3"),
        entry("baidu", 2, "另一条独家新闻", "https://baidu.example/10"),
      ]),
      new Date(NOW),
    );
    const merged = payload.hotPicks.filter((p) => p.title.includes("国产大模型"));
    expect(merged).toHaveLength(1);
    expect(merged[0]?.source).toBe("weibo");
    expect(merged[0]?.title).toBe("国产大模型，今日发布！");
    expect(merged[0]?.sourceCount).toBe(3);
    const solo = payload.hotPicks.find((p) => p.title === "另一条独家新闻");
    expect(solo?.sourceCount).toBe(1);
  });

  it("同URL异标题合并只留首现，源数计入", async () => {
    const payload = await assembleBriefPayload(
      fakeCtx([
        entry("weibo", 1, "标题甲版本", "https://example.com/story/1"),
        entry("zhihu", 1, "标题乙改写版", "https://example.com/story/1/"),
      ]),
      new Date(NOW),
    );
    expect(payload.hotPicks).toHaveLength(1);
    expect(payload.hotPicks[0]?.title).toBe("标题甲版本");
    expect(payload.hotPicks[0]?.sourceCount).toBe(2);
  });

  it("源数按新鲜源全榜计（前5之外上榜也计），过期源不计", async () => {
    const entries = [
      entry("weibo", 1, "全网热点事件", "https://weibo.example/hot"),
      // douyin 第 8 名（精选前5之外）同题：仍是「上榜」，计入源数
      entry("douyin", 8, "全网热点事件", "https://douyin.example/hot"),
      // huxiu 缓存 72h 前（过期整源排除）：不计入源数、不进精选
      entry("huxiu", 1, "全网热点事件", "https://huxiu.example/hot", { fetchedAt: NOW - 72 * 3600_000 }),
    ];
    const payload = await assembleBriefPayload(fakeCtx(entries), new Date(NOW));
    expect(payload.hotPicks).toHaveLength(1);
    expect(payload.hotPicks[0]?.sourceCount).toBe(2);
  });

  it("精选载荷字段集 ⊆ 白名单（含 sourceCount，无 summary）", async () => {
    const payload = await assembleBriefPayload(
      fakeCtx([entry("zhihu", 1, "知乎热榜问题", "https://zhihu.example/q/1")]),
      new Date(NOW),
    );
    const allowed = new Set([
      "source", "sourceName", "rank", "title", "url",
      "hotValue", "hotLabel", "fetchedAt", "sourceCount",
    ]);
    expect(payload.hotPicks.length).toBeGreaterThan(0);
    for (const pick of payload.hotPicks) {
      for (const key of Object.keys(pick)) expect(allowed.has(key)).toBe(true);
      expect(pick).not.toHaveProperty("summary");
      expect(typeof pick.sourceCount).toBe("number");
    }
  });
});
