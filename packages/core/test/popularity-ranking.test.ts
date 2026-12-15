import { describe, expect, it } from "vitest";
import { compareSitesByManualRank, compareSitesByPopularityRank, type PopularityRankSite } from "../src/ranking.ts";

/**
 * 知名度排序比较器单测（方案 A，2026-12-01）。
 *
 * R7 证伪：下方 legacyCompare 是改前 storage.ts compareSitesByRank 的逐字复刻
 * （基底 6d15f93）。三个现网形态用例在旧比较器上必须失败、在新比较器上必须通过：
 *   ① sort=0 首站被 weight 挤压（每叶首站 sort=0，与他人比较落到 weight 键）；
 *   ② sort 压制 weight 致高热站沉底（双方 sort>0 时 sort 完全压制热度）；
 *   ③ 比较器不传递（A<B<C<A 环，排序结果依赖输入顺序/引擎实现）。
 */

interface LegacySite {
  sort: number;
  weight: number;
  trendScore: number;
  visitCount: number;
}

/** 改前比较器复刻（apps/api/src/storage.ts @6d15f93 compareSitesByRank）。 */
function legacyCompare(a: LegacySite, b: LegacySite): number {
  if (a.sort !== b.sort && a.sort > 0 && b.sort > 0) return a.sort - b.sort;
  const wA = typeof a.weight === "number" ? a.weight : 0;
  const wB = typeof b.weight === "number" ? b.weight : 0;
  if (wA !== wB) return wB - wA;
  if (a.sort !== b.sort) return a.sort - b.sort;
  const tA = typeof a.trendScore === "number" ? a.trendScore : 0;
  const tB = typeof b.trendScore === "number" ? b.trendScore : 0;
  if (tA !== tB) return tB - tA;
  return (b.visitCount ?? 0) - (a.visitCount ?? 0);
}

const site = (p: Partial<PopularityRankSite> & { id: string }): PopularityRankSite => ({
  sort: 0,
  popularityScore: 0,
  trendScore: 0,
  visitCount: 0,
  ...p,
});

describe("R7 证伪：旧比较器在现网形态用例上失败", () => {
  it("① sort=0 首站被 weight 挤压：旧序把 sort=5 的站排到文件首站之前", () => {
    // 现网形态：每叶首站 sort=0（基线导入 itemSort 从 0 起）；trend 重算后
    // weight≡trend，sort=5 的站热度更高。期望（知名度口径）：首站知名度高应排前。
    const first: LegacySite = { sort: 0, weight: 0, trendScore: 0, visitCount: 0 };
    const later: LegacySite = { sort: 5, weight: 10, trendScore: 10, visitCount: 0 };
    // 旧比较器：sort=0 触发特殊路径 → weight 决定 → later 在前（首站被挤压）
    expect(legacyCompare(first, later)).toBeGreaterThan(0);
    // 新比较器：知名度决定，首站（pop 80）排在 later（pop 20）之前
    const newFirst = site({ id: "first", sort: 0, popularityScore: 80, trendScore: 0 });
    const newLater = site({ id: "later", sort: 5, popularityScore: 20, trendScore: 10 });
    expect(compareSitesByPopularityRank(newFirst, newLater)).toBeLessThan(0);
  });

  it("② sort 压制 weight 致高热站沉底：旧序 sort=1 冷站压 sort=9 高热站", () => {
    const cold: LegacySite = { sort: 1, weight: 0, trendScore: 0, visitCount: 0 };
    const hot: LegacySite = { sort: 9, weight: 100, trendScore: 100, visitCount: 9999 };
    // 旧比较器：双方 sort>0 → sort 完全压制 weight/trend，高热站沉底
    expect(legacyCompare(cold, hot)).toBeLessThan(0);
    // 新比较器：同知名度时 sort 只做决胜——但知名度高的站（高热站 pop 90）排前
    const newCold = site({ id: "cold", sort: 1, popularityScore: 10 });
    const newHot = site({ id: "hot", sort: 9, popularityScore: 90, trendScore: 100, visitCount: 9999 });
    expect(compareSitesByPopularityRank(newHot, newCold)).toBeLessThan(0);
  });

  it("③ 旧比较器不传递（A<B<C<A）；新比较器传递", () => {
    const a: LegacySite = { sort: 1, weight: 0, trendScore: 0, visitCount: 0 };
    const b: LegacySite = { sort: 2, weight: 100, trendScore: 100, visitCount: 0 };
    const c: LegacySite = { sort: 0, weight: 50, trendScore: 50, visitCount: 0 };
    expect(legacyCompare(a, b)).toBeLessThan(0); // sort 分支：A 在 B 前
    expect(legacyCompare(b, c)).toBeLessThan(0); // weight 分支：B 在 C 前
    expect(legacyCompare(c, a)).toBeLessThan(0); // weight 分支：C 在 A 前 → 环
    // 新比较器在同一组数值形态上无环（词典序）
    const na = site({ id: "a", sort: 1, popularityScore: 0, trendScore: 0 });
    const nb = site({ id: "b", sort: 2, popularityScore: 0, trendScore: 100 });
    const nc = site({ id: "c", sort: 0, popularityScore: 0, trendScore: 50 });
    const sorted = [na, nb, nc].sort(compareSitesByPopularityRank).map((s) => s.id);
    expect(sorted).toEqual(["c", "a", "b"]); // sort ASC 决胜：0,1,2
    expect(compareSitesByPopularityRank(na, nb)).toBeLessThan(0);
    expect(compareSitesByPopularityRank(nb, nc)).toBeGreaterThan(0);
    expect(compareSitesByPopularityRank(nc, na)).toBeLessThan(0);
  });
});

