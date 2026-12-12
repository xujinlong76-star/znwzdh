/**
 * F-02 回归锁：/drama 榜单/日历里同一剧名出现多次时不得报 React duplicate key。
 *
 * 根因（2026-11-24 点测 F-02）：开播日历「刚开播」区用裸剧名作 key，而
 * buildCalendarSnapshot 会把同一剧名的多次下榜都记进 dropped（掉榜→重回榜
 * →再掉榜），同名记录一多就撞 key（实测「早安，林思忆」）；榜单 entry.key
 * 是归一化剧名，源榜单同名多行同样会撞。修法是 key 一律加唯一后缀。
 *
 * 2026-11-30 短剧重构 P2-4 / C 线按 R7 改写：数据源切到统一 JSON 后，
 * 同名多行的根因已不存在——统一 JSON 里标题唯一（161/161），每部剧有
 * 构建时稳定哈希 dr_ id；榜单/日历/热门剧的 key 一律用 drama.id（全局唯一），
 * 不再用裸剧名或归一化键加后缀。渲染断言改为“同 IP 不同季都渲染”，
 * 源码锁改为“key 必须取自 drama.id、不得再用裸剧名”。
 *
 * 渲染层只测，不走真实网络：useWatchlist 用 vi.mock 注入固定数据；
 * 统一数据由调用方以 prop 传入，fetch 不跑（renderToString 不跑 effect）。
 *
 * 注意：React 的 duplicate key 警告只在客户端 reconciler 里打出，
 * renderToString（服务端渲染）下不触发——实测旧代码（裸剧名 key）下
 * console.error 也是空的，卡 console 抓不到这个 bug。所以 key 的唯一性
 * 用源码锁直接断言（与 me-pages / url-hygiene 等守卫同一做法），渲染
 * 断言只保证修 key 没有顺手把重复行吞掉（同名行必须都渲染出来）。
 */
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { DramaCalendarSection } from "../src/components/drama-calendar-section";
import { DramaRankingsSection } from "../src/components/drama-rankings-section";
import type { DramaUnifiedResponse, UnifiedDrama } from "../src/lib/drama-unified";
import type { WatchEntry } from "../src/lib/watchlist";

const HERE = dirname(fileURLToPath(import.meta.url));
function overlayRoot(): string {
  const candidates = [resolve(HERE, ".."), resolve(HERE, "..", "..", "web-overlay")];
  // 跨平台判定：Windows 路径分隔符是反斜杠，历史只用 "/web-overlay/" 匹配
  // 导致在 Windows 上永远定位不到根目录。用 basename 判定目录名，兼容两种分隔符。
  const isOverlayDir = (p: string) => basename(p) === "web-overlay";
  const hit = candidates.find((p) => isOverlayDir(p) && existsSync(p));
  if (!hit) throw new Error("无法定位 web-overlay 根目录");
  return hit;
}
const ROOT = overlayRoot();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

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

/** 同 IP 两季 + 改档 + 月份待定：旧 F-02 的“同名多行”在统一 JSON 里的对应形态。 */
function unifiedData(): DramaUnifiedResponse {
  return {
    ok: true,
    status: "ok",
    snapshotDate: "2026-11-30",
    total: 4,
    items: [
      drama({
        id: "dr_aaaaaaaaaa",
        title: "早安，林思忆",
        schedule: { status: "upcoming", releaseDate: "2026-12-05" },
        chart: { rank: 1, metricType: "heat", metricValue: 100000 },
        externalUrl: "https://www.soduanju.com/duanju/zaoan.html",
      }),
      drama({
        id: "dr_bbbbbbbbbb",
        title: "早安，林思忆第二季",
        normalizedBaseTitle: "早安，林思忆",
        season: 2,
        schedule: { status: "delayed", expectedMonth: "2026-10" },
      }),
      drama({
        id: "dr_cccccccccc",
        title: "改档剧",
        schedule: {
          status: "upcoming",
          releaseDate: "2026-12-20",
          expectedMonth: "2026-12",
          previousDate: "2026-12-01",
        },
      }),
      drama({
        id: "dr_dddddddddd",
        title: "月份待定剧",
        schedule: { status: "upcoming", expectedMonth: "2027-01" },
      }),
    ],
  };
}

/** 渲染并返回 html（renderToString 不跑 effect、不打 duplicate key 警告）。
 * 2026-12-10 重试修复：DramaDataState 类型层强制 reload，注入空实现。 */
function renderHtml(element: React.ReactElement): string {
  return renderToString(element);
}

describe("F-02：重复剧名不得报 duplicate key", () => {
  it("日历各区同 IP 两季：两季都渲染", () => {
    const html = renderHtml(
      createElement(DramaCalendarSection, {
        unified: { kind: "ready", data: unifiedData(), reload: () => {} },
      }),
    );
    expect(html).toContain("早安，林思忆");
    expect(html).toContain("早安，林思忆第二季");
    expect(html).toContain("改档雷达");
    expect(html).toContain("刚开播");
    expect(html).toContain("延期未播");
  });

  it("榜单同 IP 两季：S1 行渲染，续季互链指向 S2", () => {
    const html = renderHtml(
      createElement(DramaRankingsSection, {
        unified: { kind: "ready", data: unifiedData(), reload: () => {} },
        onSequelNavigate: () => {},
      }),
    );
    expect(html).toContain("早安，林思忆");
    expect(html).toContain("同系列");
    expect(html).toContain("#drama-dr_bbbbbbbbbb");
  });

  it("key 唯一性源码锁：榜单/日历/热门剧的 key 一律取自 dr_ id，不得再用裸剧名（或裸归一化键）作 key", () => {
    const calendar = read("src/components/drama-calendar-section.tsx");
    expect(calendar).not.toContain("key={item.title}");
    expect(calendar).not.toContain("key={i.title}");
    expect(calendar).not.toContain("key={`${item.title}");
    expect(calendar).not.toContain("key={`${i.title}");
    expect(calendar).toContain("key={drama.id}");
    const rankings = read("src/components/drama-rankings-section.tsx");
    expect(rankings).not.toContain("key={entry.key}");
    expect(rankings).not.toContain("key={`${entry.key}");
    expect(rankings).toContain("key={drama.id}");
    const content = read("src/components/drama-content.tsx");
    expect(content).not.toContain("key={`${r.label}-${r.title}");
    expect(content).not.toContain("key={`cal-${c.title}");
    expect(content).toContain("key={drama.id}");
  });
});

describe("F-03/F-04：匿名可读端点的 BFF 与视图接线", () => {
  it("BFF：无会话时 drama-check-states / custom-sites 的 GET 回空而不 401", () => {
    const src = read("src/app/api/me/[[...path]]/route.ts");
    expect(src).toContain("path[0] === 'drama-check-states'");
    expect(src).toContain("states: []");
    expect(src).toContain("path[0] === 'custom-sites'");
    expect(src).toContain("anonymous: true");
    // 其他端点仍 401：匿名短路只覆盖上面两条 GET。
    expect(src).toContain("return NextResponse.json({ error: '未登录' }, { status: 401");
  });

  it("我的站点视图：anonymous 标志走登录提示，401 兜底分支仍在", () => {
    const view = read("src/components/user-center/custom-sites-view.tsx");
    expect(view).toContain("data.anonymous");
    expect(view).toContain("setState('anonymous')");
    expect(view).toContain("if (res.status === 401) throw new Error('ANON')");
  });
});
