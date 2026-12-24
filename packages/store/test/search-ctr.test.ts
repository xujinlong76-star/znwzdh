/**
 * query→site CTR 聚合守卫（P1-1 1e 聚合层）。
 *
 * 真实缺陷（改动前）：events 表有 query 列与索引、click/search 事件带 query
 * 落库，但没有任何聚合把它们变成 query→site 先验；impression 只有服务端
 * kind 定义、前端零发送，真 CTR 的曝光分母不存在。本线补：聚合表
 * query_site_ctr + 增量聚合（水位线按 events.id，半衰期衰减）+ 评分落库。
 * 融合接入（fuse 的 ctr 通道）不在本线，排 P11-B 合入后另线。
 *
 * 锁五件事（全部走真实库）：
 *   1. 合成点击流 → 聚合表计数正确（clicks/impressions/searches 分列，
 *      query 归一化同键合并大小写与全角）；
 *   2. impression 事件带 position 落库且被计入曝光分母；
 *   3. clicks<3 时 score 为 NULL（无先验），≥3 时落贝叶斯平滑分；
 *   4. 增量水位：第二轮聚合不重复计数；
 *   5. 半衰期衰减：时间推进后旧计数回落、跌破门槛的先验消失；
 *      30 天前的事件不进入先验。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";

const DAY = 86_400_000;

describe("query_site_ctr 聚合", () => {
  let db: Db;
  let repo: Repository;
  const t0 = Date.now();

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
    // 合成点击流：query「GitHub 镜像」两站点击比 9:1，曝光各 10，搜索 12 次
    for (let i = 0; i < 12; i++) {
      await repo.recordEvent("search", { query: "GitHub 镜像" });
    }
    for (let i = 0; i < 9; i++) {
      await repo.recordEvent("click", { siteId: "site-a", query: "github 镜像" });
    }
    await repo.recordEvent("click", { siteId: "site-b", query: "ＧｉｔＨｕｂ 镜像" });
    for (let i = 0; i < 10; i++) {
      await repo.recordEvent("impression", {
        siteId: "site-a",
        query: "GitHub 镜像",
        meta: { position: 1 },
      });
      await repo.recordEvent("impression", {
        siteId: "site-b",
        query: "GitHub 镜像",
        meta: { position: 2 },
      });
    }
    // clicks=2 的站：门槛下不得产出先验
    await repo.recordEvent("search", { query: "冷门词" });
    await repo.recordEvent("click", { siteId: "site-c", query: "冷门词" });
    await repo.recordEvent("click", { siteId: "site-c", query: "冷门词" });
    await repo.recordEvent("impression", { siteId: "site-c", query: "冷门词", meta: { position: 1 } });
  });

  afterAll(async () => {
    await db.close();
  });

  it("聚合表计数正确：归一化同键合并、clicks/impressions/searches 分列", async () => {
    const result = await repo.aggregateSearchCtr(t0);
    expect(result.processed).toBeGreaterThan(0);
    const a = await repo.getQuerySiteCtr("github 镜像", "site-a");
    const b = await repo.getQuerySiteCtr("github 镜像", "site-b");
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(a!.clicks).toBeCloseTo(9, 6);
    expect(b!.clicks).toBeCloseTo(1, 6);
    expect(a!.impressions).toBeCloseTo(10, 6);
    expect(b!.impressions).toBeCloseTo(10, 6);
    expect(a!.searches).toBeCloseTo(12, 6);
    expect(b!.searches).toBeCloseTo(12, 6);
  });

  it("impression 事件带 position 落库（曝光分母的原始证据）", async () => {
    const rows = await repo.raw(
      "SELECT meta FROM events WHERE kind = 'impression' AND site_id = 'site-a' LIMIT 1",
    );
    expect(rows.length).toBe(1);
    expect(JSON.parse(String(rows[0]!.meta))).toMatchObject({ position: 1 });
  });

  it("clicks≥3 落平滑分、<3 为 NULL：高点击站分数更高", async () => {
    const a = await repo.getQuerySiteCtr("github 镜像", "site-a");
    const b = await repo.getQuerySiteCtr("github 镜像", "site-b");
    const c = await repo.getQuerySiteCtr("冷门词", "site-c");
    expect(a!.score).toBeCloseTo(9 / (10 + 20), 6);
    expect(b!.score).toBeNull();
    expect(c!.score).toBeNull();
    expect(c!.clicks).toBeCloseTo(2, 6);
  });

  it("增量水位：第二轮聚合不重复计数", async () => {
    const again = await repo.aggregateSearchCtr(t0 + 1000);
    expect(again.processed).toBe(0);
    const a = await repo.getQuerySiteCtr("github 镜像", "site-a");
    // 1 秒的衰减量级 1e-6：不重复计数即可，不要求浮点逐位相等
    expect(a!.clicks).toBeCloseTo(9, 4);
  });

  it("半衰期衰减：14 天后计数减半、跌破门槛的先验回落", async () => {
    await repo.aggregateSearchCtr(t0 + 14 * DAY);
    const a = await repo.getQuerySiteCtr("github 镜像", "site-a");
    expect(a!.clicks).toBeCloseTo(4.5, 4);
    expect(a!.score).not.toBeNull();
    // 再推进 14 天：4.5 → 2.25 < 3，先验必须消失
    await repo.aggregateSearchCtr(t0 + 28 * DAY);
    const a2 = await repo.getQuerySiteCtr("github 镜像", "site-a");
    expect(a2!.clicks).toBeCloseTo(2.25, 4);
    expect(a2!.score).toBeNull();
  });

  it("30 天前的事件不进入先验（窗口截断）", async () => {
    // 客户端补报的旧点击（clientCreatedAt 在 40 天前）落库但不得计入
    await repo.recordEvent("click", {
      siteId: "site-a",
      query: "github 镜像",
      clientCreatedAt: t0 - 40 * DAY,
    });
    const before = await repo.getQuerySiteCtr("github 镜像", "site-a");
    await repo.aggregateSearchCtr(t0 + 28 * DAY + 1000);
    const after = await repo.getQuerySiteCtr("github 镜像", "site-a");
    expect(after!.clicks).toBeCloseTo(before!.clicks, 4);
  });
});
