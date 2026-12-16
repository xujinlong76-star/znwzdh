/**
 * 知名度回填 CLI（方案 A，2026-12-01）。
 *
 * seed 流程已内置同一回填（seed.ts 末尾）；本入口给存量库单独重放用：
 * 不跑全量 seed、只把 popularity-data.json 写进 sites.popularity_* 三列。
 * 幂等：值已一致不写；真变化时回滚快照落盘 DB 同目录
 * （popularity-rollback-<version>.json），--restore 可按快照恢复。
 * 走仓储写方法，data_version 由 sites UPDATE 触发器递增。
 *
 * 用法（仓库根目录）：
 *   node apps/api/src/popularity-backfill-main.ts
 *   node apps/api/src/popularity-backfill-main.ts --restore <rollback.json>
 *   node apps/api/src/popularity-backfill-main.ts --categories
 *   node apps/api/src/popularity-backfill-main.ts --restore-categories <category-sort-rollback.json>
 *   node apps/api/src/popularity-backfill-main.ts --align-categories
 *   node apps/api/src/popularity-backfill-main.ts --restore-align <category-align-rollback.json>
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.ts";
import { createContext } from "./context.ts";

const here = dirname(fileURLToPath(import.meta.url));
const config = loadConfig();
const ctx = await createContext(config);

const restoreCategoriesIdx = process.argv.indexOf("--restore-categories");
if (restoreCategoriesIdx !== -1) {
  const path = process.argv[restoreCategoriesIdx + 1];
  if (!path) {
    console.error("用法: --restore-categories <category-sort-rollback.json>");
    process.exit(2);
  }
  const snapshot = JSON.parse(readFileSync(path, "utf8")) as {
    rows: Array<{ id: string; sort: number }>;
  };
  const restored = await ctx.repo.restoreCategorySortOrder(snapshot.rows);
  console.info(`[category-sort] 已按回滚快照恢复 ${restored} 行`);
  await ctx.close();
  process.exit(0);
}
if (process.argv.includes("--categories")) {
  const applied = await ctx.repo.applyCategorySortOrder();
  console.info(`[category-sort] changed=${applied.changed} 尾量纲=${applied.tailAdjusted} 未匹配=${applied.unmatchedSlugs.length}`);
  if (applied.unmatchedSlugs.length > 0) {
    console.warn(`[category-sort] 未匹配类目：${applied.unmatchedSlugs.join("、")}`);
  }
  if (applied.changed > 0 && config.sqlitePath) {
    const rollbackPath = join(dirname(config.sqlitePath), "category-sort-rollback.json");
    writeFileSync(
      rollbackPath,
      JSON.stringify({ capturedAt: new Date().toISOString(), rows: applied.rollback }, null, 2) + "\n",
    );
    console.info(`[category-sort] 回滚快照已写 ${rollbackPath}`);
  }
  await ctx.close();
  process.exit(0);
}

const restoreAlignIdx = process.argv.indexOf("--restore-align");
if (restoreAlignIdx !== -1) {
  const path = process.argv[restoreAlignIdx + 1];
  if (!path) {
    console.error("用法: --restore-align <category-align-rollback.json>");
    process.exit(2);
  }
  const snapshot = JSON.parse(readFileSync(path, "utf8")) as {
    rows: Array<{ id: string; categoryId: string | null }>;
    createdCategoryIds: string[];
  };
  const restored = await ctx.repo.restoreSiteCategories(snapshot);
  console.info(`[category-align] 已按回滚快照迁回 ${restored} 站`);
  await ctx.close();
  process.exit(0);
}
if (process.argv.includes("--align-categories")) {
  const alignData = JSON.parse(readFileSync(join(here, "category-align-data.json"), "utf8")) as {
    version: string;
    entries: Array<{ id: string; url: string; rootSlug: string; rootTitle: string; leafSlug: string; leafTitle: string }>;
  };
  const applied = await ctx.repo.alignSiteCategories(alignData.entries);
  console.info(
    `[category-align] version=${alignData.version} id命中=${applied.matchedById} url命中=${applied.matchedByUrl} moved=${applied.moved} 已对齐=${applied.alreadyAligned} 新建类目=${applied.createdCategoryIds.length} 未匹配=${applied.unmatchedEntryIds.length} 根目标跳过=${applied.skippedRootTargets.length}`,
  );
  if (applied.unmatchedEntryIds.length > 0) {
    console.warn(`[category-align] 未匹配条目：${applied.unmatchedEntryIds.join("、")}`);
  }
  if ((applied.moved > 0 || applied.createdCategoryIds.length > 0) && config.sqlitePath) {
    const rollbackPath = join(dirname(config.sqlitePath), `category-align-rollback-${alignData.version}.json`);
    writeFileSync(
      rollbackPath,
      JSON.stringify({ version: alignData.version, capturedAt: new Date().toISOString(), ...applied.rollback }, null, 2) + "\n",
    );
    console.info(`[category-align] 回滚快照已写 ${rollbackPath}`);
  }
  await ctx.close();
  process.exit(0);
}

const restoreIdx = process.argv.indexOf("--restore");
if (restoreIdx !== -1) {
  const path = process.argv[restoreIdx + 1];
  if (!path) {
    console.error("用法: --restore <rollback.json>");
    process.exit(2);
  }
  const snapshot = JSON.parse(readFileSync(path, "utf8")) as {
    rows: Array<{ id: string; score: number; source: string | null; pin: boolean }>;
  };
  const restored = await ctx.repo.restorePopularityScores(snapshot.rows);
  console.info(`[popularity] 已按回滚快照恢复 ${restored} 行`);
} else {
  const popData = JSON.parse(readFileSync(join(here, "popularity-data.json"), "utf8")) as {
    version: string;
    entries: Array<{ id: string; url: string; score: number; tier?: string; source: string; pin?: boolean }>;
  };
  const applied = await ctx.repo.applyPopularityScores(popData.entries);
  console.info(
    `[popularity] version=${popData.version} id命中=${applied.matchedById} url命中=${applied.matchedByUrl} 宽松键命中=${applied.matchedByLoose} host命中=${applied.matchedByHost} 父域命中=${applied.matchedByParent} changed=${applied.changed} 未匹配=${applied.unmatchedEntryIds.length}`,
  );
  if (applied.unmatchedEntryIds.length > 0) {
    console.warn(`[popularity] 未匹配条目：${applied.unmatchedEntryIds.join("、")}`);
  }
  if (applied.changed > 0 && config.sqlitePath) {
    const rollbackPath = join(dirname(config.sqlitePath), `popularity-rollback-${popData.version}.json`);
    writeFileSync(
      rollbackPath,
      JSON.stringify({ version: popData.version, capturedAt: new Date().toISOString(), rows: applied.rollback }, null, 2) + "\n",
    );
    console.info(`[popularity] 回滚快照已写 ${rollbackPath}`);
  }
}

await ctx.close();
