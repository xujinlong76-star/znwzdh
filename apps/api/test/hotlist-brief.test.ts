/**
 * 热榜管道 + 每日简报的端到端约束（临时库 + 注入假取数，响应体用真实录制 fixture）：
 *  0. 用例彼此独立：前置的 fixture 刷新在 beforeAll 里做完，任何 it
 *     单跑（-t）、乱序跑都不依赖其他 it 先跑；正点版任务注入假取数，
 *     全程不碰真实外网——否则缓存是否被线上榜单换掉全看机器网络通断。
 *  1. 刷新把五源真实榜单写进缓存，/api/hotlist 如实下发（含未覆盖源及原因）；
 *  2. 单源失败只标 stale 并保留上次条目，不清空、不拖垮整轮；
 *  3. 简报组版只用真实素材：热榜精选来自缓存、新收录来自 sites.created_at
 *     （今天有新增才标 today），开场白在无模型时走模板且锚定真实条目；
 *  4. 模型开场白必须过锚定校验：编造的句子被丢弃并回落模板；
 *  5. 在追提醒分身份：无身份 watch=null；有身份按其追剧清单现算 due/check；
 *  6. 简报按天缓存：重复请求不重生成；往期 ?date= 可回看、不存在如实 404。
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { refreshHotlist, type HotlistFetch } from "../src/hotlist/refresh.ts";
import { handleDailyBrief } from "../src/jobs/tasks/daily-brief.task.ts";
import {
  anchoredOpening,
  briefDateKey,
  briefGreeting,
  briefRegenerateCutoffMs,
  generateDailyBrief,
  getOrGenerateTodayBrief,
  type BriefPayload,
} from "../src/brief/brief.ts";
import {
  DRAMA_CALENDAR_SNAPSHOT_KEY,
  type DramaCalendarSnapshot,
} from "../src/drama/calendar.ts";
import { normalizeDramaTitle } from "../src/drama/featured.ts";

const here = dirname(fileURLToPath(import.meta.url));
function fixtureBody(name: string): string {
  return readFileSync(join(here, "fixtures", "hotlist", name), "utf8");
}

const FIXTURE_BY_HOST: Array<[string, string]> = [
  ["weibo.com", "weibo.json"],
  ["top.baidu.com", "baidu.json"],
  ["toutiao.com", "toutiao.json"],
  ["douyin.com", "douyin.json"],
  ["api.bilibili.com", "bilibili.json"],
  ["hn.algolia.com", "hackernews.json"],
];

function fakeFetch(failHost?: string): HotlistFetch {
  return async (url) => {
    const hit = FIXTURE_BY_HOST.find(([host]) => url.includes(host));
    if (!hit) return { status: 404, body: "" };
    if (failHost && url.includes(failHost)) return { status: 500, body: "boom" };
    return { status: 200, body: fixtureBody(hit[1]) };
  };
}

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
const USER = "github:brief-tester";

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-brief-"));
  ctx = await createContext(loadConfig({ mode: "lite", sqlitePath: join(dir, "api.db"), corsOrigins: ["*"] }));
  app = await buildServer(ctx);
  await app.ready();

  const cat = await ctx.repo.createCategory({ title: "效率办公", slug: "brief-office" });
  await ctx.repo.createSite({
    url: "https://brief.example.com/new-tool",
    title: "简报测试新工具站",
    description: "今天刚收录的测试站点",
    tags: ["测试"],
    categoryId: cat.id,
  });

  // 追剧：一部每日更新（今天必到期）、一部节奏未标注（进 check）
  await ctx.repo.applyWatchOps(USER, [
    {
      op: "add",
      key: "plat-a::每日一剧",
      title: "每日一剧",
      platformSiteId: "plat-a",
      platformTitle: "甲平台",
      playUrl: "https://plat-a.example.com/play/1",
      episode: 3,
      cadence: { kind: "daily" },
      remind: true,
      createdAt: Date.now() - 86_400_000 * 3,
      at: Date.now() - 1000,
    },
    {
      op: "add",
      key: "plat-b::没标节奏的剧",
      title: "没标节奏的剧",
      platformSiteId: "plat-b",
      platformTitle: "乙平台",
      playUrl: "https://plat-b.example.com/play/2",
      episode: 0,
      cadence: { kind: "unknown" },
      remind: true,
      createdAt: Date.now() - 86_400_000 * 2,
      at: Date.now() - 1000,
    },
    // 预约态（U-377）：无平台占位键 reserved::归一化剧名，平台待确认
    {
      op: "add",
      key: "reserved::今日开播的预约剧",
      title: "今日开播的预约剧",
      platformSiteId: "",
      platformTitle: "平台待确认",
      playUrl: "",
      episode: 0,
      cadence: { kind: "unknown" },
      remind: true,
      createdAt: Date.now() - 86_400_000 * 2,
      at: Date.now() - 1000,
    },
    {
      op: "add",
      key: "reserved::明天开播的预约剧",
      title: "明天开播的预约剧",
      platformSiteId: "",
      platformTitle: "平台待确认",
      playUrl: "",
      episode: 0,
      cadence: { kind: "unknown" },
      remind: true,
      createdAt: Date.now() - 86_400_000 * 2,
      at: Date.now() - 1000,
    },
  ]);

  // 开播日历快照：预约态的开播日按快照现算（同步协议不存开播日）。
  // 今天开播一部、明天开播一部——只有今天那部能进 premieringToday。
  const todayKey = briefDateKey(Date.now());
  const tomorrowKey = briefDateKey(Date.now() + 86_400_000);
  const [ty, tm, td] = todayKey.split("-").map(Number);
  const [ny, nm, nd] = tomorrowKey.split("-").map(Number);
  const snapshot: DramaCalendarSnapshot = {
    version: 1,
    source: "soduanju-yuyue",
    sourceUrl: "https://www.soduanju.com/paihang/yuyue.html",
    sourceName: "搜短剧预约榜",
    fetchedAt: Date.now(),
    sourceDateModified: null,
    entries: [
      {
        title: "今日开播的预约剧",
        key: normalizeDramaTitle("今日开播的预约剧"),
        dateKind: "day",
        month: tm ?? 1,
        year: ty ?? 2026,
        day: td,
        premiereDate: todayKey,
        reservations: null,
        rawLabel: `预计${tm}月${td}日上线`,
      },
      {
        title: "明天开播的预约剧",
        key: normalizeDramaTitle("明天开播的预约剧"),
        dateKind: "day",
        month: nm ?? 1,
        year: ny ?? 2026,
        day: nd,
        premiereDate: tomorrowKey,
        reservations: null,
        rawLabel: `预计${nm}月${nd}日上线`,
      },
    ],
    changes: [],
    dropped: [],
    lastError: null,
    lastOkAt: Date.now(),
  };
  await ctx.repo.setSystemState(DRAMA_CALENDAR_SNAPSHOT_KEY, snapshot);

  // 前置刷新进 beforeAll（见文件头约束 0）：第一个 it 不再是全文件的
  // 隐式前置——单跑、乱序时后面的 it 仍有完整的 fixture 缓存可用。
  const seeded = await refreshHotlist(ctx, { fetchImpl: fakeFetch() });
  expect(seeded.okCount).toBe(6);
});

afterAll(async () => {
  if (app) await app.close();
  if (ctx) await ctx.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("热榜刷新与缓存降级", () => {
  it("五源真实榜单入库，/api/hotlist 全量下发并带未覆盖登记", async () => {
    const summary = await refreshHotlist(ctx, { fetchImpl: fakeFetch() });
    expect(summary.okCount).toBe(6);

    const res = await app.inject({ method: "GET", url: "/api/hotlist" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.generatedAt).toBeGreaterThan(0);
    const byId = new Map(body.sources.map((s: { id: string }) => [s.id, s]));
    for (const id of ["weibo", "baidu", "toutiao", "douyin", "bilibili"]) {
      const source = byId.get(id) as { status: string; items: unknown[]; fetchedAt: number };
      expect(source.status, `${id} 应为 ok`).toBe("ok");
      expect(source.items.length, `${id} 应有条目`).toBeGreaterThanOrEqual(5);
      expect(source.fetchedAt).toBeGreaterThan(0);
    }
    const hn = byId.get("hackernews") as { status: string; items: unknown[] };
    expect(hn.status, "hackernews 应为 ok").toBe("ok");
    expect(hn.items.length, "hackernews 应有条目").toBeGreaterThanOrEqual(5);
    const uncovered = body.uncovered as Array<{ id: string; reason: string }>;
    expect(uncovered.map((u) => u.id)).toEqual(["kuaishou"]);
    expect(uncovered[0]?.reason).toContain("无官方公开");
  });

  it("单源失败标 stale 且保留上次条目，其余源不受影响", async () => {
    const before = await ctx.repo.listHotlistEntries("weibo");
    expect(before.length).toBeGreaterThanOrEqual(5);

    const summary = await refreshHotlist(ctx, { fetchImpl: fakeFetch("weibo.com") });
    expect(summary.entries.find((e) => e.source === "weibo")?.ok).toBe(false);
    expect(summary.okCount).toBe(5);

    const after = await ctx.repo.listHotlistEntries("weibo");
    expect(after.map((i) => i.title)).toEqual(before.map((i) => i.title));

    const res = await app.inject({ method: "GET", url: "/api/hotlist" });
    const weibo = (res.json().sources as Array<{ id: string; status: string }>).find((s) => s.id === "weibo");
    expect(weibo?.status).toBe("stale");
  });
});

describe("每日简报组版", () => {
  it("GET /api/brief/today：精选来自缓存、新收录标 today、模板开场白锚定真实条目、无身份 watch=null", async () => {
    const res = await app.inject({ method: "GET", url: "/api/brief/today" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.date).toBe(briefDateKey(Date.now()));
    expect(body.isToday).toBe(true);
    expect(body.hotPicks.length).toBeGreaterThanOrEqual(20);
    expect(body.hotPicks.some((p: { title: string }) => p.title === "商场看中羽绒服网上便宜一千")).toBe(true);
    expect(body.newSitesScope).toBe("today");
    expect(body.newSites.some((s: { title: string }) => s.title === "简报测试新工具站")).toBe(true);
    // 测试环境无模型配置：必须走模板，且模板句要锚定真实的第一条热榜
    expect(body.openingMode).toBe("template");
    expect(body.opening).toContain(body.hotPicks[0].title.slice(0, 6));
    expect(body.watch).toBeNull();
  });

  it("源缓存超过 48 小时未刷新时整源不进简报精选（A11 知乎旧缓存连日重复）", async () => {
    const { assembleBriefPayload, isBriefSourceFresh } = await import("../src/brief/brief.ts");
    const now = Date.now();
    expect(isBriefSourceFresh(now - 47 * 3600_000, now)).toBe(true);
    expect(isBriefSourceFresh(now - 49 * 3600_000, now)).toBe(false);
    expect(isBriefSourceFresh(0, now)).toBe(false);

    // 把 weibo 条目的 fetchedAt 拨回 72 小时前（模拟源长期抓取失败）
    await ctx.repo.run("UPDATE hotlist_entries SET fetched_at = ? WHERE source = 'weibo'", [now - 72 * 3600_000]);
    const payload = await assembleBriefPayload(ctx, new Date(now));
    expect(payload.hotPicks.some((p) => p.source === "weibo")).toBe(false);
    expect(payload.hotPicks.length).toBeGreaterThan(0);
    // 恢复新鲜度，后续用例不受影响
    await ctx.repo.run("UPDATE hotlist_entries SET fetched_at = ? WHERE source = 'weibo'", [now]);
  });

  it("简报落库后重复请求不重生成（generatedAt 不变）", async () => {
    const first = (await app.inject({ method: "GET", url: "/api/brief/today" })).json();
    const second = (await app.inject({ method: "GET", url: "/api/brief/today" })).json();
    expect(second.generatedAt).toBe(first.generatedAt);
    const stored = await ctx.repo.getDailyBrief(first.date);
    expect(stored?.opening).toBe(first.opening);
  });

  it("带身份请求按其追剧清单现算 due/check", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/brief/today",
      headers: { "x-navhub-user-id": USER },
    });
    const body = res.json();
    expect(body.watch).not.toBeNull();
    expect(body.watch.due.map((i: { title: string }) => i.title)).toEqual(["每日一剧"]);
    expect(body.watch.check.map((i: { title: string }) => i.title)).toEqual(["没标节奏的剧"]);
  });

  it("带身份请求：预约态不进 due/check，今天开播的进 premieringToday、明天开播的不进", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/brief/today",
      headers: { "x-navhub-user-id": USER },
    });
    const body = res.json();
    expect(body.watch).not.toBeNull();
    // 预约态永不进 due/check（没更新日可催），也不因节奏 unknown 被当成“去看看”
    expect(body.watch.due.map((i: { title: string }) => i.title)).toEqual(["每日一剧"]);
    expect(body.watch.check.map((i: { title: string }) => i.title)).toEqual(["没标节奏的剧"]);
    expect(body.watch.premieringToday.map((i: { title: string }) => i.title)).toEqual([
      "今日开播的预约剧",
    ]);
    const premiering = body.watch.premieringToday[0] as {
      platformTitle: string;
      playUrl: string;
      reserved: boolean;
      premiereDate: string;
    };
    expect(premiering.platformTitle).toBe("平台待确认");
    expect(premiering.playUrl).toBe("");
    expect(premiering.reserved).toBe(true);
    expect(premiering.premiereDate).toBe(briefDateKey(Date.now()));
  });

  it("非法 date 参数如实 400，不静默回退今日简报（L12）", async () => {
    for (const bad of ["2026-13-40", "2026/01/01", "yesterday", "2026-02-30"]) {
      const res = await app.inject({ method: "GET", url: `/api/brief/today?date=${bad}` });
      expect(res.statusCode, bad).toBe(400);
    }
  });

  it("往期回看：不存在的日期如实 404；生成过的日期可取回", async () => {
    const missing = await app.inject({ method: "GET", url: "/api/brief/today?date=2020-01-01" });
    expect(missing.statusCode).toBe(404);

    const past = new Date(Date.now() - 86_400_000);
    await generateDailyBrief(ctx, { now: past, openingCaller: async () => null });
    const pastKey = briefDateKey(past.getTime());
    const res = await app.inject({ method: "GET", url: `/api/brief/today?date=${pastKey}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().date).toBe(pastKey);
    expect(res.json().isToday).toBe(false);
  });

  it("往期 payload 损坏（坏 JSON/null/缺字段）降级空摘要，不裸抛 500", async () => {
    const cases: Array<[string, string]> = [
      ["2019-01-01", "{broken"],
      ["2019-01-02", "null"],
      ["2019-01-03", "{}"],
    ];
    for (const [date, payload] of cases) {
      await ctx.repo.upsertDailyBrief({
        date,
        generatedAt: Date.now(),
        opening: `损坏行开场白 ${date}`,
        openingMode: "template",
        payload,
      });
      const res = await app.inject({ method: "GET", url: `/api/brief/today?date=${date}` });
      expect(res.statusCode, date).toBe(200);
      const body = res.json();
      expect(body.date).toBe(date);
      expect(body.opening).toBe(`损坏行开场白 ${date}`);
      expect(body.hotPicks).toEqual([]);
      expect(body.newSites).toEqual([]);
      expect(body.newSitesScope).toBe("recent");
    }
  });
});

describe("正点版任务语义", () => {
  it("daily_brief 任务强制重组：凌晨抢先生成的早期版会被覆盖，不冻结一整天", async () => {
    const today = briefDateKey(Date.now());
    // 模拟凌晨被请求抢先生成的早期版（哨兵开场白）
    await ctx.repo.run("DELETE FROM daily_briefs WHERE date = ?", [today]);
    await ctx.repo.upsertDailyBrief({
      date: today,
      generatedAt: 1,
      opening: "哨兵早期版开场白",
      openingMode: "template",
      payload: JSON.stringify({ date: today, hotPicks: [], newSitesScope: "recent", newSites: [] }),
    });
    // 注入 fakeFetch：handleDailyBrief 会先全源刷新热榜；不注入会走真网，
    // 把 fixture 种子换成实时榜单，导致后续开场白锚定校验找不到锚点条目。
    await handleDailyBrief(ctx, { fetchImpl: fakeFetch() });
    const stored = await ctx.repo.getDailyBrief(today);
    expect(stored?.opening).not.toBe("哨兵早期版开场白");
    expect(stored?.generatedAt).toBeGreaterThan(1);
    expect(JSON.parse(stored!.payload).hotPicks.length).toBeGreaterThanOrEqual(20);
  });
});

describe("凌晨抢跑版自愈", () => {
  it("05:00 前生成的早期版在 05:00 后首次被读到时重生成", async () => {
    const today = briefDateKey(Date.now());
    const cutoff = briefRegenerateCutoffMs(today);
    await ctx.repo.run("DELETE FROM daily_briefs WHERE date = ?", [today]);
    await ctx.repo.upsertDailyBrief({
      date: today,
      generatedAt: cutoff - 3_600_000,
      opening: "哨兵早期版开场白",
      openingMode: "template",
      payload: JSON.stringify({ date: today, hotPicks: [], newSitesScope: "recent", newSites: [] }),
    });
    const brief = await getOrGenerateTodayBrief(ctx, {
      now: new Date(Math.max(cutoff + 3_600_000, Date.now())),
      openingCaller: async () => null,
    });
    expect(brief.generatedAt).toBeGreaterThanOrEqual(cutoff);
    expect(brief.opening).not.toBe("哨兵早期版开场白");
    expect(brief.payload.hotPicks.length).toBeGreaterThanOrEqual(20);
  });

  it("05:00 自愈遇到全过期热榜时保留旧丰版，不用空精选覆盖", async () => {
    const nowMs = Date.now() + 49 * 3_600_000;
    const today = briefDateKey(nowMs);
    const cutoff = briefRegenerateCutoffMs(today);
    const richPick = {
      source: "weibo",
      sourceName: "微博热搜",
      rank: 1,
      title: "哨兵清晨丰版条目",
      url: "https://s.weibo.com/weibo?q=x",
      hotValue: 1000,
      hotLabel: null,
      fetchedAt: nowMs - 7 * 3_600_000,
    };
    await ctx.repo.run("DELETE FROM daily_briefs WHERE date = ?", [today]);
    try {
      await ctx.repo.upsertDailyBrief({
        date: today,
        generatedAt: cutoff - 3_600_000,
        opening: "哨兵清晨丰版开场白",
        openingMode: "template",
        payload: JSON.stringify({ date: today, hotPicks: [richPick], newSitesScope: "recent", newSites: [] }),
      });
      const brief = await getOrGenerateTodayBrief(ctx, {
        now: new Date(nowMs),
        openingCaller: async () => null,
      });
      expect(brief.opening).toBe("哨兵清晨丰版开场白");
      expect(brief.generatedAt).toBe(cutoff - 3_600_000);
      expect(brief.payload.hotPicks).toEqual([richPick]);
    } finally {
      await ctx.repo.run("DELETE FROM daily_briefs WHERE date = ?", [today]);
    }
  });

  it("05:00 后生成的版在 05:00 后不再重生成", async () => {
    const today = briefDateKey(Date.now());
    const cutoff = briefRegenerateCutoffMs(today);
    await ctx.repo.run("DELETE FROM daily_briefs WHERE date = ?", [today]);
    await ctx.repo.upsertDailyBrief({
      date: today,
      generatedAt: cutoff + 3_600_000,
      opening: "哨兵正点版开场白",
      openingMode: "template",
      payload: JSON.stringify({ date: today, hotPicks: [], newSitesScope: "recent", newSites: [] }),
    });
    const brief = await getOrGenerateTodayBrief(ctx, {
      now: new Date(cutoff + 7_200_000),
      openingCaller: async () => null,
    });
    expect(brief.generatedAt).toBe(cutoff + 3_600_000);
    expect(brief.opening).toBe("哨兵正点版开场白");
  });

  it("05:00 前读到早期版不提前重生成", async () => {
    const today = briefDateKey(Date.now());
    const cutoff = briefRegenerateCutoffMs(today);
    await ctx.repo.run("DELETE FROM daily_briefs WHERE date = ?", [today]);
    await ctx.repo.upsertDailyBrief({
      date: today,
      generatedAt: cutoff - 3_600_000,
      opening: "哨兵早期版开场白",
      openingMode: "template",
      payload: JSON.stringify({ date: today, hotPicks: [], newSitesScope: "recent", newSites: [] }),
    });
    const brief = await getOrGenerateTodayBrief(ctx, {
      now: new Date(cutoff - 1_800_000),
      openingCaller: async () => null,
    });
    expect(brief.generatedAt).toBe(cutoff - 3_600_000);
    expect(brief.opening).toBe("哨兵早期版开场白");
  });
});

describe("开场白锚定校验", () => {
  const payload: BriefPayload = {
    date: "2026-11-11",
    hotPicks: [
      {
        source: "weibo",
        sourceName: "微博热搜",
        rank: 1,
        title: "商场看中羽绒服网上便宜一千",
        url: "https://s.weibo.com/weibo?q=x",
        hotValue: 1123390,
        hotLabel: null,
        fetchedAt: 1,
      },
    ],
    newSitesScope: "recent",
    newSites: [],
  };

  it("提及真实条目的句子通过", () => {
    expect(anchoredOpening("早上好喵，今天大家都在聊商场看中羽绒服网上便宜一千这件事，简报整理好啦", payload)).not.toBeNull();
  });

  it("编造条目的句子被丢弃", () => {
    expect(anchoredOpening("早上好喵，今天最火的是某明星宣布结婚的消息，快去看看吧", payload)).toBeNull();
  });

  it("结构化字段名以标签形态混入的输出被丢弃", () => {
    expect(
      anchoredOpening("recentProgress: 商场看中羽绒服网上便宜一千，interpretation: 热度回升", payload),
    ).toBeNull();
    expect(anchoredOpening("hot：商场看中羽绒服网上便宜一千正在热议", payload)).toBeNull();
  });

  it("带链接/过长的输出被丢弃", () => {
    expect(anchoredOpening("看这里 https://example.com 商场看中羽绒服网上便宜一千", payload)).toBeNull();
    expect(anchoredOpening("商场看中羽绒服网上便宜一千".repeat(10), payload)).toBeNull();
  });

  it("注入的模型调用编造时，生成结果回落模板（mode=template）", async () => {
    const brief = await generateDailyBrief(ctx, {
      now: new Date(Date.now() - 2 * 86_400_000),
      openingCaller: async () => "今天最火的是火星发现外星人，大家快去看呀呀呀",
    });
    expect(brief.openingMode).toBe("template");
    const anchored = await generateDailyBrief(ctx, {
      now: new Date(),
      openingCaller: async () => "早上好喵，商场看中羽绒服网上便宜一千正热着呢，今日简报来啦",
    });
    expect(anchored.openingMode).toBe("ai");
  });
});

describe("briefGreeting 问候语时段（Asia/Shanghai）", () => {
  it("23:11 上海时间不再早上好", () => {
    expect(briefGreeting(new Date("2026-12-12T15:11:00Z"))).toBe("夜深了");
    expect(briefGreeting(new Date("2026-12-12T01:00:00Z"))).toBe("早上好");
    expect(briefGreeting(new Date("2026-12-12T06:31:00Z"))).toBe("下午好");
    expect(briefGreeting(new Date("2026-12-12T11:00:00Z"))).toBe("晚上好");
  });
});

describe("当日简报滞后自愈（2026-12-22）", () => {
  it("当日版生成超过 6 小时后首次被读到时重组，不冻结一整天", async () => {
    const today = briefDateKey(Date.now());
    const cutoff = briefRegenerateCutoffMs(today);
    await ctx.repo.run("DELETE FROM daily_briefs WHERE date = ?", [today]);
    await ctx.repo.upsertDailyBrief({
      date: today,
      generatedAt: cutoff + 3_600_000,
      opening: "哨兵滞后版开场白",
      openingMode: "template",
      payload: JSON.stringify({ date: today, hotPicks: [], newSitesScope: "recent", newSites: [] }),
    });
    const brief = await getOrGenerateTodayBrief(ctx, {
      // now 必须 ≥ 真实时间：种子 fetchedAt 是真实 Date.now()，钉死在
      // cutoff+7h01 时下午真实种子成「未来时间戳」被新鲜度门全过滤，
      // 上午绿下午必红（时钟炸弹）。与凌晨自愈例同写法取 max。
      now: new Date(Math.max(cutoff + 3_600_000 + 6 * 3_600_000 + 60_000, Date.now())),
      openingCaller: async () => null,
    });
    expect(brief.opening).not.toBe("哨兵滞后版开场白");
    expect(brief.generatedAt).toBeGreaterThan(cutoff + 3_600_000);
    expect(brief.payload.hotPicks.length).toBeGreaterThanOrEqual(20);
  });

  it("超 6 小时但新素材为空时保留旧丰版，不用空精选覆盖", async () => {
    // 把 now 推到种子 fetchedAt 48 小时新鲜度门之外：新组版 hotPicks 必空。
    // 旧版有精选时不得被空版覆盖（中枢热榜全过期/素材恰空的自愈副作用）。
    const nowMs = Date.now() + 49 * 3_600_000;
    const date = briefDateKey(nowMs);
    const richPick = {
      source: "weibo",
      sourceName: "微博热搜",
      rank: 1,
      title: "哨兵丰版条目",
      url: "https://s.weibo.com/weibo?q=x",
      hotValue: 1000,
      hotLabel: null,
      fetchedAt: nowMs - 7 * 3_600_000,
    };
    await ctx.repo.run("DELETE FROM daily_briefs WHERE date = ?", [date]);
    try {
      await ctx.repo.upsertDailyBrief({
        date,
        generatedAt: nowMs - 7 * 3_600_000,
        opening: "哨兵丰版开场白",
        openingMode: "template",
        payload: JSON.stringify({ date, hotPicks: [richPick], newSitesScope: "recent", newSites: [] }),
      });
      const brief = await getOrGenerateTodayBrief(ctx, {
        now: new Date(nowMs),
        openingCaller: async () => null,
      });
      expect(brief.opening).toBe("哨兵丰版开场白");
      expect(brief.generatedAt).toBe(nowMs - 7 * 3_600_000);
      expect(brief.payload.hotPicks).toHaveLength(1);
    } finally {
      await ctx.repo.run("DELETE FROM daily_briefs WHERE date = ?", [date]);
    }
  });
});
