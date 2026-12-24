/**
 * /drama「继续追」统计口径测试（U-D8）+ 本地进度日志测试。
 *
 * 口径（lib/drama-watch-stats.ts 唯一定义）：
 * - 在追 X 部：节奏非“已完结”的条目数（含预约态；2026-11-30 真机复核
 *   ISSUE-1 改写：预约态此前不计入在追，工具栏角标预约后仍为 0 部）；
 * - 本周看了 Y 集：本地进度日志本周正向增量合计（周一 00:00 起）；
 * - 记录超进度 Z 部：资料站记录的集数大于“看到第几集”的在追剧数
 *   （资料站记录的是总集数、不是已播集数，文案不得断言已更新）；
 *   无基线时为 null（不显示），已完结的剧不计入。
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeDramaWatchStats,
  hasNewEpisodes,
  latestEpisodeText,
  type DramaCheckState,
} from "../src/lib/drama-watch-stats";
import {
  episodesWatchedThisWeek,
  readWatchProgressLog,
  recordWatchProgress,
  WATCH_PROGRESS_LOG_KEY,
  type WatchProgressLogEntry,
} from "../src/lib/watch-progress-log";
import type { WatchEntry } from "../src/lib/watchlist";
import { dramaKeyFor } from "../src/lib/watchlist";

function entry(overrides: Partial<WatchEntry> & { title: string }): WatchEntry {
  return {
    key: dramaKeyFor("nav-test", overrides.title),
    platformSiteId: "nav-test",
    platformTitle: "红果短剧",
    playUrl: "https://example.com/play",
    episode: 0,
    priority: "normal",
    cadence: { kind: "daily" },
    remind: true,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    lastProgressAt: Date.now(),
    ...overrides,
  };
}

function state(dramaKey: string, latestEpisode: number | null): DramaCheckState {
  return { dramaKey, latestEpisode, lastCheckedAt: Date.now(), lastError: null };
}

describe("computeDramaWatchStats", () => {
  it("在追只数非完结；记录超进度只数在追且记录集数大于已看集数", () => {
    const entries = [
      entry({ title: "剧A", episode: 10, cadence: { kind: "daily" } }),
      entry({ title: "剧B", episode: 100, cadence: { kind: "daily" } }),
      entry({ title: "剧C", episode: 50, cadence: { kind: "finished" } }),
    ];
    const states = new Map<string, DramaCheckState>([
      ["nav-test::剧a", state("nav-test::剧a", 12)],
      ["nav-test::剧b", state("nav-test::剧b", 100)],
      // 剧C 已完结：记录 200 大于已看 50，但不计入“记录超进度”。
      ["nav-test::剧c", state("nav-test::剧c", 200)],
    ]);
    const stats = computeDramaWatchStats(entries, states, [], new Date("2026-11-17T12:00:00+08:00"));
    expect(stats.tracking).toBe(2);
    expect(stats.hasNew).toBe(1);
  });

  it("无服务端基线时 hasNew 为 null（不显示，不编 0）", () => {
    const stats = computeDramaWatchStats(
      [entry({ title: "剧A", episode: 1 })],
      new Map(),
      [],
      new Date("2026-11-17T12:00:00+08:00"),
    );
    expect(stats.tracking).toBe(1);
    expect(stats.hasNew).toBeNull();
  });

  it("记录集数等于已看集数时不算记录超进度", () => {
    const entries = [entry({ title: "剧A", episode: 86 })];
    const states = new Map([["nav-test::剧a", state("nav-test::剧a", 86)]]);
    const stats = computeDramaWatchStats(entries, states, [], new Date("2026-11-17T12:00:00+08:00"));
    expect(stats.hasNew).toBe(0);
  });
});

describe("latestEpisodeText / hasNewEpisodes", () => {
  it("有记录显示资料站记录 X 集；记录 null 显示资料站未查到集数；无基线返回 null", () => {
    // 步2改写（R7 不删断言）：latestEpisode 是资料站总集数、不是已播集数，
    // 旧断言「已更至第 86 集」过度断言，按资料站口径改写（线84/117/122）。
    expect(latestEpisodeText(state("k", 86))).toBe("资料站记录 86 集");
    expect(latestEpisodeText(state("k", null))).toBe("资料站未查到集数");
    expect(latestEpisodeText(undefined)).toBeNull();
  });

  it("已完结的剧不贴记录超进度角标", () => {
    const finished = entry({ title: "剧C", episode: 50, cadence: { kind: "finished" } });
    expect(hasNewEpisodes(finished, state("nav-test::剧c", 200))).toBe(false);
    const active = entry({ title: "剧A", episode: 10 });
    expect(hasNewEpisodes(active, state("nav-test::剧a", 12))).toBe(true);
    expect(hasNewEpisodes(active, state("nav-test::剧a", 10))).toBe(false);
    expect(hasNewEpisodes(active, undefined)).toBe(false);
  });

  it("预约态（U-377）：计入在追、不贴记录超进度角标——不进集数检查，无「资料站未查到集数」噪音", () => {
    const reserved: WatchEntry = {
      ...entry({ title: "待开播剧", episode: 0, cadence: { kind: "unknown" } }),
      key: "reserved::待开播剧",
      platformSiteId: "",
      platformTitle: "平台待确认",
      playUrl: "",
      premiereDate: "2026-11-30",
    };
    const stats = computeDramaWatchStats([reserved], new Map(), [], new Date());
    // 2026-11-30 真机复核 ISSUE-1（R7 只改断言形状）：预约态计入在追——
    // 工具栏“在追 X 部”须在预约后立即 +1；记录超进度仍不计预约态（无检查基线）。
    expect(stats.tracking).toBe(1);
    expect(stats.hasNew).toBeNull();
    // 即使服务端误带一条基线，预约行也不贴角标、不显示记录集数
    expect(hasNewEpisodes(reserved, state(reserved.key, 99))).toBe(false);
    expect(latestEpisodeText(undefined)).toBeNull();
  });
});

describe("episodesWatchedThisWeek", () => {
  // 2026-11-17 是周二；本周一起点为 2026-11-16 00:00（本地时间）。
  const now = new Date("2026-11-17T12:00:00+08:00");
  const log: WatchProgressLogEntry[] = [
    { key: "a", at: Date.parse("2026-11-16T10:00:00+08:00"), from: 3, to: 5 },
    { key: "b", at: Date.parse("2026-11-17T09:00:00+08:00"), from: 0, to: 4 },
    // 上周的（周日 23:00）不计入本周。
    { key: "c", at: Date.parse("2026-11-15T23:00:00+08:00"), from: 0, to: 10 },
    // 往回改的负增量不计入。
    { key: "d", at: Date.parse("2026-11-17T10:00:00+08:00"), from: 8, to: 6 },
  ];
  it("只加本周正向增量", () => {
    expect(episodesWatchedThisWeek(log, now)).toBe(6);
  });
});

describe("recordWatchProgress（localStorage 桩）", () => {
  let store: Map<string, string>;
  beforeEach(() => {
    store = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("只记正向增量；往回改不记", () => {
    recordWatchProgress("a", 3, 5, Date.parse("2026-11-17T10:00:00+08:00"));
    recordWatchProgress("a", 5, 4, Date.parse("2026-11-17T11:00:00+08:00"));
    const log = readWatchProgressLog();
    expect(log).toHaveLength(1);
    expect(log[0]).toEqual({ key: "a", at: Date.parse("2026-11-17T10:00:00+08:00"), from: 3, to: 5 });
  });

  it("坏日志读出来是空数组，不抛错", () => {
    store.set(WATCH_PROGRESS_LOG_KEY, "not json");
    expect(readWatchProgressLog()).toEqual([]);
    store.set(WATCH_PROGRESS_LOG_KEY, JSON.stringify([{ key: 1, at: "x" }]));
    expect(readWatchProgressLog()).toEqual([]);
  });
});

describe("G2 前端文案诚实守卫（步2）", () => {
  // latestEpisode 是资料站记录的总集数、不是已播集数（线84/117/122）：
  // 用户可见文案只能说「资料站记录 N 集 / 记录超进度」，不得断言已更新。
  // 源码层覆盖两消费面（清单页 + drama-content「继续追」区）与添加面
  // 覆盖明示（线180 补强：正向断言防误删假绿）。
  const HERE = dirname(fileURLToPath(import.meta.url));
  /** overlay 与 apps/web 两份布局下都指向包根（照 admin-auth-source-guard 先例）。 */
  const ROOT = resolve(HERE, "..");
  const readSource = (rel: string) => readFileSync(resolve(ROOT, rel), "utf8");
  const stripComments = (src: string) =>
    src
      .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
      .split(/\r?\n/)
      .map((line) => (line.trim().startsWith("//") ? " ".repeat(line.length) : line))
      .join("\n");

  it("单元层：latestEpisodeText 只说资料站记录，不匹配已更新类断言", () => {
    expect(latestEpisodeText(state("k", 86))).toContain("资料站记录 86 集");
    expect(latestEpisodeText(state("k", 86))).not.toMatch(/已更至|已更新|更新至第/);
    expect(latestEpisodeText(state("k", null))).toBe("资料站未查到集数");
  });

  it.each([
    "src/app/me/watchlist/page.tsx",
    "src/components/drama-content.tsx",
  ])("双消费面源码层：%s 无旧断言且新文案在位", (rel) => {
    const codeOnly = stripComments(readSource(rel));
    for (const forbidden of ["已更至", "有新集", "未查到最新集数"]) {
      expect(codeOnly, `旧断言「${forbidden}」仍在 ${rel} 可见文案里`).not.toContain(forbidden);
    }
    expect(codeOnly).toContain("记录超进度");
    expect(codeOnly).toContain("资料站未查到集数");
  });

  it("覆盖明示正向断言：清单页页头与添加面均明示自动查集覆盖范围", () => {
    const page = stripComments(readSource("src/app/me/watchlist/page.tsx"));
    const addButton = stripComments(readSource("src/components/watchlist-add-button.tsx"));
    expect(page).toContain("精选连载剧会自动查资料站记录的集数");
    expect(addButton).toContain("精选连载剧会自动查资料站集数");
  });
});
