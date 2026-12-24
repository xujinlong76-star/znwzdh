/**
 * 追剧提醒判定 parity + 诚实载荷守卫（209 派单包单 A）。
 *
 * 前端 lib/watchlist.ts isReminderDue（浏览器本地日）与服务端
 * brief.ts isWatchReminderDue（Asia/Shanghai 日）是同一判定的两份移植，
 * 此前无共享 fixture：改一侧（如去掉 dismissedOn）另一侧无红灯。
 * 本文件用同一组 fixture 逐条断言两侧判定相等且等于期望值；
 * 时区差异按 brief.ts 注释口径处理——fixture 固定在 Asia/Shanghai
 * 日历日上构造（本进程 TZ 同步钉到 Asia/Shanghai 模拟国内用户浏览器），
 * 并先断言两侧日期键一致，前置不成立时显式红、不静默假绿。
 *
 * 诚实载荷守卫：partitionWatchlist 与 watchSectionForUser 的组装载荷
 * 不得出现「已更新/更新至第/今日更新」断言，episode 只由用户手动改、
 * 判定与分区不得改写；unknown 只进 check、finished 不提醒、
 * 预约态不混入 due/check。
 */
process.env.TZ = "Asia/Shanghai";

import { describe, expect, it } from "vitest";
import {
  isReminderDue,
  localDateKey,
  partitionWatchlist,
  type WatchCadence,
  type WatchEntry,
} from "../../web-overlay/src/lib/watchlist.ts";
import {
  briefDateKey,
  isWatchReminderDue,
  watchSectionForUser,
} from "../src/brief/brief.ts";
import type { AppContext } from "../src/context.ts";
import type { WatchEntryRecord } from "@navhub/store";

// 2026-12-24 是周四（上海日历日）。正午构造避开日界噪声。
const THU_NOON_SH = Date.UTC(2026, 11, 24, 4, 0, 0); // 上海 12-24 12:00
const WED_NOON_SH = Date.UTC(2026, 11, 23, 4, 0, 0);
const FRI_NOON_SH = Date.UTC(2026, 11, 25, 4, 0, 0);
// 上海日界边界：UTC 12-24 16:30 = 上海 12-25 00:30（周五）。
const FRI_EARLY_SH = Date.UTC(2026, 11, 24, 16, 30, 0);

interface FixtureSpec {
  name: string;
  cadence: WatchCadence;
  remind?: boolean;
  dismissedOn?: string;
  lastProgressAt?: number;
  createdAt?: number;
  key?: string;
  platformSiteId?: string;
  episode?: number;
  now?: number;
  expected: boolean;
}

const FIXTURES: FixtureSpec[] = [
  { name: "daily 到更新日 → due", cadence: { kind: "daily" }, expected: true },
  { name: "weekly 命中周四 → due", cadence: { kind: "weekly", weekdays: [4] }, expected: true },
  { name: "weekly 只在周五 → 不 due", cadence: { kind: "weekly", weekdays: [5] }, expected: false },
  { name: "weekly 多日含周四 → due", cadence: { kind: "weekly", weekdays: [1, 4, 6] }, expected: true },
  {
    name: "dismissedOn=今天 → 不 due（手动关掉当天提醒）",
    cadence: { kind: "daily" },
    dismissedOn: "2026-12-24",
    expected: false,
  },
  {
    name: "dismissedOn=昨天 → due（只关当天）",
    cadence: { kind: "daily" },
    dismissedOn: "2026-12-23",
    expected: true,
  },
  { name: "remind 关 → 不 due", cadence: { kind: "daily" }, remind: false, expected: false },
  { name: "unknown 永不 due（只给去看看）", cadence: { kind: "unknown" }, expected: false },
  { name: "finished 永不 due", cadence: { kind: "finished" }, expected: false },
  {
    name: "预约态 reserved:: 键 daily 也不 due",
    cadence: { kind: "daily" },
    key: "reserved::预约测试剧",
    platformSiteId: "",
    expected: false,
  },
  {
    name: "预约态 dr_ 键+无平台 daily 也不 due",
    cadence: { kind: "daily" },
    key: "dr_0123456789",
    platformSiteId: "",
    expected: false,
  },
  {
    name: "dr_ 键+有平台 daily → due（平台态在追）",
    cadence: { kind: "daily" },
    key: "dr_0123456789",
    platformSiteId: "nav-test",
    expected: true,
  },
  {
    name: "今天已改进度 → 不 due",
    cadence: { kind: "daily" },
    lastProgressAt: THU_NOON_SH - 3_600_000,
    expected: false,
  },
  {
    name: "昨天改进度 → due",
    cadence: { kind: "daily" },
    lastProgressAt: WED_NOON_SH,
    expected: true,
  },
  {
    name: "明天才创建（未来条目）→ 不 due",
    cadence: { kind: "daily" },
    createdAt: FRI_NOON_SH,
    expected: false,
  },
  {
    name: "上海日界后周五 00:30：weekly 周五 → due",
    cadence: { kind: "weekly", weekdays: [5] },
    now: FRI_EARLY_SH,
    lastProgressAt: THU_NOON_SH,
    expected: true,
  },
  {
    name: "上海日界后 dismissedOn=上海今天(12-25) → 不 due",
    cadence: { kind: "daily" },
    now: FRI_EARLY_SH,
    dismissedOn: "2026-12-25",
    lastProgressAt: THU_NOON_SH,
    expected: false,
  },
];

