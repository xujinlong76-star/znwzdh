/**
 * 短剧取数主机白名单守卫（2026-12-10 58q8 巡检：真榜单/开播日历空快照）。
 *
 * 根因（修复前）：drama 三任务与 hotlist 共用 makeGuardedHotlistFetch，
 * 其 trustedHosts 只含六个热榜源主机；搜短剧（www.soduanju.com）与
 * 综艺迷（www.zongyimi.com）不在白名单内，guardedFetch 的 DNS-IP
 * 校验把它们拦下（出口网关合成地址落 198.18/15），快照永远落不了库，
 * /api/drama/rankings 与 /api/drama/calendar 恒为空。
 *
 * 本文件钉死（先红后绿：修复前两主机不在集合内）：
 *  1. 白名单恰为 9 个精确主机（七热榜源 + 两短剧源），无后缀/通配放宽；
 *  2. 短剧全部取数 URL 的主机（代码常量 + featured.json 的综艺迷检查 URL）
 *     都在白名单内——源站换域名时这里先红，不会再静默空快照；
 *  3. defineTrustedHosts 品牌路径上两主机 isTrustedHost 为真、近似主机为假；
 *  4. 任务取数路径通：mock fetch 下日历/榜单任务把快照落进 system_states，
 *     且读路径（loadDrama*Snapshot / 视图）能读回非空。
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import https from "node:https";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { defineTrustedHosts, isTrustedHost } from "@navhub/ai";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { makeGuardedHotlistFetch, type HotlistFetch } from "../src/hotlist/refresh.ts";
import { HOTLIST_TRUSTED_HOSTS } from "../src/hotlist/sources.ts";
import { YUYUE_URL } from "../src/drama/calendar.ts";
import { RANKING_LISTS, RANKINGS_INDEX_URL } from "../src/drama/ranking-lists.ts";
import {
  handleDramaCalendarRefresh,
  loadDramaCalendarSnapshot,
} from "../src/jobs/tasks/drama-calendar.task.ts";
import {
  handleDramaRankingsRefresh,
  loadDramaRankingsSnapshot,
} from "../src/jobs/tasks/drama-rankings.task.ts";
import { buildDramaCalendarView } from "../src/drama/calendar.ts";
import { buildDramaRankingsView } from "../src/drama/ranking-lists.ts";

const here = dirname(fileURLToPath(import.meta.url));
const NOW = Date.parse("2026-11-14T18:00:00+08:00");

let dir: string;
let ctx: AppContext;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-drama-trusted-"));
  ctx = await createContext(loadConfig({ mode: "lite", sqlitePath: join(dir, "api.db"), corsOrigins: ["*"] }));
});

afterAll(async () => {
  if (ctx) await ctx.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("白名单含两短剧主机且只放宽精确主机", () => {
  it("恰为 9 个精确主机：七热榜源 + www.soduanju.com + www.zongyimi.com", () => {
    expect([...HOTLIST_TRUSTED_HOSTS].sort()).toEqual(
      [
        "weibo.com",
        "top.baidu.com",
        "www.toutiao.com",
        "www.douyin.com",
        "api.bilibili.com",
        "developer.zhihu.com",
        "hn.algolia.com",
        "www.soduanju.com",
        "www.zongyimi.com",
        "moment-api.huxiu.com",
      ].sort(),
    );
  });

  it("短剧全部取数 URL 的主机都在白名单内（代码常量派生，不手写对齐）", () => {
    const urls = [YUYUE_URL, RANKINGS_INDEX_URL, ...RANKING_LISTS.map((c) => c.url)];
    for (const url of urls) {
      expect(HOTLIST_TRUSTED_HOSTS.has(new URL(url).hostname), url).toBe(true);
    }
    // drama-check 的综艺迷检查 URL 来自仓库内 drama-featured.json：
    // 其主机必须与白名单对齐，数据换域名时本条先红。
    const featured = JSON.parse(
      readFileSync(
        join(here, "..", "..", "web-overlay", "src", "navsphere", "content", "drama-featured.json"),
        "utf8",
      ),
    ) as { dramas: Array<{ check?: { kind?: string; url?: string } }> };
    const zongyimiUrls = featured.dramas
      .filter((d) => d.check?.kind === "zongyimi-subject" && d.check.url)
      .map((d) => d.check!.url!);
    expect(zongyimiUrls.length).toBeGreaterThan(0);
    for (const url of zongyimiUrls) {
      expect(HOTLIST_TRUSTED_HOSTS.has(new URL(url).hostname), url).toBe(true);
    }
    const soduanjuCheckUrls = featured.dramas
      .filter((d) => d.check?.kind === "soduanju-subject" && d.check.url)
      .map((d) => d.check!.url!);
    for (const url of soduanjuCheckUrls) {
      expect(HOTLIST_TRUSTED_HOSTS.has(new URL(url).hostname), url).toBe(true);
    }
  });

  it("品牌路径：两主机命中、近似主机不命中（无后缀/通配放宽）", () => {
    const allow = defineTrustedHosts(HOTLIST_TRUSTED_HOSTS);
    expect(isTrustedHost("www.soduanju.com", allow)).toBe(true);
    expect(isTrustedHost("www.zongyimi.com", allow)).toBe(true);
    expect(isTrustedHost("soduanju.com", allow)).toBe(false);
    expect(isTrustedHost("evil-www.soduanju.com", allow)).toBe(false);
    expect(isTrustedHost("www.soduanju.com.evil.example", allow)).toBe(false);
    expect(isTrustedHost("www.zongyimi.com.evil.example", allow)).toBe(false);
  });
});

/** 预约榜夹具卡（结构照抄 drama-calendar.test.ts 的实测骨架）。 */
function yuyueCard(title: string, meta: string): string {
  return (
    `<div class="absolute bottom-2 left-2 rounded bg-black/70 px-1.5 py-0.5 text-xs font-medium text-white">${meta}</div>` +
    `<div class="flex grow flex-col p-3"><div class="line-clamp-2 min-h-[2.9rem]">` +
    `<div class="text-base font-semibold leading-6 text-slate-700 dark:text-navy-100">${title}</div></div>` +
    `<div class="mt-2 line-clamp-1 text-sm text-slate-500 dark:text-navy-300">${meta}</div>` +
    `<div class="mt-1 text-xs text-slate-400 dark:text-navy-300">言情 / 古代</div></div>`
  );
}

