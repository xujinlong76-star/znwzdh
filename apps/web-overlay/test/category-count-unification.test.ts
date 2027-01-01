/**
 * 首屏分类计数只有一个平面（改进计划 一「计数口径打架」）。
 *
 * 症状：同一屏里「AI 工具 215」和「AI 工具 332」并排出现——前者是快捷直达轨与
 * 分类区块头按导航树数出来的条目，后者是站内目录带从中枢 `/api/categories/counts`
 * 取的 active 口径。两个数各自都对，但并排就是「数字不可信」。
 *
 * 这里的契约（2026-12-29 改写，取代 A-10 双口径）：
 *   1. 展示计数只有一份：中枢 active 计数 Map（根为后代聚合、子分类为原始值），
 *      侧栏/快捷条/传统浏览区块头/目录带全部经 resolveCategoryDisplayCount 读它；
 *   2. 导航树计数只在中枢取数失败（Map 为空）或分类不在中枢（DIY 自建）时回退，
 *      中枢数为 0 也是真实计数、不回退树数；
 *   3. countCategorySites 保留为树回退/功能性估算算式。
 *
 * 改写原因：树条目没有 status 字段（data-loader 白名单丢弃），2026-12-18
 * 「树计数改 active 算式」的修复对导航树实际未生效，公网同屏仍是侧栏/
 * 快捷条 1294 vs 目录带 1274。旧 A-10 断言（胶囊中枢、侧栏走树）正是
 * 双口径的锁定，须按新行为改写（R7，不删守卫）。
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildCategoryDisplayCounts, countCategorySites, estimateTruncatedSectionHeight, resolveCategoryDisplayCount } from "../src/lib/modular/category-counts";
import { filterNavigationData, processNavigationData } from "../src/lib/data-loader";

const HERE = dirname(fileURLToPath(import.meta.url));

/** 同时支持从 apps/web-overlay/test 与 apps/web/test（镜像副本）运行 */
function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(hit, "utf8");
}

const item = (id: string) => ({ id, title: id, href: "https://example.com/" + id });

/** 一个分类：2 条直接项 + 两个子分类（3 条与 1 条） */
const mixed = {
  id: "reg-ai-tools",
  title: "AI 工具",
  items: [item("a1"), item("a2")],
  subCategories: [
    { id: "s1", title: "子一", items: [item("b1"), item("b2"), item("b3")] },
    { id: "s2", title: "子二", items: [item("c1")] },
  ],
};

describe("countCategorySites：导航树回退算式（非展示口径）", () => {
  const cases: Array<[string, unknown, number]> = [
    ["直接项 + 子分类项", mixed, 6],
    ["只有直接项", { id: "x", items: [item("a")] }, 1],
    ["只有子分类项", { id: "x", subCategories: [{ items: [item("a"), item("b")] }] }, 2],
    ["空分类", { id: "x" }, 0],
    ["子分类没有 items", { id: "x", subCategories: [{ id: "s" }, { id: "t", items: [] }] }, 0],
    ["undefined 分类", undefined, 0],
  ];

  it.each(cases)("%s", (_name, category, expected) => {
    expect(countCategorySites(category as never)).toBe(expected);
  });

  it("与页面渲染的卡片数同口径：停用项被 filterNavigationData 摘掉后，数字一起变小", () => {
    const raw = {
      navigationItems: [
        {
          ...mixed,
          // 停用 1 条直接项与 1 条子分类项：可见卡片 8 → 6
          items: [...mixed.items, { ...item("a3"), enabled: false }],
          subCategories: mixed.subCategories.map((s, i) =>
            i === 0 ? { ...s, items: [...s.items, { ...item("b4"), enabled: false }] } : s,
          ),
        },
        { id: "reg-off", title: "停用分类", enabled: false, items: [item("z")] },
      ],
    };
    const visible = filterNavigationData(processNavigationData(raw as never));

    // 算式的输入必须是「过滤后的树」，否则数字会把看不见的站点也算进去
    expect(countCategorySites(visible.navigationItems[0])).toBe(6);
    expect(visible.navigationItems).toHaveLength(1);
    expect(countCategorySites(visible.navigationItems[0])).toBe(
      (visible.navigationItems[0].items?.length || 0) +
        (visible.navigationItems[0].subCategories?.reduce((acc, s) => acc + (s.items?.length || 0), 0) || 0),
    );
  });
});

describe("estimateTruncatedSectionHeight：截断态占位高（P1-7）", () => {
  // 公式：48（分区头）+ ceil(截断卡数/3)×120（卡行）+ 组数×36（组头），钳制 [140, 3200]。
  // 截断卡数 = 每组 min(组内条目, limit) 之和。
  const cases: Array<[string, unknown, number, number]> = [
    // mixed：直接 2 + 子一 3 + 子二 1，全 ≤ limit 4 → 6 卡、2 行、3 组 → 48+240+108=396
    ["混合分类 limit 4", mixed, 4, 396],
    // limit 0（不限）：同上（各组均 ≤ 4，本就全显）
    ["混合分类 limit 0（不限）", mixed, 0, 396],
    // 单子组 100 条，limit 4 → 只取 4 卡、2 行、1 组 → 48+240+36=324
    // （旧公式 min(count,6) 对此例也给 288px，但多子组时旧公式恒 288px，本函数随组数长）
    ["单子组 100 条 limit 4", { id: "x", subCategories: [{ items: Array.from({ length: 100 }, (_, i) => item("s" + i)) }] }, 4, 324],
    // 10 子组 × 10 条，limit 4 → 每组 4 卡、共 40 卡、14 行、10 组 → 48+1680+360=2088
    ["10 子组各 10 条 limit 4", { id: "x", subCategories: Array.from({ length: 10 }, (_, g) => ({ items: Array.from({ length: 10 }, (_, i) => item(`g${g}i${i}`)) })) }, 4, 2088],
    ["空分类", { id: "x" }, 4, 140],
    ["undefined 分类", undefined, 4, 140],
    // 极端大分类钳制到 3200
    ["100 子组各 100 条（钳制 3200）", { id: "x", subCategories: Array.from({ length: 100 }, (_, g) => ({ items: Array.from({ length: 100 }, (_, i) => item(`g${g}i${i}`)) })) }, 0, 3200],
  ];

  it.each(cases)("%s", (_name, category, limit, expected) => {
    expect(estimateTruncatedSectionHeight(category as never, limit)).toBe(expected);
  });

  it("多子组时显著高于旧公式的 288px 封顶（P1-7 根因）", () => {
    const cat = {
      id: "x",
      subCategories: Array.from({ length: 10 }, (_, g) => ({
        items: Array.from({ length: 10 }, (_, i) => item(`g${g}i${i}`)),
      })),
    };
    // 旧公式：min(100,6)=6 → 2 行 → 288px；新公式：2088px
    expect(estimateTruncatedSectionHeight(cat as never, 4)).toBeGreaterThan(600);
  });
});

