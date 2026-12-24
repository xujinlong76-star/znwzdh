/**
 * 「故障」与「不存在」必须分开说 —— 这一层是用户信任问题，不是文案问题。
 *
 * 真实缺陷：中枢客户端的降级原则是「失败返回空结果」，但页面直接把空结果
 * 渲染成事实：
 *   - /site/[id] ：中枢连不上 → 「站点不存在或已被收录源清理」
 *   - /collections/[slug]：中枢连不上 → 「专题不存在或已下架」
 * 用户据此以为数据被删了，不会重试、也不会反馈，问题被永久掩盖。
 *
 * 这里锁两件事：
 *   1. lib/degrade.ts 的判定（纯函数）；
 *   2. navhub-api 的 fetch* 把失败事实通过 onDegraded 交回调用方，
 *      且 404（真不存在）不触发降级回调；
 *   3. 页面源码必须带 `!failed` 守卫，不许把两者混为一谈。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { describeDegrade, errorStatus, isAbort, isNotFound } from "../src/lib/degrade";
import {
  fetchCollectionDetail,
  fetchCollections,
  fetchSite,
  fetchTags,
  fetchTrending,
  fetchTrendingMeta,
} from "../src/lib/navhub-api";

const HERE = dirname(fileURLToPath(import.meta.url));

/** 定位 overlay 里的文件；镜像副本（apps/web/test）不会被误当成源 */
function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel + "（候选：" + candidates.join(" | ") + "）");
  return hit;
}

function httpError(status: number, message?: string): Error & { status: number } {
  const err = new Error(message ?? "hub " + status) as Error & { status: number };
  err.status = status;
  return err;
}

const originalFetch = globalThis.fetch;

/** 用固定状态码替换 fetch，返回记录到的请求 URL 列表 */
function stubFetch(status: number, body = ""): string[] {
  const calls: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    calls.push(String(input));
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => body,
    } as unknown as Response;
  }) as typeof fetch;
  return calls;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("describeDegrade：把失败翻译成可行动的提示", () => {
  it("主动取消 / 超时 → 可重试，且说明是超时", () => {
    const abort = Object.assign(new Error("aborted"), { name: "AbortError" });
    expect(isAbort(abort)).toBe(true);
    const notice = describeDegrade(abort);
    expect(notice.retryable).toBe(true);
    expect(notice.message).toContain("超时");
  });

  it("网络层失败（fetch 抛 TypeError，没有 status）→ 可重试，指明连不上中枢", () => {
    const err = new TypeError("Failed to fetch");
    expect(errorStatus(err)).toBeNull();
    const notice = describeDegrade(err, "站点数据");
    expect(notice.retryable).toBe(true);
    // P1-2：浏览器英文原文不许原样贴给用户（旧断言曾钉死透传 "Failed to fetch"，
    // 那正是横幅英文泄露的根因）；网络层英文一律翻成中文，见 describeDegrade
    // 的 status-null 分支。
    expect(notice.message).toBe("无法连接 站点数据：服务未启动或网络不可达。");
    expect(notice.message).not.toMatch(/Failed to fetch|fetch|NetworkError|TypeError/i);
  });

  it("没有 message 也没有 status 时给默认文案，并带上出错对象名", () => {
    const notice = describeDegrade(undefined, "榜单数据");
    expect(notice.retryable).toBe(true);
    expect(notice.message).toContain("榜单数据");
    expect(notice.message).toContain("无法连接");
  });

  it("404 是「真不存在」：不可重试，且 isNotFound 为真", () => {
    const err = httpError(404, "站点不存在");
    expect(isNotFound(err)).toBe(true);
    const notice = describeDegrade(err, "站点数据");
    expect(notice.retryable).toBe(false);
    expect(notice.message).toBe("站点不存在");
  });

  it("401 / 403 不可重试，并提示去偏好设置更新 Token", () => {
    for (const status of [401, 403]) {
      const notice = describeDegrade(httpError(status));
      expect(notice.retryable).toBe(false);
      expect(notice.message).toContain("Token");
    }
  });

  it("429 / 5xx 可重试，并透出中枢给的可读原因", () => {
    const limited = describeDegrade(httpError(429, "请求过于频繁，请稍后再试"));
    expect(limited.retryable).toBe(true);
    expect(limited.message).toContain("过于频繁");

    for (const status of [500, 502, 503, 504]) {
      expect(describeDegrade(httpError(status)).retryable).toBe(true);
    }
  });

  it("任意脏输入都不抛异常", () => {
    for (const dirty of [null, undefined, 0, "", "boom", {}, [], Symbol("x")]) {
      expect(() => describeDegrade(dirty)).not.toThrow();
    }
  });
});

