/**
 * language 人工核实覆盖表守卫（2026-12-26，线5399/5475/5481）：
 * 站名 CJK 强信号把 5 个英文站误判 zh（括号注原名/「国际版」/「官方文档」/
 * 「搜索」等编辑后缀含汉字），覆盖表定版 en、整表替换不合并。
 * 钉死：A 档 5 站真输入判 en（旧代码无第二参全判 zh，先红标的）；
 * 覆盖优先不合并；键归一与 path 敏感；覆盖表键在 navigation.json
 * 恰命中 1 站（孤儿守卫）；数据卫生；B/C 已定 3 键入表（线5574/5590）、
 * 未定 5 键（Python/速卖通/Shopee/亚马逊/滴滴）隔离不在表内；
 * 真中文站带真覆盖表仍含 zh 不误伤。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { deriveLanguageFacets, lookupLanguageOverride, type LanguageOverrides } from "../src/facets.ts";
import { pricingOverrideKey } from "../src/pricing.ts";

/** 测试自己读覆盖表（core 零 IO，覆盖表由调用方注入，测试文件可用 node:fs）。 */
const LANGUAGE_OVERRIDES = JSON.parse(
  readFileSync(fileURLToPath(new URL("../src/language-overrides.json", import.meta.url)), "utf8"),
) as LanguageOverrides;

/** A 档 5 站 navigation.json 真实 title/href/tags（2026-12-26 实读）。 */
const A_TIER = [
  { url: "https://arena.ai/", title: "Arena（原 LMArena）", tags: ["免费", "模型评测"] },
  { url: "https://leetcode.com", title: "LeetCode国际版", tags: ["免费额度", "算法刷题", "外企面试"] },
  { url: "https://docs.oracle.com/en/java/javase/", title: "Java 官方文档", tags: ["免费", "支持 API", "Java"] },
  { url: "https://go.dev/doc/", title: "Go 官方文档", tags: ["免费", "Go", "文档"] },
  { url: "https://datatracker.ietf.org/", title: "IETF RFC 搜索", tags: ["免费", "网络协议", "RFC"] },
];

describe("language 覆盖表 A 档 5 站", () => {
  it("真输入 + 真覆盖表 → en；不带覆盖表规则仍误判 zh（旧错签名）", () => {
    for (const site of A_TIER) {
      expect(deriveLanguageFacets(site, LANGUAGE_OVERRIDES), site.url).toEqual(["en"]);
      expect(deriveLanguageFacets(site), site.url).toEqual(["zh"]);
    }
  });

  it("覆盖优先且不合并：命中站即使标签明示中文也只回定版值", () => {
    expect(
      deriveLanguageFacets(
        { url: "https://leetcode.com", title: "LeetCode国际版", tags: ["中文", "多语言"] },
        LANGUAGE_OVERRIDES,
      ),
    ).toEqual(["en"]);
  });

  it("未命中站规则不变（与 facets-extra 现断言同口径）", () => {
    expect(deriveLanguageFacets({ url: "https://example.com", title: "58q8导航" }, LANGUAGE_OVERRIDES)).toEqual(["zh"]);
    expect(
      deriveLanguageFacets({ url: "https://example.com", title: "Tool", tags: ["English"] }, LANGUAGE_OVERRIDES),
    ).toEqual(["en"]);
    expect(
      deriveLanguageFacets({ url: "https://example.com", title: "Tool", tags: ["多语言", "中文"] }, LANGUAGE_OVERRIDES),
    ).toEqual(["zh", "multilingual"]);
    expect(deriveLanguageFacets({ url: "https://example.com", title: "Tool" }, LANGUAGE_OVERRIDES)).toEqual([]);
  });

  it("键归一（www./尾斜杠/host 大写）命中，path 敏感不误伤中文版", () => {
    expect(lookupLanguageOverride("https://www.arena.ai/", LANGUAGE_OVERRIDES)?.language).toEqual(["en"]);
    expect(lookupLanguageOverride("https://ARENA.AI", LANGUAGE_OVERRIDES)?.language).toEqual(["en"]);
    expect(lookupLanguageOverride("https://go.dev/doc/", LANGUAGE_OVERRIDES)?.language).toEqual(["en"]);
    // 同 host/近 host 中文版不命中：leetcode.cn 中文站、Oracle 假想中文版路径
    expect(lookupLanguageOverride("https://leetcode.cn", LANGUAGE_OVERRIDES)).toBeNull();
    expect(lookupLanguageOverride("https://docs.oracle.com/zh-cn/java/javase/", LANGUAGE_OVERRIDES)).toBeNull();
    expect(lookupLanguageOverride("not a url", LANGUAGE_OVERRIDES)).toBeNull();
  });
});

