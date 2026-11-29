import { describe, expect, it } from "vitest";
import { findDidYouMeanSuggestion, parseFacetedQuery } from "../src/query-intent.ts";

describe("Query Intent: parseFacetedQuery 分面修饰符提取", () => {
  it("提取计费分面修饰符（开源 / 免费）", () => {
    const res1 = parseFacetedQuery("开源 矢量设计软件");
    expect(res1.cleanedQuery).toBe("矢量设计软件");
    expect(res1.inferredFacets).toEqual({ pricing: ["open_source"] });
    expect(res1.matchedModifiers[0]?.label).toBe("开源免费");

    const res2 = parseFacetedQuery("免费 协同文档");
    expect(res2.cleanedQuery).toBe("协同文档");
    // 裸「免费」是口语泛指「不用付钱能用」，同时覆盖 free 与 freemium（Q06 根因）。
    expect(res2.inferredFacets).toEqual({ pricing: ["free", "freemium"] });
  });

  it("「完全免费」是严格口径：只推 free，不展开 freemium", () => {
    const res = parseFacetedQuery("完全免费 抠图");
    expect(res.cleanedQuery).toBe("抠图");
    expect(res.inferredFacets).toEqual({ pricing: ["free"] });
  });

  it("「免费增值」不被裸「免费」规则先截走", () => {
    const res = parseFacetedQuery("免费增值 工具");
    expect(res.cleanedQuery).toBe("工具");
    expect(res.inferredFacets).toEqual({ pricing: ["freemium"] });
  });

  it("Q06：「免费抠图去背景」推断 free + freemium，核心词保留", () => {
    const res = parseFacetedQuery("免费抠图去背景");
    expect(res.cleanedQuery).toBe("抠图去背景");
    expect(res.inferredFacets).toEqual({ pricing: ["free", "freemium"] });
    // matchedModifiers 与 inferredFacets 口径一致，不丢展开值
    const pricingMod = res.matchedModifiers.find((m) => m.facetKey === "pricing");
    expect(pricingMod?.facetValues).toEqual(["free", "freemium"]);
  });

  it("英文 free 同样展开、completely free 严格", () => {
    expect(parseFacetedQuery("free photo editor").inferredFacets).toEqual({
      pricing: ["free", "freemium"],
    });
    expect(parseFacetedQuery("completely free tools").inferredFacets).toEqual({
      pricing: ["free"],
    });
  });

  it("显式 pricing:free 算子锁定该轴：单独精确、同现不展开", () => {
    expect(parseFacetedQuery("pricing:free 抠图").inferredFacets).toEqual({
      pricing: ["free"],
    });
    // 显式算子已锁定 pricing，裸「免费」不得再改写该轴
    expect(parseFacetedQuery("pricing:free 免费抠图").inferredFacets).toEqual({
      pricing: ["free"],
    });
    expect(parseFacetedQuery("pricing:freemium 免费抠图").inferredFacets).toEqual({
      pricing: ["freemium"],
    });
  });

  it("「开源 免费」组合：pricing 键内 OR 展开", () => {
    const res = parseFacetedQuery("开源 免费 抠图");
    expect(res.cleanedQuery).toBe("抠图");
    expect(res.inferredFacets).toEqual({ pricing: ["open_source", "free", "freemium"] });
  });

  it("提取平台分面修饰符（mac / windows / web）", () => {
    const res1 = parseFacetedQuery("mac 剪贴板历史");
    expect(res1.cleanedQuery).toBe("剪贴板历史");
    expect(res1.inferredFacets).toEqual({ platform: ["macos"] });

    // 边界保护：machine / machine learning 不误伤为 mac
    const resMachine = parseFacetedQuery("machine learning tools");
    expect(resMachine.cleanedQuery).toBe("machine learning tools");
    expect(resMachine.inferredFacets.platform).toBeUndefined();

    // 网页版
    const resWeb = parseFacetedQuery("思维导图 网页版");
    expect(resWeb.cleanedQuery).toBe("思维导图");
    expect(resWeb.inferredFacets).toEqual({ platform: ["web"] });
  });

  it("支持多维正交分面组合析取", () => {
    const res = parseFacetedQuery("开源 mac 终端命令行工具");
    expect(res.cleanedQuery).toBe("终端");
    expect(res.inferredFacets.pricing).toContain("open_source");
    expect(res.inferredFacets.platform).toContain("macos");
    expect(res.inferredFacets.form).toContain("cli");
  });

  it("纯关键词查询不产生误提取", () => {
    const res = parseFacetedQuery("React 状态管理库 Zustand");
    expect(res.cleanedQuery).toBe("React 状态管理库 Zustand");
    expect(Object.keys(res.inferredFacets).length).toBe(0);
  });

  it("支持高级搜索算子：#tag 与 tag:语法", () => {
    const res1 = parseFacetedQuery("#design 矢量工具");
    expect(res1.inferredTag).toBe("design");
    expect(res1.cleanedQuery).toBe("矢量工具");

    const res2 = parseFacetedQuery("tag:frontend nextjs");
    expect(res2.inferredTag).toBe("frontend");
    expect(res2.cleanedQuery).toBe("nextjs");
  });

  it("支持高级搜索算子：@category 与 cat:语法", () => {
    const res1 = parseFacetedQuery("@tools 剪贴板");
    expect(res1.inferredCategory).toBe("tools");
    expect(res1.cleanedQuery).toBe("剪贴板");

    const res2 = parseFacetedQuery("cat:developer 代码审查");
    expect(res2.inferredCategory).toBe("developer");
    expect(res2.cleanedQuery).toBe("代码审查");
  });

  it("支持显式键值分面算子与负向排除关键词（-negation）", () => {
    const res = parseFacetedQuery("pricing:open_source docker -desktop");
    expect(res.inferredFacets.pricing).toEqual(["open_source"]);
    expect(res.excludedTerms).toEqual(["desktop"]);
    expect(res.cleanedQuery).toBe("docker");
  });

  it("支持全组合超级检索算子解析", () => {
    const res = parseFacetedQuery('cat:design #ui 开源 -adobe "vector editor"');
    expect(res.inferredCategory).toBe("design");
    expect(res.inferredTag).toBe("ui");
    expect(res.inferredFacets.pricing).toEqual(["open_source"]);
    expect(res.excludedTerms).toEqual(["adobe"]);
    expect(res.exactPhrases).toEqual(["vector editor"]);
    expect(res.cleanedQuery).toBe("vector editor");
  });
});