describe("compareSitesByPopularityRank 键序", () => {
  it("popularity 压 sort：高分站排在 sort 更小的低分站之前", () => {
    const high = site({ id: "high", sort: 9, popularityScore: 90 });
    const low = site({ id: "low", sort: 1, popularityScore: 10 });
    expect([low, high].sort(compareSitesByPopularityRank).map((s) => s.id)).toEqual(["high", "low"]);
  });

  it("pin 优先于 popularity：官方站排在高分培训站之前", () => {
    const official = site({ id: "official", sort: 8, popularityScore: 15, popularityPin: true });
    const training = site({ id: "training", sort: 1, popularityScore: 95 });
    expect([training, official].sort(compareSitesByPopularityRank).map((s) => s.id)).toEqual(["official", "training"]);
  });

  it("pin 之间按 popularity 排", () => {
    const p1 = site({ id: "p1", sort: 5, popularityScore: 40, popularityPin: true });
    const p2 = site({ id: "p2", sort: 1, popularityScore: 20, popularityPin: true });
    expect([p2, p1].sort(compareSitesByPopularityRank).map((s) => s.id)).toEqual(["p1", "p2"]);
  });

  it("无分站兜底序：sort ASC → trend DESC → visit DESC → id ASC", () => {
    const s1 = site({ id: "s1", sort: 2, trendScore: 5, visitCount: 1 });
    const s2 = site({ id: "s2", sort: 1, trendScore: 0, visitCount: 0 });
    const s3 = site({ id: "s3", sort: 2, trendScore: 9, visitCount: 0 });
    const s4 = site({ id: "s4", sort: 2, trendScore: 5, visitCount: 7 });
    expect([s1, s2, s3, s4].sort(compareSitesByPopularityRank).map((s) => s.id)).toEqual(["s2", "s3", "s4", "s1"]);
  });

  it("全等时 id 决胜，结果与输入顺序无关", () => {
    const a = site({ id: "a", sort: 1, popularityScore: 50 });
    const b = site({ id: "b", sort: 1, popularityScore: 50 });
    expect([b, a].sort(compareSitesByPopularityRank).map((s) => s.id)).toEqual(["a", "b"]);
    expect([a, b].sort(compareSitesByPopularityRank).map((s) => s.id)).toEqual(["a", "b"]);
  });

  it("NaN/undefined 字段按 0 处理，不产生 NaN 比较结果", () => {
    const dirty = site({ id: "dirty", sort: Number.NaN, popularityScore: undefined, trendScore: Number.NaN });
    const clean = site({ id: "clean", sort: 0, popularityScore: 0, trendScore: 0 });
    const r = compareSitesByPopularityRank(dirty, clean);
    expect(Number.isFinite(r)).toBe(true);
    expect(r).toBeGreaterThan(0); // 全等落到 id：clean < dirty
  });

  it("传递性：夹具全三元组无环，且任意排列排序结果一致", () => {
    const fixture: PopularityRankSite[] = [
      site({ id: "a", sort: 0, popularityScore: 0, trendScore: 0 }),
      site({ id: "b", sort: 1, popularityScore: 90, trendScore: 3 }),
      site({ id: "c", sort: 2, popularityScore: 90, trendScore: 9 }),
      site({ id: "d", sort: 0, popularityScore: 10, popularityPin: true }),
      site({ id: "e", sort: 5, popularityScore: 0, trendScore: 100, visitCount: 50 }),
      site({ id: "f", sort: 5, popularityScore: 0, trendScore: 100, visitCount: 60 }),
      site({ id: "g", sort: 3, popularityScore: 55, trendScore: 1 }),
      site({ id: "h", sort: 3, popularityScore: 55, trendScore: 1 }),
    ];
    for (const x of fixture) {
      for (const y of fixture) {
        // 反对称：cmp(x,y) 与 cmp(y,x) 符号相反（或同为 0；用加法避开 -0 陷阱）
        expect(Math.sign(compareSitesByPopularityRank(x, y)) + Math.sign(compareSitesByPopularityRank(y, x))).toBe(0);
        for (const z of fixture) {
          if (compareSitesByPopularityRank(x, y) <= 0 && compareSitesByPopularityRank(y, z) <= 0) {
            expect(compareSitesByPopularityRank(x, z)).toBeLessThanOrEqual(0);
          }
        }
      }
    }
    const expected = [...fixture].sort(compareSitesByPopularityRank).map((s) => s.id);
    // d(pin) → pop90 组 sort ASC（b sort1 < c sort2）→ pop55 组 id 决胜 → pop0 组 sort/trend/visit
    expect(expected).toEqual(["d", "b", "c", "g", "h", "a", "f", "e"]);
    // 逆序输入得到同一结果（全序与输入顺序无关）
    expect([...fixture].reverse().sort(compareSitesByPopularityRank).map((s) => s.id)).toEqual(expected);
  });
});