describe("navhub-api：失败事实要交回调用方，404 除外", () => {
  it("fetchSite：502 触发 onDegraded，并返回 null", async () => {
    stubFetch(502);
    const seen: unknown[] = [];
    const site = await fetchSite("abc", (err) => seen.push(err));
    expect(site).toBeNull();
    expect(seen).toHaveLength(1);
    expect(errorStatus(seen[0])).toBe(502);
    expect(describeDegrade(seen[0]).retryable).toBe(true);
  });

  it("fetchSite：404 是正常业务结果，不触发 onDegraded", async () => {
    stubFetch(404);
    const seen: unknown[] = [];
    const site = await fetchSite("abc", (err) => seen.push(err));
    expect(site).toBeNull();
    expect(seen).toEqual([]);
  });

  it("fetchSite：200 正常返回数据，不触发 onDegraded", async () => {
    stubFetch(200, JSON.stringify({ id: "abc", title: "示例", url: "https://example.com" }));
    const seen: unknown[] = [];
    const site = await fetchSite("abc", (err) => seen.push(err));
    expect(site?.title).toBe("示例");
    expect(seen).toEqual([]);
  });

  it("fetchCollectionDetail：503 触发回调；404 不触发", async () => {
    stubFetch(503);
    const seen: unknown[] = [];
    expect(await fetchCollectionDetail("roadmap", (err) => seen.push(err))).toBeNull();
    expect(seen).toHaveLength(1);

    seen.length = 0;
    stubFetch(404);
    expect(await fetchCollectionDetail("roadmap", (err) => seen.push(err))).toBeNull();
    expect(seen).toEqual([]);
  });

  it("列表类：失败返回空数组的同时回调失败原因", async () => {
    stubFetch(429);
    const tagsSeen: unknown[] = [];
    expect(await fetchTags((err) => tagsSeen.push(err))).toEqual([]);
    expect(errorStatus(tagsSeen[0])).toBe(429);

    stubFetch(500);
    const colSeen: unknown[] = [];
    expect(await fetchCollections((err) => colSeen.push(err))).toEqual([]);
    expect(errorStatus(colSeen[0])).toBe(500);

    stubFetch(504);
    const trendSeen: unknown[] = [];
    expect(await fetchTrending(30, (err) => trendSeen.push(err))).toEqual([]);
    expect(errorStatus(trendSeen[0])).toBe(504);
  });

  it("fetchTrendingMeta：成功时返回站点数组与 recomputedAt", async () => {
    const at = Date.now() - 3 * 60_000;
    stubFetch(200, JSON.stringify({ hits: [{ site: { id: "a", title: "A" } }], recomputedAt: at }));
    const meta = await fetchTrendingMeta(30);
    expect(meta.sites).toEqual([{ id: "a", title: "A" }]);
    expect(meta.recomputedAt).toBe(at);
  });

  it("fetchTrendingMeta：无重算记录时 recomputedAt 为 null（不编造）", async () => {
    stubFetch(200, JSON.stringify({ hits: [], recomputedAt: null }));
    await expect(fetchTrendingMeta(30)).resolves.toEqual({ sites: [], recomputedAt: null });
  });

  it("fetchTrendingMeta：失败时降级为空数组 + null，且回调失败原因", async () => {
    stubFetch(504);
    const seen: unknown[] = [];
    await expect(fetchTrendingMeta(30, (err) => seen.push(err))).resolves.toEqual({
      sites: [],
      recomputedAt: null,
    });
    expect(errorStatus(seen[0])).toBe(504);
  });

  it("fetchTrending 返回形状不变：仍是 HubSite[]，不带 recomputedAt", async () => {
    stubFetch(200, JSON.stringify({ hits: [{ site: { id: "a", title: "A" } }], recomputedAt: 123 }));
    await expect(fetchTrending(30)).resolves.toEqual([{ id: "a", title: "A" }]);
  });

  it("不传回调时行为与改造前完全一致（静默降级，绝不抛错）", async () => {
    stubFetch(502);
    await expect(fetchSite("abc")).resolves.toBeNull();
    await expect(fetchTags()).resolves.toEqual([]);
    await expect(fetchCollections()).resolves.toEqual([]);
    await expect(fetchTrending()).resolves.toEqual([]);
    await expect(fetchCollectionDetail("x")).resolves.toBeNull();
  });

  it("回调自己抛异常也不会把降级路径带崩（降级原则：绝不向 UI 抛错）", async () => {
    stubFetch(500);
    await expect(
      fetchTags(() => {
        throw new Error("callback boom");
      }),
    ).resolves.toEqual([]);
    await expect(
      fetchSite("abc", () => {
        throw new Error("callback boom");
      }),
    ).resolves.toBeNull();
  });
});

