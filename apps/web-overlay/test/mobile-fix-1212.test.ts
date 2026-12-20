import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { CollectionBoard } from "../src/components/collection-board";
import { CategorySiteFilterBar } from "../src/components/category-site-filter-bar";
import { AccountCard } from "../src/components/user-center/dashboard/account-card";
import type { HubCollection } from "../src/lib/navhub-api/collections";
import { UserCenterShell } from "../src/components/user-center/user-center-shell";
import { HalfScreenDock } from "../src/components/half-screen-dock";
import { GlobalFloatingDock } from "../src/components/global-floating-dock";
import { NavigationSidebar } from "../src/components/navigation-content-sidebar";
import { ThemeProvider } from "../src/components/theme-provider";
import { Toast, ToastClose, ToastProvider, ToastViewport } from "../src/components/ui/toast";
import { NavigationToolbar } from "../src/components/navigation-toolbar";

/**
 * 2026-12-12 手机端实测修复的渲染守卫：
 *   1) 合集列表隐藏 siteCount 明确为 0 的空专题（计数未知保留），
 *      统计只算可见专题，文案不再写死「四个方向」；
 *   2) 分类筛选条计数标注「本页」，不再把本页条数冒充分类总数；
 *   3) 账号卡匿名 ID 服务端首帧只占位，挂载后才显示真值（水合一致）。
 */

function collection(partial: Partial<HubCollection>): HubCollection {
  return {
    id: "c1",
    slug: "demo",
    title: "演示专题",
    description: "演示简介",
    kind: "topic",
    sort: 1,
    enabled: true,
    createdAt: 0,
    updatedAt: 0,
    ...partial,
  };
}

describe("合集列表：空专题不上公开列表", () => {
  it("siteCount=0 隐藏、未知保留，统计与文案同步", () => {
    const html = renderToString(
      createElement(CollectionBoard, {
        initialCollections: [
          collection({ id: "c1", slug: "ai-video-toolkit", title: "AI 视频生成工具", siteCount: 0 }),
          collection({ id: "c2", slug: "ai-agents", title: "AI 智能体精选", siteCount: 12 }),
          collection({ id: "c3", slug: "design", title: "设计工具箱", siteCount: undefined }),
        ],
      }),
    );
    expect(html).not.toContain("AI 视频生成工具");
    expect(html).toContain("AI 智能体精选");
    expect(html).toContain("设计工具箱");
    expect(html).toMatch(/2\s*(<!-- -->)?\s*个专题/);
    expect(html).not.toContain("四个方向");
    expect(html).toContain("每个专题都给出挑选理由");
  });
});

describe("分类筛选条：计数标注本页", () => {
  it("placeholder 与显示行都明说本页，不冒充分类总数", () => {
    const html = renderToString(
      createElement(CategorySiteFilterBar, {
        totalCount: 60,
        categoryName: "对话助手",
        totalAcrossPages: 65,
        categorySlug: "chat-assistants",
      }),
    );
    expect(html).toContain("本页 60 个站点");
    expect(html).toContain("本页显示");
    expect(html).not.toContain("收录的 60 个站点");
  });
});

describe("账号卡：匿名 ID 水合安全", () => {
  it("服务端首帧只占位，不渲染 localStorage 真值", () => {
    const html = renderToString(
      createElement(AccountCard, {
        user: null,
        anonId: "anon-123456789",
        favoritesCount: 0,
        anonymous: true,
      }),
    );
    expect(html).toMatch(/ID:\s*(<!-- -->)?…/);
    expect(html).not.toContain("anon-12345");
  });
});

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const srcFile = (rel: string) => readFileSync(join(SRC, rel), "utf8");

