/**
 * 2026-12-08 总管裁定：双进程并发写同一批次的数据库级原子性回归。
 *
 * 用同一个 SQLite 文件开两个独立连接（两个 Repository = 两个进程各自的堆），
 * 同时调用 insertDerivedNewsBatch 同一 derivedFrom 批次。旧「先 COUNT 后 INSERT」
 * 会在两个 await 点交错：两路都读到 0 后各插一遍，同批被重复写入；
 * 新「单条多行 INSERT ... ON CONFLICT DO NOTHING」只允许一路真正写入。
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";

const BATCH = "new-site:2026-12-08";

const batchItems = (prefix: string, n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `${prefix}-${i}`,
    title: `并发批次 ${prefix} ${i}`,
    publishedAt: 2000 + i,
    siteIds: [`concurrent-site-${i}`],
  }));

describe("news_items C 管道批次双连接并发幂等", () => {
  it("同一批次两个连接并发：只有一路真正写入，条数与单次插入一致", async () => {
    const dir = mkdtempSync(join(tmpdir(), "navhub-news-concurrent-"));
    const file = join(dir, "news.db");
    const soloFile = join(dir, "news-solo.db");
    let dbA: Db | undefined;
    let dbB: Db | undefined;
    let soloDb: Db | undefined;
    try {
      // 基准：单连接单次插入，记录该批次应有的条数
      soloDb = await openDb({ dialect: "sqlite", sqlitePath: soloFile });
      const soloRepo = new Repository(soloDb);
      const solo = await soloRepo.insertDerivedNewsBatch({ derivedFrom: BATCH, items: batchItems("solo", 5), now: 1 });
      expect(solo.inserted).toBe(5);
      const soloCount = Number(
        (soloDb.sqlite!.prepare("SELECT COUNT(*) AS c FROM news_items WHERE derived_from = ?").get(BATCH) as { c: number }).c,
      );
      expect(soloCount).toBe(5);

      // 两个连接指向同一个 SQLite 文件（两个独立 Repository = 两个进程各自的堆）
      dbA = await openDb({ dialect: "sqlite", sqlitePath: file });
      dbB = await openDb({ dialect: "sqlite", sqlitePath: file });
      const repoA = new Repository(dbA);
      const repoB = new Repository(dbB);

      const [ra, rb] = await Promise.all([
        repoA.insertDerivedNewsBatch({ derivedFrom: BATCH, items: batchItems("a", 5), now: 2 }),
        repoB.insertDerivedNewsBatch({ derivedFrom: BATCH, items: batchItems("b", 5), now: 2 }),
      ]);

      // 只有一路真正写入；另一路整批 conflict 掉，且返回已存在条数
      expect([ra.inserted, rb.inserted].sort((x, y) => x - y)).toEqual([0, 5]);
      expect([ra.existing, rb.existing].sort((x, y) => x - y)).toEqual([0, 5]);
      expect(ra.existing + rb.existing).toBe(5);
      expect([ra.skipped, rb.skipped].filter(Boolean)).toHaveLength(1);

      const rows = dbA.sqlite!
        .prepare("SELECT id, derived_from, site_ids FROM news_items WHERE derived_from = ? ORDER BY id")
        .all(BATCH) as Array<{ id: string; derived_from: string; site_ids: string }>;
      expect(rows).toHaveLength(soloCount); // 与单次插入一致，未重复写批
      expect(new Set(rows.map((row) => row.site_ids)).size).toBe(5);
      // 整批要么全属于 a、要么全属于 b——不能两批混在一起
      const winners = new Set(rows.map((row) => row.id.split("-")[0]));
      expect(winners.size).toBe(1);
    } finally {
      if (dbA) await dbA.close();
      if (dbB) await dbB.close();
      if (soloDb) await soloDb.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
