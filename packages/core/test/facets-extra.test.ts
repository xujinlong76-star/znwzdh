/**
 * facets.ts 补充覆盖：getFacetDefinition / getFacetOptionLabel / normalizeFacets。
 * （clampFacetFilter 已有 facet-filter.test.ts 覆盖；此处补齐此前
 *  0 调用的三个导出函数——facets.ts 函数覆盖率仅 12.5%。）
 */
import { describe, expect, it } from "vitest";
import {
  CONTROLLED_FACETS,
  FACET_MISSING_VALUE,
  getFacetDefinition,
  getFacetOptionLabel,
  normalizeFacets,
} from "../src/facets.ts";

describe("getFacetDefinition", () => {
  it("五大内置分面都能查到", () => {
    for (const key of ["pricing", "platform", "form", "language", "scene"]) {
      const def = getFacetDefinition(key);
      expect(def?.key).toBe(key);
      expect(def!.options.length).toBeGreaterThan(0);
    }
  });

  it("键名大小写/空白不敏感；未知键返回 undefined", () => {
    expect(getFacetDefinition(" Pricing ")?.key).toBe("pricing");
    expect(getFacetDefinition("SCENE")?.key).toBe("scene");
    expect(getFacetDefinition("unknown-facet")).toBeUndefined();
    expect(getFacetDefinition("")).toBeUndefined();
  });

  it("CONTROLLED_FACETS 结构稳定：pricing 为单选，其余多选", () => {
    expect(CONTROLLED_FACETS.map((f) => f.key)).toEqual([
      "pricing",
      "platform",
      "form",
      "language",
      "scene",
      "feature",
      "access",
    ]);
    expect(CONTROLLED_FACETS.find((f) => f.key === "pricing")!.multiselect).toBe(false);
    expect(CONTROLLED_FACETS.find((f) => f.key === "platform")!.multiselect).toBe(true);
  });
});

describe("getFacetOptionLabel", () => {
  it("已知分面+已知值返回中文标签", () => {
    expect(getFacetOptionLabel("pricing", "free")).toBe("完全免费");
    expect(getFacetOptionLabel("pricing", "open_source")).toBe("开源免费");
    expect(getFacetOptionLabel("platform", "ios")).toBe("iOS / iPadOS");
    expect(getFacetOptionLabel("scene", "dev")).toBe("开发编程");
    expect(getFacetOptionLabel("form", "saas")).toBe("在线 SaaS");
    expect(getFacetOptionLabel("language", "zh")).toBe("中文友好");
  });

  it("值大小写/空白不敏感；未知分面或未知值原样返回", () => {
    expect(getFacetOptionLabel(" pricing ", " FREE ")).toBe("完全免费");
    expect(getFacetOptionLabel("nope", "free")).toBe("free");
    expect(getFacetOptionLabel("pricing", "mystery")).toBe("mystery");
  });

  it("A-13：未标注哨兵在任意分面都显示为「未标注」", () => {
    expect(getFacetOptionLabel("platform", FACET_MISSING_VALUE)).toBe("未标注");
    expect(getFacetOptionLabel("pricing", "unknown")).toBe("未标注");
  });
});

describe("normalizeFacets", () => {
  it("键值归一化：小写、去空白、去重、过滤空值", () => {
    expect(normalizeFacets({ Pricing: ["Free", " free ", "", "FREEMIUM", "free"] })).toEqual({
      pricing: ["free", "freemium"],
    });
    expect(normalizeFacets({ scene: "Dev" })).toEqual({ scene: ["dev"] });
  });

  it("非字符串/非数组值被丢弃；空键被跳过；非对象输入返回空对象", () => {
    expect(normalizeFacets({ pricing: 123, platform: null, form: true, scene: {} })).toEqual({});
    expect(normalizeFacets({ "   ": ["x"], pricing: ["free"] })).toEqual({ pricing: ["free"] });
    expect(normalizeFacets(null)).toEqual({});
    expect(normalizeFacets(undefined)).toEqual({});
    expect(normalizeFacets("pricing")).toEqual({});
    expect(normalizeFacets([])).toEqual({});
  });

  it("A-13：写入归一化剥离未标注哨兵（缺失由无行表达，不落库）", () => {
    expect(
      normalizeFacets({
        pricing: [FACET_MISSING_VALUE, "free"],
        platform: [FACET_MISSING_VALUE],
        scene: ["unknown"],
      }),
    ).toEqual({ pricing: ["free"], scene: ["unknown"] });
  });

  it("fallbackWorkspaces：scene 未传入时注入，已传入时不覆盖", () => {
    expect(normalizeFacets({}, ["Dev", " Design ", "dev", ""])).toEqual({ scene: ["dev", "design"] });
    expect(normalizeFacets({ scene: ["ai"] }, ["dev"])).toEqual({ scene: ["ai"] });
    expect(normalizeFacets({}, [])).toEqual({});
    expect(normalizeFacets({}, ["  ", ""])).toEqual({});
    expect(normalizeFacets({ pricing: ["free"] }, null)).toEqual({ pricing: ["free"] });
  });
});

