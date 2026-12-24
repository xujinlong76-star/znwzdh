/**
 * CTR 先验纯函数守卫（P1-1 1e 聚合层）。
 *
 * 真实缺陷（改动前）：点击信号只喂 LinUCB 通道权重，query→site 层面的
 * 先验不存在——fuse() 无 CTR 项、impression 前端零发送（无曝光分母）。
 * 本线只建聚合层：贝叶斯平滑 CTR + clicks≥3 门槛，融合接入另线。
 *
 * 锁四件事：
 *   1. clicks<3 一律无先验（冷启动 = 现状行为，一次点击不得置顶）；
 *   2. 分母优先用曝光 impressions，曝光为 0 时回落搜索次数 searches；
 *   3. 平滑 α=20：少量点击不把分数顶满，分数恒在 [0,1]；
 *   4. query 归一化与搜索同口径（NFKC+trim+lower+空白折叠），空查询不产键。
 */
import { describe, expect, it } from "vitest";
import {
  CTR_MIN_CLICKS,
  CTR_PRIOR_ALPHA,
  ctrPriorScore,
  normalizeCtrQuery,
} from "../src/ctr-prior.ts";
import { ctrCandidates, fuse, DEFAULT_WEIGHTS } from "../src/fusion.ts";

describe("normalizeCtrQuery", () => {
  it("NFKC + trim + lower + 空白折叠", () => {
    expect(normalizeCtrQuery("  ＧｉｔＨｕｂ   镜像 ")).toBe("github 镜像");
    expect(normalizeCtrQuery("GitHub")).toBe("github");
    expect(normalizeCtrQuery("a\t b\nc")).toBe("a b c");
  });

  it("空查询不产键", () => {
    expect(normalizeCtrQuery("")).toBeNull();
    expect(normalizeCtrQuery("   ")).toBeNull();
    expect(normalizeCtrQuery(null)).toBeNull();
    expect(normalizeCtrQuery(undefined)).toBeNull();
  });

  it("超长查询截断到 200 字符（与前端 query 上限同口径）", () => {
    expect(normalizeCtrQuery("x".repeat(300))?.length).toBe(200);
  });
});

describe("ctrPriorScore", () => {
  it("clicks<3 无先验（0 点击与少点击边界）", () => {
    expect(ctrPriorScore({ clicks: 0, impressions: 100, searches: 100 })).toBeNull();
    expect(ctrPriorScore({ clicks: 2, impressions: 100, searches: 100 })).toBeNull();
    expect(ctrPriorScore({ clicks: CTR_MIN_CLICKS - 0.5, impressions: 10, searches: 10 })).toBeNull();
  });

  it("分母为 0 无先验（无曝光无搜索时不编造 CTR）", () => {
    expect(ctrPriorScore({ clicks: 5, impressions: 0, searches: 0 })).toBeNull();
  });

  it("有曝光时用曝光作分母：score = clicks/(impressions+α)", () => {
    const score = ctrPriorScore({ clicks: 9, impressions: 10, searches: 1000 });
    expect(score).toBeCloseTo(9 / (10 + CTR_PRIOR_ALPHA), 10);
  });

  it("曝光为 0 时回落搜索次数作分母", () => {
    const score = ctrPriorScore({ clicks: 9, impressions: 0, searches: 10 });
    expect(score).toBeCloseTo(9 / (10 + CTR_PRIOR_ALPHA), 10);
  });

  it("同 query 两站点击比 9:1 时高点击站分数更高（份额归一的弱化位置偏差）", () => {
    const a = ctrPriorScore({ clicks: 9, impressions: 10, searches: 10 })!;
    const b = ctrPriorScore({ clicks: 3, impressions: 10, searches: 10 })!;
    expect(a).toBeGreaterThan(b);
  });

  it("分数恒在 [0,1]：点击多于分母（曝光漏采）也不越界", () => {
    const score = ctrPriorScore({ clicks: 50, impressions: 3, searches: 3 })!;
    expect(score).toBeLessThanOrEqual(1);
    expect(score).toBeGreaterThan(0);
  });

  it("衰减后 clicks 跌破门槛即回落无先验（防一次点击永久置顶）", () => {
    // 半衰期衰减把 4 次点击压到 2.9：先验必须消失而不是留一个小分数
    expect(ctrPriorScore({ clicks: 2.9, impressions: 40, searches: 40 })).toBeNull();
  });
});

/**
 * CTR 融合接入守卫（P1-1 1e 融合层）：ctrCandidates + fuse 的 ctr 通道。
 * 改动前 fuse 无 ctr 项——先验分再高也不影响排序（排序不变红例）。
 */