describe("页面源码：不许把「中枢挂了」写成「不存在」", () => {
  // 2026-10-21 起站点详情交互体在客户端岛（服务端壳只做软 404 判定）；
  // 专题详情同批服务端化，降级行为随岛迁移到 collection-detail-view.tsx
  const sitePage = readFileSync(overlayFile("src/components/site-detail-view.tsx"), "utf8");
  const collectionPage = readFileSync(
    overlayFile("src/app/collections/[slug]/collection-detail-view.tsx"),
    "utf8",
  );

  it("站点详情页：用 !failed 守卫区分失败与不存在，并渲染降级提示 + 重试", () => {
    expect(sitePage).toContain("if (!s && !failed) setNotFound(true)");
    expect(sitePage).toContain("describeDegrade(error, '站点数据')");
    expect(sitePage).toContain("<HubDegradedNotice");
    expect(sitePage).toContain("onRetry={reload}");
  });

  it("专题详情页：同样区分失败与不存在", () => {
    expect(collectionPage).toContain("if (!d && !failed) setMissing(true)");
    expect(collectionPage).toContain("describeDegrade(error, '专题数据')");
    expect(collectionPage).toContain("<HubDegradedNotice");
  });

  it("详情页在降级时不会渲染「不存在」文案（先判 notice 再判 missing）", () => {
    const siteOrder = sitePage.indexOf("!site && notice");
    const siteMissingOrder = sitePage.indexOf("notFound || !site");
    expect(siteOrder).toBeGreaterThan(-1);
    expect(siteMissingOrder).toBeGreaterThan(siteOrder);

    const colNoticeOrder = collectionPage.indexOf("notice && !collection");
    const colMissingOrder = collectionPage.indexOf("missing || !collection");
    expect(colNoticeOrder).toBeGreaterThan(-1);
    expect(colMissingOrder).toBeGreaterThan(colNoticeOrder);
  });
});

/**
 * 降级快照的收录语义（2026-10-23）。
 *
 * 一轮全量审计（1126 URL / 89s）打穿中枢取数后，997 个详情页里 551 个以
 * 「HTTP 200 + title=站点详情 + `<h1>` 数 0 + 无 JSON-LD」落进 ISR 缓存，
 * `x-nextjs-cache: HIT` 还能续 60s —— 空壳是以「可索引」的形态被收录的。
 *
 * 两条钉子对应两个结论：
 *   1. 坏快照必须自己声明 `noindex, follow`（不收录，但内链权重照走），
 *      一个 revalidate 周期后被正常快照覆盖，标记一起消失；
 *   2. 不许在 loadSite 的 'use cache' 函数内用 `connection()` 想把降级渲染
 *      标成不可缓存 —— 实测（2026-10-23）'use cache' 内 `await connection()`
 *      直接抛 DYNAMIC_SERVER_USAGE 变成 500，比坏快照更糟。页面级
 *      connection() 也已被 A-03 v2（2026-12-11）实测证伪：PPR 静态壳
 *      先刷 200，状态码救不回来；真 404 改由 proxy 存在性闸承担，
 *      connection() 全面禁用（见 dynamic-404-status.test.ts）。
 */
