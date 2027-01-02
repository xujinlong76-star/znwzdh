import { afterEach, describe, expect, it } from "vitest";
import {
  getRobotsVerdict,
  isPathDisallowedByRules,
  isRobotsDisallowed,
  parseRobotsRules,
  resetRobotsRulesCacheForTests,
  ROBOTS_CACHE_MAX_ENTRIES,
  setRobotsFetchForTests,
} from "../src/crawl/robots-rules.ts";
import { checkRobotsAllowed, resetSiteProbeRobotsCacheForTests } from "../src/site-probe.ts";

/**
 * P1-2 线A 守卫：robots 按 path 判定。
 * 红例（修复前）：旧 site-probe 缓存按 origin 存单布尔——同站先判
 * /allowed 得「允许」后，/private/ 被缓存的布尔误放行。本文件
 * 「同 origin 两 path 分别判定」用例在旧实现下必红（已留证伪证据）。
 */
describe("robots 规则集解析", () => {
  it("最长匹配获胜、Allow/Disallow 同长时 Disallow 获胜、空 Disallow 放行", () => {
    const rules = parseRobotsRules([
      "User-agent: *",
      "Disallow: /private/",
      "Allow: /private/public.html",
      "Disallow: /same",
      "Allow: /same",
      "",
      "User-agent: OtherBot",
      "Disallow: /",
    ].join("\n"));
    expect(isPathDisallowedByRules(rules, "/private/secret")).toBe(true);
    expect(isPathDisallowedByRules(rules, "/private/public.html")).toBe(false);
    expect(isPathDisallowedByRules(rules, "/same")).toBe(true);
    expect(isPathDisallowedByRules(rules, "/anything")).toBe(false);
    expect(isPathDisallowedByRules(parseRobotsRules("User-agent: *\nDisallow:\n"), "/x")).toBe(false);
  });

  it("NavHubBot 专属组规则并入，Crawl-delay 解析为毫秒", () => {
    const rules = parseRobotsRules([
      "User-agent: NavHubBot",
      "Disallow: /bot-only/",
      "Crawl-delay: 2.5",
    ].join("\n"));
    expect(isPathDisallowedByRules(rules, "/bot-only/a")).toBe(true);
    expect(rules.crawlDelayMs).toBe(2500);
  });

  it("兼容旧纯函数签名 isRobotsDisallowed", () => {
    expect(isRobotsDisallowed("User-agent: *\nDisallow: /admin/\n", "/admin/panel")).toBe(true);
    expect(isRobotsDisallowed("User-agent: *\nDisallow: /admin/\n", "/home")).toBe(false);
  });
});

describe("robots 三态判定与缓存", () => {
  afterEach(() => {
    setRobotsFetchForTests(null);
    resetRobotsRulesCacheForTests();
  });

  it("同 origin 两 path 分别判定（旧单布尔缓存的红例）", async () => {
    setRobotsFetchForTests(async () => ({
      status: 200,
      body: "User-agent: *\nDisallow: /private/\n",
    }));
    // 先判允许路径（旧实现会在此把布尔缓存为 false）
    const allowed = await getRobotsVerdict("https://example.com/public/page");
    expect(allowed.verdict).toBe("allowed");
    // 再判禁抓路径：规则集缓存必须按 path 重新判定，不得被首个 path 的结论套住
    const denied = await getRobotsVerdict("https://example.com/private/secret");
    expect(denied.verdict).toBe("disallowed");
    // 反序同样成立
    resetRobotsRulesCacheForTests();
    expect((await getRobotsVerdict("https://example.com/private/secret")).verdict).toBe("disallowed");
    expect((await getRobotsVerdict("https://example.com/public/page")).verdict).toBe("allowed");
  });

  it("4xx 无 robots.txt → 全放行；5xx → 本轮 skip；网络错误 → skip", async () => {
    setRobotsFetchForTests(async () => ({ status: 404, body: "" }));
    expect((await getRobotsVerdict("https://a.example.com/x")).verdict).toBe("allowed");

    setRobotsFetchForTests(async () => ({ status: 503, body: "" }));
    const five = await getRobotsVerdict("https://b.example.com/x");
    expect(five.verdict).toBe("skip");
    expect(five.reason).toContain("503");

    setRobotsFetchForTests(async () => { throw new Error("socket hang up"); });
    const net = await getRobotsVerdict("https://c.example.com/x");
    expect(net.verdict).toBe("skip");
  });

  it("规则集按 origin 缓存：同 origin 二次判定不重复抓取", async () => {
    let calls = 0;
    setRobotsFetchForTests(async () => {
      calls += 1;
      return { status: 200, body: "User-agent: *\nDisallow: /x/\nCrawl-delay: 3\n" };
    });
    const first = await getRobotsVerdict("https://example.com/a");
    const second = await getRobotsVerdict("https://example.com/x/b");
    expect(calls).toBe(1);
    expect(first.crawlDelayMs).toBe(3000);
    expect(second.verdict).toBe("disallowed");
  });

  it("探活侧 checkRobotsAllowed 语义不变：读失败放行、明确禁抓才拦", async () => {
    // 注：checkRobotsAllowed 沿用旧签名语义，返回 true = robots 禁抓
    // （函数名与返回值方向相反是历史包袱，调用方 verify/site-prices 按此口径消费，不在本线改名）
    resetSiteProbeRobotsCacheForTests();
    setRobotsFetchForTests(async () => ({ status: 500, body: "" }));
    expect(await checkRobotsAllowed("https://probe.example.com/a")).toBe(false);
    resetSiteProbeRobotsCacheForTests();
    setRobotsFetchForTests(async () => ({ status: 200, body: "User-agent: *\nDisallow: /no/\n" }));
    expect(await checkRobotsAllowed("https://probe.example.com/no/a")).toBe(true);
    expect(await checkRobotsAllowed("https://probe.example.com/yes")).toBe(false);
  });

  it("缓存封顶：超上限淘汰最旧 origin，再次访问触发重抓", async () => {
    const fetched = new Map<string, number>();
    setRobotsFetchForTests(async (origin) => {
      fetched.set(origin, (fetched.get(origin) ?? 0) + 1);
      return { status: 404, body: "" };
    });
    for (let i = 0; i < ROBOTS_CACHE_MAX_ENTRIES; i += 1) {
      await getRobotsVerdict(`https://h${i}.example.com/x`);
    }
    // 再写入一个新 origin：最旧的 h0 应被 FIFO 淘汰，h1 仍在缓存
    await getRobotsVerdict("https://overflow.example.com/x");
    await getRobotsVerdict("https://h1.example.com/x");
    expect(fetched.get("https://h1.example.com")).toBe(1);
    await getRobotsVerdict("https://h0.example.com/x");
    expect(fetched.get("https://h0.example.com")).toBe(2);
  });
});
