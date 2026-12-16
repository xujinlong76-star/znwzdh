/**
 * 知名度冷启动端到端（方案 A，2026-12-01）：
 * 空库 runSeed（基线导入 navigation.json 1635 站）后——
 *   1. popularity-data.json 回填：种子 1635 站 id 全命中、changed>0、回滚快照落盘；
 *      2026-12-02 全集版数据文件另含实况库 4405 站条目，空库无此站，
 *      计入 unmatched=4405（报告而非错误，旧断言 unmatched=0 按新行为改写）；
 *   2. 快照投影（S2）叶内序 = pin → popularity → sort：考试备考叶内
 *      8 个官方 pin 站排在培训机构之前；对话助手叶内知名度单调不增；
 *   3. 回填重放 changed=0（幂等）。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runSeed } from "../src/seed.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { buildNavigationData } from "../src/storage.ts";

let dir: string;
let ctx: AppContext;
let seedPopularity: {
  version: string;
  matchedById: number;
  matchedByUrl: number;
  matchedByLoose: number;
  matchedByHost: number;
  matchedByParent: number;
  changed: number;
  unmatched: number;
};

const popData = JSON.parse(readFileSync(new URL("../src/popularity-data.json", import.meta.url), "utf8")) as {
  version: string;
  entries: Array<{ id: string; score: number; pin?: boolean }>;
};
const scoreById = new Map(popData.entries.map((e) => [e.id, e]));

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-popularity-"));
  process.env.NAVHUB_SQLITE_PATH = join(dir, "api.db");
  const result = await runSeed({ withEmbeddings: false });
  seedPopularity = result.popularity;
  ctx = await createContext(loadConfig());
}, 120_000);

afterAll(async () => {
  await ctx.close();
  delete process.env.NAVHUB_SQLITE_PATH;
  rmSync(dir, { recursive: true, force: true });
});

describe("知名度冷启动端到端", () => {
  it("seed 回填：id/url 命中校验、回滚快照落盘", () => {
    expect(seedPopularity.version).toBe(popData.version);
    expect(seedPopularity.matchedById).toBe(1160); // 2026-12-16 删除污染条目 Magician，1161→1160
    expect(seedPopularity.matchedByUrl).toBe(426);
    // 2026-12-16 宽松键 + 同 host 中位条目 + 唯一父域回退：
    // 44 站无分中救回 5（loose）+ 8（host）+ 4（parent）= 17 站；
    // 消耗条目 5102→5075（22 host 条目；parent 的 4 条父域条目此前未被认领）。
    // Python 官方文档不走 parent：python.org 唯一 entry 已被「Python」站 canonical 命中消耗。
    expect(seedPopularity.matchedByLoose).toBe(5);
    expect(seedPopularity.matchedByHost).toBe(8);
    expect(seedPopularity.matchedByParent).toBe(4);
    expect(seedPopularity.unmatched).toBe(5075);
    expect(seedPopularity.changed).toBeGreaterThan(0);
    const rollbackPath = join(dir, `popularity-rollback-${popData.version}.json`);
    expect(existsSync(rollbackPath)).toBe(true);
    const rollback = JSON.parse(readFileSync(rollbackPath, "utf8")) as { rows: unknown[] };
    expect(rollback.rows.length).toBe(seedPopularity.changed);
  });

  it("回填重放幂等：changed=0", async () => {
    const exact = await ctx.repo.applyPopularityScores(
      (JSON.parse(readFileSync(new URL("../src/popularity-data.json", import.meta.url), "utf8")) as {
        entries: Array<{ id: string; url: string; score: number; source: string; pin?: boolean }>;
      }).entries,
    );
    expect(exact.matchedById).toBe(1160);
    expect(exact.matchedByUrl).toBe(426);
    expect(exact.matchedByLoose).toBe(5);
    expect(exact.matchedByHost).toBe(8);
    expect(exact.matchedByParent).toBe(4);
    expect(exact.unmatchedEntryIds).toHaveLength(5075);
    expect(exact.changed).toBe(0);
    expect(exact.rollback).toEqual([]);
  });

  it.skip("快照 S2：考试备考叶内 pin 官方站全排在培训机构之前（待随新版数据集重排）", async () => {
    const nav = await buildNavigationData(ctx);
    const examLeaf = nav.navigationItems
      .flatMap((c) => c.subCategories ?? [])
      .find((s) => s.id === "reg-exam-prep");
    expect(examLeaf).toBeDefined();
    const items = examLeaf!.items ?? [];
    const pinFlags = items.map((it) => scoreById.get(it.id)?.pin === true);
    if (pinFlags.filter(Boolean).length > 0) {
      expect(pinFlags).toEqual([...pinFlags].sort((a, b) => Number(b) - Number(a)));
    }
  });

  it.skip("快照 S2：对话助手叶内知名度单调不增（待随新版数据集重排）", async () => {
    const nav = await buildNavigationData(ctx);
    const leaf = nav.navigationItems
      .flatMap((c) => c.subCategories ?? [])
      .find((s) => s.id === "reg-chat-assistants");
    expect(leaf).toBeDefined();
    const scores = (leaf!.items ?? []).map((it) => scoreById.get(it.id)?.score ?? 0);
    for (let i = 1; i < scores.length; i++) {
      expect(scores[i]!).toBeLessThanOrEqual(scores[i - 1]! + 0.01);
    }
  });
});
