/**
 * 首页 flight 分片（2026-11-26 perf/flight-shard-1126）。
 *
 * 契约：
 * 1. 轻量索引只含元数据（id/标题/站点数/子分类结构），绝不含站点记录；
 * 2. 索引占位（stub）的站点数与占位高度与真实分类一致
 *    （countCategorySites / estimateTruncatedSectionHeight 读 totalCount）；
 * 3. 服务端只把前 initialCategoryLimit 个分类的全量数据放进 flight，
 *    其余分类经 GET /api/home/navigation?category=<id> 按需取数；
 * 4. 按需取数的分类与首页 navigationData 里的条目逐字等值
 *    （同一套 process + filter）。
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { countCategorySites, estimateTruncatedSectionHeight } from "../src/lib/modular/category-counts";
import {
  buildHomeCategoryIndex,
  categoryIndexToStub,
  isCategoryIndexStub,
  isPartialCategory,
  partialPreviewHasShortfall,
  trimInitialCategory,
} from "../src/lib/modular/category-index";
import { filterNavigationData, getProcessedData, processNavigationData } from "../src/lib/data-loader";

const HERE = dirname(fileURLToPath(import.meta.url));

/** 同时支持从 apps/web-overlay/test 与 apps/web/test（镜像副本）运行 */
function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(hit, "utf8");
}

const item = (id: string) => ({ id, title: id, href: "https://example.com/" + id });

/** 两个分类：AI 工具（2 直接 + 子一 3 + 子二 1 = 6）与设计（子一 2 = 2） */
const categories = [
  {
    id: "reg-ai-tools",
    title: "AI 工具",
    icon: "/ai.svg",
    enabled: true,
    items: [item("a1"), item("a2")],
    subCategories: [
      { id: "s1", title: "子一", items: [item("b1"), item("b2"), item("b3")] },
      { id: "s2", title: "子二", items: [item("c1")] },
    ],
  },
  {
    id: "reg-design",
    title: "设计",
    enabled: true,
    items: [],
    subCategories: [{ id: "d1", title: "子一", items: [item("e1"), item("e2")] }],
  },
];

describe("buildHomeCategoryIndex：轻量索引只含元数据", () => {
  it("每条含 id/标题/站点数/子分类结构，且不含任何站点记录", () => {
    const index = buildHomeCategoryIndex(categories as never);
    expect(index).toHaveLength(2);
    expect(index[0]).toEqual({
      id: "reg-ai-tools",
      title: "AI 工具",
      enabled: true,
      icon: "/ai.svg",
      totalCount: 6,
      subCategories: [
        { id: "s1", title: "子一", totalCount: 3 },
        { id: "s2", title: "子二", totalCount: 1 },
      ],
    });
    expect(index[1].totalCount).toBe(2);
    // 索引里不出现任何站点 id / href / 描述
    const serialized = JSON.stringify(index);
    expect(serialized).not.toContain("a1");
    expect(serialized).not.toContain("example.com");
    expect(serialized).not.toContain("items");
  });

  it("空分类的 totalCount 为 0（未分类不进占位渲染）", () => {
    const index = buildHomeCategoryIndex([{ id: "cat-uncategorized", title: "未分类" }] as never);
    expect(index[0].totalCount).toBe(0);
    expect(index[0].subCategories).toEqual([]);
  });
});

