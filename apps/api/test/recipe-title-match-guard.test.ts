/**
 * 模型标题对回候选的守卫：空/短标题候选不得劫持互含兜底。
 * 裸 `a.includes(b) || b.includes(a)` 时空标题恒命中任意模型标题、
 * "Bun" 命中 "Bundle 分析工具"、"企业微信协作" 按顺序误配微信——
 * 错配结果还会进配方缓存。matchCandidateByTitle 统一三处调用点纪律。
 */
import { describe, expect, it } from "vitest";
import { matchCandidateByTitle } from "../src/routes/recipes-helpers.ts";

const cand = (id: string, title: string) => ({ id, title });

describe("matchCandidateByTitle", () => {
  it("空/纯空白标题候选不劫持任意模型标题", () => {
    const cs = [cand("empty", ""), cand("blank", "   "), cand("bun", "Bun")];
    expect(matchCandidateByTitle(cs, "ChatGPT 写作助手")).toBeNull();
    expect(matchCandidateByTitle(cs, "Bun 运行时")?.id).toBe("bun");
  });

  it("ASCII 短标题须词边界：Bun 不命中 Bundle，npm 不命中 pnpm", () => {
    expect(matchCandidateByTitle([cand("bun", "Bun")], "Bundle 分析工具")).toBeNull();
    expect(matchCandidateByTitle([cand("npm", "npm")], "pnpm 包管理")).toBeNull();
    expect(matchCandidateByTitle([cand("npm", "npm")], "npm 包管理")?.id).toBe("npm");
  });

  it("多命中取最长候选标题，不按顺序取首个", () => {
    const cs = [cand("weixin", "微信"), cand("qywx", "企业微信")];
    expect(matchCandidateByTitle(cs, "企业微信协作")?.id).toBe("qywx");
  });

  it("精确命中优先于互含，大小写/空白不敏感", () => {
    const cs = [cand("long", "ChatGPT 写作助手 Pro"), cand("exact", " ChatGPT ")];
    expect(matchCandidateByTitle(cs, "chatgpt")?.id).toBe("exact");
  });

  it("模型标题为空/非字符串返回 null；单字候选不做互含兜底", () => {
    const cs = [cand("a", "A"), cand("kling", "可灵")];
    expect(matchCandidateByTitle(cs, "")).toBeNull();
    expect(matchCandidateByTitle(cs, undefined)).toBeNull();
    expect(matchCandidateByTitle(cs, "AI 工具")).toBeNull();
    expect(matchCandidateByTitle(cs, "可灵AI 视频")?.id).toBe("kling");
  });
});