function yuyueHtml(): string {
  const cards = Array.from({ length: 25 }, (_, i) =>
    yuyueCard(`守卫剧${i + 1}`, `预告 / ${i + 1}万人预约 / 预计11月${15 + (i % 10)}日上线`),
  );
  return `<html><body>${cards.join("")}</body></html>`;
}

/** 榜单夹具卡（结构照抄 drama-rankings.test.ts 的实测骨架）。 */
function rankingCard(i: number): string {
  return (
    `<a href="/duanju/guard${i}.html" title="短剧《守卫榜剧${i}》" class="group card card-hover overflow-hidden">` +
    `<div class="relative block overflow-hidden rounded-lg pb-[150%]">` +
    `<div class="absolute bottom-2 left-2 max-w-[70%] truncate rounded bg-black/70 px-1.5 py-0.5 text-xs font-medium text-white">${1000 - i}万热度</div>` +
    `<div class="absolute bottom-2 right-2 rounded bg-black/70 px-1.5 py-0.5 text-xs font-medium text-white">全 80 集</div></div>` +
    `<div class="flex grow flex-col p-3">` +
    `<div class="line-clamp-2 min-h-[2.9rem]"><div class="text-base font-semibold leading-6 text-slate-700 transition-colors group-hover:text-primary dark:text-navy-100 dark:group-hover:text-accent-light">守卫榜剧${i}</div></div>` +
    `<div class="mt-2 line-clamp-1 text-sm text-slate-500 dark:text-navy-300">评分9.0 / 10万收藏</div>` +
    `<div class="mt-1 line-clamp-1 text-xs text-slate-400 dark:text-navy-400">喜剧 / 演员甲</div></div></a>`
  );
}

