import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { collectDramaSites } from "../src/lib/drama-sites";
import {
  DRAMA_FEATURED_MAX,
  featuredDramaKey,
  loadDramaFeatured,
  parseDramaFeatured,
} from "../src/lib/drama-featured";
import { dramaKeyFor } from "../src/lib/watchlist";
import baselineNavigation from "../src/navsphere/content/navigation.json";

const goodEntry = {
  title: "示例剧",
  platformSiteId: "nav-557388e01d50",
  platformTitle: "红果短剧",
  url: "https://example.com/drama",
  linkNote: "剧目页",
  episodesKnown: 10,
  totalEpisodes: null,
  check: { kind: "none", reason: "示例：剧目页不含集数" },
};

describe("parseDramaFeatured", () => {
  it("收有效行、跳过坏行并计数", () => {
    const bad = [
      { ...goodEntry, title: "" },
      { ...goodEntry, url: "not-a-url" },
      { ...goodEntry, linkNote: "正片" },
      { ...goodEntry, check: { kind: "none" } },
      { ...goodEntry, check: { kind: "ranking" } },
      { ...goodEntry, episodesKnown: 20, totalEpisodes: 10 },
      { ...goodEntry, check: { kind: "bogus", url: "https://example.com" } },
    ];
    const { dramas, skipped } = parseDramaFeatured({
      version: 1,
      updatedAt: "2026-11-12",
      dramas: [goodEntry, ...bad],
    });
    expect(dramas).toHaveLength(1);
    expect(dramas[0].title).toBe("示例剧");
    expect(skipped).toBe(7);
  });

  it("首屏最多 18 部，顶层损坏时返回空列表", () => {
    const many = Array.from({ length: DRAMA_FEATURED_MAX + 1 }, (_, i) => ({
      ...goodEntry,
      title: `示例剧 ${i + 1}`,
    }));
    expect(parseDramaFeatured({ dramas: many }).dramas).toHaveLength(
      DRAMA_FEATURED_MAX,
    );
    expect(parseDramaFeatured(null)).toEqual({ dramas: [], skipped: 0 });
    expect(parseDramaFeatured({})).toEqual({ dramas: [], skipped: 0 });
  });

  it("剧目键与追剧清单同一把键", () => {
    const { dramas } = parseDramaFeatured({ dramas: [goodEntry] });
    expect(featuredDramaKey(dramas[0])).toBe(
      dramaKeyFor("nav-557388e01d50", "示例剧"),
    );
  });
});