describe("分面推导（A15 强信号）", () => {
  it("language：中文站名/.cn/中文标签 → zh，弱信号不猜", async () => {
    const { deriveLanguageFacets } = await import("../src/facets.ts");
    expect(deriveLanguageFacets({ url: "https://example.com", title: "58q8导航" })).toEqual(["zh"]);
    expect(deriveLanguageFacets({ url: "https://tool.example.cn", title: "Tool" })).toEqual(["zh"]);
    expect(deriveLanguageFacets({ url: "https://example.com", title: "Tool", tags: ["汉化"] })).toEqual(["zh"]);
    expect(deriveLanguageFacets({ url: "https://example.com", title: "Tool", tags: ["English"] })).toEqual(["en"]);
    expect(deriveLanguageFacets({ url: "https://example.com", title: "Tool", tags: ["多语言", "中文"] })).toEqual(["zh", "multilingual"]);
    // 英文站名 + 无标签：不猜 en（界面语言无证据）
    expect(deriveLanguageFacets({ url: "https://example.com", title: "Tool" })).toEqual([]);
  });

  it("form：只认标签明示，开源/在线弱信号不作数", async () => {
    const { deriveFormFacets } = await import("../src/facets.ts");
    expect(deriveFormFacets({ url: "https://x.dev", tags: ["CLI"] })).toEqual(["cli"]);
    expect(deriveFormFacets({ url: "https://x.dev", tags: ["API", "自托管"] })).toEqual(["api", "self_hosted"]);
    expect(deriveFormFacets({ url: "https://x.dev", tags: ["开源", "在线"] })).toEqual([]);
    expect(deriveFormFacets({ url: "https://x.dev" })).toEqual([]);
  });

  it("scene：按一级类目 slug 映射，无对应场景留空", async () => {
    const { deriveSceneFacet } = await import("../src/facets.ts");
    expect(deriveSceneFacet("ai-tools")).toEqual(["ai"]);
    expect(deriveSceneFacet("backend-cloud")).toEqual(["ops"]);
    expect(deriveSceneFacet("frontend-development")).toEqual(["dev"]);
    expect(deriveSceneFacet("learning-growth")).toEqual([]);
    expect(deriveSceneFacet("constructor")).toEqual([]);
    expect(deriveSceneFacet(null)).toEqual([]);
  });
});

/**
 * facet 契约冻结（William 2026-12-18 拍板）：feature / access 两键进 BuiltinFacetKey
 * 与 CONTROLLED_FACETS，5 条英文 label 补中文名。仅契约定义，不含 migration/前端。
 */
describe("契约冻结：feature / access 两维分面", () => {
  it("feature / access 可通过 getFacetDefinition 查到，label 为中文", () => {
    const feature = getFacetDefinition("feature");
    const access = getFacetDefinition("access");
    expect(feature?.key).toBe("feature");
    expect(feature?.label).toBe("常见特性");
    expect(feature?.labelEn).toBeTruthy();
    expect(feature?.description).toBeTruthy();
    expect(access?.key).toBe("access");
    expect(access?.label).toBe("网络可达");
    expect(access?.labelEn).toBeTruthy();
    expect(access?.description).toBeTruthy();
  });

  it("feature.no_login / access.cn_direct / access.proxy_required 三值中文 label 正确", () => {
    expect(getFacetOptionLabel("feature", "no_login")).toBe("免注册");
    expect(getFacetOptionLabel("access", "cn_direct")).toBe("国内直连");
    expect(getFacetOptionLabel("access", "proxy_required")).toBe("需代理");
  });

  it("两维 option 的 labelEn / description 齐全（按现有风格）", () => {
    const feature = getFacetDefinition("feature")!;
    const access = getFacetDefinition("access")!;
    for (const opt of [...feature.options, ...access.options]) {
      expect(opt.labelEn, opt.value + " 缺 labelEn").toBeTruthy();
      expect(opt.description, opt.value + " 缺 description").toBeTruthy();
    }
  });
});