function rankingsHtml(): string {
  return `<html><body>${Array.from({ length: 25 }, (_, i) => rankingCard(i + 1)).join("")}</body></html>`;
}

describe("任务取数路径通：mock fetch 下快照落库且读路径非空", () => {
  it("日历任务：取数 → 快照落库 → 视图非空", async () => {
    const seen: string[] = [];
    const fetchImpl: HotlistFetch = async (url) => {
      seen.push(url);
      return { status: 200, body: yuyueHtml() };
    };
    const summary = await handleDramaCalendarRefresh(ctx, { fetchImpl, now: () => NOW });
    expect(summary.ok).toBe(true);
    expect(seen).toEqual([YUYUE_URL]);
    const snapshot = await loadDramaCalendarSnapshot(ctx);
    expect(snapshot?.entries.length).toBeGreaterThanOrEqual(20);
    const view = buildDramaCalendarView(snapshot, NOW);
    expect(view.status).not.toBe("empty");
  });

  it("榜单任务：三榜取数 → 快照落库 → 视图非空", async () => {
    const seen: string[] = [];
    const fetchImpl: HotlistFetch = async (url) => {
      seen.push(url);
      return { status: 200, body: rankingsHtml() };
    };
    const summary = await handleDramaRankingsRefresh(ctx, { fetchImpl, now: () => NOW });
    expect(summary.ok).toBe(true);
    expect(seen.sort()).toEqual(RANKING_LISTS.map((c) => c.url).sort());
    const snapshot = await loadDramaRankingsSnapshot(ctx);
    expect(snapshot).not.toBeNull();
    const view = buildDramaRankingsView(snapshot);
    expect(view.status).not.toBe("empty");
    expect(view.lists.some((l) => l.entries.length > 0)).toBe(true);
  });

  it("生产取数入口对搜短剧主机放行（桩原生 HTTPS，不碰外网；与 hotlist-refresh 同款）", async () => {
    // 测试只验证 SSRF guard 与 HTTPS 传输桩，不依赖 runner 的系统 DNS；
    // CI 的合成 DNS 可能把真实公网主机解析到 2001:2::/48，必须 fail-closed。
    // 注入确定的公网解析结果，实际 HTTPS 请求仍由下方 request stub 完全拦截。
    const fetchConfig = ctx.config.fetch as typeof ctx.config.fetch & {
      dnsResolver?: { lookup(host: string): Promise<Array<{ address: string }>> };
    };
    const previousDnsResolver = fetchConfig.dnsResolver;
    fetchConfig.dnsResolver = {
      lookup: async () => [{ address: "8.8.8.8" }],
    };
    const fetchImpl = makeGuardedHotlistFetch(ctx);
    let calledUrl = "";
    const requestSpy = vi.spyOn(https, "request").mockImplementation(((options: Record<string, unknown>, callback: (res: unknown) => void) => {
      const req = new EventEmitter() as EventEmitter & {
        write: ReturnType<typeof vi.fn>;
        end: ReturnType<typeof vi.fn>;
        destroy: ReturnType<typeof vi.fn>;
      };
      req.write = vi.fn();
      req.destroy = vi.fn();
      req.end = vi.fn(() => {
        calledUrl = `https://${String(options.hostname)}${String(options.path)}`;
        const res = PassThrough() as PassThrough & { statusCode: number; headers: Record<string, string> };
        res.statusCode = 200;
        res.headers = { "content-type": "text/html" };
        callback(res);
        res.end(yuyueHtml());
      });
      return req;
    }) as unknown as typeof https.request);
    try {
      const res = await fetchImpl(YUYUE_URL, { "User-Agent": "guard-test" });
      expect(res.status).toBe(200);
      expect(res.body).toContain("守卫剧1");
      expect(calledUrl).toBe(YUYUE_URL);
    } finally {
      requestSpy.mockRestore();
      if (previousDnsResolver) fetchConfig.dnsResolver = previousDnsResolver;
      else delete fetchConfig.dnsResolver;
    }
  });
});