describe("language 覆盖表 B/C 确定档 3 站（线5574/5590）", () => {
  it("真输入 + 真覆盖表 → 定版值；不带覆盖表规则仍误判 zh（旧错签名，先红标的）", () => {
    const bc = [
      { url: "https://www.w3.org/standards/", title: "W3C 标准", tags: ["免费", "Web标准", "HTML"], want: ["multilingual"] },
      { url: "https://www.iso.org/standards.html", title: "ISO/IEC 标准", tags: ["国际标准", "ISO", "规范"], want: ["en"] },
      { url: "https://www.wikipedia.org/", title: "Wikipedia（维基百科）", tags: ["免费", "百科"], want: ["multilingual"] },
    ];
    for (const site of bc) {
      expect(deriveLanguageFacets(site, LANGUAGE_OVERRIDES), site.url).toEqual(site.want);
      expect(deriveLanguageFacets(site), site.url).toEqual(["zh"]);
    }
    // path/host 敏感：中文版不被门户/英文版覆盖误伤
    expect(lookupLanguageOverride("https://zh.wikipedia.org", LANGUAGE_OVERRIDES)).toBeNull();
    expect(lookupLanguageOverride("https://www.w3.org/zh-hans/", LANGUAGE_OVERRIDES)).toBeNull();
  });
});

describe("language 覆盖表数据卫生与隔离", () => {
  it("每条 evidence/title 非空，language 非空、值合法、无重复", () => {
    for (const [key, entry] of Object.entries(LANGUAGE_OVERRIDES)) {
      expect(entry.evidence.trim().length, key).toBeGreaterThan(0);
      expect(entry.title?.trim().length, key).toBeGreaterThan(0);
      expect(entry.language.length, key).toBeGreaterThan(0);
      expect(new Set(entry.language).size, key).toBe(entry.language.length);
      for (const v of entry.language) expect(["zh", "en", "multilingual"], key).toContain(v);
    }
  });

  it("孤儿守卫：覆盖表每键在 navigation.json 中恰命中 1 站", () => {
    const nav = JSON.parse(
      readFileSync(
        fileURLToPath(new URL("../../../apps/web-overlay/src/navsphere/content/navigation.json", import.meta.url)),
        "utf8",
      ),
    ) as unknown;
    const hrefs: string[] = [];
    const walk = (x: unknown): void => {
      if (Array.isArray(x)) {
        for (const v of x) walk(v);
      } else if (x && typeof x === "object") {
        const rec = x as Record<string, unknown>;
        if (typeof rec.href === "string" && typeof rec.title === "string") hrefs.push(rec.href);
        for (const v of Object.values(rec)) walk(v);
      }
    };
    walk(nav);
    const counts = new Map<string, number>();
    for (const href of hrefs) {
      const key = pricingOverrideKey(href);
      if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    for (const key of Object.keys(LANGUAGE_OVERRIDES)) {
      expect(counts.get(key), key).toBe(1);
    }
  });

  it("未定档隔离：Python/速卖通/Shopee/亚马逊/滴滴 5 键不在覆盖表中", () => {
    // 线5574 判据备稿、线5590 patch 备稿：W3C/ISO/Wikipedia 已定版入表；
    // 其余 4 站+滴滴改标/改链未定（证据冲突或语义取舍，不预选），
    // 定版单合入时逐键同步改此断言并注明原因；防顺手扩围。
    for (const key of [
      "docs.python.org/3",
      "aliexpress.com",
      "shopee.com",
      "amazon.com",
      "didiglobal.com",
    ]) {
      expect(LANGUAGE_OVERRIDES[key], key).toBeUndefined();
    }
  });

  it("真中文站带真覆盖表仍含 zh，不误伤", () => {
    const realZh = [
      { url: "https://csdiy.wiki", title: "CS自学指南", tags: ["开源", "路线图", "自学"] },
      { url: "https://www.icourse163.org", title: "中国大学MOOC", tags: ["免费", "高校", "MOOC"] },
      { url: "https://zhidao.baidu.com", title: "百度知道", tags: ["免费", "问答", "社区"] },
      { url: "https://zh.wikipedia.org", title: "维基百科", tags: ["免费", "知识", "百科"] },
    ];
    for (const site of realZh) {
      expect(deriveLanguageFacets(site, LANGUAGE_OVERRIDES), site.url).toContain("zh");
    }
  });
});
