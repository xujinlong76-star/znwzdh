/**
 * 短剧统一快照自动刷新（M1）守卫。
 *
 * 背景：/drama 只读 data/dist/dramas.unified.json，但此前只有手工 CLI
 * （exportDramaSnapshots + adaptDramas）能重生成它；每日的
 * drama_calendar_refresh / drama_rankings_refresh 只更新 DB 快照，
 * 页面数据因此停在 2026-11-30。drama_unified_refresh 必须把两路
 * DB 快照 + 热门剧静态文件重新清洗成统一快照并原子落盘。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.ts";
import { createContext, type AppContext } from "../src/context.ts";
import {
  DRAMA_CALENDAR_SNAPSHOT_KEY,
  YUYUE_SOURCE_NAME,
  YUYUE_URL,
  type DramaCalendarSnapshot,
} from "../src/drama/calendar.ts";
import {
  DRAMA_RANKINGS_SNAPSHOT_KEY,
  RANKING_LISTS,
  type DramaRankingsSnapshot,
  type RankingEntry,
  type RankingListKind,
} from "../src/drama/ranking-lists.ts";
import { handleDramaUnifiedRefresh } from "../src/jobs/tasks/drama-unified.task.ts";
import { DEFAULT_CRON_SCHEDULES, JOB_KINDS } from "../src/jobs.ts";
import { DEFAULT_SCHEDULES } from "../src/jobs/schedules.ts";

/** 2026-12-11 01:30 上海时间（UTC 仍是 12-10，snapshotDate 必须按上海日）。 */
const NOW = Date.parse("2026-12-10T17:30:00Z");

function rankingEntry(overrides: Partial<RankingEntry> & { title: string }): RankingEntry {
  return {
    rank: 1,
    key: overrides.title.trim().toLowerCase(),
    detailUrl: "https://www.soduanju.com/duanju/test.html",
    metric: null,
    metricLabel: null,
    rating: null,
    favorites: null,
    shares: null,
    likes: null,
    totalEpisodes: null,
    genre: null,
    actors: [],
    ...overrides,
  };
}

function rankingsSnapshot(): DramaRankingsSnapshot {
  const lists = {} as DramaRankingsSnapshot["lists"];
  for (const config of RANKING_LISTS) {
    lists[config.kind] = {
      kind: config.kind,
      label: config.label,
      sourceUrl: config.url,
      sourceName: config.sourceName,
      fetchedAt: NOW,
      sourceDateModified: null,
      entries: [],
      droppedTitles: 0,
      lastError: null,
      lastOkAt: NOW,
    };
  }
  lists.rebo.entries = [
    rankingEntry({
      title: "榜单新剧",
      metric: 1234,
      metricLabel: "热度",
      favorites: 56,
      likes: 78,
      totalEpisodes: 60,
      genre: "甜宠",
    }),
  ];
  return { version: 1, source: "soduanju-rankings", fetchedAt: NOW, lists };
}

function calendarSnapshot(): DramaCalendarSnapshot {
  return {
    version: 1,
    source: "soduanju-yuyue",
    sourceUrl: "https://www.soduanju.com/paihang/yuyue.html",
    sourceName: "搜短剧预约榜",
    fetchedAt: NOW,
    sourceDateModified: null,
    entries: [
      {
        title: "日历新剧",
        key: "日历新剧",
        dateKind: "day",
        month: 12,
        year: 2026,
        day: 15,
        premiereDate: "2026-12-15",
        reservations: 12.3,
        rawLabel: "预计12月15日上线",
      },
      {
        title: "超期未播剧",
        key: "超期未播剧",
        dateKind: "day",
        month: 12,
        year: 2026,
        day: 1,
        premiereDate: "2026-12-01",
        reservations: 3.2,
        rawLabel: "预计12月1日上线",
      },
    ],
    changes: [],
    dropped: [],
    lastError: null,
    lastOkAt: NOW,
  };
}

