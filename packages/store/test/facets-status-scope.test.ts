/**
 * listFacetsSummary 状态口径守卫（facets S3 风险①）。
 *
 * 事实锚点（非工单字面）：
 * - search.ts:1345 / 1683 默认 statuses 缺省时是 `status != 'archived'`；
 * - apps/api/src/routes/search.ts:280 不传 status → statuses=undefined → 走上述默认；
 * - 因此分面计数必须用同一口径：计入 active/broken/pending，排除 archived。
 * 当前 listFacetsSummary 只过滤 deleted_at/enabled，会把 archived 也算进总数与
 * 「未标注」桶，导致筛选面板计数与检索命中不一致。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";

describe("listFacetsSummary 计数口径与默认 search 对齐", () => {
  let db: Db;
  let repo: Repository;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
  });
  afterAll(async () => {
    await db.close();
  });

  it("默认口径排除 archived、计入 broken；total 与 covered/missing 同口径", async () => {
    const cat = await repo.createCategory({ title: "S3 状态口径" });
    const mk = async (suffix: string, status: "active" | "broken" | "archived", withFacet: boolean) =>
      repo.createSite({
        url: `https://s3-${suffix}.example.com/`,
        title: `S3 ${suffix}`,
        categoryId: cat.id,
        status,
        ...(withFacet ? { facets: { pricing: ["free"] } } : {}),
      });

    // 三站同分类：active(有 pricing) / broken(无 pricing) / archived(有 pricing)
    await mk("active", "active", true);
    await mk("broken", "broken", false);
    await mk("archived", "archived", true);

    const summary = await repo.listFacetsSummary({ categoryId: cat.id });
    const pricing = summary.find((f) => f.key === "pricing")!;
    expect(pricing, "pricing 分面须存在").toBeTruthy();

    // 默认 search 口径 = status != 'archived'：active + broken = 2 站
    // pricing free 只有 active 1 站；archived 的 free 不得计入
    expect(pricing.options.find((o) => o.value === "free")?.count).toBe(1);
    // 未标注桶 = total(2) - covered(1) = 1（broken 站）；archived 不得进 total
    expect(pricing.options.find((o) => o.value === "__missing")?.count).toBe(1);
    expect(pricing.options.reduce((sum, o) => sum + o.count, 0)).toBe(2);
  });

  it("显式 status='archived' 不在这条 API 的过滤参数内（不引入新参数口径）", () => {
    // 守卫：本单只加默认 status 过滤，不给 listFacetsSummary 增加 status 入参，
    // 避免与 /api/facets 契约漂移（契约先行）。
    const src = readFileSync(
      resolve(process.cwd(), "packages/store/src/repository/sites.ts"),
      "utf8",
    );
    const a = src.indexOf("export async function listFacetsSummary");
    const end = src.indexOf("\n}", a);
    const seg = src.slice(a, end);
    expect(seg, "filter 不应新增 status 入参").not.toMatch(/filter:\s*\{[^}]*status\?/);
  });
});
