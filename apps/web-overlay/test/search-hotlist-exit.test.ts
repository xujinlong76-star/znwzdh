/**
 * 搜索空页出口治理——热榜标题直通原文 / 外站搜索兜底（W4 定向测试）。
 *
 * 依据：evolution-round-2026-12-03-2122-w6.md（2122-W6 深研，A 档验收 §7）。
 * W3 实现分支：fix/hotlist-search-exit-2026-12-03（本文件写于 W3 尚未提交时，
 * 先以测试骨架锁定契约；W3 落地后同一文件应由红转绿，无需改断言）。
 *
 * ── W3 须交付的契约（本文件据此断言；若 W3 换名实现，须同步改本文件 import 与守卫）──
 * 1. 纯函数模块 `apps/web-overlay/src/lib/hotlist-search-exit.ts`，导出：
 *    - `normalizeHotlistTitle(title: string): string`
 *        trim + 全角→半角 + 大小写折叠 + 连续空白折叠。
 *    - `findHotlistExit(q: string, hotlist: HubHotlist | null, now?: number):
 *        HotlistExit | null`
 *        精确匹配（归一化后逐字相等，不接受包含/模糊）；多源同标题取 rank
 *        最高者为主链，其余源至多再列 2 个；匹配不到 / hotlist 为 null → null
 *        （不渲染、不抛错）；源 status stale 且 fetchedAt 超 2 小时 → 主链
 *        为 null，只保留次链；status empty（无条目）→ 该源不参与匹配。
 *        `HotlistExit = { primary: { sourceId, sourceName, title, url } | null;
 *        others: Array<{ sourceName, url }>; secondaryUrl: string }`
 *        secondaryUrl 恒为百度通用搜索 `https://www.baidu.com/s?wd=<enc q>`。
 *    - `cleanToutiaoUrl(url: string): string`
 *        头条 trending URL 去掉全部 query（含 log_pb 追踪参数），只留
 *        `https://www.toutiao.com/trending/<cluster_id>/`；非头条 URL 原样返回。
 *    - `buildNewsSearchUrl(q: string): string`
 *        `https://www.baidu.com/s?wd=<encodeURIComponent(q)>`。
 *    - `isSafeExternalExitUrl(url: string): boolean`
 *        仅 https；host 必须在 allowlist 内
 *        （s.weibo.com / m.baidu.com / www.douyin.com / search.bilibili.com /
 *        www.toutiao.com / www.baidu.com）；含 log_pb 参数一律拒绝。
 *    类型 HubHotlist / HubHotlistSource / HubHotlistItem 复用
 *    `src/lib/server/brief.ts` 的既有导出，不另造类型。
 * 2. 组件接线（只改 apps/web-overlay）：
 *    - 纯空页：EmptyResults 内、ZeroResultActions 之前渲染新闻向出口区；
 *      主链文案「去{平台名}看这条热搜：{标题}」，target="_blank"，
 *      rel 含 nofollow noopener noreferrer（沿用 externalRel 惯例）。
 *    - 近空页：SearchResults 在结果列表上方渲染同一出口的紧凑横幅，
 *      条件为 semanticOnly 或 hits ≤ 2；hits > 2 的正常页不渲染。
 *    - 取数：search/page.tsx 在既有 Promise.all 里并行加 loadHotlist()
 *      （复用 @/lib/server/brief），失败 → null 降级，搜索本身照常渲染。
 *    - 不新增接口、不改 schema、不加客户端 JS、不增包体积。
 *
 * 本仓测试跑在 node 环境，无 jsdom（见 search-zero-result-rescue.test.ts
 * 头注）：组件不断言挂载，改为纯函数单测 + 读源码断言关键接线存在。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import type { HubHotlist } from "../src/lib/server/brief";

const HERE = dirname(fileURLToPath(import.meta.url));

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, "..", rel), resolve(HERE, "..", "..", "web-overlay", rel)];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay/") && existsSync(p));
  if (!hit) throw new Error("无法定位 overlay 文件 " + rel + "（候选：" + candidates.join(" | ") + "）");
  return readFileSync(hit, "utf8");
}

/** W6 §3.5 实测形态的 hotlist fixture（URL 逐字取自 :8787 /api/hotlist 实测）。 */
function fixtureHotlist(now: number): HubHotlist {
  return {
    ok: true,
    generatedAt: now,
    uncovered: [],
    sources: [
      {
        id: "weibo",
        name: "微博热搜",
        homeUrl: "https://s.weibo.com/top/summary",
        status: "ok",
        fetchedAt: now - 5 * 60 * 1000,
        items: [
          { rank: 1, title: "那威去世", url: "https://s.weibo.com/weibo?q=%E9%82%A3%E5%A8%81%E5%8E%BB%E4%B8%96", hotValue: 2513000, hotLabel: "热" },
          { rank: 2, title: "五笔打字为何无人问津了", url: "https://s.weibo.com/weibo?q=%E4%BA%94%E7%AC%94%E6%89%93%E5%AD%97%E4%B8%BA%E4%BD%95%E6%97%A0%E4%BA%BA%E9%97%AE%E6%B4%A5%E4%BA%86", hotValue: 1000, hotLabel: null },
        ],
      },
      {
        id: "baidu",
        name: "百度热搜",
        homeUrl: "https://top.baidu.com/board?tab=realtime",
        status: "stale",
        fetchedAt: now - 30 * 60 * 1000,
        items: [
          { rank: 1, title: "那威去世", url: "https://m.baidu.com/s?word=%E9%82%A3%E5%A8%81%E5%8E%BB%E4%B8%96&sa=fyb_news", hotValue: null, hotLabel: null },
        ],
      },
      {
        id: "toutiao",
        name: "今日头条热榜",
        homeUrl: "https://www.toutiao.com/hot/",
        status: "ok",
        fetchedAt: now - 5 * 60 * 1000,
        items: [
          {
            rank: 5,
            title: "那威去世",
            url: "https://www.toutiao.com/trending/7441234567890123456/?log_pb=%7B%22impr_id%22%3A%22202612032121575CF11A954462171FFF3F%22%2C%22hot_board_impr_id%22%3A%22202612032121575CF11A954462171FFF3F%22%7D",
            hotValue: null,
            hotLabel: null,
          },
        ],
      },
      {
        id: "douyin",
        name: "抖音热榜",
        homeUrl: "https://www.douyin.com/hot",
        status: "stale",
        fetchedAt: now - 3 * 60 * 60 * 1000,
        items: [
          { rank: 1, title: "我国海洋油气实现逆势稳增", url: "https://www.douyin.com/search/%E6%88%91%E5%9B%BD%E6%B5%B7%E6%B4%8B%E6%B2%B9%E6%B0%94%E5%AE%9E%E7%8E%B0%E9%80%86%E5%8A%BF%E7%A8%B3%E5%A2%9E", hotValue: null, hotLabel: null },
        ],
      },
      {
        id: "bilibili",
        name: "B站热搜",
        homeUrl: "https://search.bilibili.com/",
        status: "ok",
        fetchedAt: now - 5 * 60 * 1000,
        items: [
          { rank: 1, title: "UP主做锦绣山河庆中餐申遗", url: "https://search.bilibili.com/all?keyword=UP%E4%B8%BB%E5%81%9A%E9%94%A6%E7%BB%A3%E5%B1%B1%E6%B2%B3%E5%BA%86%E4%B8%AD%E9%A4%90%E7%94%B3%E9%81%97", hotValue: null, hotLabel: null },
        ],
      },
      { id: "zhihu", name: "知乎热榜", homeUrl: "https://www.zhihu.com/hot", status: "empty", fetchedAt: null, items: [] },
    ],
  };
}