describe("compareSitesByManualRank 键序（管理端按手工序读，2026-12-09 定版）", () => {
  it("sort 压 popularity：手工序靠前的低分站排在高分站之前", () => {
    const manualFirst = site({ id: "manual-first", sort: 0, popularityScore: 10 });
    const famous = site({ id: "famous", sort: 2, popularityScore: 90 });
    expect([famous, manualFirst].sort(compareSitesByManualRank).map((s) => s.id)).toEqual(["manual-first", "famous"]);
    // 同一对站在知名度比较器下结论相反——两视图分工的证据
    expect([manualFirst, famous].sort(compareSitesByPopularityRank).map((s) => s.id)).toEqual(["famous", "manual-first"]);
  });

  it("sort 相同时回落知名度链：pin → popularity → trend → visit → id", () => {
    const pinned = site({ id: "pinned", sort: 0, popularityScore: 5, popularityPin: true });
    const hot = site({ id: "hot", sort: 0, popularityScore: 80, trendScore: 1 });
    const warm = site({ id: "warm", sort: 0, popularityScore: 80, trendScore: 9 });
    const cold = site({ id: "cold", sort: 0, popularityScore: 5 });
    expect([cold, hot, warm, pinned].sort(compareSitesByManualRank).map((s) => s.id)).toEqual(["pinned", "warm", "hot", "cold"]);
  });

  it("pin 不压手工序：管理员拖到后面的 pin 站按手工序排", () => {
    const draggedBack = site({ id: "dragged-back", sort: 3, popularityScore: 15, popularityPin: true });
    const plain = site({ id: "plain", sort: 1, popularityScore: 95 });
    expect([draggedBack, plain].sort(compareSitesByManualRank).map((s) => s.id)).toEqual(["plain", "dragged-back"]);
  });

  it("传递性与全序：夹具全三元组无环，任意排列结果一致", () => {
    const fixture: PopularityRankSite[] = [
      site({ id: "a", sort: 0, popularityScore: 0, trendScore: 0 }),
      site({ id: "b", sort: 1, popularityScore: 90, trendScore: 3 }),
      site({ id: "c", sort: 2, popularityScore: 90, trendScore: 9 }),
      site({ id: "d", sort: 0, popularityScore: 10, popularityPin: true }),
      site({ id: "e", sort: 5, popularityScore: 0, trendScore: 100, visitCount: 50 }),
      site({ id: "f", sort: 5, popularityScore: 0, trendScore: 100, visitCount: 60 }),
      site({ id: "g", sort: 3, popularityScore: 55, trendScore: 1 }),
      site({ id: "h", sort: 3, popularityScore: 55, trendScore: 1 }),
    ];
    for (const x of fixture) {
      for (const y of fixture) {
        expect(Math.sign(compareSitesByManualRank(x, y)) + Math.sign(compareSitesByManualRank(y, x))).toBe(0);
        for (const z of fixture) {
          if (compareSitesByManualRank(x, y) <= 0 && compareSitesByManualRank(y, z) <= 0) {
            expect(compareSitesByManualRank(x, z)).toBeLessThanOrEqual(0);
          }
        }
      }
    }
    const expected = [...fixture].sort(compareSitesByManualRank).map((s) => s.id);
    // sort0 组：d(pin) → a；sort1 b；sort2 c；sort3 组 id 决胜；sort5 组 visit 决胜
    expect(expected).toEqual(["d", "a", "b", "c", "g", "h", "f", "e"]);
    expect([...fixture].reverse().sort(compareSitesByManualRank).map((s) => s.id)).toEqual(expected);
  });

  it("NaN/undefined 字段按 0 处理，不产生 NaN 比较结果", () => {
    const dirty = site({ id: "dirty", sort: Number.NaN, popularityScore: undefined, trendScore: Number.NaN });
    const clean = site({ id: "clean", sort: 0, popularityScore: 0, trendScore: 0 });
    const r = compareSitesByManualRank(dirty, clean);
    expect(Number.isFinite(r)).toBe(true);
    expect(r).toBeGreaterThan(0);
  });
});