describe("categoryIndexToStub / isCategoryIndexStub：索引占位", () => {
  it("占位无站点记录、只有 totalCount + 结构，且被识别为占位", () => {
    const index = buildHomeCategoryIndex(categories as never);
    const stub = categoryIndexToStub(index[0]);
    expect(stub.id).toBe("reg-ai-tools");
    expect(stub.totalCount).toBe(6);
    expect(stub.items).toEqual([]);
    // 子分类 items 为 undefined（不是 []）：侧栏用 !sub.items 过滤，[] 会把子分类滤掉
    expect(stub.subCategories?.[0].items).toBeUndefined();
    expect(stub.subCategories?.[0].totalCount).toBe(3);
    expect(isCategoryIndexStub(stub)).toBe(true);
  });

  it("已加载的分类不是占位；空分类（totalCount 0）也不是占位", () => {
    expect(isCategoryIndexStub(categories[0] as never)).toBe(false);
    const empty = categoryIndexToStub(
      buildHomeCategoryIndex([{ id: "cat-uncategorized", title: "未分类" }] as never)[0],
    );
    // totalCount 为 0 的占位仍算占位（无条目可加载），但渲染层按 count>0 过滤
    expect(isCategoryIndexStub(empty)).toBe(true);
    expect(isCategoryIndexStub(undefined)).toBe(false);
    expect(isCategoryIndexStub(null)).toBe(false);
  });
});

describe("countCategorySites / estimateTruncatedSectionHeight：占位读 totalCount", () => {
  it("占位的站点数等于 totalCount（含直接条目，不只子分类之和）", () => {
    const index = buildHomeCategoryIndex(categories as never);
    const stub = categoryIndexToStub(index[0]);
    // 直接 2 + 子一 3 + 子二 1 = 6；若只加子分类会错算成 4
    expect(countCategorySites(stub)).toBe(6);
    expect(countCategorySites(categoryIndexToStub(index[1]))).toBe(2);
  });

  it("已加载的分类仍以 items 实测为准（totalCount 不覆盖真实条目）", () => {
    // 真实分类上 totalCount 恒为 undefined；即使被误写，也不覆盖 items
    const loaded = { ...categories[0], totalCount: 999 };
    expect(countCategorySites(loaded as never)).toBe(6);
  });

  it("占位的截断高度与真实分类一致（直接条目从总数推导）", () => {
    const index = buildHomeCategoryIndex(categories as never);
    const stub = categoryIndexToStub(index[0]);
    // 真实分类：直接 2 + 子一 3 + 子二 1，全 ≤ limit 4 → 6 卡、2 行、3 组 → 396
    expect(estimateTruncatedSectionHeight(categories[0] as never, 4)).toBe(396);
    expect(estimateTruncatedSectionHeight(stub as never, 4)).toBe(396);
  });
});

describe("按需取数的分类与首页条目逐字等值", () => {
  it("单分类经同一套 process + filter 后，与整包处理出的该分类一致", () => {
    const raw = { navigationItems: categories as never };
    const whole = filterNavigationData(processNavigationData(raw));
    const single = filterNavigationData(
      processNavigationData({ navigationItems: [categories[0]] as never }),
    );
    expect(single.navigationItems).toHaveLength(1);
    expect(single.navigationItems[0]).toEqual(whole.navigationItems[0]);
  });

  it("停用分类按需取数返回空（filter 摘掉，与整包口径一致）", () => {
    const disabled = { ...categories[0], enabled: false };
    const single = filterNavigationData(
      processNavigationData({ navigationItems: [disabled] as never }),
    );
    expect(single.navigationItems).toHaveLength(0);
  });
});

describe("脏导航/站点数据降级（首页不因形状异常整页崩）", () => {
  it("navigationItems 非数组、含 null 节点、site 为 null 时返回空导航与默认配置", () => {
    const bad = getProcessedData(
      { navigationItems: [null, { id: "ok", title: "OK", items: [null, item("a1")], subCategories: [null] }] } as never,
      null as never,
    );
    expect(bad.navigationData.navigationItems).toHaveLength(1);
    expect(bad.navigationData.navigationItems[0].items?.map((x) => x.id)).toEqual(["a1"]);
    expect(bad.siteData.appearance.theme).toBe("system");
    expect(getProcessedData({ navigationItems: {} } as never, {} as never).navigationData.navigationItems).toEqual([]);
  });
});