describe("首屏四处出口共用中枢单一源（2026-12-29，取代 A-10 双口径）", () => {
  const quickJump = "src/components/navigation-content.tsx";
  const section = "src/components/navigation-category-section.tsx";
  const sidebar = "src/components/sidebar.tsx";

  // fixture：树数 ≠ 中枢数（公网实测形态 AI 1294 vs 1274、后端树偏小类）
  const hubCounts = { "reg-ai-tools": 1274, "reg-backend-and-cloud": 300, "reg-empty": 0 };
  const treeCounts = new Map([["reg-ai-tools", 1294], ["reg-backend-and-cloud", 298], ["reg-empty", 5], ["custom-1", 7]]);

  it("四处同为中枢数：侧栏/快捷条/区块头/目录带同一取数函数", () => {
    const display = buildCategoryDisplayCounts(
      [{ id: "reg-ai-tools" }, { id: "reg-backend-and-cloud" }],
      hubCounts,
      treeCounts,
    );
    expect(display.get("reg-ai-tools")).toBe(1274);
    expect(display.get("reg-backend-and-cloud")).toBe(300);
    // 单点取数（侧栏根/子、区块头）与批量取数（快捷条/目录带）同值
    expect(resolveCategoryDisplayCount("reg-ai-tools", hubCounts, 1294)).toBe(1274);
    expect(resolveCategoryDisplayCount("reg-backend-and-cloud", hubCounts, 298)).toBe(300);
  });

  it("中枢数为 0 是真实计数，不回退树数（旧 buildPillCounts 的 0 回退已废）", () => {
    expect(resolveCategoryDisplayCount("reg-empty", hubCounts, 5)).toBe(0);
  });

  it("树数仅回退：中枢失败（Map 为空）或分类不在中枢（DIY 自建）", () => {
    expect(resolveCategoryDisplayCount("reg-ai-tools", {}, 1294)).toBe(1294);
    expect(resolveCategoryDisplayCount("reg-ai-tools", undefined, 1294)).toBe(1294);
    expect(resolveCategoryDisplayCount("custom-1", hubCounts, 7)).toBe(7);
  });

  it("快捷条与目录带读 displaySiteCounts/pillCounts（中枢 Map），不直读树数", () => {
    const src = overlayFile(quickJump);
    expect(src).toContain("buildCategoryDisplayCounts(sortedCategories, categoryCounts, treeSiteCounts)");
    expect(src).toContain("buildCategoryDisplayCounts(directoryLinks, categoryCounts, treeSiteCounts)");
    expect(src).toContain("count: displaySiteCounts.get(cat.id)");
    expect(src).not.toContain("count: countCategorySites(cat)");
    expect(src).toContain("counts={pillCounts}");
  });

  it("区块头与子分类 tab/组头读中枢 Map，不直读树数", () => {
    const src = overlayFile(section);
    expect(src).toContain("const totalCount = resolveCategoryDisplayCount(category.id, categoryCounts, countCategorySites(category))");
    expect(src).not.toContain("const totalCount = countCategorySites(category)");
    expect(src).toContain("resolveCategoryDisplayCount(sub.id, categoryCounts");
    expect(src).toContain("resolveCategoryDisplayCount(subCategory.id, categoryCounts");
  });

  it("侧栏根/子分类读中枢 Map，不直读树数", () => {
    const src = overlayFile(sidebar);
    expect(src).toContain("resolveCategoryDisplayCount(category.id, categoryCounts, countCategorySites(category))");
    expect(src).toContain("resolveCategoryDisplayCount(subCategory.id, categoryCounts");
    expect(src).not.toContain("const totalSiteCount = countCategorySites(category)");
  });

  it("服务端组装 countsById：根后代聚合、子分类原始值，并下发 categoryCounts", () => {
    const src = overlayFile("src/app/page.tsx");
    expect(src).toContain("countsById[c.id] = c.parentId ? (rawCounts.get(c.id) ?? 0) : (counts.get(c.id) ?? 0)");
    expect(src).toContain("categoryCounts={categoryCounts}");
    // 索引占位计数同被中枢覆盖，首帧不露树数
    expect(src).toContain("totalCount: categoryCounts[entry.id] ?? entry.totalCount");
  });

  it("中枢计数的职责写进注释：唯一展示口径，且管分类页会不会 404", () => {
    const src = overlayFile("src/app/page.tsx");
    expect(src).toContain("唯一展示口径");
    expect(src).toContain("会不会 404");
  });
});
