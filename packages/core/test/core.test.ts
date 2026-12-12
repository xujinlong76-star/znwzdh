import { describe, expect, it } from "vitest";
import {
  DEFAULT_WEIGHTS,
  buildFtsQuery,
  buildFtsTokens,
  fuse,
  hanToTokens,
  personalCandidates,
  pinyinTraits,
  type PersonalizableSite,
  type SearchCandidate,
} from "../src/index.ts";

describe("CJK 分词", () => {
  it("把连续中文展开为单字 + 相邻二元组", () => {
    const t = hanToTokens("启动脚本").split(" ");
    expect(t).toContain("启动");
    expect(t).toContain("动脚");
    expect(t).toContain("脚本");
    expect(t).toContain("启");
    expect(t).toContain("本");
  });

  it("覆盖所有相邻 2 字子串（FTS5 unicode61 原生做不到）", () => {
    const t = hanToTokens("中国天气网").split(" ");
    for (const sub of ["中国", "国天", "天气", "气网"]) expect(t).toContain(sub);
    const expr = buildFtsQuery("天气网")!;
    expect(expr).toContain('"天气"');
    expect(expr).toContain('"气网"');
  });

  it("检索线索同时覆盖标题与描述", () => {
    const tokens = buildFtsTokens(["中国天气网", "全国天气预报查询"]);
    expect(tokens).toContain("天气");
    expect(tokens).toContain("预报");
  });

  it("保留英文字词（否则 GitHub 会被整段丢弃）", () => {
    const tokens = buildFtsTokens(["GitHub Copilot", "AI 代码补全"]);
    for (const w of ["GitHub", "Copilot", "AI"]) expect(tokens).toContain(w);
    expect(tokens).toContain("代码");
    expect(tokens).toContain("补全");
  });

  it("空输入不产生噪声", () => {
    expect(buildFtsTokens([null, undefined, "", "   "])).toBe("");
  });
});