describe("loadDramaFeatured", () => {
  it("随仓库发布的剧目文件能校验通过", () => {
    const { dramas, skipped } = loadDramaFeatured();
    expect(skipped).toBe(0);
    expect(dramas).toHaveLength(DRAMA_FEATURED_MAX);
    const kinds = new Map<string, number>();
    for (const d of dramas) kinds.set(d.check.kind, (kinds.get(d.check.kind) ?? 0) + 1);
    // 2026-11-14：3 部快手剧已跌出榜单，冻结的榜单页只会报旧集数，
    // 检查全部停查（ranking 归零）；回归 guard 见 apps/api/test/drama-check.test.ts。
    // 2026-11-15：其中 2 部改走综艺迷作品页（zongyimi-subject）恢复检查，
    // 第 2 批白月光（作品页实抓：总集数 70 集、资料更新 2026-11-13）同法接入，
    // 第 2 批后 3 部（丑小鸭 S5 260 集 / 聚宝仙盆 S15 300 集 / 漂亮的恶意 32 集）同法接入，
    // 2026-11-15：新增 2 部已完结（和离 S2 521 集、满院亲戚 S6 272 集），
    // 无新集可等故停查；18 部精选剧可查 6 部，仍停查 12 部
    // （含考上清北资料停更暂缓，另 4 部新剧综艺迷暂无本季作品页）。
    expect(kinds.get("ranking") ?? 0).toBe(0);
    expect(kinds.get("zongyimi-subject") ?? 0).toBe(6);
    expect(kinds.get('none')).toBe(12);
    for (const d of dramas) {
      if (d.check.kind !== "zongyimi-subject") continue;
      expect(d.check.url).toMatch(/^https:\/\/www\.zongyimi\.com\/drama\/subject\/\d+\/$/);
    }
    const titles = dramas.map((d) => d.title);
    expect(titles).toContain('悍妻当家，靠美食扶起一家软骨头');
    expect(titles.some((t) => t.includes('念记老卤'))).toBe(false);
    const hanqi = dramas.find((d) => d.title.includes('悍妻当家'));
    expect(hanqi?.episodesKnown).toBe(177);
    expect(hanqi?.totalEpisodes).toBe(177);
    expect(hanqi?.platformSiteId).toBe('nav-557388e01d50');
    for (const drama of dramas) {
      expect(drama.url).toMatch(/^https:\/\//);
      if (drama.check.kind !== "none") {
        expect(drama.check.url).toMatch(/^https:\/\//);
      } else {
        expect(drama.check.reason).toBeTruthy();
      }
    }
  });

  it("每部剧的 platformSiteId 都在导航库里、平台名与站点名一致", () => {
    // 回归守卫：曾有 4 部快手剧把 id 少写一个字母（nav-536bfaba406），
    // 导致 App-only 徽标丢失、追剧清单去重分裂、新集检查收不到通知。
    const siteTitles = new Map<string, string>();
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) {
        for (const item of node) walk(item);
        return;
      }
      if (node && typeof node === "object") {
        const rec = node as Record<string, unknown>;
        if (typeof rec.id === "string" && typeof rec.title === "string") {
          siteTitles.set(rec.id, rec.title);
        }
        for (const value of Object.values(rec)) walk(value);
      }
    };
    walk(baselineNavigation.navigationItems);
    const { dramas } = loadDramaFeatured();
    expect(dramas.length).toBeGreaterThan(0);
    for (const drama of dramas) {
      expect(siteTitles.has(drama.platformSiteId)).toBe(true);
      expect(siteTitles.get(drama.platformSiteId)).toBe(drama.platformTitle);
    }
  });
});
describe("drama page structure", () => {
  // 2026-11-19 修复 U-247：U-08 补站 11 站中的 3 家免费短剧平台
  // （ShortMax/GoodShort/NetShort）进入「短剧 > 免费短剧」子分类，
  // collectDramaSites 按分类摊平后平台区 12→15 条，App-only 仍 7 家。
  // 2026-11-20 修复 U-251：500f3cf4 补 FlexTV/MoboReels 2 站进
  // 「免费短剧」，平台区 15→17 条，App-only 仍 7 家（断言未同步致
  // 分片 1/3 红，见 evolution-round-2026-11-20-0422-research-a.md）。
  // 2026-11-20 修复 U-252：补 Melolo 1 站进「免费短剧」，
  // 平台区 17→18 条，App-only 仍 7 家。
  // 2026-11-26 P0 A 线：新增「创作者分发与变现」二级 4 站
  // （爱奇艺号/优酷内容合作平台/抖音创作者中心/快手创作者服务平台），
  // 平台区 18→22 条，App-only 仍 7 家。4 站为创作者后台（分发与变现），
  // 排在短剧类目末位，首页影院前 8 条（免费短剧）不受影响。
  // 2026-11-30 E 线 R7 改写：短剧重构 P1-1 补微信短剧 1 站进
  // 「短剧 > 平台短剧」（https://channels.weixin.qq.com/），
  // 平台区 22→23 条；微信短剧文案写“短剧需在微信 App 内观看”，
  // App-only 7→8 家（实测：抖音/快手/爱奇艺/腾讯视频/优酷/芒果TV/
  // 央视频/微信短剧）。
  it("平台区收满 23 条，8 家 App-only 文案写了需在 App 内观看", () => {
    const sites = collectDramaSites(baselineNavigation.navigationItems);
    expect(sites).toHaveLength(23);
    const appOnly = sites.filter((s) =>
      (s.description ?? "").includes("需在") &&
      (s.description ?? "").includes("App 内观看"),
    );
    expect(appOnly).toHaveLength(8);
    for (const site of sites) {
      expect(site.href).toMatch(/^https:\/\//);
    }
  });

  it("专区页是服务端组件取数 + 客户端岛（缓存分档已随 Cache Components 移交数据层）", () => {
    const page = readFileSync(
      fileURLToPath(new URL("../src/app/drama/page.tsx", import.meta.url)),
      "utf-8",
    );
    // Cache Components 试点后段级 revalidate 已移除（page.tsx 头注释），不再钉该字面量；
    // 缓存口径由数据层（hubGet Data Cache / use cache）承担。
    expect(page).toContain("collectDramaSites");
    // 2026-11-30 E 线 R7 改写：短剧重构 P2-4 专区页改走统一 JSON——
    // 剧目/榜单/日历区由客户端岛经 useDramaData 拉 BFF 的 /api/hub/drama/unified，
    // featured.json 不再是页面数据源；loadDramaFeatured 只剩 lib 层单测入口，
    // 页面不得再引用。统一端点字面量钉在真正发请求的 hook 文件里，不钉页面注释。
    const dramaDataHook = readFileSync(
      fileURLToPath(new URL("../src/hooks/useDramaData.ts", import.meta.url)),
      "utf-8",
    );
    expect(dramaDataHook).toContain('"/api/hub/drama/unified"');
    expect(page).not.toContain("loadDramaFeatured");
    expect(page).toContain("DramaContentLazy");
    expect(page).toContain("getFileContent");
  });

  it("footer、sitemap、影院入口都指向 /drama", () => {
    const read = (rel: string) =>
      readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf-8");
    expect(read("../src/components/footer.tsx")).toContain('href="/drama"');
    expect(read("../src/lib/seo/sitemap-entries.ts")).toContain("/drama");
    expect(read("../src/components/home-drama-cinema.tsx")).toContain(
      'href="/drama"',
    );
  });

  it("关注按钮预填剧名、剧目区挂关注按钮", () => {
    const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf-8");
    const button = read("../src/components/watchlist-add-button.tsx");
    expect(button).toContain("defaultTitle");
    expect(button).toContain("useState(defaultTitle ?? '')");
    const content = read("../src/components/drama-content.tsx");
    expect(content).toContain("WatchlistAddButton");
    expect(content).toContain("defaultTitle={drama.title}");
    // 2026-11-30 E 线 R7 改写：短剧重构 P1-7 退役 featuredDramaKey——
    // 追剧按钮改传统一 JSON 的 drama.id（dr_ 哈希）作键
    // （drama-content.tsx:209/215 dramaId={drama.id}），defaultTitle
    // 预填剧名不变；旧键名不得再出现，改钉新键不断言旧名。
    expect(content).toContain("dramaId={drama.id}");
    expect(content).not.toContain("featuredDramaKey");
  });
});
