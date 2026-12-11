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
