/**
 * 真榜单区渲染测试（U-D1；2026-11-30 短剧重构 P2-4 / C 线重写）。
 *
 * P2-4 后榜单区的数据源是 GET /api/drama/unified 的每日快照，不再拉
 * 三路 live：本文件按 R7 改写——旧固件（搜短剧 live 榜单的王妈 5001万
 * 热度 / 好雨 8485万最高热度 / 评分 / 分享）已随数据源切换失效，
 * 改为统一 JSON 形状的固件；“历史峰值·待复核”徽章曾随之退役（统一
 * JSON 不带 metricLabel，快照里无数据可贴，不是前端漏贴，见 C 线回报）。
 * 2026-11-30 E 线：adaptDramas 已把峰值口径写进统一 JSON
 * （chart.isPeakMetric，原始 metric 文本含“最高热度”的行才有），
 * 徽章随之恢复——本文件改钉：有标记的行贴徽章、无标记的行不贴。
 *
 * 渲染层只测，不走真实网络：useWatchlist 用 vi.mock 注入固定数据；
 * 统一数据由调用方以 prop 传入（组件不再自己拉三路 live），fetch 不跑
 * （renderToString 不跑 effect）。
 */
import { afterAll, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { DramaRankingsSection } from "../src/components/drama-rankings-section";
import type { DramaUnifiedResponse, UnifiedDrama } from "../src/lib/drama-unified";
import type { WatchEntry } from "../src/lib/watchlist";
import { dramaKeyFor } from "../src/lib/watchlist";

const watchlistState = vi.hoisted(() => ({
  ready: true,
  entries: [] as WatchEntry[],
  storageBlocked: null as string | null,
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

function drama(over: Partial<UnifiedDrama> & { title: string }): UnifiedDrama {
  return {
    id: "dr_0123456789",
    normalizedBaseTitle: over.title,
    season: 1,
    format: "live_action",
    platforms: [],
    monetization: "unknown",
    genres: [],
    ...over,
  };
}

function unifiedData(): DramaUnifiedResponse {
  return {
    ok: true,
    status: "ok",
    snapshotDate: "2026-11-30",
    total: 4,
    items: [
      drama({
        id: "dr_aaaaaaaaaa",
        title: "王妈在顾家当保姆后全家只会搞笑了",
        normalizedBaseTitle: "王妈在顾家当保姆后全家只会搞笑了",
        genres: ["喜剧"],
        totalEpisodes: 86,
        externalUrl: "https://www.soduanju.com/duanju/wangma.html",
        chart: { rank: 1, metricType: "heat", metricValue: 50010000, favorites: 347, likes: 9027 },
      }),
      drama({
        id: "dr_bbbbbbbbbb",
        title: "只拼热度剧",
        genres: [],
        totalEpisodes: 64,
        externalUrl: "https://www.soduanju.com/duanju/wupingfen.html",
        chart: { rank: 2, metricType: "heat", metricValue: 48000000, favorites: 66 },
      }),
      drama({
        id: "dr_cccccccccc",
        title: "好雨知时节",
        externalUrl: "https://www.soduanju.com/duanju/haoyu.html",
        chart: { rank: 1, metricType: "search_index", metricValue: 84850000 },
      }),
      drama({
        id: "dr_dddddddddd",
        title: "王妈在顾家当保姆后全家只会搞笑了第二季",
        normalizedBaseTitle: "王妈在顾家当保姆后全家只会搞笑了",
        season: 2,
        externalUrl: "https://www.soduanju.com/duanju/wangma2.html",
        schedule: { status: "delayed", expectedMonth: "2026-10" },
      }),
    ],
  };
}

function render(unified: { kind: "ready"; data: DramaUnifiedResponse } | { kind: "loading" } | { kind: "failed" }): string {
  // React SSR 在文本与 {expr} 边界插 <!-- -->，断言前先去掉，否则
  // “第 2 季”“热播榜（41）”这类拼出来的文案永远匹配不上。
  return renderToString(
    // 2026-12-10 重试修复：DramaDataState 类型层强制 reload，测试注入空实现。
    createElement(DramaRankingsSection, { unified: { ...unified, reload: () => {} }, onSequelNavigate: () => {} }),
  ).replace(/<!-- -->/g, "");
}

describe("DramaRankingsSection（统一 JSON）", () => {
  it("默认热播榜：首卡标题、主数字、收藏与集数都渲染", () => {
    watchlistState.entries = [];
    const html = render({ kind: "ready", data: unifiedData() });
    expect(html).toContain("真榜单");
    expect(html).toContain("热播榜");
    expect(html).toContain("王妈在顾家当保姆后全家只会搞笑了");
    expect(html).toContain("5001万热度");
    expect(html).toContain("共 86 集");
    expect(html).toContain("喜剧");
    // 缺失的数字留空：第二行只写有的数。
    expect(html).toContain("66万收藏");
    expect(html).not.toContain("评分");
  });

  it("榜单每行都有追剧按钮（预约态：平台待确认）", () => {
    watchlistState.entries = [];
    const html = render({ kind: "ready", data: unifiedData() });
    // 预约态按钮的 title 证明走了 addReserved 口径，不是平台态。
    expect(html).toContain("追剧");
    expect(html).toContain("先按剧名预约追剧，平台待确认");
  });

  it("无峰值标记的热播行不贴峰值徽章：数字原样保留", () => {
    watchlistState.entries = [];
    const html = render({ kind: "ready", data: unifiedData() });
    // 热搜榜首卡不在默认热播 Tab 里（切 Tab 是客户端交互，SSR 只验热播 Tab）；
    // 热播榜数字原样保留、不编口径文案；固件里热播行均无 isPeakMetric
    // 标记，峰值徽章不得凭空出现（2026-11-30 E 线 R7 改写：徽章已恢复，
    // 但只贴给带标记的行，见下一条）。
    expect(html).toContain("5001万热度");
    expect(html).toContain("热搜榜");
    expect(html).not.toContain("历史峰值");
    expect(html).not.toContain("最高热度");
  });

  it("峰值行贴「历史峰值·待复核」徽章、非峰值行不贴", () => {
    watchlistState.entries = [];
    const data = unifiedData();
    // 曼陀罗是 D 线核实的峰值行（reso #1，10638万最高热度）：统一 JSON
    // 里它是 heat 口径 + isPeakMetric（原始 metric 文本含“最高热度”），
    // 故放在默认热播 Tab 的固件里验 SSR 渲染；王妈行（普通热度）与
    // 只拼热度剧行不带标记，对照组。
    data.items.push(
      drama({
        id: "dr_eeeeeeeeee",
        title: "曼陀罗",
        normalizedBaseTitle: "曼陀罗",
        genres: ["爱情"],
        totalEpisodes: 96,
        externalUrl: "https://www.soduanju.com/duanju/mantuoluo.html",
        chart: { rank: 1, metricType: "heat", metricValue: 106380000, isPeakMetric: true },
      }),
    );
    const html = render({ kind: "ready", data });
    expect(html).toContain("曼陀罗");
    expect(html).toContain("10638万热度");
    expect(html).toContain("历史峰值·待复核");
    // 2026-11-30 真机复核 ISSUE-2：徽章须有悬停说明（title 非空），文案按
    // 6675b4e9 原样补回（C 线收敛时删掉的 title）。
    expect(html).toContain('title="这是源站历史峰值、不是当日热度，数字待源站复核"');
    // 全页只此一行是峰值：王妈（普通热度）与只拼热度剧行不贴徽章。
    expect(html.match(/历史峰值·待复核/g)?.length).toBe(1);
  });

  it("续季互链：S1 卡上能看到 S2", () => {
    watchlistState.entries = [];
    const html = render({ kind: "ready", data: unifiedData() });
    expect(html).toContain("同系列");
    expect(html).toContain("第 2 季");
    expect(html).toContain("#drama-dr_dddddddddd");
  });

  it("在追的剧贴“在追”角标", () => {
    watchlistState.entries = [
      {
        key: dramaKeyFor("nav-557388e01d50", "王妈在顾家当保姆后全家只会搞笑了"),
        title: "王妈在顾家当保姆后全家只会搞笑了",
        platformSiteId: "nav-557388e01d50",
        platformTitle: "红果短剧",
        playUrl: "https://example.com/play",
        episode: 10,
        priority: "normal",
        cadence: { kind: "daily" },
        remind: true,
        createdAt: 1,
        updatedAt: 1,
        lastProgressAt: 1,
      },
    ];
    const html = render({ kind: "ready", data: unifiedData() });
    expect(html).toContain("在追");
    // 已在追的行追剧按钮置灰，不再重复加。
    expect(html).toContain("已在追剧清单里");
  });

  it("empty 时只留一行说明，不编榜单", () => {
    watchlistState.entries = [];
    const html = render({
      kind: "ready",
      data: { ok: true, status: "empty", snapshotDate: null, total: 0, items: [] },
    });
    expect(html).toContain("真榜单暂无数据");
    expect(html).not.toContain("王妈在顾家当保姆后全家只会搞笑了");
  });

  it("加载失败时留一行说明，不挂页", () => {
    watchlistState.entries = [];
    const html = render({ kind: "failed" });
    expect(html).toContain("真榜单这次没加载出来");
  });
});
