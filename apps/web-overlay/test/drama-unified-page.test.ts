// @vitest-environment jsdom
/**
 * /drama 页级渲染测试（2026-11-30 短剧重构 P1-5/P1-6/P2-4/文案收敛 / C 线）。
 *
 * 用仓库里提交的真实统一快照（data/dist/dramas.unified.json）渲染整页，
 * 断言切换后的页面内容：置顶工具栏 + 角标数字真实、口径说明唯一、
 * 续季互链可达、漫剧分区与榜单/日历区齐全。
 *
 * 渲染层只测，不走真实网络：useDramaUnified / useWatchlist 用 vi.mock
 * 注入固定数据；fetch 不跑（renderToString 不跑 effect）。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { DramaContent } from "../src/components/drama-content";
import type { DramaUnifiedResponse, UnifiedDrama } from "../src/lib/drama-unified";
import {
  dramaKeyFor,
  dramaReservedKeyFor,
  localDateKey,
  type WatchEntry,
} from "../src/lib/watchlist";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = HERE.includes("web-overlay") ? resolve(HERE, "..") : resolve(HERE, "..", "..", "web-overlay");

function loadRealSnapshot(): DramaUnifiedResponse {
  const candidates = [
    join(HERE, "..", "..", "data", "dist", "dramas.unified.json"),
    join(HERE, "..", "..", "..", "data", "dist", "dramas.unified.json"),
  ];
  const hit = candidates.find((p) => existsSync(p));
  if (!hit) throw new Error("找不到 data/dist/dramas.unified.json");
  const parsed = JSON.parse(readFileSync(hit, "utf8")) as {
    snapshotDate: string;
    total: number;
    items: UnifiedDrama[];
  };
  return { ok: true, status: "ok", snapshotDate: parsed.snapshotDate, total: parsed.total, items: parsed.items };
}

const SNAPSHOT = loadRealSnapshot();

const unifiedState = vi.hoisted(() => ({
  kind: "ready" as const,
  data: null as DramaUnifiedResponse | null,
}));

const watchlistState = vi.hoisted(() => ({
  ready: true,
  entries: [] as WatchEntry[],
  storageBlocked: null as string | null,
}));

vi.mock("next/link", async () => {
  const React = await import("react");
  return {
    default: ({ href, children, ...props }: { href?: string; children?: React.ReactNode }) =>
      React.createElement(
        "a",
        { href: typeof href === "string" ? href : "#", ...props },
        children,
      ),
  };
});

vi.mock("@/hooks/useDramaData", () => ({
  // 2026-12-10 重试修复：DramaDataState 类型层强制 reload，mock 补空实现。
  useDramaRankings: () => ({ kind: "loading" as const, reload: () => {} }),
  useDramaCalendar: () => ({ kind: "loading" as const, reload: () => {} }),
  useDramaUnified: () => ({ kind: unifiedState.kind, data: unifiedState.data, reload: () => {} }),
}));

vi.mock("@/hooks/useWatchlist", () => ({
  useWatchlist: () => ({
    ready: watchlistState.ready,
    entries: watchlistState.entries,
    storageBlocked: watchlistState.storageBlocked,
    isWatching: () => false,
    findByTitle: () => undefined,
    findByPlatformAndTitle: () => undefined,
    add: () => null,
    addReserved: () => null,
    migrateKeys: () => 0,
    setEpisode: () => false,
    update: () => false,
    dismissToday: () => false,
    remove: () => undefined,
    replaceAll: () => false,
    resetLocal: () => ({ backedUp: true }),
  }),
}));

afterAll(() => {
  vi.resetModules();
});

const NOW = Date.now();
const DAY_MS = 24 * 60 * 60 * 1000;
const TOMORROW = localDateKey(
  new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate() + 1).getTime(),
);

function platformEntry(title: string): WatchEntry {
  return {
    key: dramaKeyFor("nav-hongguo", title),
    title,
    platformSiteId: "nav-hongguo",
    platformTitle: "红果短剧",
    playUrl: "https://www.hongguo.com",
    episode: 3,
    priority: "normal",
    cadence: { kind: "daily" },
    remind: true,
    lastProgressAt: NOW - 3 * DAY_MS,
    createdAt: NOW - 10 * DAY_MS,
    updatedAt: NOW - 3 * DAY_MS,
  };
}

function reservedEntry(title: string, premiereDate: string): WatchEntry {
  return {
    key: dramaReservedKeyFor(title),
    title,
    platformSiteId: "",
    platformTitle: "平台待确认",
    playUrl: "",
    episode: 0,
    priority: "normal",
    cadence: { kind: "unknown" },
    remind: true,
    lastProgressAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    premiereDate,
  };
}

const SITES = [
  { id: "nav-hongguo", title: "红果短剧", href: "https://www.hongguo.com", description: "红果短剧", group: "audience" },
  { id: "nav-douyin", title: "抖音", href: "https://www.douyin.com", description: "抖音，需在抖音 App 内观看", group: "audience" },
] as never;

// mounted 门控后追剧区只在挂载后渲染（水合对齐）：jsdom 真挂载并 flush effect。
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
function mountHtml(element: ReactElement): string {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => { root.render(element) })
  const html = container.innerHTML.replace(/<!-- -->/g, '')
  act(() => { root.unmount() })
  container.remove()
  return html
}

function render(): string {
  unifiedState.data = SNAPSHOT;
  return mountHtml(createElement(DramaContent, { sites: SITES }));
}

// SSR 首帧（不挂载）：mounted 闸前角标只出「我的追剧」入口。
function renderSsr(): string {
  unifiedState.data = SNAPSHOT;
  return renderToString(createElement(DramaContent, { sites: SITES })).replace(/<!-- -->/g, "");
}

describe("/drama 页（统一 JSON）：P1-5/P1-6/文案收敛/P2-4", () => {
  it("置顶工具栏：sticky 置顶、搜索框与题材/形态筛选在首屏", () => {
    watchlistState.entries = [];
    const html = render();
    expect(html).toContain("sticky top-0");
    expect(html).toContain('id="drama-search"');
    expect(html).toContain("按题材筛选");
    expect(html).toContain("按形态筛选");
    // 2026-11-30 E 线：重跑导出后爱情 27→33（P0-5 视图重排带入的峰值行多为爱情题材）。
    expect(html).toContain("爱情（33）");
    expect(html).toContain("真人短剧");
    expect(html).toContain("漫剧");
  });

  // 2026-11-30 真机复核 ISSUE-1（R7 只改断言形状）：在追计全部非完结条目
  // （含预约态），2 平台 + 1 预约 = 3 部；明日开播仍只计预约态且 premiereDate
  // 为明天 = 1 部。
  it("“我的追剧”角标数字取自真实追剧数据（mounted 后：在追 3 部 · 明日开播 1 部）", () => {
    watchlistState.entries = [
      platformEntry("王妈在顾家当保姆后全家只会搞笑了"),
      platformEntry("家里家外"),
      reservedEntry("明日开播剧", TOMORROW),
    ];
    // 追剧数据是本地存储面，mounted 闸后才切换（防水合失败）：
    // SSR 首帧只出「我的追剧」入口，mounted 后角标写真实数字。
    const ssr = renderSsr();
    expect(ssr).toContain("我的追剧");
    expect(ssr).not.toContain("在追 3 部");
    expect(render()).toContain("在追 3 部 · 明日开播 1 部");
    const src = readFileSync(resolve(ROOT, "src/components/drama-content.tsx"), "utf8");
    expect(src).toContain("`在追 ${stats?.tracking ?? 0} 部 · 明日开播 ${tomorrowCount} 部`");
  });

  it("口径说明全页只剩徽章一处：旧分散文案删除，徽章悬停文案只出现一次", () => {
    watchlistState.entries = [];
    const html = render();
    expect(html).toMatch(/数据口径 · (今日快照（2026-11-30）|昨日快照（2026-11-30）|快照为 \d+ 天前（2026-11-30）|快照 2026-11-30)/);
    // 徽章 title 里的完整口径：每句只出现一次（不在各区重复）。
    expect(html.match(/数字缺失留空/g)?.length).toBe(1);
    expect(html.match(/档期为平台预计/g)?.length).toBe(1);
    expect(html.match(/漫剧按统一数据的形态分区/g)?.length).toBe(1);
    // 已删除的分散文案：全页不得再出现；来源句只在徽章 title 里出现一次。
    expect(html).not.toContain("平台卡只带你到平台入口");
    expect(html).not.toContain("题材只标核实过的");
    expect(html).not.toContain("关闭弹窗不会丢数据");
    expect(html.match(/搜短剧公开榜单/g)?.length).toBe(1);
    expect(html).not.toContain("榜单只给了月份");
  });

  it("续季互链：王妈 S1 卡上有 S2 锚点、S2 卡上有 S1 锚点", () => {
    watchlistState.entries = [];
    const html = render();
    expect(html).toContain("#drama-dr_37cccd67c2");
    expect(html).toContain("#drama-dr_237899ed65");
    expect(html).toContain("同系列");
  });

  // 2026-11-30 E 线：重跑导出后热播 41→40、漫剧 9→7（见 drama-unified.test.ts 同源注释）。
  it("榜单/漫剧/日历/平台区齐全：热播 40、漫剧 7 部、改档雷达与月份 Tab 在位", () => {
    watchlistState.entries = [];
    const html = render();
    expect(html).toContain("热播榜（40）");
    expect(html).toContain("十八岁太奶奶驾到，重整家族荣耀第三部");
    expect(html).toContain("漫剧区");
    expect(html).toContain("悍妻当家，靠美食扶起一家软骨头");
    expect(html).toContain("改档雷达");
    expect(html).toContain("2026年12月");
    expect(html).toContain("延期未播");
    expect(html).toContain("统一快照中有 13 部剧");
  });
});