describe("视觉层复测修复守卫（2026-12-12 线 C）", () => {
  it("Tailwind v3 important 前缀不再出现（v4 不生成规则）", () => {
    expect(srcFile("components/plugin-market-board.tsx")).not.toContain("!bg-");
    expect(srcFile("components/plugin-market-board.tsx")).not.toContain("!text-");
    expect(srcFile("components/diy/bento-workspace-canvas.tsx")).not.toContain(":!");
  });

  it("color-mix 不再塞 HSL 通道串", () => {
    expect(srcFile("styles/display-mode.css")).toContain("--nh-card: hsl(var(--card))");
    expect(srcFile("components/display-mode/layout-thumbnail.css")).toContain("hsl(var(--primary))");
  });

  it("底栏实底、Toast 触屏可见关闭钮、用户中心导航左端可达", () => {
    expect(srcFile("components/mobile-nav.tsx")).not.toContain("bg-background/95");
    expect(srcFile("components/half-screen-dock.tsx")).not.toContain("bg-background/95");
    expect(srcFile("components/ui/toast.tsx")).toContain("max-sm:opacity-100");
    const shell = srcFile("components/user-center/user-center-shell.tsx");
    expect(shell).toContain("min-[760px]:justify-center");
    expect(shell).not.toContain("sm:justify-center");
  });

  it("搜索面板 min-h 不出屏、列表高度随面板收缩", () => {
    const palette = srcFile("components/search/search-palette-presentation.tsx");
    expect(palette).not.toContain("min-h-[360px]");
    expect(palette).toContain("min-h-[min(360px,calc(100dvh-120px))]");
    expect(palette).toContain('<CommandList className="max-h-full overflow-y-auto">');
  });

  it("按钮基类防溢出、抽屉关闭态 invisible 硬保险", () => {
    expect(srcFile("components/ui/button.tsx")).toContain("inline-flex min-w-0 max-w-full");
    expect(srcFile("components/navigation-content-sidebar.tsx")).toContain("invisible opacity-0");
  });
});

describe("视觉层复测修复渲染守卫（2026-12-12 线 C）", () => {
  it("用户中心导航 760px 以上才居中，左端可达", () => {
    const html = renderToString(
      createElement(UserCenterShell, { pathname: "/me" } as never, createElement("div", null, "内容")),
    );
    expect(html).toContain("min-[760px]:justify-center");
    expect(html).not.toContain("sm:justify-center");
  });

  it("半屏下沉栏实底无半透明", () => {
    const html = renderToString(
      createElement(
        ThemeProvider,
        null,
        createElement(HalfScreenDock, {
          onOpenTools: () => {},
          isEditingLayout: false,
          selectionMode: false,
          selectedIds: [],
        }),
      ),
    );
    expect(html).toContain("半屏快捷操作");
    expect(html).not.toContain("bg-background/95");
  });

  it("浮坞保持页脚预留高度内", () => {
    const html = renderToString(createElement(GlobalFloatingDock, null));
    expect(html).toContain("global-floating-dock");
    expect(html).toContain("bottom-[calc(4.75rem+env(safe-area-inset-bottom,0px))]");
  });

  it("抽屉关闭态 invisible 硬保险", () => {
    const html = renderToString(
      createElement(NavigationSidebar, {
        sidebarNavigationData: { navigationItems: [] } as never,
        siteData: { basic: { title: "山羊胡导航" }, appearance: {}, navigation: {} } as never,
        focusedCategoryId: null,
        focusedSubCategoryId: null,
        onSelectCategory: () => {},
        isSidebarOpen: false,
        scrimProps: {} as never,
        containerProps: {} as never,
        drawerSidebarMounted: false,
        onCloseSidebar: () => {},
      }),
    );
    expect(html).toContain("invisible opacity-0");
  });

  it("Toast 移动端避让标题且关闭钮触屏可见", () => {
    const html = renderToString(
      createElement(
        ToastProvider,
        null,
        createElement(Toast, { open: true }, createElement(ToastClose, null)),
        createElement(ToastViewport, null),
      ),
    );
    // Radix Toast 本体经 Viewport portal 渲染，SSR 只出视口；关闭钮类名由源码守卫锁。
    expect(html).toContain("pt-[calc(4.5rem+env(safe-area-inset-top,0px))]");
  });
});

describe("顶栏品牌短名渲染守卫（2026-12-12 线 C）", () => {
  it("移动端品牌收敛为 58q8 短标，不截成「山羊胡网…」", () => {
    const html = renderToString(
      createElement(
        ThemeProvider,
        null,
        createElement(NavigationToolbar, {
          siteConfig: { basic: { title: "山羊胡网址导航大全" }, appearance: {}, navigation: {} } as never,
          onToggleSidebar: () => {},
          isSidebarOpen: false,
          onOpenTools: () => {},
          onOpenShortcuts: () => {},
          selectionMode: false,
          selectedIds: [],
          visibleSiteCount: 0,
          onToggleSelectMode: () => {},
          onSelectAllVisible: () => {},
        }),
      ),
    );
    // 2026-12-20 Muse 终审：品牌展示文案统一由「山羊胡导航」换为「58q8」，按新行为改写断言不删守卫。
    expect(html).toContain("58q8");
    expect(html).not.toContain("山羊胡导航");
    expect(html).not.toContain("max-w-[76px]");
  });
});
