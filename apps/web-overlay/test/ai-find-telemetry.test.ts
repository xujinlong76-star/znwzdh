/**
 * AI 找站漏斗埋点（战略轮次9）：分母 outcome/mode 纯函数收敛，
 * 分子 click 归因 source=ai_find 只认白名单、脏值不进事件。
 */
import { describe, expect, it } from "vitest";
import { aiFindModeOf, aiFindOutcomeOf } from "../src/lib/ai-find-telemetry";
import { buildClickEventBody } from "../src/lib/navhub-api";

describe("aiFindOutcomeOf", () => {
  it("有推荐或步骤站点为 success，全空为 empty", () => {
    expect(aiFindOutcomeOf({ mode: "ai", recommendations: [{}, {}] })).toBe("success");
    expect(aiFindOutcomeOf({ mode: "local", steps: [{ sites: [{}] }, { sites: [] }] })).toBe("success");
    expect(aiFindOutcomeOf({ mode: "none", recommendations: [], steps: [] })).toBe("empty");
    expect(aiFindOutcomeOf({})).toBe("empty");
  });
});

describe("aiFindModeOf", () => {
  it("只认 ai/local/none，脏值丢弃", () => {
    expect(aiFindModeOf("ai")).toBe("ai");
    expect(aiFindModeOf("local")).toBe("local");
    expect(aiFindModeOf("none")).toBe("none");
    expect(aiFindModeOf("gpt")).toBeUndefined();
    expect(aiFindModeOf(undefined)).toBeUndefined();
  });
});

describe("buildClickEventBody source 归因", () => {
  it("ai_find 来源与名次进 payload，脏来源不进", () => {
    expect(buildClickEventBody("site-1", { source: "ai_find", position: 2 })).toEqual({
      kind: "click",
      siteId: "site-1",
      source: "ai_find",
      position: 2,
    });
    expect(
      buildClickEventBody("site-1", { source: "made-up" as never }),
    ).toEqual({ kind: "click", siteId: "site-1" });
  });
});