describe("站点详情服务端壳：降级快照的收录语义", () => {
  const shell = readFileSync(overlayFile("src/app/site/[id]/page.tsx"), "utf8");

  it("取数失败分支给出 noindex, follow（而不是留着空页可索引）", () => {
    expect(shell).toContain("robots: 'noindex, follow'");
    // 必须落在降级分支里，而不是无条件挂在整个页面上。
    // 2026-12-06 #466：generateMetadata 不再走 loadSite 探针——miss 与 failed
    // 在元数据层同形（都拿不到站点名），统一走 `if (!site)` 降级分支；
    // noindex 必须落在这个分支内（在正常标题拼装之前）。
    const metaStart = shell.indexOf("export async function generateMetadata");
    const meta = metaStart >= 0 ? shell.slice(metaStart) : "";
    // Match the failed metadata branch itself; do not rely on fragile source offsets.
    // 2026-12-25 线302 增量：锚点随 PR1 单源化迁移（本地 categoryNameOf
    // 删除、改 resolveDetailCategoryName），断言意图不变——noindex 仍须
    // 落在降级分支内、正常标题拼装之前。
    const branchEnd = meta.indexOf("const categoryName = resolveDetailCategoryName");
    const failedBranch = branchEnd >= 0 ? meta.slice(0, branchEnd) : "";
    expect(failedBranch).toContain("if (!site) {");
    expect(failedBranch).toContain("noindex");
    expect(failedBranch).toContain("robots: 'noindex, follow'");
  });

  it("connection() 全面禁用：loadSite 的 'use cache' 内与页面级都不许", () => {
    // 先剥注释：loadSite 内的实测结论就写在注释里，不剥的话钉子会把
    // 「解释为什么不能用」一起判红——和 check-isr-routes.mjs 对
    // searchParams 的处理同一口径。
    const code = shell.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    // 2026-10-23 实测抛 DYNAMIC_SERVER_USAGE 的是 'use cache' 内调用；
    // 2026-12-11 A-03 v2 实测：页面级 connection() 同样救不了状态码
    // （PPR 静态壳先刷 200），真 404 已改由 proxy 存在性闸承担
    // （见 dynamic-404-status.test.ts 与 detail-gate.test.ts），
    // 页面级 connection() 一并禁止，防止把路由打回流式壳。
    const loadSiteStart = code.indexOf("async function loadSite");
    const loadSiteEnd = code.indexOf("export type RelatedScope");
    expect(loadSiteStart).toBeGreaterThanOrEqual(0);
    expect(loadSiteEnd).toBeGreaterThan(loadSiteStart);
    const loadSiteBody = code.slice(loadSiteStart, loadSiteEnd);
    expect(loadSiteBody).toContain("'use cache'");
    expect(loadSiteBody).not.toContain("connection()");
    expect(code).not.toContain("connection()");
  });
});

/**
 * /sites 目录页与构建期中枢解耦（A-01 续，2026-12-11 生产构建实测）。
 *
 * A-01 让 loadSitesPageCached 在取数失败时抛错（失败不进 'use cache'），
 * 但 Cache Components 预渲染会把 'use cache' 内的抛错记为路由预渲染失败：
 * CI 的 pnpm build 不起中枢，/sites 预渲染直接红（build3.log 实测）。
 * 修法：/sites 页 instant=false + 页面级 connection() 把本页标为逐请求
 * 动态，构建期不预渲染该页（build7 实测：instant=false 单独不足以阻止
 * 静态路由预渲染，'use cache' 抛错照样打红无中枢构建），运行时失败仍
 * 由 loadSitesPage 当次降级、且不进缓存。本页恒 200、无 notFound，
 * 不受 A-03 v2 详情页 connection() 禁令影响。这里锁三件事防回退。
 */
describe("/sites 目录页：构建期不依赖中枢、失败不进缓存", () => {
  const page = readFileSync(overlayFile("src/app/sites/page.tsx"), "utf8");
  const directory = readFileSync(
    overlayFile("src/app/sites/sites-directory.tsx"),
    "utf8",
  );

  it("instant=false + connection() 逐请求动态（构建期不预渲染）", () => {
    const code = page.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    expect(code).toMatch(/export\s+const\s+instant\s*=\s*false\b/);
    expect(code).toMatch(/await\s+connection\s*\(\s*\)/);
    expect(code.indexOf("await connection()")).toBeLessThan(code.indexOf("loadSitesPage("));
  });

  it("取数失败抛错不进缓存、由外层 catch 当次降级", () => {
    expect(directory).toContain("if (catalog.failed) throw");
    const outer = directory.slice(
      directory.indexOf("export async function loadSitesPage"),
      directory.indexOf("async function loadSitesPageCached"),
    );
    expect(outer).toContain("catch");
    expect(outer).toContain("failed: true");
  });
});
