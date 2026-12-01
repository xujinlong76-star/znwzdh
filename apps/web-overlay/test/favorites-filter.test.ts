/**
 * 「我的收藏」的本地筛选。
 *
 * 真实痛点（改动前）：收藏页把 localStorage 里的收藏**一次性全部铺开**，
 * 没有任何筛选或搜索入口。收藏十几个还看得过来，攒到几十上百个之后，
 * 想找某一个只能靠眼睛在网格里扫 —— 而这一页恰恰是「只想快速点开某个站」的场景。
 *
 * 这里锁三件事：
 *   1. 匹配规则（多词 AND、跨字段、不区分大小写、中文子串）；
 *   2. 空关键词的行为（不过滤 + **引用不变**，别让下游白重渲染）；
 *   3. 接线与诚实：网格渲染筛选结果；「筛选没命中」绝不能显示成「还没有收藏」。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  describeFavoritesFilter,
  favoriteFilterEmptyMessage,
  filterByTriage,
  filterFavorites,
  matchesFavoriteQuery,
  parseFavoriteQuery,
} from "../src/lib/favorites-filter";

const HERE = dirname(fileURLToPath(import.meta.url));

/** 定位并读取 overlay 里的文件；镜像副本（apps/web/test）不会被误当成源 */
function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel + "（候选：" + candidates.join(" | ") + "）");
  return readFileSync(hit, "utf8");
}

const GITHUB = { title: "GitHub", href: "https://github.com", description: "代码托管" };
const REACT = { title: "React 文档", href: "https://react.dev", description: "前端框架" };
const ZW = { title: "中文工具箱", href: "https://example.com/cn", description: "离线优先的排版工具" };

describe("parseFavoriteQuery：把输入拆成可预测的检索词", () => {
  it("空 / 纯空白 → 没有词（= 不过滤）", () => {
    expect(parseFavoriteQuery("")).toEqual([]);
    expect(parseFavoriteQuery("   ")).toEqual([]);
    expect(parseFavoriteQuery("\t\n ")).toEqual([]);
    // 运行时可能收到 undefined（例如上游把字段漏了），不能因此崩掉整页筛选
    expect(parseFavoriteQuery(undefined as unknown as string)).toEqual([]);
  });

  it("按空白拆分、转小写、去重、丢空串", () => {
    expect(parseFavoriteQuery("GitHub  React")).toEqual(["github", "react"]);
    expect(parseFavoriteQuery("  github   GITHUB ")).toEqual(["github"]);
    expect(parseFavoriteQuery("a\tb\nc")).toEqual(["a", "b", "c"]);
  });
});

describe("matchesFavoriteQuery：命中范围与大小写", () => {
  it("标题不区分大小写；中文按子串", () => {
    expect(matchesFavoriteQuery(GITHUB, "github")).toBe(true);
    expect(matchesFavoriteQuery(GITHUB, "GITHUB")).toBe(true);
    expect(matchesFavoriteQuery(ZW, "工具箱")).toBe(true);
  });

  it("链接与描述也参与匹配（用户常常直接粘一段域名）", () => {
    expect(matchesFavoriteQuery(GITHUB, "github.com")).toBe(true);
    expect(matchesFavoriteQuery(REACT, "前端框架")).toBe(true);
    expect(matchesFavoriteQuery(REACT, "vue")).toBe(false);
  });

  it("多个词是 AND，且可以跨字段命中", () => {
    // 「github」在标题，「代码托管」在描述
    expect(matchesFavoriteQuery(GITHUB, "github 代码")).toBe(true);
    expect(matchesFavoriteQuery(GITHUB, "github vue")).toBe(false);
  });

  it("快捷链接前缀进索引：搜 gh / !gh 能找回挂了模板的收藏", () => {
    const withQuicklink = { ...GITHUB, quickPrefix: "gh" };
    expect(matchesFavoriteQuery(withQuicklink, "gh")).toBe(true);
    expect(matchesFavoriteQuery(withQuicklink, "!gh")).toBe(true);
    expect(matchesFavoriteQuery(withQuicklink, "githb")).toBe(false);
    expect(matchesFavoriteQuery(GITHUB, "!gh")).toBe(false);
  });

  it("空关键词视为全命中（不能把整页收藏藏起来）", () => {
    expect(matchesFavoriteQuery(GITHUB, "")).toBe(true);
    expect(matchesFavoriteQuery(GITHUB, "   ")).toBe(true);
  });
});