// ── A. 外链 URL 数据契约（只依赖 W6 实测形态与 URL 内建解析，W3 落地前即可跑）──
describe("热榜出口：外链 URL 数据契约（W6 §3.5 实测形态）", () => {
  it("微博主链：https + s.weibo.com，q 参数解码后等于标题", () => {
    const u = new URL("https://s.weibo.com/weibo?q=%E9%82%A3%E5%A8%81%E5%8E%BB%E4%B8%96");
    expect(u.protocol).toBe("https:");
    expect(u.hostname).toBe("s.weibo.com");
    expect(u.searchParams.get("q")).toBe("那威去世");
  });

  it("百度主链：m.baidu.com 且带 sa=fyb_news 新闻垂类", () => {
    const u = new URL("https://m.baidu.com/s?word=%E9%82%A3%E5%A8%81%E5%8E%BB%E4%B8%96&sa=fyb_news");
    expect(u.protocol).toBe("https:");
    expect(u.hostname).toBe("m.baidu.com");
    expect(u.searchParams.get("word")).toBe("那威去世");
    expect(u.searchParams.get("sa")).toBe("fyb_news");
  });

  it("抖音主链：路径即 /search/<标题>，B站主链：keyword 参数等于标题", () => {
    const douyin = new URL("https://www.douyin.com/search/%E6%88%91%E5%9B%BD%E6%B5%B7%E6%B4%8B%E6%B2%B9%E6%B0%94%E5%AE%9E%E7%8E%B0%E9%80%86%E5%8A%BF%E7%A8%B3%E5%A2%9E");
    expect(douyin.protocol).toBe("https:");
    expect(douyin.hostname).toBe("www.douyin.com");
    expect(decodeURIComponent(douyin.pathname.replace("/search/", ""))).toBe("我国海洋油气实现逆势稳增");
    const bili = new URL("https://search.bilibili.com/all?keyword=UP%E4%B8%BB%E5%81%9A%E9%94%A6%E7%BB%A3%E5%B1%B1%E6%B2%B3%E5%BA%86%E4%B8%AD%E9%A4%90%E7%94%B3%E9%81%97");
    expect(bili.protocol).toBe("https:");
    expect(bili.hostname).toBe("search.bilibili.com");
    expect(bili.searchParams.get("keyword")).toBe("UP主做锦绣山河庆中餐申遗");
  });

  it("头条原始 URL 带 log_pb 追踪参数（含 hot_board_impr_id 日期戳），清洗前不得直接外链", () => {
    const raw =
      "https://www.toutiao.com/trending/7441234567890123456/?log_pb=%7B%22impr_id%22%3A%22202612032121575CF11A954462171FFF3F%22%2C%22hot_board_impr_id%22%3A%22202612032121575CF11A954462171FFF3F%22%7D";
    const u = new URL(raw);
    expect(u.searchParams.has("log_pb")).toBe(true);
    expect(u.searchParams.get("log_pb")).toContain("hot_board_impr_id");
  });

  it("次链百度通用搜索：www.baidu.com/s?wd=<encodeURIComponent(q)>", () => {
    const q = "那威去世";
    const u = new URL(`https://www.baidu.com/s?wd=${encodeURIComponent(q)}`);
    expect(u.protocol).toBe("https:");
    expect(u.hostname).toBe("www.baidu.com");
    expect(u.searchParams.get("wd")).toBe(q);
  });
});

