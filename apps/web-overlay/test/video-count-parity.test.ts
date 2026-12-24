/**
 * 视频总数口径统一守卫（58q8 巡检 ③）。
 *
 * 现象：/videos 页显示 6,061，另一处显示 6,036，相差 25。
 * 根因：多处计数各算各的——SSR 页 totalCount 按过滤后树长算、客户端
 * videoStats 信任 totalCount、/api/videos 的 X-Total-Items 按未过滤
 * 原始文档算、中枢 countVideoItems 按表行数算（不滤 enabled/分类）。
 * 停用条目与停用分类下的条目在有的口径里算、有的不算，数字必然打架。
 *
 * 统一口径：**可见视频数** = 启用分类下、启用子分类里、enabled !== false
 * 的条目数（与 filterNavigationData 的可见性一致，用户能点到的才算数）。
 * 唯一实现住 lib/video-count.ts，SSR totalCount、/api/videos 头与
 * compact/card 投影的 totalCount 都从它派生；本测试锁三处相等。
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { applyVideoTotalCounts, countVisibleVideos } from "@/lib/video-count";
import type { NavigationData } from "@/types/navigation";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => readFileSync(resolve(ROOT, rel), "utf8");

function fixture(): NavigationData {
  return {
    navigationItems: [
      {
        id: "cat-a",
        title: "分类甲",
        enabled: true,
        items: [
          { id: "a1", title: "视频一", href: "https://example.com/1" },
          { id: "a2", title: "停用视频", href: "https://example.com/2", enabled: false },
        ],
        subCategories: [
          {
            id: "sub-a1",
            title: "子甲",
            enabled: true,
            items: [
              { id: "a3", title: "视频三", href: "https://example.com/3" },
              { id: "a4", title: "视频四", href: "https://example.com/4" },
            ],
          },
          {
            id: "sub-a2",
            title: "停用子分类",
            enabled: false,
            items: [{ id: "a5", title: "藏起来的视频", href: "https://example.com/5" }],
          },
        ],
      },
      {
        id: "cat-b",
        title: "停用分类",
        enabled: false,
        items: [{ id: "b1", title: "停用分类里的视频", href: "https://example.com/6" }],
      },
      {
        id: "cat-c",
        title: "分类丙",
        items: [{ id: "c1", title: "视频七", href: "https://example.com/7" }],
      },
    ],
  } as NavigationData;
}

describe("countVisibleVideos：可见口径", () => {
  it("只数启用分类/子分类下的启用条目（停用一律不算）", () => {
    // 可见：a1、a3、a4、c1 = 4；a2 停用、a5 在停用子分类、b1 在停用分类
    expect(countVisibleVideos(fixture().navigationItems)).toBe(4);
  });

  it("空树与缺字段不抛错、计 0", () => {
    expect(countVisibleVideos([])).toBe(0);
    expect(countVisibleVideos([{ id: "x", title: "空" } as never])).toBe(0);
  });
});

describe("applyVideoTotalCounts：与总数同源", () => {
  it("每分类/子分类 totalCount 之和与 countVisibleVideos 相等", () => {
    const out = applyVideoTotalCounts(fixture());
    const sum = out.navigationItems.reduce((n, c) => n + (c.totalCount ?? 0), 0);
    expect(sum).toBe(countVisibleVideos(fixture().navigationItems));
    const catA = out.navigationItems.find((c) => c.id === "cat-a");
    expect(catA?.totalCount).toBe(3);
    expect(catA?.subCategories?.find((s) => s.id === "sub-a1")?.totalCount).toBe(2);
    expect(catA?.subCategories?.find((s) => s.id === "sub-a2")?.totalCount).toBe(0);
    expect(out.navigationItems.find((c) => c.id === "cat-b")?.totalCount).toBe(0);
  });

  it("不改动条目本身（只补计数，条目数组原样）", () => {
    const src = fixture();
    const out = applyVideoTotalCounts(src);
    expect(out.navigationItems[0]?.items?.map((i) => i.id)).toEqual(["a1", "a2"]);
    expect(out.navigationItems[0]?.subCategories?.[1]?.items?.map((i) => i.id)).toEqual(["a5"]);
  });
});

describe("三处计数同源（源码守卫）", () => {
  it("/videos SSR 页的 totalCount 走 applyVideoTotalCounts，不再手算", () => {
    const page = read("src/app/videos/page.tsx");
    expect(page).toContain("applyVideoTotalCounts");
    expect(page).not.toContain("directTotal + subTotal");
  });

  it("/api/videos 的 X-Total-Items 与投影 totalCount 走同一计数函数", () => {
    const route = read("src/app/api/videos/route.ts");
    expect(route).toContain("countVisibleVideos");
    expect(route).toContain("applyVideoTotalCounts");
  });

  it("video-content 的概览计数与分类计数同源（totalCount 缺失时按可见口径现算）", () => {
    const content = read("src/components/video-content.tsx");
    expect(content).toContain("countVisibleVideos");
  });
});
