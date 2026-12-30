/**
 * 集数解析器脏数据守卫（#844 fixall 23:17 轮，搭车 #1875）：
 * soduanju / zongyimi / ranking 三处集数无上限、无 finite 校验时，
 * 资料站脏大数首次落基线后追剧提醒静默永久失效；日期纯形状匹配
 * 让 2026-99-99 一类假日期进契约。守卫口径与 featured.ts 对齐
 * （整数 1..100000），不合规返回 null 不落脏基线，日期脏只置 null
 * 不连带丢集数。
 */
import { describe, expect, it } from "vitest";
import { parseRankingEpisode } from "../src/drama/ranking.ts";
import { parseSoduanjuSubject } from "../src/drama/soduanju.ts";
import { parseZongyimiSubject } from "../src/drama/zongyimi.ts";

const soduanjuPage = (episodes: string, date = "2026-11-01") =>
  `<span>红果短剧</span> · <span>全 ${episodes} 集</span><span>·</span><span>${date}</span>`;

describe("parseSoduanjuSubject 集数/日期守卫", () => {
  it("正常集数与日期照常采信", () => {
    expect(parseSoduanjuSubject(soduanjuPage("80"))).toEqual({
      episodes: 80,
      finished: false,
      releasedAt: "2026-11-01",
    });
  });
  it("0 集、超上限、超长数字串均不采信", () => {
    expect(parseSoduanjuSubject(soduanjuPage("0"))).toBeNull();
    expect(parseSoduanjuSubject(soduanjuPage("999999"))).toBeNull();
    expect(parseSoduanjuSubject(soduanjuPage("9".repeat(400)))).toBeNull();
  });
  it("假日期只置 releasedAt 为 null，不丢集数", () => {
    expect(parseSoduanjuSubject(soduanjuPage("80", "2026-02-30"))?.releasedAt).toBeNull();
    expect(parseSoduanjuSubject(soduanjuPage("80", "9999-12-31"))?.releasedAt).toBeNull();
    expect(parseSoduanjuSubject(soduanjuPage("80", "2026-02-30"))?.episodes).toBe(80);
  });
});

describe("parseZongyimiSubject 集数/日期守卫", () => {
  const page = (total: string, updated = "2026-11-14") =>
    `<dl class="facts"><dt>总集数</dt><dd>${total} 集</dd><dt>资料更新</dt><dd>${updated}</dd></dl>`;
  it("正常值照常采信", () => {
    expect(parseZongyimiSubject(page("80"), "某剧")).toEqual({
      episode: 80,
      sourceUpdatedAt: "2026-11-14",
    });
  });
  it("0 集、超上限、Infinity 串均返回 null 集数", () => {
    expect(parseZongyimiSubject(page("0"), "某剧").episode).toBeNull();
    expect(parseZongyimiSubject(page("100001"), "某剧").episode).toBeNull();
    expect(parseZongyimiSubject(page("9".repeat(400)), "某剧").episode).toBeNull();
  });
  it("假更新日期置 null，不影响集数", () => {
    const r = parseZongyimiSubject(page("80", "2026-99-99"), "某剧");
    expect(r.episode).toBe(80);
    expect(r.sourceUpdatedAt).toBeNull();
  });
});

describe("parseRankingEpisode 集数守卫", () => {
  it("正常集数照常采信，脏大数返回 null", () => {
    expect(parseRankingEpisode("某剧 更新至 42 集", "某剧")).toBe(42);
    expect(parseRankingEpisode("某剧 999999 集", "某剧")).toBeNull();
    expect(parseRankingEpisode(`某剧 ${"9".repeat(400)} 集`, "某剧")).toBeNull();
  });
});