// ── B. 纯函数契约（依赖 W3 交付 src/lib/hotlist-search-exit.ts）──
type HotlistExitModule = typeof import("../src/lib/hotlist-search-exit");

describe("热榜出口：纯函数契约（W3 模块 src/lib/hotlist-search-exit.ts）", () => {
  let mod: HotlistExitModule | null = null;
  beforeAll(async () => {
    try {
      mod = await import("../src/lib/hotlist-search-exit");
    } catch {
      mod = null;
    }
  });

  function requireMod(): HotlistExitModule {
    expect(mod, "W3 尚未交付 src/lib/hotlist-search-exit.ts（见本文件头注契约）").not.toBeNull();
    return mod as HotlistExitModule;
  }

  it("归一化：trim + 全角→半角 + 大小写折叠 + 连续空白折叠", () => {
    const m = requireMod();
    expect(m.normalizeHotlistTitle("  那威去世 ")).toBe("那威去世");
    expect(m.normalizeHotlistTitle("ＮＡＷＥＩ")).toBe("nawei");
    expect(m.normalizeHotlistTitle("NaWei　去世")).toBe("nawei 去世");
  });

  it("精确匹配：归一化后逐字相等才算；包含/模糊不算（0 错链）", () => {
    const m = requireMod();
    const now = Date.now();
    const hotlist = fixtureHotlist(now);
    expect(m.findHotlistExit("那威", hotlist, now)).toBeNull();
    expect(m.findHotlistExit("那威去世啊", hotlist, now)).toBeNull();
    expect(m.findHotlistExit("  那威去世 ", hotlist, now)).not.toBeNull();
  });

  it("多源同标题：主链取 rank 最高者（微博 rank 1 压过头条 rank 5），其余源至多再列 2 个", () => {
    const m = requireMod();
    const now = Date.now();
    const exit = m.findHotlistExit("那威去世", fixtureHotlist(now), now);
    expect(exit).not.toBeNull();
    expect(exit?.primary?.sourceId).toBe("weibo");
    expect(exit?.primary?.url).toContain("s.weibo.com/weibo?q=");
    expect(exit?.others.length).toBeLessThanOrEqual(2);
    expect(exit?.others.map((o) => o.sourceName)).not.toContain("微博热搜");
  });

  it("匹配不到的词：返回 null（区块不渲染，绝不给近似标题的错链）", () => {
    const m = requireMod();
    const now = Date.now();
    expect(m.findHotlistExit("一住宅楼30天内无人认领将依法处置", fixtureHotlist(now), now)).toBeNull();
    expect(m.findHotlistExit("", fixtureHotlist(now), now)).toBeNull();
    expect(m.findHotlistExit("   ", fixtureHotlist(now), now)).toBeNull();
  });

  it("降级：hotlist 取不到（null）时返回 null、不抛错", () => {
    const m = requireMod();
    expect(() => m.findHotlistExit("那威去世", null, Date.now())).not.toThrow();
    expect(m.findHotlistExit("那威去世", null, Date.now())).toBeNull();
  });

  it("stale 门槛：源 stale 且 fetchedAt 超 2 小时 → 主链为 null，只保留次链", () => {
    const m = requireMod();
    const now = Date.now();
    const exit = m.findHotlistExit("我国海洋油气实现逆势稳增", fixtureHotlist(now), now);
    expect(exit).not.toBeNull();
    expect(exit?.primary).toBeNull();
    expect(exit?.secondaryUrl).toBe(`https://www.baidu.com/s?wd=${encodeURIComponent("我国海洋油气实现逆势稳增")}`);
  });

  it("stale 未超 2 小时仍可做主链（百度 stale 30 分钟）", () => {
    const m = requireMod();
    const now = Date.now();
    const hotlist = fixtureHotlist(now);
    // 只留百度源，排除微博/头条的同标题竞争
    hotlist.sources = hotlist.sources.filter((s) => s.id === "baidu");
    const exit = m.findHotlistExit("那威去世", hotlist, now);
    expect(exit?.primary?.sourceId).toBe("baidu");
    expect(exit?.primary?.url).toContain("m.baidu.com");
  });

  it("头条 URL 清洗：去掉全部 query（含 log_pb），只留 trending/<cluster_id>/", () => {
    const m = requireMod();
    const raw = fixtureHotlist(Date.now()).sources.find((s) => s.id === "toutiao")!.items[0].url;
    expect(m.cleanToutiaoUrl(raw)).toBe("https://www.toutiao.com/trending/7441234567890123456/");
    expect(m.cleanToutiaoUrl(raw)).not.toContain("log_pb");
    expect(m.cleanToutiaoUrl("https://s.weibo.com/weibo?q=%E9%82%A3%E5%A8%81%E5%8E%BB%E4%B8%96")).toBe(
      "https://s.weibo.com/weibo?q=%E9%82%A3%E5%A8%81%E5%8E%BB%E4%B8%96",
    );
  });

  it("头条主链挂的是清洗后 URL（findHotlistExit 内已清洗，不带 log_pb）", () => {
    const m = requireMod();
    const now = Date.now();
    const hotlist = fixtureHotlist(now);
    hotlist.sources = hotlist.sources.filter((s) => s.id === "toutiao");
    const exit = m.findHotlistExit("那威去世", hotlist, now);
    expect(exit?.primary?.url).toBe("https://www.toutiao.com/trending/7441234567890123456/");
  });

  it("次链：buildNewsSearchUrl 恒为百度通用搜索 wd= 形态", () => {
    const m = requireMod();
    expect(m.buildNewsSearchUrl("那威去世")).toBe("https://www.baidu.com/s?wd=%E9%82%A3%E5%A8%81%E5%8E%BB%E4%B8%96");
    expect(m.buildNewsSearchUrl("五笔打字为何无人问津了")).toContain("www.baidu.com/s?wd=");
  });

  it("外链安全：仅 https + allowlist host；含 log_pb / http / 未知 host 一律拒绝", () => {
    const m = requireMod();
    expect(m.isSafeExternalExitUrl("https://s.weibo.com/weibo?q=%E9%82%A3%E5%A8%81%E5%8E%BB%E4%B8%96")).toBe(true);
    expect(m.isSafeExternalExitUrl("https://m.baidu.com/s?word=%E9%82%A3%E5%A8%81%E5%8E%BB%E4%B8%96&sa=fyb_news")).toBe(true);
    expect(m.isSafeExternalExitUrl("https://search.bilibili.com/all?keyword=x")).toBe(true);
    expect(m.isSafeExternalExitUrl("http://s.weibo.com/weibo?q=x")).toBe(false);
    expect(m.isSafeExternalExitUrl("https://evil.example.com/x")).toBe(false);
    expect(m.isSafeExternalExitUrl("https://www.toutiao.com/trending/1/?log_pb=abc")).toBe(false);
    expect(m.isSafeExternalExitUrl("not-a-url")).toBe(false);
  });

  it("五词验收词集：388 轮五词中当批有标题的词有出口，无标题的词 0 错链", () => {
    const m = requireMod();
    const now = Date.now();
    const hotlist = fixtureHotlist(now);
    const words = ["那威去世", "一住宅楼30天内无人认领将依法处置", "五笔打字为何无人问津了", "我国海洋油气实现逆势稳增", "UP主做锦绣山河庆中餐申遗"];
    const results = words.map((w) => m.findHotlistExit(w, hotlist, now));
    // fixture 覆盖 4/5（缺「一住宅楼…」）；覆盖到的必须有主链或次链，缺的必须为 null
    expect(results[0]).not.toBeNull();
    expect(results[1]).toBeNull();
    expect(results[2]?.primary?.sourceId).toBe("weibo");
    expect(results[3]?.primary).toBeNull(); // 抖音 stale 超 2h：只留次链
    expect(results[3]?.secondaryUrl).toContain("baidu.com");
    expect(results[4]?.primary?.sourceId).toBe("bilibili");
  });
});