describe("filterFavorites：顺序、引用与不可变性", () => {
  const items = [GITHUB, REACT, ZW];

  it("保序返回命中的子集", () => {
    expect(filterFavorites(items, "github").map((i) => i.title)).toEqual(["GitHub"]);
    expect(filterFavorites(items, "react 文档").map((i) => i.title)).toEqual(["React 文档"]);
  });

  it("全部命中时也返回原数组引用（避免无谓重渲染）", () => {
    // 't' 在三项里都出现（github / react / https）
    expect(filterFavorites(items, "t")).toBe(items);
  });

  it("没有命中 → 空数组；原数组不被修改", () => {
    expect(filterFavorites(items, "不存在的关键词")).toEqual([]);
    expect(items).toHaveLength(3);
  });
});

describe("文案：让用户知道是「被筛掉了」而不是「丢了」", () => {
  it("没有关键词时不显示任何计数", () => {
    expect(describeFavoritesFilter(3, 3, "")).toBeNull();
    expect(describeFavoritesFilter(0, 3, "   ")).toBeNull();
  });

  it("有关键词时同时给出命中数与总数", () => {
    expect(describeFavoritesFilter(1, 12, "github")).toBe("匹配 1 / 12 个收藏");
    expect(describeFavoritesFilter(0, 12, "github")).toBe("匹配 0 / 12 个收藏");
  });

  it("无结果提示带上用户输入的关键词（并去掉首尾空白）", () => {
    expect(favoriteFilterEmptyMessage("  github  ")).toBe("没有收藏匹配「github」");
    expect(favoriteFilterEmptyMessage("")).toBe("没有收藏匹配当前条件");
  });
});

describe("源码守卫：筛选真的接在页面上，且两种「空」不混淆", () => {
  // P1-1 分层：纯函数行为在上面；这里只锁「页面确实把筛选接进了渲染链」。
  // 「筛选没命中」的渲染文案由 e2e/user-center.spec.ts 断言，源码里不再重复。
  it("网格渲染的是筛选结果（再叠加收藏夹过滤），不是全量收藏", () => {
    const src = overlaySource("src/app/favorites/page.tsx");
    const gridAt = src.indexOf("min-[1536px]:grid-cols-5");
    expect(gridAt).toBeGreaterThan(-1);
    const grid = src.slice(gridAt, gridAt + 400);
    // 第二批在筛选结果之上叠加了收藏夹过滤（visibleFavorites），第三批再按
    // visibleCount 渐进渲染（renderedFavorites）——但绝不能直接用全量 items
    expect(grid).toContain("renderedFavorites.map(");
    expect(grid).not.toContain("favorites.items.map(");
    // 渐进渲染必须是可见集合的切片，不能绕开筛选/收藏夹过滤；
    // 冬眠分区后切片对象是 awakeFavorites——partitionFavorites(visibleFavorites)
    // 的清醒半区，冬眠半区另在折叠区渲染，同样不绕开筛选。
    expect(src).toContain("partitionFavorites(visibleFavorites, recentVisits, hibernationSettings, manualHibernated");
    expect(src).toContain("awakeFavorites.slice(0, visibleCount)");
    const filteredAt = src.indexOf("const filteredFavorites = useMemo(");
    expect(filteredAt).toBeGreaterThan(-1);
    expect(src.slice(filteredAt, filteredAt + 300)).toContain("filterFavorites(favorites.items, favoriteQuery)");
    const visibleAt = src.indexOf("const visibleFavorites = useMemo(");
    expect(visibleAt).toBeGreaterThan(-1);
    // S1（2026-12-01 16:22 轮）：回填集中在 visibleFavorites 一处，但原始行
    // 先落在 visibleRawFavorites（回填前快照，S1 判定用它）——可见视图
    // 仍源自筛选结果，只是多了一级派生，链路未断。
    expect(src.slice(visibleAt, visibleAt + 300)).toContain("visibleRawFavorites");
    const rawAt = src.indexOf("const visibleRawFavorites = useMemo(");
    expect(rawAt).toBeGreaterThan(-1);
    expect(src.slice(rawAt, rawAt + 300)).toContain("filteredFavorites");
  });

  it("筛选条只在确实有收藏时出现，并且是受控输入 + 可清除", () => {
    const src = overlaySource("src/app/favorites/page.tsx");
    expect(src).toContain("const [favoriteQuery, setFavoriteQuery] = useState('')");
    expect(src).toContain("filterFavorites(favorites.items, favoriteQuery)");
    expect(src).toContain("value={favoriteQuery}");
    expect(src).toContain('aria-label="筛选收藏"');
    expect(src).toContain("setFavoriteQuery('')");
    const inputAt = src.indexOf("value={favoriteQuery}");
    // 窗口 2000：门与输入之间隔着搜索方式切换组（关键词 / 按意思搜），
    // 门到输入约 1556 字符；窗口仍只看输入之前的最近一段，不会误取别处。
    const before = src.slice(Math.max(0, inputAt - 2000), inputAt);
    expect(before).toContain("favorites.items.length > 0 && (");
  });

  it("「收藏是空的」与「筛选没命中」必须是两个不同的分支和文案", () => {
    const src = overlaySource("src/app/favorites/page.tsx");
    // 真正的空（0 收藏破冰空态）：三选一快速起步卡片组（导入/探索/手动新建），
    // 用户可在当前页完成第一次有效行动，不必抬头找按钮。
    expect(src).toContain("FavoritesQuickStartEmpty");
    const quickstart = overlaySource("src/components/user-center/favorites-quickstart.tsx");
    expect(quickstart).toContain("quickstart-import");
    expect(quickstart).toContain("quickstart-explore");
    expect(quickstart).toContain("quickstart-manual");
    // 筛选/收藏夹未命中：必须走独立分支，而不是复用全量空态
    expect(src).toContain("visibleFavorites.length === 0 ? (");
    expect(src).toContain("favoriteFilterEmptyMessage(favoriteQuery)");
  });
});