function webEntry(spec: FixtureSpec): WatchEntry {
  return {
    key: spec.key ?? "nav-test::parity测试剧",
    title: "Parity 测试剧",
    platformSiteId: spec.platformSiteId ?? "nav-test",
    platformTitle: "测试平台",
    playUrl: "https://example.invalid/play",
    episode: spec.episode ?? 3,
    priority: "normal",
    cadence: spec.cadence,
    remind: spec.remind ?? true,
    dismissedOn: spec.dismissedOn,
    lastProgressAt: spec.lastProgressAt ?? WED_NOON_SH,
    createdAt: spec.createdAt ?? WED_NOON_SH - 86_400_000,
    updatedAt: WED_NOON_SH,
  };
}

function apiEntry(spec: FixtureSpec): WatchEntryRecord {
  const e = webEntry(spec);
  return {
    id: "parity-fixture",
    userId: "parity-user",
    key: e.key,
    title: e.title,
    platformSiteId: e.platformSiteId,
    platformTitle: e.platformTitle,
    playUrl: e.playUrl,
    icon: null,
    episode: e.episode,
    priority: e.priority,
    cadence: e.cadence,
    remind: e.remind,
    dismissedOn: e.dismissedOn ?? null,
    lastProgressAt: e.lastProgressAt,
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
    deletedAt: null,
  };
}

describe("追剧提醒判定 parity（前端 isReminderDue ≡ 服务端 isWatchReminderDue）", () => {
  it("fixture 前置：两侧日期键在同一上海日历日上一致", () => {
    for (const now of [THU_NOON_SH, FRI_EARLY_SH]) {
      expect(localDateKey(now)).toBe(briefDateKey(now));
    }
    expect(briefDateKey(THU_NOON_SH)).toBe("2026-12-24");
    expect(briefDateKey(FRI_EARLY_SH)).toBe("2026-12-25");
  });

  for (const spec of FIXTURES) {
    it(spec.name, () => {
      const now = new Date(spec.now ?? THU_NOON_SH);
      const web = isReminderDue(webEntry(spec), now);
      const api = isWatchReminderDue(apiEntry(spec), now);
      expect(web).toBe(spec.expected);
      expect(api).toBe(spec.expected);
      expect(api).toBe(web);
    });
  }
});

describe("诚实载荷守卫（分区/简报组装不断言更新、episode 不被系统改写）", () => {
  const entries: WatchEntry[] = [
    { ...webEntry({ name: "due", cadence: { kind: "daily" }, episode: 5, expected: true }), key: "nav-test::due剧", title: "Due 剧" },
    { ...webEntry({ name: "unknown", cadence: { kind: "unknown" }, episode: 2, expected: false }), key: "nav-test::unknown剧", title: "Unknown 剧" },
    { ...webEntry({ name: "finished", cadence: { kind: "finished" }, episode: 80, expected: false }), key: "nav-test::finished剧", title: "Finished 剧" },
    {
      ...webEntry({ name: "reserved", cadence: { kind: "daily" }, episode: 0, expected: false }),
      key: "reserved::预约剧",
      title: "预约剧",
      platformSiteId: "",
      platformTitle: "平台待确认",
      playUrl: "",
      premiereDate: "2026-12-24",
    },
  ];

  it("partitionWatchlist：unknown 只进 check、finished 只进 finished、预约只进 reserved，载荷无更新断言", () => {
    const parts = partitionWatchlist(entries, new Date(THU_NOON_SH));
    expect(parts.due.map((e) => e.title)).toEqual(["Due 剧"]);
    expect(parts.check.map((e) => e.title)).toEqual(["Unknown 剧"]);
    expect(parts.finished.map((e) => e.title)).toEqual(["Finished 剧"]);
    expect(parts.reserved.map((e) => e.title)).toEqual(["预约剧"]);
    const payload = JSON.stringify(parts);
    expect(payload).not.toMatch(/已更新|更新至第|今日更新|已更 \d/);
    // episode 只由用户手动改：分区前后逐条不变。
    expect(entries.map((e) => e.episode)).toEqual([5, 2, 80, 0]);
  });

  it("watchSectionForUser：due/check/premieringToday 分区诚实，载荷无更新断言、episode 原样透传", async () => {
    const records = entries.map((e, i) => ({
      ...apiEntry({ name: e.title, cadence: e.cadence, expected: false }),
      id: `rec-${i}`,
      key: e.key,
      title: e.title,
      platformSiteId: e.platformSiteId,
      platformTitle: e.platformTitle,
      playUrl: e.playUrl,
      episode: e.episode,
    }));
    const ctx = {
      repo: {
        listWatchEntries: async () => records,
        getSystemState: async () => ({
          entries: [{ key: "预约剧", premiereDate: "2026-12-24" }],
        }),
      },
    } as unknown as AppContext;
    const section = await watchSectionForUser(ctx, "parity-user", new Date(THU_NOON_SH));
    expect(section.due.map((e) => e.title)).toEqual(["Due 剧"]);
    expect(section.check.map((e) => e.title)).toEqual(["Unknown 剧"]);
    expect(section.premieringToday.map((e) => e.title)).toEqual(["预约剧"]);
    const payload = JSON.stringify(section);
    expect(payload).not.toMatch(/已更新|更新至第|今日更新|已更 \d/);
    expect(section.due[0]?.episode).toBe(5);
    expect(section.check[0]?.episode).toBe(2);
  });
});