// ── C. 组件接线守卫（读源码断言；W3 落地后转绿）──
describe("热榜出口：组件接线守卫（search-results.tsx / search/page.tsx）", () => {
  const results = overlaySource("src/app/search/search-results.tsx");
  const page = overlaySource("src/app/search/page.tsx");

  it("纯空页：新出口在 EmptyResults 内、且在 ZeroResultActions（AI 找站）之前", () => {
    expect(results).toContain("hotlistExit");
    const emptyStart = results.indexOf("function EmptyResults");
    expect(emptyStart).toBeGreaterThanOrEqual(0);
    const emptyBody = results.slice(emptyStart);
    expect(emptyBody).toContain("hotlistExit");
    expect(emptyBody.indexOf("hotlistExit")).toBeLessThan(emptyBody.indexOf("<ZeroResultActions"));
  });

  it("主链文案诚实写「去{平台}看这条热搜」，新标签页 + rel 含 nofollow/noopener/noreferrer", () => {
    const emptyStart = results.indexOf("function EmptyResults");
    const emptyBody = results.slice(emptyStart);
    expect(emptyBody).toMatch(/去\{[^}]*\}看这条热搜/);
    expect(emptyBody).toContain('target="_blank"');
    expect(emptyBody).toMatch(/nofollow/);
    expect(emptyBody).toMatch(/noopener/);
    expect(emptyBody).toMatch(/noreferrer/);
  });

  it("头条追踪参数不进页面：search-results.tsx 全文不含 log_pb", () => {
    // R2 修（2322-W6）：只禁作为 URL 查询参数出现的 log_pb（?log_pb= /
    // &log_pb=）；代码注释里解释清洗原因时提及 log_pb 不算“进页面”。
    expect(results).not.toMatch(/[?&]log_pb=/);
  });

  it("近空页横幅：结果列表上方渲染，条件为 semanticOnly 或 hits ≤ 2；hits > 2 不渲染", () => {
    expect(results).toContain("hotlistExit");
    expect(results).toMatch(/semanticOnly/);
    expect(results).toMatch(/hits\.length <= 2/);
    const bannerAt = results.indexOf("hotlistExit", results.indexOf("export function SearchResults"));
    // R1 修（2322-W6）：列表必须从 SearchResults 起找——文件头第一个
    // <ul className="space-y-2"> 在 line 456，是 EmptyResults 内热榜列表；
    // SearchResults 之后唯一的同类 <ul> 是 line 1130 的结果列表。
    const listAt = results.indexOf('<ul className="space-y-2">', results.indexOf("export function SearchResults"));
    expect(bannerAt).toBeGreaterThanOrEqual(0);
    expect(listAt).toBeGreaterThan(0);
    expect(bannerAt).toBeLessThan(listAt);
  });

  it("取数：search/page.tsx 在既有 Promise.all 里并行取 loadHotlist()（复用 brief loader，不新增接口）", () => {
    expect(page).toContain("loadHotlist");
    expect(page).toMatch(/from "@\/lib\/server\/brief"|from "\.\.\/\.\.\/lib\/server\/brief"/);
    expect(page).toContain("loadHotlist()");
    expect(page).not.toContain("/api/hotlist");
  });

  it("降级：hotlist 取数失败 → null，搜索页不抛错（page.tsx 有 null 兜底或 .catch）", () => {
    expect(page).toContain("loadHotlist()");
    expect(page).toMatch(/hotlistExit|hotlist.*\?\? null|\.catch\(\s*\(\s*\)\s*=>\s*null\s*\)/);
  });

  it("EmptyResults 调用处把出口透传进去（SearchResults → EmptyResults）", () => {
    const callAt = results.indexOf("<EmptyResults");
    expect(callAt).toBeGreaterThan(0);
    // R4 修（2322-W6）：按完整 JSX 调用块断言（截到调用的闭合 />），
    // 不用 1200 字符固定窗口——W3 的 prop 列表再长也不会落到窗口外。
    const callEnd = results.indexOf("/>", callAt);
    expect(callEnd).toBeGreaterThan(callAt);
    expect(results.slice(callAt, callEnd)).toContain("hotlistExit");
  });
});

