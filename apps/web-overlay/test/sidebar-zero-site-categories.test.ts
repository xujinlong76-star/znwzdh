/**
 * 侧栏 0 站大类修复（2026-12-03 02:22 进化轮 W8a）。
 *
 * 症状（W7 在 :3000 线上复现）：数据与分析 / 内容创作 / 职业招聘 /
 * 金融财经 / 游戏电竞 5 个 0 站大类在首页侧栏 SSR 中渲染为可点裸条目，
 * 点进即空视图；快捷轨与主区已过滤。
 *
 * 根因：sidebar.tsx 的过滤只排除标题为「未分类」的 0 站大类
 * （`category.title === '未分类' && directCount + subCount === 0`），
 * 其余 0 站大类全部放行。
 *
 * 修复：过滤改用与主区同一口径的 countCategorySites（直接项 + 各子分类项，
 * 见 lib/modular/category-counts.ts，navigation-content.tsx:971 同款用法），
 * 0 站大类一律不渲染。移动抽屉复用同一 Sidebar 组件，无需另改。
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { countCategorySites } from "../src/lib/modular/category-counts";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel);
  return readFileSync(hit, "utf8");
}

const SIDEBAR = "src/components/sidebar.tsx";
const NAV_CONTENT = "src/components/navigation-content.tsx";

const item = (id: string) => ({ id, title: id, href: "https://example.com/" + id });

describe("侧栏 0 站大类不渲染（W8a）", () => {
  const sidebarSrc = overlayFile(SIDEBAR);

  it("过滤用与主区同一口径的 countCategorySites，不再只特判「未分类」", () => {
    expect(sidebarSrc).toContain(
      "import { countCategorySites } from '@/lib/modular/category-counts'",
    );
    expect(sidebarSrc).toContain("if (countCategorySites(category) === 0) return false;");
    expect(sidebarSrc).not.toContain("category.title === '未分类' && directCount + subCount === 0");
  });

  it("收起态 aria-label 的 totalSiteCount > 0 判断保持一致（0 站不带站数后缀）", () => {
    expect(sidebarSrc).toContain(
      "aria-label={totalSiteCount > 0 ? `${category.title}（${totalSiteCount} 站）` : category.title}",
    );
  });

  it("移动抽屉复用同一 Sidebar 组件（无第二份分类过滤）", () => {
    const navSrc = overlayFile(NAV_CONTENT);
    expect(navSrc).toContain('id="mobile-nav-drawer"');
    expect(navSrc).toContain("<Sidebar");
  });
});

describe("countCategorySites：侧栏过滤口径与主区一致", () => {
  it.each([
    ["数据与分析（0 站）", { id: "c1", title: "数据与分析", items: [], subCategories: [] }, 0],
    ["内容创作（0 站）", { id: "c2", title: "内容创作", items: [], subCategories: [] }, 0],
    ["职业招聘（0 站）", { id: "c3", title: "职业招聘", items: [], subCategories: [] }, 0],
    ["金融财经（0 站）", { id: "c4", title: "金融财经", items: [], subCategories: [] }, 0],
    ["游戏电竞（0 站）", { id: "c5", title: "游戏电竞", items: [], subCategories: [] }, 0],
    ["普通空大类（无 items/subCategories 字段）", { id: "c6", title: "某某空分类" }, 0],
    ["仅「未分类」空大类", { id: "c7", title: "未分类", items: [], subCategories: [] }, 0],
    ["子分类全空的大类", { id: "c8", title: "空壳", subCategories: [{ id: "s", items: [] }] }, 0],
  ])("%s → 0 站（侧栏过滤掉）", (_name, category, expected) => {
    expect(countCategorySites(category as never)).toBe(expected);
  });

  it.each([
    ["有站大类：仅直接项", { id: "d1", title: "AI 工具", items: [item("a")] }, 1],
    ["有站大类：仅子分类项", { id: "d2", title: "设计", subCategories: [{ id: "s", items: [item("b"), item("c")] }] }, 2],
    ["有站大类：直接项 + 子分类项", { id: "d3", title: "开发", items: [item("a")], subCategories: [{ id: "s", items: [item("b")] }] }, 2],
  ])("%s → 正常渲染", (_name, category, expected) => {
    expect(countCategorySites(category as never)).toBe(expected);
    expect(countCategorySites(category as never)).toBeGreaterThan(0);
  });
});
