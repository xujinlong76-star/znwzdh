/**
 * 对照快照覆盖率补测：覆盖率门禁 run 47734226929 报
 * compare-snapshots.ts branches 90.41% < floor 92.75%。
 *
 * 既有 compare-snapshots.test.ts 已覆盖保存/列表/diff/401/404/缓存头。
 * 本文件只补纯函数里从未走过的分支（直接单测导出函数）与 POST 的
 * siteIds 混合类型过滤分支：
 *   1. normalizeSnapshotCellValue(null)——缺格分支；
 *   2. 数组值全空 → null；
 *   3. 纯空白字符串值 → null；
 *   4. diff：旧格未验证 → 新格已验证但值仍为空 → 不算 became_verified，
 *      落 value_changed（became_verified 要求 newValue !== null 的假侧）；
 *   5. POST siteIds 混入非字符串元素 → 被过滤后仍能保存（filter 的假侧）。
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import {
  diffComparisonSnapshots,
  normalizeSnapshotCellValue,
  SNAPSHOT_DIMENSIONS,
  type SnapshotDimensionKey,
} from "../src/routes/compare-snapshots.ts";
import type { ComparisonSnapshot } from "@navhub/store";

function cell(value: unknown, verified = false, verifiedAt: number | null = null) {
  return { value, source: verified ? "test" : "", verified, verifiedAt };
}

function snapshot(id: string, maintenance: ReturnType<typeof cell>): ComparisonSnapshot {
  const item: Record<string, unknown> = { siteId: "s1", title: "S1" };
  for (const dim of SNAPSHOT_DIMENSIONS) item[dim] = cell(null);
  item.maintenance = maintenance;
  return { id, siteIds: ["s1"], items: [item], createdAt: 1 } as unknown as ComparisonSnapshot;
}

describe("normalizeSnapshotCellValue 缺格与空值分支", () => {
  it("cell 为 null/undefined → null", () => {
    expect(normalizeSnapshotCellValue(null)).toBeNull();
    expect(normalizeSnapshotCellValue(undefined)).toBeNull();
  });

  it("数组值全空（空数组 / 只含空白）→ null；有值时排序连接", () => {
    expect(normalizeSnapshotCellValue(cell([]) as never)).toBeNull();
    expect(normalizeSnapshotCellValue(cell([" ", ""]) as never)).toBeNull();
    expect(normalizeSnapshotCellValue(cell(["b", "a"]) as never)).toBe("a、b");
  });

  it("纯空白字符串值 → null；有值时 trim", () => {
    expect(normalizeSnapshotCellValue(cell("   ") as never)).toBeNull();
    expect(normalizeSnapshotCellValue(cell("  可达  ") as never)).toBe("可达");
  });
});

describe("diffComparisonSnapshots：已验证但无值的格子不算 became_verified", () => {
  it("旧格未验证 → 新格已验证但值仍为空 → value_changed", () => {
    const diff = diffComparisonSnapshots(
      snapshot("base-1", cell(null, false, null)),
      snapshot("against-1", cell(null, true, 2)),
    );
    const change = diff.changes.find(
      (c) => c.siteId === "s1" && c.dimension === ("maintenance" as SnapshotDimensionKey),
    );
    expect(change).toBeDefined();
    expect(change!.kind).toBe("value_changed");
    expect(change!.oldVerified).toBe(false);
    expect(change!.newVerified).toBe(true);
    expect(change!.newValue).toBeNull();
  });
});

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let siteAId = "";
let siteBId = "";
const USER = "user-1";
const userHeaders = { "x-navhub-user-id": USER };

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-compare-snap-coverage-"));
  ctx = await createContext(loadConfig({ mode: "lite", sqlitePath: join(dir, "api.db"), corsOrigins: ["*"] }));
  (ctx as { embedding: unknown }).embedding = null;
  app = await buildServer(ctx);
  await app.ready();
  const cat = await ctx.repo.createCategory({ title: "效率办公", slug: "office" });
  const a = await ctx.repo.createSite({
    url: "https://snap-a.example.com", title: "A 站", description: "A",
    categoryId: cat.id, tags: ["PPT"], facets: { pricing: ["free"], platform: ["web"], form: ["saas"] },
  });
  siteAId = a.id;
  const b = await ctx.repo.createSite({
    url: "https://snap-b.example.com", title: "B 站", description: "B",
    categoryId: cat.id, tags: ["PPT"], facets: { pricing: ["paid"], platform: ["web"], form: ["saas"] },
  });
  siteBId = b.id;
  await ctx.repo.addFavorite({ userId: USER, siteId: siteAId });
  await ctx.repo.addFavorite({ userId: USER, siteId: siteBId });
});

afterAll(async () => {
  if (app) await app.close();
  if (ctx) await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("POST /api/compare/snapshots：siteIds 混合类型过滤", () => {
  it("数组里混入非字符串元素 → 被过滤，剩下 2 站仍能保存 201", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/compare/snapshots",
      headers: userHeaders,
      payload: { siteIds: [123, siteAId, null, siteBId, { x: 1 }] },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().ok).toBe(true);
    expect(res.json().snapshot.siteIds).toEqual([siteAId, siteBId]);
  });

  it("数组里全是非字符串 → 过滤后为空 → 400", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/compare/snapshots",
      headers: userHeaders,
      payload: { siteIds: [123, null, true] },
    });
    expect(res.statusCode).toBe(400);
  });
});