describe("filterByTriage：待读状态与关键词筛选叠加", () => {
  const NOW = Date.now();
  const items = [
    { title: "GitHub", href: "https://github.com", createdAt: NOW - 1000, triageStatus: "inbox", triageAt: NOW - 1000 },
    { title: "GitHub 指南", href: "https://docs.github.com", createdAt: NOW - 2000, triageStatus: "read", triageAt: NOW - 2000 },
    { title: "React 文档", href: "https://react.dev", createdAt: NOW - 3000 },
    { title: "旧收藏", href: "https://example.com/old", createdAt: NOW - 4000, triageStatus: "bogus", triageAt: NOW - 4000 },
  ];

  it("按状态过滤：inbox / read / permanent 各归各", () => {
    expect(filterByTriage(items, "inbox", NOW).map((i) => i.title)).toEqual(["GitHub"]);
    expect(filterByTriage(items, "read", NOW).map((i) => i.title)).toEqual(["GitHub 指南"]);
    // 缺字段与非法值都算 permanent（祖父规则）
    expect(filterByTriage(items, "permanent", NOW).map((i) => i.title)).toEqual(["React 文档", "旧收藏"]);
  });

  it("'all' 原样返回入参数组（引用不变）", () => {
    expect(filterByTriage(items, "all", NOW)).toBe(items);
  });

  it("与关键词筛选叠加：搜到 inbox 条目，搜不到已移出条目", () => {
    // 关键词先筛出两个 GitHub，再叠状态筛出待读箱里的那一个
    const keyword = filterFavorites(items, "GitHub");
    expect(keyword.map((i) => i.title)).toEqual(["GitHub", "GitHub 指南"]);
    expect(filterByTriage(keyword, "inbox", NOW).map((i) => i.title)).toEqual(["GitHub"]);
    // 已移出区的条目住在另一个键里，根本不在搜索池的入参里，所以搜不到
    const shelved = { title: "已移出", href: "https://example.com/shelved", createdAt: NOW };
    expect(filterFavorites(items, "已移出")).toEqual([]);
    expect(items).not.toContain(shelved);
  });
});
