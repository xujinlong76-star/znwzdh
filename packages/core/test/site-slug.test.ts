/**
 * 站点详情 slug 派生守卫（2026-12-24 SEO slug 化）。
 *
 * 派生顺序：英文名 → 标题 ASCII 品牌段 → 域名品牌段 → 中文名拼音 → site。
 * slug 一旦落库即冻结（改名不重写，见 store site-slug.test.ts），
 * 这里只锁「首次派生」的确定性与可读性。
 */
import { describe, expect, it } from "vitest";
import { siteSlugBase, SITE_SLUG_MAX } from "../src/site-slug.ts";

describe("siteSlugBase", () => {
  it("英文名优先，纯 ASCII slug 化", () => {
    expect(siteSlugBase({ title: "脸书", titleEn: "Facebook", url: "https://www.facebook.com/" })).toBe("facebook");
    expect(siteSlugBase({ title: "X", titleEn: "X", url: "https://x.com/" })).toBe("x");
  });

  it("标题里的 ASCII 品牌段优先于域名（中英混排）", () => {
    expect(siteSlugBase({ title: "ChatGPT 聊天机器人", url: "https://chatgpt.com/" })).toBe("chatgpt");
    expect(siteSlugBase({ title: "Google Gemini", url: "https://gemini.google.com/" })).toBe("google-gemini");
    expect(siteSlugBase({ title: "Notion 笔记", url: "https://www.notion.so/" })).toBe("notion");
  });

  it("功能词中文后缀保留拼音，不抢占裸品牌 slug（2026-12-26 A 方案）", () => {
    // 子产品/功能条目先到也不能占裸品牌：裸 slug 留给标题即品牌本身的条目
    expect(siteSlugBase({ title: "Google 翻译", url: "https://translate.google.com/" })).toBe("google-fanyi");
    expect(siteSlugBase({ title: "Google 文档", url: "https://docs.google.com/" })).toBe("google-wendang");
    expect(siteSlugBase({ title: "DeepL 翻译", url: "https://www.deepl.com/translator" })).toBe("deepl-fanyi");
    expect(siteSlugBase({ title: "Google", url: "https://www.google.com/" })).toBe("google");
    expect(siteSlugBase({ title: "DeepL", url: "https://www.deepl.com/" })).toBe("deepl");
    // 功能词与通用词混排：只剥通用词，功能词拼音保留
    expect(siteSlugBase({ title: "Google 翻译工具", url: "https://translate.google.com/" })).toBe("google-fanyi");
    expect(siteSlugBase({ title: "DeepL 在线翻译", url: "https://www.deepl.com/translator" })).toBe("deepl-fanyi");
    // 显式英文名是权威品牌名，不再拼中文后缀
    expect(
      siteSlugBase({ title: "Google 翻译", titleEn: "Google Translate", url: "https://translate.google.com/" }),
    ).toBe("google-translate");
  });

  it("通用中文描述词剥离，不回归裸品牌（聊天机器人/笔记/官网等）", () => {
    expect(siteSlugBase({ title: "ChatGPT 聊天机器人", url: "https://chatgpt.com/" })).toBe("chatgpt");
    expect(siteSlugBase({ title: "ChatGPT 聊天机器人官网", url: "https://chatgpt.com/" })).toBe("chatgpt");
    expect(siteSlugBase({ title: "Notion 笔记", url: "https://www.notion.so/" })).toBe("notion");
    expect(siteSlugBase({ title: "Notion 笔记软件", url: "https://www.notion.so/" })).toBe("notion");
    // 「笔记本」是实义词不是「笔记」描述词，不得剥成残字
    expect(siteSlugBase({ title: "Surface 笔记本", url: "https://www.microsoft.com/surface" })).toBe(
      "surface-bijiben",
    );
  });

  it("通用词独立成段整段丢弃，品牌+官网拿裸品牌 slug（2026-12-26 复核 ISSUE-1）", () => {
    expect(siteSlugBase({ title: "Notion官网", url: "https://www.notion.so/" })).toBe("notion");
    expect(siteSlugBase({ title: "Notion 官网", url: "https://www.notion.so/" })).toBe("notion");
    expect(siteSlugBase({ title: "Google官方网站", url: "https://www.google.com/" })).toBe("google");
    expect(siteSlugBase({ title: "ChatGPT 免费", url: "https://chatgpt.com/" })).toBe("chatgpt");
    expect(siteSlugBase({ title: "Notion 软件", url: "https://www.notion.so/" })).toBe("notion");
    expect(siteSlugBase({ title: "Google 工具", url: "https://www.google.com/" })).toBe("google");
    expect(siteSlugBase({ title: "DeepL 在线", url: "https://www.deepl.com/" })).toBe("deepl");
    // 通用词独立成段与功能词同现：只丢通用段，功能词保留
    expect(siteSlugBase({ title: "Google 官网 翻译", url: "https://translate.google.com/" })).toBe("google-fanyi");
  });

  it("中文品牌与 ASCII 品牌同形不重复拼；前后缀不吃实义复合词（ISSUE-2）", () => {
    expect(siteSlugBase({ title: "哔哩哔哩 Bilibili", url: "https://www.bilibili.com/" })).toBe("bilibili");
    expect(siteSlugBase({ title: "百度 Baidu 地图", url: "https://map.baidu.com/" })).toBe("baidu-ditu");
    // 工具箱/应用商店是实义复合词，不得被工具/应用剥成残字
    expect(siteSlugBase({ title: "XXX 工具箱", url: "https://xxx.example.com/" })).toBe("xxx-gongjuxiang");
    expect(siteSlugBase({ title: "Microsoft 应用商店", url: "https://apps.microsoft.com/" })).toBe(
      "microsoft-yingyongshangdian",
    );
    // 实义复合词带通用后缀（最高频「功能名+官网」形态）仍不得剥成残字：
    // 内层剥掉尾缀后须复查保护词（2026-12-26 复核 ISSUE-3）
    expect(siteSlugBase({ title: "XXX 工具箱官网", url: "https://xxx.example.com/" })).toBe("xxx-gongjuxiang");
    expect(siteSlugBase({ title: "XXX 工具箱软件", url: "https://xxx.example.com/" })).toBe("xxx-gongjuxiang");
    expect(siteSlugBase({ title: "XXX 工具箱平台", url: "https://xxx.example.com/" })).toBe("xxx-gongjuxiang");
    expect(siteSlugBase({ title: "XXX 工具箱免费", url: "https://xxx.example.com/" })).toBe("xxx-gongjuxiang");
    expect(siteSlugBase({ title: "Microsoft 应用商店官网", url: "https://apps.microsoft.com/" })).toBe(
      "microsoft-yingyongshangdian",
    );
    expect(siteSlugBase({ title: "Microsoft 应用商店软件", url: "https://apps.microsoft.com/" })).toBe(
      "microsoft-yingyongshangdian",
    );
    expect(siteSlugBase({ title: "Microsoft 应用商店免费", url: "https://apps.microsoft.com/" })).toBe(
      "microsoft-yingyongshangdian",
    );
    // 「免费版」整段通用：版只作后缀剥离，版权等实义词不吃
    expect(siteSlugBase({ title: "DeepL 免费版", url: "https://www.deepl.com/" })).toBe("deepl");
    expect(siteSlugBase({ title: "XXX 版权", url: "https://xxx.example.com/" })).toBe("xxx-banquan");
  });

  it("纯中文名走域名品牌段（品牌域名通常即拼音品牌）", () => {
    expect(siteSlugBase({ title: "百度", url: "https://www.baidu.com/" })).toBe("baidu");
    expect(siteSlugBase({ title: "巧手打字通", url: "https://www.laidazi.com/" })).toBe("laidazi");
    expect(siteSlugBase({ title: "哔哩哔哩", url: "https://www.bilibili.com/" })).toBe("bilibili");
    // 单字母 ASCII 碎片（B站）不作 slug，退到域名
    expect(siteSlugBase({ title: "B站", url: "https://www.bilibili.com/" })).toBe("bilibili");
  });

  it("二级后缀与共享托管域名取品牌段，不取平台段", () => {
    expect(siteSlugBase({ title: "某站", url: "https://www.example.com.cn/" })).toBe("example");
    expect(siteSlugBase({ title: "某工具", url: "https://mytool.github.io/" })).toBe("mytool");
    expect(siteSlugBase({ title: "某应用", url: "https://cool-app.vercel.app/" })).toBe("cool-app");
    // 共享托管裸域没有品牌段，退拼音
    expect(siteSlugBase({ title: "语言学习", url: "https://github.io/" })).toBe("yuyanxuexi");
  });

  it("通用域名段 / IP / punycode 跳过，退中文名拼音", () => {
    expect(siteSlugBase({ title: "语言学习", url: "https://app.example.com/" })).toBe("example");
    expect(siteSlugBase({ title: "语言学习", url: "https://192.168.1.1/" })).toBe("yuyanxuexi");
    expect(siteSlugBase({ title: "语言学习", url: "https://xn--fiqs8s.example.com/" })).toBe("example");
    expect(siteSlugBase({ title: "语言学习", url: "not a url" })).toBe("yuyanxuexi");
  });

  it("无可用信号时退 site；超长截断且不以连字符结尾", () => {
    expect(siteSlugBase({ title: "", url: "" })).toBe("site");
    expect(siteSlugBase({})).toBe("site");
    const long = siteSlugBase({ titleEn: "a".repeat(80) + " " + "b".repeat(80), url: "https://example.com/" });
    expect(long.length).toBeLessThanOrEqual(SITE_SLUG_MAX);
    expect(long.endsWith("-")).toBe(false);
  });

  it("派生结果永不长得像 UUID（避免与旧 UUID 路由混淆）", () => {
    const slug = siteSlugBase({
      titleEn: "a50eb973-1234-4abc-8def-0123456789ab",
      url: "https://example.com/",
    });
    expect(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(slug)).toBe(false);
  });
});