/**
 * feature/no_login 免注册推导（5394 核查 + 5396 备稿，2026-12-26 实施）：
 * 此前 feature 轴无自动标注来源、筛选恒空。守卫先红：基底无
 * deriveFeatureFacets 且 navigation 全量命中 0 站，断言 6 站必红。
 * 判据只认文案明示强信号 + 限定语/浏览交易两类否决，不为凑覆盖放宽。
 */
describe("deriveFeatureFacets 免注册强信号", () => {
  it("文案明示 → no_login（hover/description/英文短语/标签精确词）", async () => {
    const { deriveFeatureFacets } = await import("../src/facets.ts");
    expect(deriveFeatureFacets({ url: "https://x.dev", hoverDescription: "完全免费开放，无需注册即可阅读，部分提供中文" })).toEqual(["no_login"]);
    expect(deriveFeatureFacets({ url: "https://x.dev", description: "免费免登录即可生成" })).toEqual(["no_login"]);
    expect(deriveFeatureFacets({ url: "https://x.dev", description: "No sign-up required to use" })).toEqual(["no_login"]);
    expect(deriveFeatureFacets({ url: "https://x.dev", tags: ["免注册"] })).toEqual(["no_login"]);
    // 子功能门槛不否决核心功能免注册（维基/百度型）
    expect(deriveFeatureFacets({ url: "https://x.dev", hoverDescription: "阅读无需注册，编辑条目建议注册账号" })).toEqual(["no_login"]);
    expect(deriveFeatureFacets({ url: "https://x.dev", hoverDescription: "打开即可搜索，无需注册；发帖互动需登录账号" })).toEqual(["no_login"]);
  });

  it("限定语/浏览交易否决与弱信号不标", async () => {
    const { deriveFeatureFacets } = await import("../src/facets.ts");
    // Adobe Express 型：部分免登录不等于核心功能免注册
    expect(deriveFeatureFacets({ url: "https://x.dev", description: "首次使用免登录，多次使用后可能需登录" })).toEqual([]);
    // 电商型：浏览免登录、下单需注册，交易才是核心功能
    expect(deriveFeatureFacets({ url: "https://x.dev", hoverDescription: "浏览商品无需登录，下单需注册账号并绑定支付方式" })).toEqual([]);
    // 词序负例：免费注册/注册免费不是免注册
    expect(deriveFeatureFacets({ url: "https://x.dev", description: "免费注册即可使用" })).toEqual([]);
    expect(deriveFeatureFacets({ url: "https://x.dev", description: "注册免费，立即体验" })).toEqual([]);
    expect(deriveFeatureFacets({ url: "https://x.dev", description: "一款工具", tags: ["免费", "开源"] })).toEqual([]);
    expect(deriveFeatureFacets({ url: "https://x.dev" })).toEqual([]);
  });

  it("数据级守卫：navigation 全量命中恰 6 站，Adobe 与三家电商不在集内", async () => {
    const { deriveFeatureFacets } = await import("../src/facets.ts");
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const navPath = fileURLToPath(new URL("../../../apps/web-overlay/src/navsphere/content/navigation.json", import.meta.url));
    const nav = JSON.parse(readFileSync(navPath, "utf8")) as {
      navigationItems: Array<{
        subCategories: Array<{
          items: Array<{ title: string; href: string; description?: string; hoverDescription?: string; tags?: string[] }>;
        }>;
      }>;
    };
    const sites = nav.navigationItems.flatMap((c) => c.subCategories.flatMap((s) => s.items));
    const hits = sites
      .filter((s) => deriveFeatureFacets({ url: s.href, description: s.description, hoverDescription: s.hoverDescription, tags: s.tags }).length > 0)
      .map((s) => s.title)
      .sort();
    // 名单变更必须在 PR 附文案证据（编辑核实后写明示文案），不许只改数字
    expect(hits).toEqual(["MDN Web Docs", "Melolo", "Project Gutenberg", "凹凸工坊", "百度搜索", "维基百科"].sort());
    for (const excluded of ["Adobe Express", "淘宝", "拼多多", "唯品会"]) {
      expect(hits).not.toContain(excluded);
    }
  });
});
