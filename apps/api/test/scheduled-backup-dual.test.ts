/**
 * P1-5 线C：定时备份双产出 + 物理恢复留底入口 + S3 sink 接口预留（2026-12-06）。
 *
 * 核对报告 recon-p15 定版：scheduled_backup 在物理快照之外增产逻辑冷备
 * （.nhbak.json v2 信封：明文头 + payloadSha256 + counts，加密字段预留 null），
 * 物理/逻辑各一份 sha256 manifest；任一失败整批不登记。物理恢复走
 * 「验 manifest → 当前库留底 → 暂存 → 重启换文件」，恢复可逆。
 * S3 只做 sink 接口与 SigV4 签名直传预留：未配置零调用，半配置如实失败。
 *
 * 本测试锁定：
 *   1. 双产出落盘：.db + .nhbak.json + 双 manifest，信封哈希/counts 可复核；
 *   2. 篡改逻辑包 → 校验判红；删逻辑包 → 状态端点如实报缺失；
 *   3. 逻辑产出失败 → 任务抛错且本批零登记（无新 manifest）；
 *   4. 保留轮换成对删除；逻辑 manifest 损坏时整对保留并 warning；
 *   5. 物理恢复：验清单失败零写入；成功暂存前当前库留底可打开，
 *      重启换文件后库内容回到备份时点，换文件前的库另有留底；
 *      暂存文件被篡改 → 拒绝换文件、当前库原样；
 *   6. S3 sink：未配置不调用 fetch；配置齐全时四件产物带 SigV4 签名上传；
 *      半配置（缺密钥）抛错不假报。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, readdirSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { BackupRestoreStageResponse } from "@navhub/core";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import {
  applyPendingPhysicalRestore,
  backupStatus,
  listBackupManifests,
  runScheduledBackup,
  stableStringify,
  stagePhysicalRestore,
  verifyLogicalPackage,
} from "../src/jobs/tasks/scheduled-backup.task.ts";

let dir: string;
let backupDir: string;
let dbPath: string;
let ctx: AppContext;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-backup-dual-"));
  backupDir = join(dir, "backups");
  dbPath = join(dir, "job.db");
  ctx = await createContext(
    loadConfig({
      mode: "lite",
      sqlitePath: dbPath,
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
  await ctx.repo.run(
    "INSERT INTO categories (id, anchor, title, sort, created_at, updated_at) VALUES (?, ?, ?, 0, 0, 0)",
    ["cat-dual", "cat-dual", "双产出分类"],
  );
  for (const n of [1, 2, 3]) {
    await ctx.repo.run(
      "INSERT INTO sites (id, category_id, title, url, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0)",
      [`site-dual-${n}`, "cat-dual", `双产出站点${n}`, `https://dual-${n}.test/`],
    );
  }
});

afterAll(async () => {
  await ctx.close().catch(() => undefined);
  rmSync(dir, { recursive: true, force: true });
});

function sha256Of(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

describe("定时备份双产出", () => {
  it("物理快照 + 逻辑信封包 + 双 manifest 同批落盘，哈希与 counts 可复核", async () => {
    const summary = await runScheduledBackup(ctx, {});
    expect(summary.logicalFile).toBeTruthy();
    const logicalPath = join(backupDir, summary.logicalFile!);
    expect(existsSync(join(backupDir, summary.file))).toBe(true);
    expect(existsSync(logicalPath)).toBe(true);
    expect(existsSync(join(backupDir, `${summary.logicalFile}.logical-manifest.json`))).toBe(true);

    const envelope = JSON.parse(readFileSync(logicalPath, "utf8"));
    expect(envelope.schemaVersion).toBe(2);
    expect(envelope.encryption).toBeNull();
    // createContext 会播种默认分类，分类数以载荷实算为准；站点为本测试种的 3 条
    expect(envelope.counts.categories).toBe(envelope.payload.categories.length);
    expect(envelope.payload.categories.some((c: { id: string }) => c.id === "cat-dual")).toBe(true);
    expect(envelope.counts.sites).toBe(3);
    expect(envelope.payload.sites).toHaveLength(3);

    const verified = await verifyLogicalPackage(backupDir, summary.logicalFile!);
    expect(verified.ok).toBe(true);

    const status = await backupStatus(ctx);
    const entry = status.backups.find((b) => b.file === summary.file);
    expect(entry?.verified).toBe(true);
    expect(entry?.logicalVerified).toBe(true);
    expect(entry?.counts?.sites).toBe(3);
  });

  it("篡改逻辑包载荷 → 校验判红；删逻辑包 → 状态如实报缺失", async () => {
    const summary = await runScheduledBackup(ctx, {});
    const logicalPath = join(backupDir, summary.logicalFile!);
    const raw = readFileSync(logicalPath, "utf8");
    writeFileSync(logicalPath, raw.replace("双产出站点1", "双产出站点X"));
    const tampered = await verifyLogicalPackage(backupDir, summary.logicalFile!);
    expect(tampered.ok).toBe(false);

    rmSync(logicalPath);
    const status = await backupStatus(ctx);
    const entry = status.backups.find((b) => b.file === summary.file);
    expect(entry?.logicalVerified).toBe(false);
    expect(entry?.logicalReason).toContain("不存在");
  });

  it("逻辑产出失败 → 整批抛错且零登记", async () => {
    const failDir = join(dir, "backups-fail");
    await expect(
      runScheduledBackup(ctx, { dir: failDir }, {
        produceLogical: async () => {
          throw new Error("逻辑包产出注入失败");
        },
      }),
    ).rejects.toThrow(/逻辑包产出注入失败/);
    const names = existsSync(failDir) ? readdirSync(failDir) : [];
    expect(names.filter((n) => n.endsWith(".manifest.json"))).toHaveLength(0);
    expect(names.filter((n) => n.endsWith(".db"))).toHaveLength(0);
  });

  it("保留轮换成对删除；逻辑 manifest 损坏的整对保留", async () => {
    const keepDir = join(dir, "backups-pair");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(keepDir, { recursive: true });
    const day = 86_400_000;
    const now = Date.now();
    // 两对旧备份：pair-ok 可校验（应被轮换），pair-bad 逻辑 manifest 损坏（整对保留）
    for (const [stem, ageDays, badLogical] of [
      ["navhub-pair-ok", 9, false],
      ["navhub-pair-bad", 8, true],
    ] as const) {
      writeFileSync(join(keepDir, `${stem}.db`), `db-${stem}`);
      // pair-ok 的逻辑包必须是真信封（校验要过哈希+counts 才允许成对删除）
      const payload = { version: "1.0", categories: [], sites: [], stats: { categoryCount: 0, siteCount: 0 } };
      const logicalText = JSON.stringify({
        schemaVersion: 2, exportedAt: now - ageDays * day, generator: "test",
        counts: { categories: 0, sites: 0 },
        payloadSha256: sha256Of(stableStringify(payload)),
        encryption: null, payload,
      });
      writeFileSync(join(keepDir, `${stem}.nhbak.json`), logicalText);
      writeFileSync(
        join(keepDir, `${stem}.db.manifest.json`),
        JSON.stringify({
          version: 1, file: `${stem}.db`, dialect: "sqlite",
          createdAt: now - ageDays * day, sizeBytes: 10,
          sha256: sha256Of(`db-${stem}`), integrity: "ok",
          logicalFile: `${stem}.nhbak.json`,
        }),
      );
      writeFileSync(
        join(keepDir, `${stem}.nhbak.json.logical-manifest.json`),
        badLogical
          ? "{损坏"
          : JSON.stringify({
              version: 1, kind: "logical", file: `${stem}.nhbak.json`,
              createdAt: now - ageDays * day, sizeBytes: logicalText.length,
              sha256: sha256Of(logicalText),
              payloadSha256: sha256Of(stableStringify(payload)),
              counts: { categories: 0, sites: 0 },
            }),
      );
    }
    const summary = await runScheduledBackup(ctx, { dir: keepDir, keepDaily: 1, keepWeekly: 0 });
    const remaining = readdirSync(keepDir);
    expect(remaining).not.toContain("navhub-pair-ok.db");
    expect(remaining).not.toContain("navhub-pair-ok.nhbak.json");
    expect(remaining).toContain("navhub-pair-bad.db");
    expect(remaining).toContain("navhub-pair-bad.nhbak.json");
    expect(summary.warnings.some((w) => w.includes("pair-bad"))).toBe(true);
  });
});

describe("物理恢复留底入口", () => {
  it("验清单 → 当前库留底 → 暂存 → 重启换文件回到备份时点", async () => {
    // 时点 A 备份（3 站）
    const summary = await runScheduledBackup(ctx, {});
    // 时点 B：库被改坏（删站 + 改名）
    await ctx.repo.run("DELETE FROM sites WHERE id = ?", ["site-dual-3"]);
    await ctx.repo.run("UPDATE sites SET title = ? WHERE id = ?", ["被改坏的标题", "site-dual-1"]);

    const staged = await stagePhysicalRestore(ctx, summary.file);
    expect(staged.staged).toBe(true);
    expect(staged.restartRequired).toBe(true);
    // 响应契约守卫：路由原样返回 staged，真实回执必须满足绑定契约
    // （POST /api/admin/maintenance/backups/restore 的 BackupRestoreStageResponse）
    const parsed = BackupRestoreStageResponse.safeParse(staged);
    expect(parsed.success, parsed.success ? "" : JSON.stringify(parsed.error.issues)).toBe(true);
    // 留底 = 时点 B 的当前库（2 站），可独立打开
    const safety = await ctx.repo.inspectSqliteSnapshot(join(backupDir, staged.safetyFile));
    expect(safety.integrity).toBe("ok");
    expect(safety.sites).toBe(2);

    // 模拟重启：关库 → 换文件 → 重开
    await ctx.close();
    const applied = applyPendingPhysicalRestore(dbPath);
    expect(applied.applied).toBe(true);
    expect(applied.previousDb).toBeTruthy();
    ctx = await createContext(ctx.config);
    const rows = await ctx.repo.raw("SELECT id, title FROM sites ORDER BY id");
    expect(rows.map((r) => String(r.id))).toEqual(["site-dual-1", "site-dual-2", "site-dual-3"]);
    expect(String(rows[0]?.title)).toBe("双产出站点1");
  });

  it("清单校验失败 → 抛错且零暂存写入", async () => {
    const summary = await runScheduledBackup(ctx, {});
    appendFileSync(join(backupDir, summary.file), Buffer.from([0xde, 0xad]));
    await expect(stagePhysicalRestore(ctx, summary.file)).rejects.toThrow(/sha256|校验/);
    expect(existsSync(`${dbPath}.restore-pending`)).toBe(false);
    expect(existsSync(`${dbPath}.restore-pending.json`)).toBe(false);
  });

  it("暂存文件被篡改 → 拒绝换文件，当前库原样保留", async () => {
    const summary = await runScheduledBackup(ctx, {});
    await stagePhysicalRestore(ctx, summary.file);
    appendFileSync(`${dbPath}.restore-pending`, Buffer.from([0xbe, 0xef]));
    const applied = applyPendingPhysicalRestore(dbPath);
    expect(applied.applied).toBe(false);
    expect(applied.rejected).toBe(true);
    // 当前库仍可正常读（未被动过）
    const rows = await ctx.repo.raw("SELECT COUNT(*) AS n FROM sites");
    expect(Number(rows[0]?.n)).toBe(3);
  });

  it("未知备份文件 → 抛错（防路径穿越）", async () => {
    await expect(stagePhysicalRestore(ctx, "../job.db")).rejects.toThrow();
    await expect(stagePhysicalRestore(ctx, "navhub-not-exist.db")).rejects.toThrow();
  });
});

describe("S3 sink 接口预留", () => {
  it("未配置 S3 → 零 fetch 调用，本地双产出照常", async () => {
    let calls = 0;
    const summary = await runScheduledBackup(ctx, { dir: join(dir, "backups-nos3") }, {
      fetchImpl: async () => {
        calls++;
        return new Response("", { status: 200 });
      },
    });
    expect(calls).toBe(0);
    expect(summary.sink?.type).toBe("local");
  });

  it("配置齐全 → 四件产物带 SigV4 签名上传", async () => {
    const s3Ctx = {
      ...ctx,
      config: {
        ...ctx.config,
        backup: {
          ...ctx.config.backup,
          s3: {
            endpoint: "https://s3.example.test",
            bucket: "navhub-backups",
            region: "us-east-1",
            accessKeyId: "AKIDTEST",
            secretAccessKey: "secret-test",
            prefix: "prod/",
          },
        },
      },
    } as unknown as AppContext;
    const seen: Array<{ url: string; auth: string }> = [];
    const summary = await runScheduledBackup(s3Ctx, { dir: join(dir, "backups-s3") }, {
      fetchImpl: async (url: string, init?: { headers?: Record<string, string> }) => {
        seen.push({ url: String(url), auth: String(init?.headers?.Authorization ?? "") });
        return new Response("", { status: 200 });
      },
    });
    expect(summary.sink?.type).toBe("s3");
    expect(seen).toHaveLength(4);
    for (const s of seen) {
      expect(s.url).toContain("navhub-backups");
      expect(s.auth).toContain("AWS4-HMAC-SHA256");
      expect(s.auth).toContain("AKIDTEST");
    }
    expect(summary.sink?.uploaded).toHaveLength(4);
  });

  it("半配置（缺密钥）→ 抛错不假报", async () => {
    const halfCtx = {
      ...ctx,
      config: {
        ...ctx.config,
        backup: {
          ...ctx.config.backup,
          s3: { endpoint: "https://s3.example.test", bucket: "b", region: "us-east-1", accessKeyId: "AKIDTEST", secretAccessKey: null, prefix: "" },
        },
      },
    } as unknown as AppContext;
    await expect(runScheduledBackup(halfCtx, { dir: join(dir, "backups-half") })).rejects.toThrow(/S3/);
  });
});

describe("manifest 列表兼容", () => {
  it("逻辑 manifest 不污染物理清单；pre-restore 留底不进轮换删除", async () => {
    const { manifests } = await listBackupManifests(backupDir);
    expect(manifests.every((m) => m.file.endsWith(".db") || m.file.endsWith(".dump"))).toBe(true);
    expect(manifests.some((m) => m.kind === "pre-restore")).toBe(true);
  });
});
