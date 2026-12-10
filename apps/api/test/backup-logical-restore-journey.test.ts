/**
 * P1-5 互验旅程：p15c 定时备份产出的逻辑信封包 → p15a 恢复链全链路恢复。
 *
 * 两条线各自有单测（双产出落盘/信封校验、信封恢复校验链），但「p15c 产的包
 * 能被 p15a 恢复链吃下并真写入」此前只靠字段形状推断。#583 合并前补此互验：
 * 源库播种 → runScheduledBackup 产 .nhbak.json → 目标空库经
 * POST /api/backup/restore?dryRun=false 恢复 → 站点/分类真入库且申报 verified；
 * 篡改一字节的同一包 → 400 且零写入。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, type AppContext } from "../src/context.ts";
import { buildServer } from "../src/server.ts";
import { loadConfig } from "../src/config.ts";
import { runScheduledBackup } from "../src/jobs/tasks/scheduled-backup.task.ts";

let dir: string;
let srcCtx: AppContext;
let dstCtx: AppContext;
let dstApp: Awaited<ReturnType<typeof buildServer>>;

function liteConfig(dbPath: string, backupDir?: string) {
  return loadConfig({
    mode: "lite",
    sqlitePath: dbPath,
    ...(backupDir
      ? { backup: { dir: backupDir, keepDaily: 7, keepWeekly: 4, intervalMs: 86_400_000 } }
      : {}),
    embedding: {
      model: "Xenova/bge-small-zh-v1.5",
      endpoint: "https://hf-mirror.com",
      dtype: "q8",
      cacheDir: join(dir, "models"),
      dim: 512,
      enabled: false,
    },
    corsOrigins: ["*"],
  });
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-logical-restore-journey-"));
  process.env.NAVHUB_RESTORE_STAGING_DIR = join(dir, "staging");
  srcCtx = await createContext(liteConfig(join(dir, "src.db"), join(dir, "backups")));
  await srcCtx.repo.run(
    "INSERT INTO categories (id, anchor, title, sort, created_at, updated_at) VALUES (?, ?, ?, 0, 0, 0)",
    ["cat-journey", "cat-journey", "互验旅程分类"],
  );
  for (const n of [1, 2, 3]) {
    await srcCtx.repo.run(
      "INSERT INTO sites (id, category_id, title, url, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0)",
      [`site-journey-${n}`, "cat-journey", `互验站点${n}`, `https://journey-${n}.test/`],
    );
  }
  dstCtx = await createContext(liteConfig(join(dir, "dst.db")));
  dstApp = await buildServer(dstCtx);
  await dstApp.ready();
});

afterAll(async () => {
  if (dstApp) await dstApp.close();
  if (dstCtx) await dstCtx.close();
  if (srcCtx) await srcCtx.close();
  delete process.env.NAVHUB_RESTORE_STAGING_DIR;
  rmSync(dir, { recursive: true, force: true });
});

describe("p15c 逻辑包 → p15a 恢复链互验", () => {
  it("定时备份逻辑包经恢复链同步执行：verified 且站点/分类真入库", async () => {
    const summary = await runScheduledBackup(srcCtx, {});
    expect(summary.logicalFile).toBeTruthy();
    const envelope = JSON.parse(readFileSync(join(dir, "backups", summary.logicalFile!), "utf8"));
    expect(envelope.schemaVersion).toBe(2);
    expect(envelope.counts.sites).toBe(3);

    const res = await dstApp.inject({
      method: "POST",
      url: "/api/backup/restore?dryRun=false",
      payload: { backup: envelope },
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.integrity).toBe("verified");
    expect(body.restored.sites).toBe(3);

    const rows = await dstCtx.repo.raw(
      "SELECT title, url FROM sites WHERE url LIKE 'https://journey-%' ORDER BY url",
    );
    expect(rows.map((r: { title: string }) => r.title)).toEqual(["互验站点1", "互验站点2", "互验站点3"]);
    const cats = await dstCtx.repo.raw("SELECT title FROM categories WHERE id = ?", ["cat-journey"]);
    expect(cats.length).toBe(1);
  });

  it("同一逻辑包篡改一字节 → 恢复链 400 且零写入", async () => {
    const summary = await runScheduledBackup(srcCtx, {});
    const raw = readFileSync(join(dir, "backups", summary.logicalFile!), "utf8");
    const tampered = JSON.parse(raw.replace("互验站点1", "互验站点X"));
    const before = await dstCtx.repo.raw("SELECT COUNT(*) AS n FROM sites");
    const res = await dstApp.inject({
      method: "POST",
      url: "/api/backup/restore?dryRun=false",
      payload: { backup: tampered },
    });
    expect(res.statusCode).toBe(400);
    const after = await dstCtx.repo.raw("SELECT COUNT(*) AS n FROM sites");
    expect(Number(after[0].n)).toBe(Number(before[0].n));
  });
});