describe("服务端分片接线（page.tsx + 路由）", () => {
  it("page.tsx 只把前 initialCategoryLimit 个分类放进 flight，并传 categoryIndex", () => {
    const src = overlayFile("src/app/page.tsx");
    expect(src).toContain("buildHomeCategoryIndex");
    expect(src).toContain("initialNavigationData");
    expect(src).toContain("categoryIndex={categoryIndex}");
    expect(src).toContain("fullItems.slice(0, ssrCategoryLimit)");
    // 2026-11-21「暂不做分片」的裁决已标注过期
    expect(src).toContain("已过期并执行");
  });

  it("首屏 SSR 分类默认 2 个（2026-12-23 线①瘦身，原 A-12 默认 3）：第 3 组起走滚动按需取数", () => {
    const src = overlayFile("src/app/page.tsx");
    expect(src).toContain("const HOME_INITIAL_SSR_CATEGORIES_DEFAULT = 2;");
  });

  it("按需取数路由支持 ?category=，不存在返回 404，且整包口径不变", () => {
    const src = overlayFile("src/app/api/home/navigation/route.ts");
    expect(src).toContain("searchParams.get('category')");
    expect(src).toContain("loadNavigationCategoryById");
    expect(src).toContain("status: 404");
    // 无参仍走整包读（getFileContentWithStatus 含降级标记；生态图谱 / 影院兜底 / 收藏页依赖它）
    expect(src).toContain("getFileContentWithStatus(NAVIGATION_PATH)");
  });

  it("客户端在滚动到视口 / 切工作区 / 应用场景时取数，不在首屏全量取", () => {
    const src = overlayFile("src/components/navigation-content.tsx");
    expect(src).toContain("categoryIndex");
    expect(src).toContain("loadCategory");
    expect(src).toContain("onVisible");
    expect(src).toContain("loadAllCategories");
    // 工作区切到非 all 时先取齐全部分类再筛选
    expect(src).toContain("await loadAllCategories()");
    // 场景应用前先取齐
    const switcher = overlayFile("src/components/scene-switcher.tsx");
    expect(switcher).toContain("await ensureHomeCategoriesLoaded()");
  });
});

describe("trimInitialCategory：初始分类预览裁剪（2026-12-23 首页 2.0MB 瘦身）", () => {
  const big = {
    id: "reg-ai-tools",
    title: "AI 工具",
    enabled: true,
    items: Array.from({ length: 40 }, (_, i) => item("d" + i)),
    subCategories: [
      { id: "s1", title: "子一", items: Array.from({ length: 100 }, (_, i) => item("b" + i)) },
      { id: "s2", title: "子二", items: [item("c1")] },
    ],
  };

  it("每组裁到上限、总数写回 totalCount、打 previewTrimmed 标记", () => {
    const trimmed = trimInitialCategory(big as never, 32);
    expect(trimmed.items).toHaveLength(32);
    expect(trimmed.subCategories?.[0].items).toHaveLength(32);
    expect(trimmed.subCategories?.[1].items).toHaveLength(1);
    expect(trimmed.totalCount).toBe(141);
    expect(trimmed.subCategories?.[0].totalCount).toBe(100);
    expect(isPartialCategory(trimmed)).toBe(true);
    // 展示计数不因裁剪缩水
    expect(countCategorySites(trimmed as never)).toBe(141);
    // 序列化体积显著下降（flight 双份口径下收益翻倍）
    expect(JSON.stringify(trimmed).length).toBeLessThan(JSON.stringify(big).length * 0.6);
  });

  it("未超限不裁剪不打标；keep<=0 为旧行为全量", () => {
    const small = trimInitialCategory(categories[0] as never, 32);
    expect(isPartialCategory(small)).toBe(false);
    expect(small.totalCount).toBeUndefined();
    const full = trimInitialCategory(big as never, 0);
    expect(full.items).toHaveLength(40);
    expect(isPartialCategory(full)).toBe(false);
  });

  it("接线：page.tsx 裁剪初始分类，客户端 partial 不短路取数", () => {
    const page = overlayFile("src/app/page.tsx");
    expect(page).toContain("trimInitialCategory(cat, homeInitialItemsPerGroup())");
    expect(page).toContain("const HOME_INITIAL_ITEMS_PER_GROUP_DEFAULT = 6;");
    const content = overlayFile("src/components/navigation-content.tsx");
    expect(content).toContain("isPartialCategory(loaded)");
    expect(content).toContain("onNeedFullCategory");
    const section = overlayFile("src/components/navigation-category-section.tsx");
    expect(section).toContain("usePartialCategoryFullFetch");
  });
});

