/**
 * 应用内定时全量备份（深度研究 P1-2，2026-12-03）。
 *
 * 旧状态：备份端点只导出导航 JSON（categories+sites），无物理快照、无定时任务、
 * 无 checksum——丢库等于丢全部用户数据且无应用内补救。本测试锁定新口径：
 *
 *   1. 任务 kind `scheduled_backup` 已登记、已排期（每日）、入队需 admin；
 *   2. SQLite 走 VACUUM INTO 一致性快照：产物可打开、integrity_check=ok、
 *      站数与源库一致、manifest 的 sha256 与文件实算一致；
 *   3. 篡改快照副本后 verifyBackupFile 必须判红（R7：校验不是摆设）；
 *   4. 保留策略：日备 7 份 + 周备 4 份轮换删旧；manifest 损坏/校验不符的
 *      备份绝不删除（删前校验清单，宁可多留不可误删）；
 *   5. PG 路径 pg_dump 不可用时必须真实失败（抛错进任务失败链），不假报成功。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, appendFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import {
  DEFAULT_CRON_SCHEDULES,
  DEFAULT_SCHEDULES,
  JOB_KINDS,
  JobRunner,
  jobEnqueueScope,
} from "../src/jobs.ts";
import {
  listBackupManifests,
  planRetention,
  runScheduledBackup,
  verifyBackupFile,
  type BackupManifest,
} from "../src/jobs/tasks/scheduled-backup.task.ts";

let dir: string;
let backupDir: string;
let ctx: AppContext;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-scheduled-backup-"));
  backupDir = join(dir, "backups");
  ctx = await createContext(
    loadConfig({
      mode: "lite",
      sqlitePath: join(dir, "job.db"),
      backup: { dir: backupDir, keepDaily: 7, keepWeekly: 4, intervalMs: 86_400_000 },
      embedding: {
        model: "Xenova/bge-small-zh-v1.5",
        endpoint: "https://hf-mirror.com",
        dtype: "q8",
        cacheDir: join(dir, "models"),
        dim: 512,
        enabled: false,
      },
      corsOrigins: ["*"],
    }),
  );
  // 种两条站点 + 一个分类，让快照有可核对的内容
  await ctx.repo.run(
    "INSERT INTO categories (id, anchor, title, sort, created_at, updated_at) VALUES (?, ?, ?, 0, 0, 0)",
    ["cat-test", "cat-test", "测试分类"],
  );
  for (const n of [1, 2]) {
    await ctx.repo.run(
      "INSERT INTO sites (id, category_id, title, url, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0)",
      [`site-test-${n}`, "cat-test", `站点${n}`, `https://example-${n}.test/`],
    );
  }
});

afterAll(async () => {
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

function fakeManifest(createdAt: number, file: string): BackupManifest {
  return {
    version: 1,
    file,
    dialect: "sqlite",
    createdAt,
    sizeBytes: 10,
    sha256: "0".repeat(64),
    integrity: "ok",
  };
}

describe("scheduled_backup 登记与排期", () => {
  it("kind 已登记、每日排期、入队需 admin", () => {
    expect(JOB_KINDS).toContain("scheduled_backup");
    expect(DEFAULT_SCHEDULES.scheduled_backup.cron).toBe("DAILY");
    const entry = DEFAULT_CRON_SCHEDULES.find((s) => s.kind === "scheduled_backup");
    expect(entry?.intervalMs).toBe(86_400_000);
    expect(jobEnqueueScope("scheduled_backup", {})).toBe("admin");
  });
});

describe("runScheduledBackup（SQLite 物理快照）", () => {
  it("生成可打开的快照 + manifest，sha256 与完整性校验一致", async () => {
    const summary = await runScheduledBackup(ctx, {});
    expect(summary.integrity).toBe("ok");
    const filePath = join(backupDir, summary.file);
    expect(existsSync(filePath)).toBe(true);
    expect(existsSync(join(backupDir, `${summary.file}.manifest.json`))).toBe(true);

    const manifest = JSON.parse(readFileSync(join(backupDir, `${summary.file}.manifest.json`), "utf8")) as BackupManifest;
    expect(manifest.sha256).toBe(summary.sha256);
    expect(manifest.sites).toBe(2);
    expect(manifest.tableCounts?.sites).toBe(2);

    const verified = await verifyBackupFile(backupDir, manifest);
    expect(verified.ok).toBe(true);

    // 快照可独立打开且站数与源一致（恢复演练的最小口径）
    const inspected = await ctx.repo.inspectSqliteSnapshot(filePath);
    expect(inspected.integrity).toBe("ok");
    expect(inspected.sites).toBe(2);
  });

  it("篡改快照副本后校验必须判红（R7）", async () => {
    const { manifests } = await listBackupManifests(backupDir);
    expect(manifests.length).toBeGreaterThan(0);
    const manifest = manifests[0]!;
    appendFileSync(join(backupDir, manifest.file), Buffer.from([0xde, 0xad]));
    const verified = await verifyBackupFile(backupDir, manifest);
    expect(verified.ok).toBe(false);
    expect(verified.reason).toContain("sha256");
  });

  it("经 JobRunner 入队执行同样落盘（任务链真通）", async () => {
    const before = readdirSync(backupDir).filter((f) => f.endsWith(".db")).length;
    const id = await ctx.repo.enqueueJob("scheduled_backup", {});
    const runner = new JobRunner(ctx, { enableCron: false });
    await runner.tick();
    const rows = await ctx.repo.raw("SELECT status, error FROM jobs WHERE id = ?", [id]);
    expect(String(rows[0]?.status ?? "")).toBe("done");
    const after = readdirSync(backupDir).filter((f) => f.endsWith(".db")).length;
    expect(after).toBe(before + 1);
  });
});

describe("planRetention（日备 7 + 周备 4）", () => {
  const day = 86_400_000;
  const now = Date.UTC(2026, 11, 3, 12, 0, 0);

  it("保留最新 7 份日备 + 每周最新 1 份共 4 周，其余轮换", () => {
    const manifests: BackupManifest[] = [];
    // 连续 40 天各一份
    for (let i = 0; i < 40; i++) {
      manifests.push(fakeManifest(now - i * day, `navhub-d${i}.db`));
    }
    const { keep, prune } = planRetention(manifests, 7, 4);
    const keptFiles = new Set(keep.map((m) => m.file));
    // 最新 7 份必留
    for (let i = 0; i < 7; i++) expect(keptFiles.has(`navhub-d${i}.db`)).toBe(true);
    // 周备至多再多 4 份
    expect(keep.length).toBeLessThanOrEqual(11);
    expect(keep.length).toBeGreaterThan(7);
    expect(prune.length).toBe(40 - keep.length);
    // 被轮换的都是更旧的
    for (const m of prune) expect(m.createdAt).toBeLessThan(now - 6 * day);
  });

  it("份数未超限时不删任何一份", () => {
    const manifests = [0, 1, 2].map((i) => fakeManifest(now - i * day, `navhub-s${i}.db`));
    const { keep, prune } = planRetention(manifests, 7, 4);
    expect(keep.length).toBe(3);
    expect(prune.length).toBe(0);
  });
});

describe("保留策略执行（删前校验清单）", () => {
  it("manifest 损坏或 sha256 不符的旧备份绝不删除，并记 warning", async () => {
    const keepDir = join(dir, "backups-retention");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(keepDir, { recursive: true });
    const day = 86_400_000;
    const now = Date.now();
    // 造 10 份旧备份：keepDaily=2、keepWeekly=0 时应轮换 8 份，
    // 其中 1 份 manifest 写坏 sha256、1 份 manifest 不可解析 —— 这两份必须留下。
    for (let i = 0; i < 10; i++) {
      const file = `navhub-old-${i}.db`;
      writeFileSync(join(keepDir, file), `fake-db-${i}`);
      const manifest: BackupManifest = {
        version: 1,
        file,
        dialect: "sqlite",
        createdAt: now - (10 - i) * day,
        sizeBytes: 9,
        sha256: i === 1 ? "f".repeat(64) : (await sha256Of(`fake-db-${i}`)),
        integrity: "ok",
      };
      writeFileSync(
        join(keepDir, `${file}.manifest.json`),
        i === 2 ? "{损坏的 json" : JSON.stringify(manifest),
      );
    }
    const summary = await runScheduledBackup(ctx, { dir: keepDir, keepDaily: 2, keepWeekly: 0 });
    const remaining = readdirSync(keepDir).filter((f) => f.endsWith(".db"));
    // 新备份 1 份 + 保留的 2 份日备口径内 + 2 份不可删 = 至少 4 份在
    expect(remaining).toContain("navhub-old-1.db"); // sha256 不符
    expect(remaining).toContain("navhub-old-2.db"); // manifest 不可解析
    expect(remaining).toContain("navhub-old-9.db"); // 最新旧备
    expect(remaining).not.toContain("navhub-old-0.db"); // 可校验的旧备被轮换
    expect(summary.warnings.length).toBeGreaterThanOrEqual(2);
  });
});

describe("PG 路径真实失败语义", () => {
  it("pg_dump 不可用 → 抛错，不假报成功", async () => {
    const pgCtx = {
      ...ctx,
      db: { ...ctx.db, dialect: "pg" as const },
      config: { ...ctx.config, databaseUrl: "postgres://u:p@127.0.0.1:1/db" },
    } as unknown as AppContext;
    await expect(
      runScheduledBackup(pgCtx, { dir: join(dir, "backups-pg") }, {
        execPgDump: async () => {
          throw Object.assign(new Error("spawn pg_dump ENOENT"), { code: "ENOENT" });
        },
      }),
    ).rejects.toThrow(/pg_dump/);
  });
});

async function sha256Of(text: string): Promise<string> {
  const { createHash } = await import("node:crypto");
  return createHash("sha256").update(text).digest("hex");
}
