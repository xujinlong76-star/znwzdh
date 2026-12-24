import { describe, expect, it } from "vitest";
import {
  normalizedDedupeTitle,
  dedupeTitleCore,
  dedupePathRelation,
  planSiteDedupe,
  verifyDedupePairProof,
  type DedupeSiteRow,
  type DedupePair,
  DEDUPE_CATEGORY_OVERRIDES,
  CANONICAL_URL_OVERRIDES,
  MANUAL_URL_FIXES,
} from "../src/site-dedupe.ts";
import { siteDedupeKey } from "@navhub/core";

/** W331：site-dedupe.ts 纯函数行为级测试（覆盖规划四规则与写前复核）。 */
const row = (id: string, url: string, title: string, extra: Partial<DedupeSiteRow> = {}): DedupeSiteRow => ({
  id, url, title, category_id: "cat-1", sub_category_id: null, status: "active",
  health_ok: 1, http_status: 200, redirect_to: null, description: "desc",
  icon_key: null, created_at: 1000, ...extra,
});

describe("site-dedupe 纯函数", () => {
  it("normalizedDedupeTitle：NFKC + 空白折叠 + 小写；dedupeTitleCore 剥通用后缀", () => {
    expect(normalizedDedupeTitle("  ＡＢＣ　工具 ")).toBe("abc 工具");
    expect(dedupeTitleCore("React 官网")).toBe("react");
    expect(dedupeTitleCore("启动脚本 - 官方网站")).toBe("启动脚本");
    expect(dedupeTitleCore("Foo (bar) 平台")).toBe("foo");
  });

  it("dedupePathRelation：同主机前缀/语言段成立，异主机/异 query 不成立", () => {
    expect(dedupePathRelation("example.com/a", "example.com/a/b")).toBe(true);
    expect(dedupePathRelation("example.com/zh/docs", "example.com/docs")).toBe(true);
    expect(dedupePathRelation("example.com/a", "other.com/a")).toBe(false);
    expect(dedupePathRelation("example.com/a?x=1", "example.com/a?x=2")).toBe(false);
  });

  it("R1：去重键相等成组，幸存者按 popularity/status/描述排序", () => {
    const a = row("a", "https://example.com/tool", "Tool", { popularity_score: 5 });
    const b = row("b", "http://example.com/tool", "Tool", { popularity_score: 1 });
    const plan = planSiteDedupe([a, b], new Map(), []);
    expect(plan.pairs).toHaveLength(1);
    expect(plan.pairs[0]).toMatchObject({ keepId: "a", dupId: "b", rule: "R1" });
    expect(plan.pairs[0]!.canonicalUrl).toMatch(/^https:/); // 规范形升 https
  });

  it("group 已被 R1 合并的行不再参与 R2（幸存池语义）", () => {
    const a = row("a", "https://example.com/x", "Same");
    const b = row("b", "http://example.com/x", "Same");
    const plan = planSiteDedupe([a, b], new Map(), []);
    expect(plan.pairs.filter((p) => p.dupId === "b")).toHaveLength(1); // 只合并一次
  });

  it("MANUAL：人工对按 key 指定，缺键进 skippedManual", () => {
    const a = row("a", "https://keep.example.com", "Keep");
    const b = row("b", "https://dup.example.com", "Dup");
    const manual = [{ dupKey: "dup.example.com", keepKey: "keep.example.com", reason: "迁移" }];
    const plan = planSiteDedupe([a, b], new Map(), manual);
    expect(plan.pairs).toMatchObject([{ keepId: "a", dupId: "b", rule: "MANUAL" }]);
    const missing = planSiteDedupe([a], new Map(), manual);
    expect(missing.skippedManual).toHaveLength(1);
    expect(missing.skippedManual[0]!.reason).toContain("dup 键不存在");
  });

  it("R3：重定向 + 标题核心相等才合并；标题不等不合并", () => {
    const keep = row("k", "https://target.example.com/app", "SameApp");
    const dup = row("d", "https://old.example.com/", "SameApp", { redirect_to: "https://target.example.com/app" });
    const plan = planSiteDedupe([keep, dup], new Map(), []);
    expect(plan.pairs).toMatchObject([{ keepId: "k", dupId: "d", rule: "R3" }]);
    const diff = planSiteDedupe([keep, row("d2", "https://old2.example.com/", "Other", { redirect_to: keep.url })], new Map(), []);
    expect(diff.pairs).toHaveLength(0);
  });

  it("verifyDedupePairProof：R1/R2/R3/MANUAL 四分支逐条可证伪", () => {
    const a = row("a", "https://example.com/x", "X");
    const b = row("b", "http://example.com/x", "X");
    const r1: DedupePair = { keepId: "a", dupId: "b", rule: "R1", reason: "", scoreMode: "max" };
    expect(verifyDedupePairProof(r1, a, b)).toBe(true);
    expect(verifyDedupePairProof(r1, a, row("b", "https://other.com/x", "X"))).toBe(false);
    const r2: DedupePair = { keepId: "a", dupId: "b", rule: "R2", reason: "", scoreMode: "max" };
    expect(verifyDedupePairProof(r2, a, b)).toBe(true);
    expect(verifyDedupePairProof(r2, a, row("b", "http://example.com/x", "Y"))).toBe(false);
    const r3: DedupePair = { keepId: "a", dupId: "b", rule: "R3", reason: "", scoreMode: "max" };
    const redir = row("b", "https://old.com/", "X 官网", { redirect_to: a.url });
    expect(verifyDedupePairProof(r3, a, redir)).toBe(true);
    expect(verifyDedupePairProof(r3, a, b)).toBe(false); // 无 redirect_to
    const man: DedupePair = { keepId: "a", dupId: "b", rule: "MANUAL", reason: "", scoreMode: "max", manualDupKey: "example.com/x", manualKeepKey: "example.com/x" };
    expect(verifyDedupePairProof(man, a, b)).toBe(true);
    expect(verifyDedupePairProof({ ...man, manualDupKey: "wrong" }, a, b)).toBe(false);
  });

  it("常量表完整（分类覆盖/URL 覆盖/URL 修复均非空且键可规范化）", () => {
    expect(Object.keys(DEDUPE_CATEGORY_OVERRIDES).length).toBeGreaterThan(5);
    expect(Object.keys(CANONICAL_URL_OVERRIDES).length).toBeGreaterThan(0);
    expect(MANUAL_URL_FIXES.length).toBeGreaterThan(0);
    expect(siteDedupeKey(Object.keys(CANONICAL_URL_OVERRIDES)[0]!)).not.toBe("");
  });
});
