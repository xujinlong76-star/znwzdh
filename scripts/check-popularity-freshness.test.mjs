import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  POPULARITY_STALE_MS,
  POPULARITY_WARN_MS,
  freshnessCommentMarker,
  hasFreshnessComment,
  popularityFreshnessLine,
} from "./check-popularity-freshness.mjs";

/**
 * popularity 保鲜检查脚本守卫（线248 提交3，承线226 D5/D6）：
 * 三档 exit/前缀/行数（>60 单行 stale 替代 warning、互斥不双行）、
 * 阈值字面量源读比对（脚本 vs api WARN_MS/STALE_MS）、
 * workflow 防刷屏标记同日去重抽函数。全部注入 now，无日历型断言。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const DAY = 24 * 60 * 60 * 1000;
const GEN = "2026-12-24T17:30:00+08:00";
const GEN_MS = Date.parse(GEN);

describe("popularityFreshnessLine 三档", () => {
  it("≤50 天 ok 无前缀行（恰 50 天含）", () => {
    expect(popularityFreshnessLine(GEN, GEN_MS + 49 * DAY)).toMatchObject({ level: "ok", line: null });
    expect(popularityFreshnessLine(GEN, GEN_MS + 50 * DAY)).toMatchObject({ level: "ok", line: null });
  });
  it(">50 天 warning 单行、ageDays=floor", () => {
    const r = popularityFreshnessLine(GEN, GEN_MS + 50 * DAY + 1);
    expect(r.level).toBe("warning");
    expect(r.line).toBe(
      `popularity-data-warning: generatedAt=${GEN} ageDays=50（超50天须重建，60天后徽标熄灭）`,
    );
  });
  it(">60 天只打 stale 一行（替代 warning、互斥不双行）", () => {
    const r = popularityFreshnessLine(GEN, GEN_MS + 60 * DAY + 1);
    expect(r.level).toBe("stale");
    expect(r.line).toMatch(/^popularity-data-stale:/);
    expect(r.line).not.toContain("popularity-data-warning:");
    expect(r.line.split("\n")).toHaveLength(1);
  });
  it("非法日期 warning 不静默", () => {
    expect(popularityFreshnessLine("nope", GEN_MS).level).toBe("warning");
    expect(popularityFreshnessLine(null, GEN_MS).level).toBe("warning");
  });
});

describe("CLI 三档 exit/行数（fixture + --now 注入）", () => {
  function runCli(ageMs) {
    const dir = mkdtempSync(join(tmpdir(), "pop-fresh-"));
    const file = join(dir, "popularity-data.json");
    writeFileSync(file, JSON.stringify({ generatedAt: GEN, entries: [] }));
    const now = new Date(GEN_MS + ageMs).toISOString();
    try {
      const stdout = execFileSync(
        process.execPath,
        [resolve(HERE, "check-popularity-freshness.mjs"), "--file", file, "--now", now],
        { encoding: "utf8" },
      );
      return { exit: 0, stdout };
    } catch (e) {
      return { exit: e.status, stdout: String(e.stdout ?? "") };
    }
  }
  it("≤50 天 exit0 无前缀行", () => {
    const r = runCli(10 * DAY);
    expect(r.exit).toBe(0);
    expect(r.stdout).not.toMatch(/popularity-data-(warning|stale):/);
  });
  it(">50 天 exit1 一行 warning；>60 天 exit1 一行 stale", () => {
    const w = runCli(55 * DAY);
    expect(w.exit).toBe(1);
    expect(w.stdout.trim().split("\n")).toHaveLength(1);
    expect(w.stdout).toMatch(/^popularity-data-warning:/m);
    const s = runCli(65 * DAY);
    expect(s.exit).toBe(1);
    expect(s.stdout.trim().split("\n")).toHaveLength(1);
    expect(s.stdout).toMatch(/^popularity-data-stale:/m);
    expect(s.stdout).not.toContain("popularity-data-warning:");
  });
});

describe("阈值字面量源读比对（脚本 vs api）", () => {
  it("WARN 50 天 / STALE 60 天两处同值", () => {
    const apiSrc = readFileSync(resolve(HERE, "../apps/api/src/site-decision.ts"), "utf8");
    expect(POPULARITY_WARN_MS).toBe(50 * DAY);
    expect(POPULARITY_STALE_MS).toBe(60 * DAY);
    expect(apiSrc).toContain("POPULARITY_DATA_WARN_MS = 50 * 24 * 60 * 60 * 1000");
    expect(apiSrc).toContain("POPULARITY_STALE_MS = 60 * 24 * 60 * 60 * 1000");
  });
});

// workflow 源读断言（固定标题汇入/读 comments/三仓清单）随 workflow 补推包
// 一同落地：PAT 无 workflow scope，本提交先推栈、workflow 由浏览器补推（线248）。
describe("workflow 防刷屏标记去重（D5 同标题汇入）", () => {
  it("同日标记已在评论中则不再评，异日可评", () => {
    const marker = freshnessCommentMarker("2027-02-12");
    expect(marker).toBe("<!-- popularity-freshness:2027-02-12 -->");
    expect(hasFreshnessComment([`告警\n${marker}`], "2027-02-12")).toBe(true);
    expect(hasFreshnessComment([`告警\n${marker}`], "2027-02-13")).toBe(false);
    expect(hasFreshnessComment([], "2027-02-12")).toBe(false);
  });

});
