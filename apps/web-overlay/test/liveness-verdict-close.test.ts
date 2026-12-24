/**
 * 149 存活判定收口守卫（159 线）展示侧：bot-blocked 六码与 core
 * probe-policy 同集（修复前前端只有 401/403/429，405/412/418 落
 * 「近期检测异常」）；bot-blocked 不进 broken 证据（修复前 ok=false
 * +403 仍呈现「巡检未通过」证据）；5xx 只在 status 已 broken 时
 * 进证据，单次 5xx 只 suspect 不 dead。
 */
import { describe, expect, it } from "vitest";
import { brokenSiteNotice, isDetailDeadLink } from "../src/lib/dead-link";
import { isBotBlockStatus, siteHealthState } from "../src/lib/site-health";

const CHECKED = 1794000000000;
const BOT_CODES = [401, 403, 405, 412, 418, 429];

describe("bot-blocked 六码展示", () => {
  it("isBotBlockStatus 与 core 六码同集", () => {
    for (const code of BOT_CODES) expect(isBotBlockStatus(code)).toBe(true);
    for (const code of [200, 400, 404, 408, 500]) expect(isBotBlockStatus(code)).toBe(false);
  });

  it("连续失败再多也只 suspect-bot，永不 dead、不触发失效横幅", () => {
    for (const code of BOT_CODES) {
      const state = siteHealthState({
        ok: false,
        httpStatus: code,
        lastCheckedAt: CHECKED,
        consecutiveFailures: 9,
      });
      expect(state?.state).toBe("suspect-bot");
      expect(isDetailDeadLink({ status: "active", healthState: state })).toBe(false);
    }
  });

  it("bot-blocked 不进 broken 证据：已 broken 站最近巡检被反爬时 evidence 为 null", () => {
    for (const code of BOT_CODES) {
      const notice = brokenSiteNotice({
        status: "broken",
        health: { ok: false, lastCheckedAt: CHECKED, httpStatus: code },
      });
      expect(notice?.evidence).toBeNull();
    }
  });
});

describe("5xx 单次不定性、已 broken 才进证据", () => {
  it("单次 5xx 只 suspect-server-error；连续≥2 才 dead 档", () => {
    const once = siteHealthState({
      ok: false,
      httpStatus: 503,
      lastCheckedAt: CHECKED,
      consecutiveFailures: 1,
    });
    expect(once?.state).toBe("suspect-server-error");
    const twice = siteHealthState({
      ok: false,
      httpStatus: 503,
      lastCheckedAt: CHECKED,
      consecutiveFailures: 2,
    });
    expect(twice?.state).toBe("dead");
  });

  it("status 未 broken 时无明示（5xx 不单独定性）；已 broken 时 5xx 进证据", () => {
    expect(
      brokenSiteNotice({
        status: "active",
        health: { ok: false, lastCheckedAt: CHECKED, httpStatus: 503 },
      }),
    ).toBeNull();
    const notice = brokenSiteNotice({
      status: "broken",
      health: { ok: false, lastCheckedAt: CHECKED, httpStatus: 503 },
    });
    expect(notice?.evidence).toContain("HTTP 503");
  });

  it("单次 404 只 suspect-not-found，连续≥2 才 dead", () => {
    expect(
      siteHealthState({ ok: false, httpStatus: 404, lastCheckedAt: CHECKED, consecutiveFailures: 1 })
        ?.state,
    ).toBe("suspect-not-found");
    expect(
      siteHealthState({ ok: false, httpStatus: 404, lastCheckedAt: CHECKED, consecutiveFailures: 2 })
        ?.state,
    ).toBe("dead");
  });
});