describe("drama_unified_refresh", () => {
  let dir: string;
  let ctx: AppContext;
  let outputPath: string;
  let featuredPath: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-drama-unified-"));
    outputPath = join(dir, "dist", "dramas.unified.json");
    featuredPath = join(dir, "drama-featured.json");
    writeFileSync(
      featuredPath,
      JSON.stringify({
        dramas: [
          {
            title: "热门精选剧",
            platformSiteId: "hongguo",
            platformTitle: "红果短剧",
            url: "https://example.com/drama/hot",
            linkNote: "剧目页",
            episodesKnown: 20,
            totalEpisodes: 80,
            genres: ["古装"],
            check: { kind: "none", reason: "测试夹具" },
          },
        ],
      }),
      "utf8",
    );
    const config = loadConfig({
      mode: "lite",
      sqlitePath: join(dir, "drama-unified.db"),
      embedding: {
        model: "Xenova/bge-small-zh-v1.5",
        endpoint: "https://hf-mirror.com",
        dtype: "q8",
        cacheDir: join(dir, "models"),
        dim: 512,
        enabled: false,
      },
      llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
      fetch: {
        timeoutMs: 2000,
        maxBytes: 262144,
        maxRedirects: 2,
        allowPrivateNetworks: false,
        userAgent: "NavHubTest/0.1",
      },
      corsOrigins: ["*"],
    });
    ctx = await createContext(config);
  });

  afterAll(async () => {
    await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("任务种类已登记为每日排期", () => {
    expect(JOB_KINDS).toContain("drama_unified_refresh");
    expect(DEFAULT_SCHEDULES.drama_unified_refresh.cron).toBe("DAILY");
    expect(
      DEFAULT_CRON_SCHEDULES.filter((s) => s.kind === "drama_unified_refresh"),
    ).toEqual([{ kind: "drama_unified_refresh", intervalMs: 86_400_000 }]);
  });

  it("快照尚未就绪时抛错走任务重试，不写空文件", async () => {
    writeFileSync(join(dir, "sentinel.txt"), "keep", "utf8");
    await expect(
      handleDramaUnifiedRefresh(ctx, { now: () => NOW, outputPath, featuredPath, readPaths: [outputPath], pollWaitMs: 0 }),
    ).rejects.toThrow("快照尚未就绪");
    expect(existsSync(outputPath)).toBe(false);
  });

  it("由 DB 快照 + 热门剧重生成统一快照并记事件", async () => {
    await ctx.repo.setSystemState(DRAMA_CALENDAR_SNAPSHOT_KEY, calendarSnapshot());
    await ctx.repo.setSystemState(DRAMA_RANKINGS_SNAPSHOT_KEY, rankingsSnapshot());

    const summary = await handleDramaUnifiedRefresh(ctx, {
      now: () => NOW,
      outputPath,
      featuredPath,
      readPaths: [outputPath],
      pollWaitMs: 0,
    });

    expect(summary.ok).toBe(true);
    // snapshotDate 是数据日期（两路 fetchedAt 的较旧者），不是生成日
    expect(summary.snapshotDate).toBe("2026-12-11");
    expect(summary.generatedAt).toBe(new Date(NOW).toISOString());
    expect(summary.total).toBe(4);
    expect(summary.rawCounts).toEqual({ charts: 1, calendar: 2, hot: 1 });
    expect(summary.outputPath).toBe(outputPath);

    const parsed = JSON.parse(readFileSync(outputPath, "utf8")) as {
      snapshotDate: string;
      generatedAt: string;
      calendarFetchedAt: number;
      rankingsFetchedAt: number;
      total: number;
      items: Array<Record<string, unknown>>;
      sources?: Array<{ kind: string; name: string; url: string }>;
    };
    expect(parsed.snapshotDate).toBe("2026-12-11");
    expect(parsed.generatedAt).toBe(new Date(NOW).toISOString());
    expect(parsed.calendarFetchedAt).toBe(NOW);
    expect(parsed.rankingsFetchedAt).toBe(NOW);
    expect(parsed.total).toBe(4);
    // PR1：payload 带 sources 恰 4 条（name=sourceName，顺序
    // rebo→reso→shoucang→calendar），引现有常量零新字面量。
    expect(parsed.sources).toEqual([
      ...RANKING_LISTS.map((c) => ({
        kind: "rankings",
        name: c.sourceName,
        url: c.url,
      })),
      { kind: "calendar", name: YUYUE_SOURCE_NAME, url: YUYUE_URL },
    ]);
    const byTitle = new Map(parsed.items.map((item) => [item.title, item]));
    expect(byTitle.get("榜单新剧")).toMatchObject({
      totalEpisodes: 60,
      genres: ["爱情"],
      // metricValue 为绝对值；favorites/likes 沿用榜单万单位（见 raw-inputs 注释）
      chart: { rank: 1, metricType: "heat", metricValue: 12340000, favorites: 56, likes: 78 },
    });
    expect(byTitle.get("日历新剧")).toMatchObject({
      schedule: { status: "upcoming", releaseDate: "2026-12-15", expectedMonth: "2026-12" },
    });
    expect(byTitle.get("超期未播剧")).toMatchObject({
      schedule: { status: "delayed", releaseDate: "2026-12-01", expectedMonth: "2026-12" },
    });
    expect(byTitle.get("热门精选剧")).toMatchObject({
      platforms: ["红果"],
      totalEpisodes: 80,
      genres: ["古风"],
      externalUrl: "https://example.com/drama/hot",
    });

    const rows = await ctx.repo.raw(
      "SELECT meta FROM events WHERE kind =? ORDER BY id DESC LIMIT 1",
      ["drama_unified_refresh"],
    );
    expect(rows.length).toBe(1);
    expect(JSON.parse(String(rows[0]?.meta))).toMatchObject({ ok: true, total: 4 });
  });

  it("单边快照归零时保留现有统一快照并抛错重试（F2）", async () => {
    const before = readFileSync(outputPath, "utf8");
    // 日历快照被清空（模拟上游异常归零），榜单仍在
    await ctx.repo.setSystemState(DRAMA_CALENDAR_SNAPSHOT_KEY, {
      ...calendarSnapshot(),
      entries: [],
    });
    await expect(
      handleDramaUnifiedRefresh(ctx, { now: () => NOW, outputPath, featuredPath, readPaths: [outputPath], pollWaitMs: 0 }),
    ).rejects.toThrow("单边快照缺失");
    expect(readFileSync(outputPath, "utf8")).toBe(before);
    // 恢复日历快照，供后续用例使用
    await ctx.repo.setSystemState(DRAMA_CALENDAR_SNAPSHOT_KEY, calendarSnapshot());
  });

  it("快照陈旧时 snapshotDate 按数据日期盖章，不冒充今日（F4）", async () => {
    const staleNow = NOW + 5 * 86_400_000;
    const summary = await handleDramaUnifiedRefresh(ctx, {
      now: () => staleNow,
      outputPath,
      featuredPath,
      readPaths: [outputPath],
      pollWaitMs: 0,
    });
    expect(summary.ok).toBe(true);
    expect(summary.snapshotDate).toBe("2026-12-11");
    expect(summary.generatedAt).toBe(new Date(staleNow).toISOString());
  });

  it("榜单全失败时数据日期不推进（N2：顶层 fetchedAt 不当数据日期）", async () => {
    const stale = rankingsSnapshot();
    // 模拟今日抓取全失败：顶层 fetchedAt 推进到今日，per-list lastOkAt 停在 5 天前
    stale.fetchedAt = NOW + 5 * 86_400_000;
    stale.lists.rebo.fetchedAt = NOW + 5 * 86_400_000;
    stale.lists.rebo.lastOkAt = NOW;
    stale.lists.rebo.lastError = "抓取失败";
    await ctx.repo.setSystemState(DRAMA_RANKINGS_SNAPSHOT_KEY, stale);
    const cal = calendarSnapshot();
    cal.fetchedAt = NOW + 5 * 86_400_000;
    cal.lastOkAt = NOW + 5 * 86_400_000;
    await ctx.repo.setSystemState(DRAMA_CALENDAR_SNAPSHOT_KEY, cal);
    const summary = await handleDramaUnifiedRefresh(ctx, {
      now: () => NOW + 5 * 86_400_000,
      outputPath,
      featuredPath,
      readPaths: [outputPath],
      pollWaitMs: 0,
    });
    expect(summary.ok).toBe(true);
    // 榜单数据停在 2026-12-11，数据日期不得盖成今日 2026-12-16
    expect(summary.snapshotDate).toBe("2026-12-11");
    expect(summary.rankingsFetchedAt).toBe(NOW);
    await ctx.repo.setSystemState(DRAMA_RANKINGS_SNAPSHOT_KEY, rankingsSnapshot());
    await ctx.repo.setSystemState(DRAMA_CALENDAR_SNAPSHOT_KEY, calendarSnapshot());
  });

  it("featured 读取失败时保留现有统一快照（F2）", async () => {
    const before = readFileSync(outputPath, "utf8");
    await expect(
      handleDramaUnifiedRefresh(ctx, {
        now: () => NOW,
        outputPath,
        featuredPath: join(dir, "missing-featured.json"),
        readPaths: [outputPath],
        pollWaitMs: 0,
      }),
    ).rejects.toThrow("热门剧文件读取失败");
    expect(readFileSync(outputPath, "utf8")).toBe(before);
  });

  it("数据日期倒退时拒绝覆盖（F4）", async () => {
    const before = readFileSync(outputPath, "utf8");
    const old = calendarSnapshot();
    old.fetchedAt = NOW - 10 * 86_400_000;
    old.lastOkAt = NOW - 10 * 86_400_000;
    await ctx.repo.setSystemState(DRAMA_CALENDAR_SNAPSHOT_KEY, old);
    await expect(
      handleDramaUnifiedRefresh(ctx, {
        now: () => NOW,
        outputPath,
        featuredPath,
        readPaths: [outputPath],
        pollWaitMs: 0,
      }),
    ).rejects.toThrow("数据日期倒退");
    expect(readFileSync(outputPath, "utf8")).toBe(before);
    await ctx.repo.setSystemState(DRAMA_CALENDAR_SNAPSHOT_KEY, calendarSnapshot());
  });

  it("基线在服务时单边首写不得遮蔽基线（N3）", async () => {
    const baselinePath = join(dir, "baseline.json");
    writeFileSync(
      baselinePath,
      JSON.stringify({ snapshotDate: "2026-12-11", total: 2, items: [{ title: "基线剧一" }, { title: "基线剧二" }] }),
      "utf8",
    );
    const freshOutput = join(dir, "fresh", "dramas.unified.json");
    await ctx.repo.setSystemState(DRAMA_CALENDAR_SNAPSHOT_KEY, {
      ...calendarSnapshot(),
      entries: [],
    });
    await expect(
      handleDramaUnifiedRefresh(ctx, {
        now: () => NOW,
        outputPath: freshOutput,
        featuredPath,
        readPaths: [freshOutput, baselinePath],
        pollWaitMs: 0,
      }),
    ).rejects.toThrow("单边快照缺失");
    expect(existsSync(freshOutput)).toBe(false);
    await ctx.repo.setSystemState(DRAMA_CALENDAR_SNAPSHOT_KEY, calendarSnapshot());
  });

  it("无好文件时单边可用先产出（F2 首产口径）", async () => {
    const freshOutput = join(dir, "first", "dramas.unified.json");
    await ctx.repo.setSystemState(DRAMA_CALENDAR_SNAPSHOT_KEY, {
      ...calendarSnapshot(),
      entries: [],
    });
    const summary = await handleDramaUnifiedRefresh(ctx, {
      now: () => NOW,
      outputPath: freshOutput,
      featuredPath,
      readPaths: [freshOutput],
      pollWaitMs: 0,
    });
    expect(summary.ok).toBe(true);
    expect(summary.total).toBeGreaterThan(0);
    await ctx.repo.setSystemState(DRAMA_CALENDAR_SNAPSHOT_KEY, calendarSnapshot());
  });

  it("条目塌陷过半时拒绝覆盖（F2 残留）", async () => {
    const bigOutput = join(dir, "big", "dramas.unified.json");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(dir, "big"), { recursive: true });
    writeFileSync(
      bigOutput,
      JSON.stringify({
        snapshotDate: "2026-12-11",
        total: 100,
        items: Array.from({ length: 100 }, (_, i) => ({ title: `旧剧${i}` })),
      }),
      "utf8",
    );
    await expect(
      handleDramaUnifiedRefresh(ctx, {
        now: () => NOW,
        outputPath: bigOutput,
        featuredPath,
        readPaths: [bigOutput],
        pollWaitMs: 0,
      }),
    ).rejects.toThrow("条目塌陷");
  });

  it("单边缺失时轮询等上游落快照后成功（N8）", async () => {
    await ctx.repo.setSystemState(DRAMA_CALENDAR_SNAPSHOT_KEY, {
      ...calendarSnapshot(),
      entries: [],
    });
    let sleeps = 0;
    const summary = await handleDramaUnifiedRefresh(ctx, {
      now: () => NOW,
      outputPath,
      featuredPath,
      readPaths: [outputPath],
      pollWaitMs: 30_000,
      sleep: async () => {
        sleeps += 1;
        // 模拟上游在轮询期间完成刷新
        await ctx.repo.setSystemState(DRAMA_CALENDAR_SNAPSHOT_KEY, calendarSnapshot());
      },
    });
    expect(summary.ok).toBe(true);
    expect(sleeps).toBeGreaterThan(0);
  });

  it("部分榜单失败时数据日期取陈旧榜（N2 保守口径）", async () => {
    const snap = rankingsSnapshot();
    snap.fetchedAt = NOW + 3 * 86_400_000;
    snap.lists.rebo.fetchedAt = NOW + 3 * 86_400_000;
    snap.lists.rebo.lastOkAt = NOW + 3 * 86_400_000;
    snap.lists.reso.entries = [rankingEntry({ title: "陈旧榜剧" })];
    snap.lists.reso.lastOkAt = NOW;
    snap.lists.reso.lastError = "抓取失败";
    await ctx.repo.setSystemState(DRAMA_RANKINGS_SNAPSHOT_KEY, snap);
    const cal = calendarSnapshot();
    cal.fetchedAt = NOW + 3 * 86_400_000;
    cal.lastOkAt = NOW + 3 * 86_400_000;
    await ctx.repo.setSystemState(DRAMA_CALENDAR_SNAPSHOT_KEY, cal);
    const summary = await handleDramaUnifiedRefresh(ctx, {
      now: () => NOW + 3 * 86_400_000,
      outputPath,
      featuredPath,
      readPaths: [outputPath],
      pollWaitMs: 0,
    });
    expect(summary.ok).toBe(true);
    expect(summary.snapshotDate).toBe("2026-12-11");
    await ctx.repo.setSystemState(DRAMA_RANKINGS_SNAPSHOT_KEY, rankingsSnapshot());
    await ctx.repo.setSystemState(DRAMA_CALENDAR_SNAPSHOT_KEY, calendarSnapshot());
  });

  it("日历条目全在窗口外不算缺失（不连带冻结榜单）", async () => {
    const cal = calendarSnapshot();
    cal.entries = [
      {
        title: "远期开播剧",
        key: "远期开播剧",
        dateKind: "day",
        month: 3,
        year: 2027,
        day: 1,
        premiereDate: "2027-03-01",
        reservations: 1,
        rawLabel: "预计3月1日上线",
      },
    ];
    await ctx.repo.setSystemState(DRAMA_CALENDAR_SNAPSHOT_KEY, cal);
    const summary = await handleDramaUnifiedRefresh(ctx, {
      now: () => NOW,
      outputPath,
      featuredPath,
      readPaths: [outputPath],
      pollWaitMs: 0,
    });
    expect(summary.ok).toBe(true);
    await ctx.repo.setSystemState(DRAMA_CALENDAR_SNAPSHOT_KEY, calendarSnapshot());
  });

  it("两路均无可用数据时刻时抛错不崩（fetchedAts 空守卫）", async () => {
    const cal = calendarSnapshot();
    cal.fetchedAt = 0;
    await ctx.repo.setSystemState(DRAMA_CALENDAR_SNAPSHOT_KEY, cal);
    const snap = rankingsSnapshot();
    snap.fetchedAt = 0;
    for (const list of Object.values(snap.lists)) {
      list.fetchedAt = 0;
      list.lastOkAt = null;
    }
    await ctx.repo.setSystemState(DRAMA_RANKINGS_SNAPSHOT_KEY, snap);
    await expect(
      handleDramaUnifiedRefresh(ctx, {
        now: () => NOW,
        outputPath,
        featuredPath,
        readPaths: [outputPath],
        pollWaitMs: 0,
      }),
    ).rejects.toThrow("无可用数据时刻");
    await ctx.repo.setSystemState(DRAMA_CALENDAR_SNAPSHOT_KEY, calendarSnapshot());
    await ctx.repo.setSystemState(DRAMA_RANKINGS_SNAPSHOT_KEY, rankingsSnapshot());
  });

  it("塌陷守卫陈旧逃生口：现有快照落后 ≥7 天时放行（R6）", async () => {
    const staleBig = join(dir, "stalebig", "dramas.unified.json");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(dir, "stalebig"), { recursive: true });
    writeFileSync(
      staleBig,
      JSON.stringify({
        snapshotDate: "2026-11-20",
        total: 100,
        items: Array.from({ length: 100 }, (_, i) => ({ title: `旧剧${i}` })),
      }),
      "utf8",
    );
    const summary = await handleDramaUnifiedRefresh(ctx, {
      now: () => NOW,
      outputPath: staleBig,
      featuredPath,
      readPaths: [staleBig],
      pollWaitMs: 0,
    });
    expect(summary.ok).toBe(true);
  });

  it("现有快照日期畸形时不永久阻断（N8/S7）", async () => {
    const badOutput = join(dir, "baddate", "dramas.unified.json");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(dir, "baddate"), { recursive: true });
    writeFileSync(
      badOutput,
      JSON.stringify({
        snapshotDate: "9999-99-99",
        total: 2,
        items: [{ title: "坏日期剧一" }, { title: "坏日期剧二" }],
      }),
      "utf8",
    );
    const summary = await handleDramaUnifiedRefresh(ctx, {
      now: () => NOW,
      outputPath: badOutput,
      featuredPath,
      readPaths: [badOutput],
      pollWaitMs: 0,
    });
    expect(summary.ok).toBe(true);
    expect(summary.snapshotDate).toBe("2026-12-11");
  });

  it("停机信号下不覆盖已生成的统一快照", async () => {
    const before = readFileSync(outputPath, "utf8");
    const summary = await handleDramaUnifiedRefresh(ctx, {
      now: () => NOW + 86_400_000,
      outputPath,
      featuredPath,
      readPaths: [outputPath],
      pollWaitMs: 0,
      run: { shouldStop: () => true } as never,
    });
    expect(summary.ok).toBe(false);
    expect(summary.error).toContain("停机中止");
    expect(readFileSync(outputPath, "utf8")).toBe(before);
  });
});