// ── D. 回归：既有出口逐项不变（W3 落地前即绿，落地后必须仍绿）──
describe("热榜出口：回归——既有空页出口逐项不变", () => {
  const results = overlaySource("src/app/search/search-results.tsx");

  it("全网穿透 4 引擎仍在（Google 开发者搜索 / GitHub / Devv / B站技术视频）", () => {
    expect(results).toContain("全网穿透搜索");
    expect(results).toContain("Google 开发者搜索");
    expect(results).toContain("GitHub 仓库代码");
    expect(results).toContain("Devv 开发者专搜");
    expect(results).toContain("Bilibili 技术视频");
  });

  it("四个明确出口仍在 EmptyResults 内（AI 找站 / 投稿收录 / 存为待找 / 新建收藏）", () => {
    const emptyStart = results.indexOf("function EmptyResults");
    const emptyBody = results.slice(emptyStart);
    expect(emptyBody).toContain("<ZeroResultActions");
    expect(emptyBody).toContain("<WantedActions");
  });

  it("今日热榜站点填充与「查看完整热榜」仍在", () => {
    expect(results).toContain("今日热榜站点");
    expect(results).toContain("查看完整热榜");
  });

  it("UnavailableSection 是另一分区：不挂热榜出口（与 W3 埋区出口不串）", () => {
    const unavailStart = results.indexOf("function UnavailableSection");
    expect(unavailStart).toBeGreaterThan(0);
    expect(results.slice(unavailStart, unavailStart + 4000)).not.toContain("hotlistExit");
  });

  it("SearchResults 仍导出；EmptyResults 仍只在 hits==0 且 unavailable==0 时渲染", () => {
    expect(results).toContain("export function SearchResults");
    expect(results).toContain("hits.length === 0 && unavailable.length === 0");
  });
});
