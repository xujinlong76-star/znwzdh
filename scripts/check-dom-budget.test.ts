/**
 * DOM 预算门禁的口径锁（深度研究前端 P1-3，2026-12-04）。
 *
 * R7 回放：旧实现展开 240 站大组的真实采样（单帧 8→240 卡）必须判红，
 * 渐进实现的采样（每帧 ≤24 卡、终点 240）必须判绿——门禁若对旧形态
 * 也绿，它就只是个摆设。
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// @ts-expect-error 门禁脚本是 .mjs，无类型声明；测试锁的是运行时口径
import { countHtmlElements, evaluateDomBudget, maxFrameCardsFromSamples } from "./check-dom-budget.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const budget = JSON.parse(readFileSync(resolve(HERE, "dom-budget.json"), "utf8"));

describe("countHtmlElements：数 DOM 元素，不数 flight 载荷里的转义标签", () => {
  it("普通标签逐个计数，自闭合与带属性都算", () => {
    expect(countHtmlElements('<div><p class="a">x</p><br><img src="a.png"></div>')).toBe(4);
  });

  it("script/style 内部的标签文本不计入（RSC 载荷不是 DOM）", () => {
    const html = '<div></div><script>self.__next_f.push([1,"<p>fake</p><span>x</span>"])</script><style>.a{content:"<b>"}</style>';
    expect(countHtmlElements(html)).toBe(3);
  });

  it("注释里的标签不计入；空文档为 0", () => {
    expect(countHtmlElements("<!-- <div> -->")).toBe(0);
    expect(countHtmlElements("")).toBe(0);
  });

  it("对抗输入线性完成（CodeQL 188：剥块与计数都不许灾难性回溯）", () => {
    // 大量未闭合 script 开标签：旧惰性量词正则在此形态上回溯爆炸
    const evil = "<script".repeat(20000) + "<div>".repeat(20000);
    const t0 = Date.now();
    const n = countHtmlElements(evil);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(n).toBeGreaterThan(0);
    // 未闭合块之后的内容不计；闭合块占位各计 1
    expect(countHtmlElements("<script>var a='<p>';</script><p>x</p>")).toBe(2);
    expect(countHtmlElements("<style>.a{content:'<p>'}</style><p>x</p>")).toBe(2);
  });
});

describe("evaluateDomBudget：旧实现回放判红，新实现判绿（R7）", () => {
  // 2026-12-04 基线实测采样（240 站大组）：一帧 8→240
  const oldSamples = [
    { t: 0, cards: 8 },
    { t: 1385, cards: 240 },
    { t: 1502, cards: 240 },
  ];
  // 渐进实现采样：每帧 +24，终点 240
  const newSamples = Array.from({ length: 11 }, (_, i) => ({ t: i * 16, cards: Math.min(240, 8 + (i + 1) * 24 - 8 + 8) })).map(
    (s, i) => ({ t: s.t, cards: i === 0 ? 8 : Math.min(240, 24 * i) }),
  );

  it("单帧增量口径：旧 232、新 ≤24", () => {
    expect(maxFrameCardsFromSamples(oldSamples)).toBe(232);
    expect(maxFrameCardsFromSamples(newSamples)).toBeLessThanOrEqual(24);
  });

  it("旧实现采样判红且点名长任务形态", () => {
    const violations = evaluateDomBudget(
      { frameSamples: oldSamples, expandFinalCards: 240, expandExpectedCards: 240 },
      budget,
    );
    expect(violations.length).toBeGreaterThan(0);
    expect(violations.join("\n")).toContain("单帧新增 232");
  });

  it("渐进实现采样判绿", () => {
    const violations = evaluateDomBudget(
      { frameSamples: newSamples, expandFinalCards: 240, expandExpectedCards: 240 },
      budget,
    );
    expect(violations).toEqual([]);
  });

  it("终点缺卡判红：渐进只许改帧序，不许藏站", () => {
    const violations = evaluateDomBudget(
      { frameSamples: newSamples, expandFinalCards: 200, expandExpectedCards: 240 },
      budget,
    );
    expect(violations.join("\n")).toContain("展开终点不完整");
  });

  it("路由 DOM 超预算判红，未量到的路由不误判", () => {
    const over = evaluateDomBudget({ routes: { "sites.html": budget.routes["sites.html"] + 1 } }, budget);
    expect(over.length).toBe(1);
    expect(evaluateDomBudget({ routes: {} }, budget)).toEqual([]);
    expect(evaluateDomBudget({}, budget)).toEqual([]);
  });

  it("首页初始与 /sites 节点超预算判红", () => {
    expect(evaluateDomBudget({ homeInitialNodes: budget.homeInitialNodes + 1 }, budget).length).toBe(1);
    expect(evaluateDomBudget({ sitesNodes: budget.sitesNodes + 1 }, budget).length).toBe(1);
  });
});

describe("预算表形状：上限只许按实测收紧，不许顺手放宽", () => {
  it("单帧上限 ≤ 一片 + 整行余量（32），且各上限为正数", () => {
    expect(budget.maxFrameCards).toBeLessThanOrEqual(32);
    expect(budget.maxFrameCards).toBeGreaterThan(0);
    expect(budget.homeInitialNodes).toBeGreaterThan(0);
    expect(budget.sitesNodes).toBeGreaterThan(0);
    for (const max of Object.values(budget.routes)) {
      expect(typeof max).toBe("number");
      expect(max as number).toBeGreaterThan(0);
    }
  });

  it("预算表带实测出处（_why），无出处数字不许进表", () => {
    expect(typeof budget._why).toBe("string");
    expect(budget._why.length).toBeGreaterThan(20);
  });
});