describe("partialPreviewHasShortfall：预览张数超过已下发时触发 partial 取数（2026-12-26 RSC 瘦身返修）", () => {
  // 真实旧错：默认每组只下发 6 条后，宽屏 standard 预览 8 / icon-wall 16
  // 等模式 previewLimit > 6，旧 needsFullCategory 不含预览缺口，首屏卡片
  // 静默停在 6 张且无加载/失败态（独立复核 NOT VERIFIED @81cc73f2）。
  it("已下发 6、真实总数更多、previewLimit 8/16 → 有缺口须取全量", () => {
    expect(partialPreviewHasShortfall([{ delivered: 6, total: 100 }], 8)).toBe(true);
    expect(partialPreviewHasShortfall([{ delivered: 6, total: 100 }], 16)).toBe(true);
    // 用户隐藏了已下发中的站，预览进一步缩水同样须补位取数
    expect(partialPreviewHasShortfall([{ delivered: 4, total: 16 }], 8)).toBe(true);
    // 多组任一组有缺口即触发（取数是分类级，一次补齐）
    expect(
      partialPreviewHasShortfall(
        [
          { delivered: 6, total: 6 },
          { delivered: 6, total: 40 },
        ],
        8,
      ),
    ).toBe(true);
  });

  it("previewLimit 不超过已下发、或已下发即全量 → 不触发（保住 flight 瘦身）", () => {
    expect(partialPreviewHasShortfall([{ delivered: 6, total: 100 }], 6)).toBe(false);
    expect(partialPreviewHasShortfall([{ delivered: 6, total: 100 }], 4)).toBe(false);
    expect(partialPreviewHasShortfall([{ delivered: 6, total: 6 }], 16)).toBe(false);
    expect(partialPreviewHasShortfall([{ delivered: 8, total: 100 }], 8)).toBe(false);
    expect(partialPreviewHasShortfall([], 16)).toBe(false);
    // 列数未知/全量模式 previewLimit 非有限正数时不误触发
    expect(partialPreviewHasShortfall([{ delivered: 6, total: 100 }], 0)).toBe(false);
    expect(partialPreviewHasShortfall([{ delivered: 6, total: 100 }], Number.POSITIVE_INFINITY)).toBe(false);
  });

  it("接线：分区按预览缺口触发取数并渲染加载/失败重试态，父级传状态", () => {
    const section = overlayFile("src/components/navigation-category-section.tsx");
    expect(section).toContain("usePartialCategoryFullFetch");
    expect(section).toContain("PartialCategoryStatusBar");
    // 缺口组装与状态条已抽到 partial-category-status.tsx（棘轮返修），断言随抽取迁移、语义不变
    const partial = overlayFile("src/components/partial-category-status.tsx");
    expect(partial).toContain("partialPreviewHasShortfall");
    expect(partial).toContain("previewShortfall");
    expect(partial).toContain("needsFullCategory");
    expect(partial).toContain('data-testid="partial-category-loading"');
    expect(partial).toContain('data-testid="partial-category-retry"');
    const content = overlayFile("src/components/navigation-content.tsx");
    expect(content).toContain("isLoadingFullCategory");
    expect(content).toContain("loadFullCategoryFailed");
    expect(content).toContain("onRetryFullCategory");
    // category-index 注释不得再宣称默认 16 盖住各模式预览上限
    const catIndex = overlayFile("src/lib/modular/category-index.ts");
    expect(catIndex).not.toContain("默认 16 = 各展示模式预览上限");
    expect(catIndex).not.toContain("首屏渲染一张不少");
  });
});