describe("findDidYouMeanSuggestion 的最短长度按书写系统分档", () => {
  const dict = ["字体", "简历", "Docker", "PostgreSQL"];
  it("2 字中文拼错一个字要能纠", () => {
    expect(findDidYouMeanSuggestion("宇体", dict)).toBe("字体");
    expect(findDidYouMeanSuggestion("简厉", dict)).toBe("简历");
  });
  it("2 字拉丁仍按 3 卡住，避免缩写召出噪声", () => {
    expect(findDidYouMeanSuggestion("ai", dict)).toBeNull();
    expect(findDidYouMeanSuggestion("qt", dict)).toBeNull();
  });
  it("2 字中文差两个字不纠，那已是另一个词", () => {
    expect(findDidYouMeanSuggestion("宇黑", dict)).toBeNull();
  });
});

describe("Query Intent: findDidYouMeanSuggestion 零结果纠错推荐", () => {
  const dictionary = [
    "Docker",
    "Kubernetes",
    "TypeScript",
    "TailwindCSS",
    "Next.js",
    "PostgreSQL",
    "Vercel",
    "GitHub",
  ];

  it("针对编辑距离 1 的拼写错误给出纠错推荐", () => {
    expect(findDidYouMeanSuggestion("dockr", dictionary)).toBe("Docker");
    expect(findDidYouMeanSuggestion("kubernets", dictionary)).toBe("Kubernetes");
    expect(findDidYouMeanSuggestion("tpyescript", dictionary)).toBe("TypeScript");
  });

  it("对差异过大或过短的词不做盲目纠错", () => {
    expect(findDidYouMeanSuggestion("ai", dictionary)).toBeNull();
    expect(findDidYouMeanSuggestion("completelyunrelated", dictionary)).toBeNull();
  });
});

describe("findDidYouMeanSuggestion：词典含拼音键时能建议出拼音形态", () => {
  it("zhihhu 对拼音键 zhihu 距离 1，给出拼音形态建议（调用方再映射回标题）", () => {
    expect(findDidYouMeanSuggestion("zhihhu", ["知乎", "zhihu", "zh", "哔哩哔哩", "bilibili"])).toBe("zhihu");
  });
});
