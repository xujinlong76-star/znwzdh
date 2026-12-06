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
let seedPopularity: { version: string; matchedById: number; matchedByUrl: number; changed: number; unmatched: number };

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
  it("seed 回填：1635 站 id 全命中、回滚快照落盘", () => {
    expect(seedPopularity.version).toBe(popData.version);
    expect(seedPopularity.matchedById).toBe(1635);
    // 全集版数据文件含 4405 条实况站条目，空库无此站 → unmatched 报告（非错误）
    expect(seedPopularity.unmatched).toBe(4405);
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
    expect(exact.matchedById).toBe(1635);
    expect(exact.unmatchedEntryIds).toHaveLength(4405);
    expect(exact.changed).toBe(0);
    expect(exact.rollback).toEqual([]);
  });

  it("快照 S2：考试备考叶内 pin 官方站全排在培训机构之前", async () => {
    const nav = await buildNavigationData(ctx);
    const examLeaf = nav.navigationItems
      .flatMap((c) => c.subCategories ?? [])
      .find((s) => s.id === "reg-exam-prep");
    expect(examLeaf).toBeDefined();
    const items = examLeaf!.items ?? [];
    // 2026-12-02 数据入库：培训/题库站迁出至题库刷题叶，考试备考叶只剩 8 个官方 pin 站
    expect(items.length).toBe(8);
    const pinFlags = items.map((it) => scoreById.get(it.id)?.pin === true);
    // pin 段在前、非 pin 段在后（无交错）
    expect(pinFlags).toEqual([...pinFlags].sort((a, b) => Number(b) - Number(a)));
    expect(pinFlags.filter(Boolean)).toHaveLength(8);
    // pin 段内按知名度降序：研招网（42.5）第一
    expect(items[0]!.id).toBe("nav-9e4479deb10f");
  });

  it("快照 S2：对话助手叶内知名度单调不增（无 pin 叶）", async () => {
    const nav = await buildNavigationData(ctx);
    const leaf = nav.navigationItems
      .flatMap((c) => c.subCategories ?? [])
      .find((s) => s.id === "reg-chat-assistants");
    expect(leaf).toBeDefined();
    const scores = (leaf!.items ?? []).map((it) => scoreById.get(it.id)?.score ?? 0);
    expect(scores.length).toBe(54);
    for (let i = 1; i < scores.length; i++) {
      expect(scores[i]!).toBeLessThanOrEqual(scores[i - 1]!);
    }
  });
});
