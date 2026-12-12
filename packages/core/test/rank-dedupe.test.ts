/**
 * 站内热度榜组装去重守卫（58q8 巡检 ③：Codeium/Devin 各出现两次）。
 *
 * 站点表里同一站点可能有多行（URL 变体：www/http/尾斜杠/跟踪参数；
 * 或同名同主机不同路径的历史重复行）。榜单组装层必须按站点 id /
 * 规范化 URL（siteDedupeKey）/ 同名同主机去重，保留排序最靠前
 * （热度最高）的那一条，不同站点绝不误合并。
 */
import { describe, expect, it } from "vitest";
import { dedupeRankedSites } from "../src/ranking.ts";

interface S {
  id: string;
  title: string;
  url: string;
  trendScore: number;
}

const site = (id: string, title: string, url: string, trendScore: number): S => ({ id, title, url, trendScore });

describe("dedupeRankedSites", () => {
  it("URL 变体（www/http/尾斜杠/跟踪参数）只保留热度最高的一条", () => {
    const out = dedupeRankedSites([
      site("a1", "Codeium", "https://codeium.com/", 9),
      site("a2", "Codeium", "http://www.codeium.com/?utm_source=x", 5),
      site("b1", "Devin", "https://devin.ai", 7),
    ]);
    expect(out.map((s) => s.id)).toEqual(["a1", "b1"]);
  });

  it("同名同主机不同路径的历史重复行只留一条", () => {
    const out = dedupeRankedSites([
      site("a1", "Devin", "https://devin.ai/", 8),
      site("a2", "Devin", "https://devin.ai/pricing", 6),
      site("a3", "Devin  Pricing", "https://devin.ai/pricing", 4),
    ]);
    // a2 与 a1 同名同主机 → 合并；a3 标题不同（是定价页）且 URL 与 a2 同键但 a2 已被合并，
    // a3 与保留下来的 a1 标题不同 → 保留
    expect(out.map((s) => s.id)).toEqual(["a1", "a3"]);
  });

  it("同名不同主机是不同站点，不误合并", () => {
    const out = dedupeRankedSites([
      site("a1", "Docs", "https://docs.example.com/", 9),
      site("a2", "Docs", "https://docs.other.com/", 8),
    ]);
    expect(out.map((s) => s.id)).toEqual(["a1", "a2"]);
  });

  it("同 id 重复行只留一条；URL 不可解析时按 id 去重、不误伤他人", () => {
    const out = dedupeRankedSites([
      site("a1", "甲", "not a url", 9),
      site("a1", "甲", "not a url", 8),
      site("b1", "乙", "also not a url", 7),
    ]);
    expect(out.map((s) => s.id)).toEqual(["a1", "b1"]);
  });

  it("病态标题（大量 \\t 与标点重复）仍正确归一化去重（ReDoS 守卫）", () => {
    // CodeQL js/polynomial-redos（PR #615）：标题归一化对不可控输入
    // 必须线性完成；这里只断言归一化结果正确（与正常标题同名合并），
    // 完成本身即证明没有多项式回溯卡死。
    const pathological = `${"\t".repeat(5000)}Devin${"! ".repeat(5000)}`;
    const out = dedupeRankedSites([
      site("a1", "Devin", "https://devin.ai/", 9),
      site("a2", pathological, "https://devin.ai/pricing", 8),
      site("b1", "「 Codeium 」", "https://codeium.com/", 7),
      site("b2", "codeium", "https://codeium.com/windsurf", 6),
    ]);
    expect(out.map((s) => s.id)).toEqual(["a1", "b1"]);
  });

  it("保持原排序（热度降序输入，输出相对顺序不变）", () => {
    const out = dedupeRankedSites([
      site("c", "丙", "https://c.example.com/", 3),
      site("a", "甲", "https://a.example.com/", 9),
      site("b", "乙", "https://b.example.com/", 5),
    ]);
    expect(out.map((s) => s.id)).toEqual(["c", "a", "b"]);
  });
});