describe("FTS5 MATCH 表达式", () => {
  it("中文 token 加引号，英文用前缀匹配", () => {
    const expr = buildFtsQuery("启动 copilot")!;
    expect(expr).toContain('"启动"');
    expect(expr).toContain('"copilot"*');
    expect(expr).toContain(" OR ");
  });

  it("无有效 token 时返回 null（避免非法 MATCH 语法）", () => {
    expect(buildFtsQuery("!!! ???")).toBeNull();
    expect(buildFtsQuery("")).toBeNull();
  });

  it("内嵌引号会被转义，且引号总数成对", () => {
    // 注意：buildFtsQuery 按 [A-Za-z0-9_+#.-] 取词，引号是分隔符而非词内字符，
    // 所以 "ab\"cd" 会被切成 ab / cd 两个前缀词，本来就无法注入。
    const expr = buildFtsQuery('ab"cd')!;
    expect(expr).toContain('"ab"*');
    expect(expr).toContain('"cd"*');
    expect((expr.match(/"/g) ?? []).length % 2).toBe(0);
  });
});

describe("拼音线索", () => {
  it("生成全拼与首字母", () => {
    const t = pinyinTraits("启动脚本");
    expect(t.full).toBe("qidongjiaoben");
    expect(t.initials).toBe("qdjb");
  });

  it("英文与中英混合不炸", () => {
    expect(pinyinTraits("GitHub").full).toBe("github");
    const t = pinyinTraits("码农工具");
    expect(t.full).toBe("manonggongju");
    expect(t.initials).toBe("mngj");
  });
});

describe("RRF 融合", () => {
  const cand = (siteId: string, channel: SearchCandidate["channel"], rank: number): SearchCandidate => ({ siteId, channel, rank });

  it("命中多通道的站点排在仅单通道命中之前（coverage 乘子生效）", () => {
    const hits = fuse([
      cand("multi", "fts", 2),
      cand("multi", "pinyin", 2),
      cand("multi", "semantic", 3),
      cand("single", "semantic", 1),
    ]);
    expect(hits[0]!.siteId).toBe("multi");
    expect(Object.keys(hits[0]!.contributions).sort()).toEqual(["fts", "pinyin", "semantic"]);
  });

  it("A-07：exact 通道第 1 名（标题精确匹配）钉在首位，不被多通道语义近邻压过", () => {
    // 复现 q=chatgpt：ChatGPT 是 exact 第 1 名；Claude 靠 fts+semantic+pinyin
    // 三路覆盖乘子总分更高。导航型查询的精确名必须居首。
    const hits = fuse([
      { ...cand("chatgpt", "exact", 1), exactTitleMatch: true },
      cand("chatgpt", "fts", 3),
      cand("claude", "fts", 1),
      cand("claude", "semantic", 1),
      cand("claude", "pinyin", 1),
      cand("claude", "personal", 1),
    ]);
    expect(hits[0]!.siteId).toBe("chatgpt");
  });

  it("A-07 边界：exact 第 1 名但标题不全等（只是包含/标签命中）不钉位，融合分说了算", () => {
    const hits = fuse([
      cand("partial", "exact", 1),
      cand("multi", "fts", 1),
      cand("multi", "semantic", 1),
      cand("multi", "pinyin", 1),
    ]);
    expect(hits[0]!.siteId).toBe("multi");
  });

  it("空输入返回空数组而不是抛错", () => {
    expect(fuse([])).toEqual([]);
  });

  it("只保留每通道最优排名，不重复计分", () => {
    const dup = fuse([cand("a", "fts", 5), cand("a", "fts", 1)]);
    expect(dup).toHaveLength(1);
    expect(dup[0]!.contributions.fts!.rank).toBe(1);
    expect(dup[0]!.score).toBeCloseTo(DEFAULT_WEIGHTS.fts / (DEFAULT_WEIGHTS.k + 1), 10);
  });

  it("按 limit 截断", () => {
    const many = Array.from({ length: 50 }, (_, i) => cand("s" + i, "fts", i + 1));
    expect(fuse(many, DEFAULT_WEIGHTS, 10)).toHaveLength(10);
  });

  it("确定性：相同输入产出相同顺序", () => {
    const input = [cand("a", "fts", 1), cand("b", "fts", 1)];
    expect(fuse(input).map((h) => h.siteId)).toEqual(fuse(input).map((h) => h.siteId));
  });

  it("同分决胜键不看 siteId 字典序：最优通道排名更靠前者胜（CI 基线修复批）", () => {
    // 精确同分构造：fts w=61 rank1 → 61/61=1.0；pinyin w=62 rank2 → 62/62=1.0。
    // 旧实现同分按 siteId 字典序（aaa 胜）——siteId 是随机 UUID，等于掷骰子，
    // 场景包零泄漏断言因此在 CI 间歇判红（分发站与竞品同分时席位随 UUID 漂移）。
    // 新决胜键：分数 → 最优通道排名 → 相关性通道覆盖数 → siteId。
    const w = { ...DEFAULT_WEIGHTS, fts: 61, pinyin: 62, coverageStrength: 0 };
    const hits = fuse([cand("aaa", "pinyin", 2), cand("zzz", "fts", 1)], w);
    expect(hits[0]!.score).toBeCloseTo(hits[1]!.score, 12);
    expect(hits.map((h) => h.siteId)).toEqual(["zzz", "aaa"]);
    // 同分同最优排名：覆盖通道多者胜（coverageStrength=0 时乘子不参与，
    // 覆盖数只作决胜键）：zzz 双路（fts1 + pinyin 远位凑分）vs aaa 单路同分。
    const w2 = { ...DEFAULT_WEIGHTS, fts: 61, pinyin: 62, semantic: 63, coverageStrength: 0 };
    // aaa: pinyin rank2 → 1.0；zzz: fts rank1 → 1.0 再加 semantic 远位会超分，
    // 改用 semantic w=0 的等价构造不可行——改为两站同为单路 rank1 不同通道同分：
    const hits2 = fuse([cand("aaa", "pinyin", 1), cand("zzz", "fts", 1)], { ...w2, pinyin: 61 });
    expect(hits2[0]!.score).toBeCloseTo(hits2[1]!.score, 12);
    // 分数/最优排名/覆盖数全同 → 才落到 siteId（真重复才需要它决胜）
    expect(hits2.map((h) => h.siteId)).toEqual(["aaa", "zzz"]);
  });

  it("personal 通道不参与 coverage 共识度（偏好不等于相关性）", () => {
    const withPersonal = fuse([cand("a", "fts", 1), cand("a", "personal", 1)]);
    const withoutPersonal = fuse([cand("a", "fts", 1)]);
    // coverage 只数相关性通道 -> 两者 coverage 乘子都应为 1
    expect(withPersonal[0]!.score).toBeCloseTo(withoutPersonal[0]!.score + DEFAULT_WEIGHTS.personal / (DEFAULT_WEIGHTS.k + 1), 10);
  });
});

describe("个性化通道（personalCandidates）", () => {
  const sites = new Map<string, PersonalizableSite>([
    ["ai-1", { siteId: "ai-1", categoryId: "cat-ai", tags: ["ai"] }],
    ["ai-2", { siteId: "ai-2", categoryId: "cat-ai", tags: ["ai", "coding"] }],
    ["life-1", { siteId: "life-1", categoryId: "cat-life", tags: ["weather"] }],
  ]);
  const signals = { topCategories: ["cat-ai"], topTags: ["ai"], visitedSiteIds: ["ai-1"] };

  it("无信号时返回空（不产生无意义的通道）", () => {
    expect(personalCandidates(sites, undefined)).toEqual([]);
    expect(personalCandidates(sites, {})).toEqual([]);
  });

  it("只对命中的站点产生候选，未命中的不出现", () => {
    const out = personalCandidates(sites, signals);
    expect(out.map((c) => c.siteId)).not.toContain("life-1");
    expect(out.length).toBe(2);
  });

  it("偏好更强的站点排名更靠前", () => {
    const out = personalCandidates(sites, signals);
    // ai-1: 类目 + 标签 + 已访问；ai-2: 类目 + 标签 —— ai-1 应排前面
    expect(out[0]!.siteId).toBe("ai-1");
  });

  it("候选 channel 全部标记为 personal", () => {
    for (const c of personalCandidates(sites, signals)) expect(c.channel).toBe("personal");
  });

  it("可以限制候选数量，避免偏好通道喧宾夺主", () => {
    expect(personalCandidates(sites, signals, { limit: 1 })).toHaveLength(1);
  });

  it("收藏信号参与打分且档位高于「访问过」（T17）", () => {
    // 给 life-1 只加收藏信号 → 它也能进入 personal 通道
    const out = personalCandidates(sites, { ...signals, favoriteSiteIds: ["life-1"] });
    expect(out.map((c) => c.siteId)).toContain("life-1");

    // ai-2（类目+标签+收藏=1.0）应排在 ai-1（类目+标签+访问=0.95）之前：收藏档位更高
    const ranked = personalCandidates(sites, { topCategories: ["cat-ai"], topTags: ["ai"], favoriteSiteIds: ["ai-2"], visitedSiteIds: ["ai-1"] });
    expect(ranked[0]!.siteId).toBe("ai-2");
    expect(ranked[1]!.siteId).toBe("ai-1");
  });

  it("只有收藏信号（无类目/标签/访问）也能产生候选", () => {
    const out = personalCandidates(sites, { favoriteSiteIds: ["life-1"] });
    expect(out.map((c) => c.siteId)).toEqual(["life-1"]);
  });
});

describe("个性化与相关性的关系（关键安全性质）", () => {
  const cand = (siteId: string, channel: SearchCandidate["channel"], rank: number): SearchCandidate => ({ siteId, channel, rank });

  it("personal 权重低于任一相关性通道", () => {
    expect(DEFAULT_WEIGHTS.personal).toBeLessThan(DEFAULT_WEIGHTS.fts);
    expect(DEFAULT_WEIGHTS.personal).toBeLessThan(DEFAULT_WEIGHTS.exact);
    expect(DEFAULT_WEIGHTS.personal).toBeLessThan(DEFAULT_WEIGHTS.semantic);
  });

  it("多通道共识的相关性结果不会被单路偏好顶掉", () => {
    // champion 同时被三路相关性召回；preferred 只在 fts 里且名次靠后
    const hits = fuse([
      cand("champion", "exact", 1),
      cand("champion", "fts", 1),
      cand("champion", "semantic", 1),
      cand("preferred", "fts", 4),
      cand("preferred", "personal", 1),
    ]);
    expect(hits[0]!.siteId).toBe("champion");
  });

  it("相关性接近时，偏好可以决定先后（越用越懂你）", () => {
    const hits = fuse([
      cand("a", "fts", 1),
      cand("b", "fts", 2),
      cand("b", "personal", 1),
    ]);
    expect(hits[0]!.siteId).toBe("b");
    expect(hits[0]!.contributions.personal).toBeDefined();
  });
});

describe("4.0 生态增强与平替雷达", () => {
  it("Figma 的平替边已随网址包卸载清空：工作区仍是 design，不再返回开源平替", async () => {
    const { getEnhancedSiteData } = await import("../src/ecosystem.ts");
    const data = getEnhancedSiteData("https://www.figma.com");
    expect(data.workspaces).toContain("design");
    // 2026-11-15：Penpot / Pixso 的平替边已删（目标站只在已删网址包里）；关系为空数组。
    expect(data.relations).toEqual([]);
    expect(data.relations?.find((r) => r.targetTitle === "Penpot")).toBeUndefined();
  });

  it("Notion 的平替边已随网址包卸载清空：工作区仍是 efficiency，不再返回本地化双链平台", async () => {
    const { getEnhancedSiteData } = await import("../src/ecosystem.ts");
    const data = getEnhancedSiteData("https://www.notion.com");
    expect(data.workspaces).toContain("efficiency");
    // 2026-11-15：Obsidian / AppFlowy / Affine / Logseq / 思源的平替边已删（目标站只在已删网址包里）；关系为空数组。
    expect(data.relations).toEqual([]);
    expect(data.relations?.find((r) => r.targetTitle === "Obsidian")).toBeUndefined();
  });

  it("能对未收录站点基于标题与语义智能推断场景工作台", async () => {
    const { getEnhancedSiteData } = await import("../src/ecosystem.ts");
    const aiSite = getEnhancedSiteData("https://unknown-startup.ai", "新一代代码大模型");
    expect(aiSite.workspaces).toContain("ai");
    expect(aiSite.workspaces).toContain("dev");
  });

  it("不会把 GitHub 上的仓库页误认成 GitHub 平台本身", async () => {
    const { getEnhancedSiteData } = await import("../src/ecosystem.ts");
    // hey 是压测 CLI；旧实现用 includes("github.com") 命中，错标成 GitLab/Gitee 平替
    const hey = getEnhancedSiteData("https://github.com/rakyll/hey", "hey");
    expect(hey.relations).toBeUndefined();
    expect(hey.actions).toBeUndefined();
  });

  it("优先匹配更具体的路径键（GitHub Copilot 而非 GitHub 平台）", async () => {
    const { getEnhancedSiteData } = await import("../src/ecosystem.ts");
    const copilot = getEnhancedSiteData("https://github.com/features/copilot");
    // 2026-11-15：Continue.dev 的平替边已删（目标站只在已删网址包里），只剩 Cursor。
    expect(copilot.relations?.map((r) => r.targetTitle)).toEqual(["Cursor"]);
    expect(copilot.relations?.some((r) => r.targetTitle === "GitLab")).toBe(false);
  });

  it("主机边界匹配：notfigma.com 与 github.com.evil.com 不得命中", async () => {
    const { getEnhancedSiteData } = await import("../src/ecosystem.ts");
    expect(getEnhancedSiteData("https://notfigma.com").relations).toBeUndefined();
    expect(getEnhancedSiteData("https://github.com.evil.com").relations).toBeUndefined();
  });

  it("带 www 的首页仍可命中，子页面不再继承平台关系", async () => {
    const { getEnhancedSiteData } = await import("../src/ecosystem.ts");
    expect(getEnhancedSiteData("https://www.figma.com/").relations).toBeDefined();
    expect(getEnhancedSiteData("https://www.figma.com/file/abc").relations).toBeUndefined();
  });
});
