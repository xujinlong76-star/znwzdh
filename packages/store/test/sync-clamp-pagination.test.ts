import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";

/**
 * P1-3 线2（3c 时间戳钳制 + 3d 同步分页）守卫。
 *
 * 3c：客户端 op 时间戳钳制到 [now−30d, now+5min]（钳制不拒绝）。
 * 未来 at 若原样落库，该行 LWW 永久拒绝一切真实后续 op、水位被顶到未来——
 * 本文件第一组用例在修复前代码上必须红（未来 at 落库 + 真实 op 被跳过）。
 *
 * 3d：list*Since 增 limit + (updated_at,id) 复合游标分页，响应带 hasMore/下一游标。
 * 修复前无分页字段、全量返回——第二组用例在修复前必须红。
 */
const DAY = 24 * 60 * 60 * 1000;
const FIVE_MIN = 5 * 60 * 1000;

describe("P1-3 3c/3d：同步时间戳钳制 + 增量分页", () => {
  let db: Db;
  let repo: Repository;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
  });

  afterAll(async () => {
    await db.close();
  });

  it("3c 收藏：未来 at 被钳制落库，真实后续 op 仍可覆盖（未被毒化）", async () => {
    const user = "github:u-clamp-fav";
    const now = Date.now();
    const res = await repo.applyFavoriteOps(user, [
      { op: "add", siteId: "site-poison", note: "投毒", at: now + 365 * DAY },
    ]);
    expect(res.applied).toBe(1);
    expect(res.clampedOps).toBeGreaterThanOrEqual(1);

    const slice = await repo.listFavoritesSince(user, 0);
    expect(slice.items).toHaveLength(1);
    // 落库 updated_at 不得超过 now+5min（容忍执行耗时）
    expect(slice.items[0]!.updatedAt).toBeLessThanOrEqual(Date.now() + FIVE_MIN);
    expect(slice.version).toBeLessThanOrEqual(Date.now() + FIVE_MIN);

    // 真实后续 op 必须能覆盖——修复前会被未来水位永久跳过。取偏移窗外
    // 时间：钳后行停在 now+5min，窗内编辑按 LWW 设计先被跳过并经
    // skipped 申报（客户端保留脏标记重试），时钟推进过窗后即赢。
    const real = await repo.applyFavoriteOps(user, [
      { op: "update", siteId: "site-poison", note: "真实编辑", at: Date.now() + FIVE_MIN + 60_000 },
    ]);
    expect(real.applied).toBe(1);
    const after = await repo.listFavoritesSince(user, 0);
    expect(after.items[0]!.note).toBe("真实编辑");
  });

  it("3c 收藏：远古 at 钳到下限 now−30d，不拒绝", async () => {
    const user = "github:u-clamp-fav-old";
    const res = await repo.applyFavoriteOps(user, [
      { op: "add", siteId: "site-ancient", at: 1000 },
    ]);
    expect(res.applied).toBe(1);
    expect(res.clampedOps).toBeGreaterThanOrEqual(1);
    const slice = await repo.listFavoritesSince(user, 0);
    expect(slice.items[0]!.updatedAt).toBeGreaterThanOrEqual(Date.now() - 30 * DAY - 5000);
  });

  it("3c 追剧：at / createdAt / lastProgressAt 未来值同钳", async () => {
    const user = "github:u-clamp-watch";
    const now = Date.now();
    const res = await repo.applyWatchOps(user, [
      {
        op: "add",
        key: "plat::剧",
        title: "剧",
        platformSiteId: "plat",
        at: now + 365 * DAY,
        createdAt: now + 365 * DAY,
        lastProgressAt: now + 365 * DAY,
      },
    ]);
    expect(res.applied).toBe(1);
    expect(res.clampedOps).toBeGreaterThanOrEqual(1);
    const slice = await repo.listWatchSince(user, 0);
    expect(slice.items).toHaveLength(1);
    const item = slice.items[0]!;
    expect(item.updatedAt).toBeLessThanOrEqual(Date.now() + FIVE_MIN);
    expect(item.createdAt).toBeLessThanOrEqual(Date.now() + FIVE_MIN);
    expect(item.lastProgressAt).toBeLessThanOrEqual(Date.now() + FIVE_MIN);
    expect(item.createdAt).toBeLessThanOrEqual(item.updatedAt);

    const real = await repo.applyWatchOps(user, [
      { op: "update", key: "plat::剧", episode: 3, at: Date.now() + FIVE_MIN + 60_000 },
    ]);
    expect(real.applied).toBe(1);
  });

  
  it("3c 同 at 平局：后到 op 胜出（钳制落同毫秒不吞真实后续 op）", async () => {
    // 确定性复现 CI 红项：未来 at 钳到 now+5min 后，真实后续 op 若在同一
    // 毫秒到达也被钳到同一值，at == 存量 updated_at。平局须按到达序判
    // 后到胜出（(at, 到达序) 比较），否则 applied=0、真实编辑被吞。
    // 这里用固定 t 直测平局分支，不依赖真实时钟竞态。
    const t = Date.now() - 1000;

    const favUser = "github:u-clamp-fav-tie";
    await repo.applyFavoriteOps(favUser, [{ op: "add", siteId: "site-tie", note: "先到", at: t }]);
    const favReal = await repo.applyFavoriteOps(favUser, [
      { op: "update", siteId: "site-tie", note: "后到", at: t },
    ]);
    expect(favReal.applied).toBe(1);
    expect(favReal.skippedSiteIds).toEqual([]);
    expect((await repo.listFavoritesSince(favUser, 0)).items[0]!.note).toBe("后到");

    const watchUser = "github:u-clamp-watch-tie";
    await repo.applyWatchOps(watchUser, [
      { op: "add", key: "plat::平局剧", title: "平局剧", platformSiteId: "plat", episode: 1, at: t },
    ]);
    const watchReal = await repo.applyWatchOps(watchUser, [
      { op: "update", key: "plat::平局剧", episode: 2, at: t },
    ]);
    expect(watchReal.applied).toBe(1);
    expect((await repo.listWatchSince(watchUser, 0)).items[0]!.episode).toBe(2);

    // 平局放行不等于放行旧 op：严格更早的 at 仍须被 LWW 跳过
    // （考试域已于 2026-12-11 整删，此断言改走追剧域同口径验证）
    const stale = await repo.applyWatchOps(watchUser, [
      { op: "update", key: "plat::平局剧", episode: 99, at: t - 1 },
    ]);
    expect(stale.applied).toBe(0);
    expect((await repo.listWatchSince(watchUser, 0)).items[0]!.episode).toBe(2);
  });

  it("3d 收藏：2500 条分页拉取完整无重无漏（含同 updated_at 批量行）", async () => {
    const user = "github:u-page-fav";
    const base = Date.now() - 200_000;
    const total = 2500;
    // 5 批 × 500；其中 100 条共用同一 updated_at，专测复合游标不漏行
    for (let batch = 0; batch < 5; batch++) {
      const ops = [];
      for (let i = 0; i < 500; i++) {
        const n = batch * 500 + i;
        ops.push({
          op: "add" as const,
          siteId: `site-${n}`,
          at: n < 100 ? base + 5000 : base + n,
        });
      }
      const r = await repo.applyFavoriteOps(user, ops);
      expect(r.applied).toBe(500);
    }

    const seen = new Set<string>();
    let cursor: string | undefined;
    let pages = 0;
    let finalVersion = 0;
    for (;;) {
      const slice = await repo.listFavoritesSince(user, 0, { limit: 1000, cursor });
      pages += 1;
      expect(pages).toBeLessThanOrEqual(10);
      for (const item of slice.items) {
        expect(seen.has(item.siteId)).toBe(false);
        seen.add(item.siteId);
      }
      if (!slice.hasMore) {
        expect(slice.nextCursor).toBeNull();
        finalVersion = slice.version;
        break;
      }
      expect(slice.items).toHaveLength(1000);
      expect(typeof slice.nextCursor).toBe("string");
      cursor = slice.nextCursor ?? undefined;
    }
    expect(seen.size).toBe(total);
    expect(pages).toBe(3);
    // 末页 version 为全量水位：以它为 since 再拉应为空
    const tail = await repo.listFavoritesSince(user, finalVersion, { limit: 1000 });
    expect(tail.items).toHaveLength(0);
    expect(tail.hasMore).toBe(false);
  });

  it("3d 追剧：分页字段齐备且游标可续拉", async () => {
    const wUser = "github:u-page-watch";
    const base = Date.now() - 100_000;
    const wOps = [];
    for (let i = 0; i < 25; i++) {
      wOps.push({ op: "add" as const, key: `p::剧${i}`, title: `剧${i}`, platformSiteId: "p", at: base + i });
    }
    await repo.applyWatchOps(wUser, wOps);
    const w1 = await repo.listWatchSince(wUser, 0, { limit: 10 });
    expect(w1.items).toHaveLength(10);
    expect(w1.hasMore).toBe(true);
    const w2 = await repo.listWatchSince(wUser, 0, { limit: 10, cursor: w1.nextCursor ?? undefined });
    expect(w2.items).toHaveLength(10);
    const wKeys = new Set([...w1.items, ...w2.items].map((i) => i.key));
    expect(wKeys.size).toBe(20);
    const w3 = await repo.listWatchSince(wUser, 0, { limit: 10, cursor: w2.nextCursor ?? undefined });
    expect(w3.items).toHaveLength(5);
    expect(w3.hasMore).toBe(false);

  });

  it("3d 兼容：不传分页参数时行为不变（全量 + hasMore=false）", async () => {
    const user = "github:u-page-legacy";
    const base = Date.now() - 50_000;
    await repo.applyFavoriteOps(user, [
      { op: "add", siteId: "legacy-1", at: base + 1 },
      { op: "add", siteId: "legacy-2", at: base + 2 },
    ]);
    const slice = await repo.listFavoritesSince(user, 0);
    expect(slice.items).toHaveLength(2);
    expect(slice.hasMore).toBe(false);
    expect(slice.nextCursor).toBeNull();
    expect(slice.version).toBe(base + 2);
  });

  it("since 归一化：未来/超大游标重置全量自愈，version 不被毒化", async () => {
    const user = "github:u-since-poison";
    const base = Date.now() - 50_000;
    await repo.applyFavoriteOps(user, [
      { op: "add", siteId: "since-1", at: base + 1 },
      { op: "add", siteId: "since-2", at: base + 2 },
    ]);
    // 未来游标：修复前 items 为空且 version 被顶到未来，客户端回写后永久漏拉
    const future = await repo.listFavoritesSince(user, Date.now() + 365 * DAY);
    expect(future.items).toHaveLength(2);
    expect(future.version).toBe(base + 2);
    // 超大值（PG bigint 比较溢出面）：同样重置全量，不抛错
    const huge = await repo.listFavoritesSince(user, 1e30);
    expect(huge.items).toHaveLength(2);
    expect(huge.version).toBe(base + 2);
    // 追剧同口径
    const wUser = "github:u-since-poison-watch";
    await repo.applyWatchOps(wUser, [
      { op: "add", key: "p::剧", title: "剧", platformSiteId: "p", at: base + 1 },
    ]);
    const wFuture = await repo.listWatchSince(wUser, Date.now() + 365 * DAY);
    expect(wFuture.items).toHaveLength(1);
    expect(wFuture.version).toBe(base + 1);
    // 分页模式毒游标：归一贯穿 version 计算，hasMore 页 version 只报本页进度不回毒
    const paged = await repo.listFavoritesSince(user, Date.now() + 365 * DAY, { limit: 1 });
    expect(paged.items).toHaveLength(1);
    expect(paged.hasMore).toBe(true);
    expect(paged.version).toBe(base + 1);
  });

  it("since 归一化：小数截断、负数/NaN/Infinity 按 0 全量", async () => {
    const user = "github:u-since-dirty";
    const base = Date.now() - 50_000;
    await repo.applyFavoriteOps(user, [
      { op: "add", siteId: "dirty-1", at: base + 1 },
      { op: "add", siteId: "dirty-2", at: base + 2 },
    ]);
    // 小数 since 截断为 base+1：只拉 updated_at 更大的一行
    const frac = await repo.listFavoritesSince(user, base + 1.9);
    expect(frac.items).toHaveLength(1);
    expect(frac.items[0]!.siteId).toBe("dirty-2");
    for (const bad of [-5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const slice = await repo.listFavoritesSince(user, bad);
      expect(slice.items).toHaveLength(2);
      expect(slice.version).toBe(base + 2);
    }
    // 合法水位（含 5min 时钟偏移窗内）不被误重置
    const legit = await repo.listFavoritesSince(user, base + 2);
    expect(legit.items).toHaveLength(0);
    expect(legit.version).toBe(base + 2);
  });
});