describe("ctrCandidates 融合接入", () => {
  const recalled = new Set(["a", "b", "c"]);

  it("只给已召回站产候选，score=null/0 的行丢弃（无先验≠0 分）", () => {
    const out = ctrCandidates(
      [
        { siteId: "a", score: 0.3 },
        { siteId: "b", score: null },
        { siteId: "c", score: 0 },
        { siteId: "ghost", score: 0.9 },
      ],
      recalled,
    );
    expect(out).toEqual([{ siteId: "a", channel: "ctr", rank: 1, rawScore: 0.3 }]);
  });

  it("按先验分排名，同站多行取最高分", () => {
    const out = ctrCandidates(
      [
        { siteId: "a", score: 0.1 },
        { siteId: "b", score: 0.4 },
        { siteId: "a", score: 0.2 },
      ],
      recalled,
    );
    expect(out.map((c) => [c.siteId, c.rank])).toEqual([["b", 1], ["a", 2]]);
  });

  it("融合后高点击站上升且幅度有界：相关性差距大时顶不过去", () => {
    // a 双通道强命中（coverage 放大），b/c 单通道；k=60 压缩下相邻名次
    // 本就可被先验换位（先验的意义），有界指的是：贡献封顶 0.5/61，
    // 且跨不过多通道强命中的相关性差距。
    const relevance = [
      { siteId: "a", channel: "exact" as const, rank: 1 },
      { siteId: "a", channel: "fts" as const, rank: 1 },
      { siteId: "b", channel: "exact" as const, rank: 2 },
      { siteId: "c", channel: "fts" as const, rank: 30 },
    ];
    const plain = fuse(relevance, DEFAULT_WEIGHTS, 10);
    const ctr = ctrCandidates(
      [
        { siteId: "b", score: 0.31 },
        { siteId: "c", score: 0.2 },
      ],
      recalled,
    );
    const hits = fuse([...relevance, ...ctr], DEFAULT_WEIGHTS, 10);
    expect(hits.map((h) => h.siteId)).toEqual(["a", "b", "c"]);
    const bHit = hits.find((h) => h.siteId === "b")!;
    expect(bHit.contributions.ctr).toBeDefined();
    expect(bHit.contributions.ctr!.value).toBeLessThanOrEqual(0.5 / 61 + 1e-9);
    // b/c 分数都因先验上升，但 a 的多通道强命中不被顶掉
    expect(bHit.score).toBeGreaterThan(plain.find((h) => h.siteId === "b")!.score);
    expect(hits.find((h) => h.siteId === "c")!.score).toBeGreaterThan(
      plain.find((h) => h.siteId === "c")!.score,
    );
  });

  it("相关性相邻时先验可换位（先验的意义：用户实际更常点 b）", () => {
    // A-07：exact 通道第 1 名钉首位，先验换位只发生在非 exact 首位之间，
    // 故本用例用 fts 通道相邻名次验证换位。
    const relevance = [
      { siteId: "a", channel: "fts" as const, rank: 1 },
      { siteId: "b", channel: "fts" as const, rank: 2 },
    ];
    const ctr = ctrCandidates([{ siteId: "b", score: 0.31 }], recalled);
    const hits = fuse([...relevance, ...ctr], DEFAULT_WEIGHTS, 10);
    expect(hits.map((h) => h.siteId)).toEqual(["b", "a"]);
  });

  it("A-07：标题全等钉首位，点击先验也顶不掉精确名", () => {
    const relevance = [
      { siteId: "a", channel: "exact" as const, rank: 1, exactTitle: true },
      { siteId: "b", channel: "exact" as const, rank: 2 },
    ];
    const ctr = ctrCandidates([{ siteId: "b", score: 0.31 }], recalled);
    const hits = fuse([...relevance, ...ctr], DEFAULT_WEIGHTS, 10);
    expect(hits.map((h) => h.siteId)).toEqual(["a", "b"]);
  });

  it("无先验时融合结果与无 ctr 通道逐字一致（冷启动=现状）", () => {
    const relevance = [
      { siteId: "a", channel: "exact" as const, rank: 1 },
      { siteId: "b", channel: "fts" as const, rank: 1 },
    ];
    const plain = fuse(relevance, DEFAULT_WEIGHTS, 10);
    const withEmpty = fuse([...relevance, ...ctrCandidates([], recalled)], DEFAULT_WEIGHTS, 10);
    expect(withEmpty).toEqual(plain);
  });

  it("ctr 不抬 coverage 共识度（先验不是相关性证据）", () => {
    const hits = fuse(
      [
        { siteId: "a", channel: "exact" as const, rank: 1 },
        { siteId: "a", channel: "ctr" as const, rank: 1 },
        { siteId: "b", channel: "exact" as const, rank: 2 },
      ],
      DEFAULT_WEIGHTS,
      10,
    );
    const a = hits.find((h) => h.siteId === "a")!;
    // coverage=1（只数 exact）：score = exact 贡献 + ctr 贡献，无 log2 放大
    expect(a.score).toBeCloseTo(1.4 / 61 + 0.5 / 61, 10);
  });
});
