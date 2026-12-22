/**
 * P1-5 线A 补课：backup.ts 错误路径与入参形态的真实行为回归（PR #582 覆盖率门禁）。
 *
 * 覆盖率产物（本地定向复跑与 CI 同数：functions 26/30、branches 164/210）定位到的
 * 未覆盖面集中在四类：审计/入队/staging 的失败兜底回调、恢复入参的三种形态
 * （字符串体 / 数组体 / { backup: 字符串 }）、口令与条目上限的拒绝分支、活跃
 * 恢复任务的冲突与僵尸判定。这里逐条用真实 HTTP 路径钉住行为（审计失败不阻断
 * 主操作、入队失败 500 且零写入、退避中的任务报 retryAt、僵尸任务不锁死入口
 * 且其 staging 受保护），而不是为凑覆盖率调用内部函数——planRestore /
 * sweepStaleStaging 两条直测除外：它们的「空库默认类目」「keep 保护」分支经
 * HTTP 构造需要先删空整库，直测导出函数是更诚实的钉法。
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { planRestore, sweepStaleStaging } from "../src/routes/backup.ts";

let dir: string;
let stagingDir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-backup-branches-"));
  stagingDir = join(dir, "staging");
  process.env.NAVHUB_RESTORE_STAGING_DIR = stagingDir;
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "branches.db"),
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
  ctx = await createContext(config);
  app = await buildServer(ctx);
  await app.ready();
  const cat = await ctx.repo.createCategory({ title: "分支测试分类", slug: "branch-test" });
  await ctx.repo.createSite({
    title: "分支站点甲",
    url: "https://branch-a.example.com",
    description: "A",
    categoryId: cat.id,
    tags: [],
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  if (app) await app.close();
  if (ctx) await ctx.close();
  delete process.env.NAVHUB_RESTORE_STAGING_DIR;
  rmSync(dir, { recursive: true, force: true });
});

function v1Pack(sites: any[], categories: any[] = []): any {
  return {
    version: "1.0",
    generator: "58q8 2026 Sovereign Backup Engine",
    exportedAt: Date.now(),
    categories,
    sites,
    stats: { categoryCount: categories.length, siteCount: sites.length },
  };
}

function v1Site(id: string, url: string, categoryId = ""): any {
  return { id, title: `站点 ${id}`, url, description: "", categoryId, tags: [] };
}

/** 手工封 v2 包（哈希口径与 backup-envelope-api 同款，算法由 core 单测锁定） */
function sealV2(payload: { categories: any[]; sites: any[] }): any {
  const canonical = (value: unknown): string => {
    if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
    if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
    const record = value as Record<string, unknown>;
    const parts = Object.keys(record)
      .sort()
      .filter((key) => record[key] !== undefined)
      .map((key) => JSON.stringify(key) + ":" + canonical(record[key]));
    return "{" + parts.join(",") + "}";
  };
  return {
    schemaVersion: 2,
    generator: "58q8 2026 Sovereign Backup Engine",
    exportedAt: Date.now(),
    counts: { categories: payload.categories.length, sites: payload.sites.length },
    payloadSha256: createHash("sha256").update(canonical(payload)).digest("hex"),
    encryption: null,
    payload,
  };
}

function freshV2Pack(tag: string): any {
  return sealV2({
    categories: [{ id: `br-${tag}-cat`, title: `分支分类 ${tag}`, slug: `br-${tag}` }],
    sites: [v1Site(`br-${tag}-s1`, `https://br-${tag}.example.com`, `br-${tag}-cat`)],
  });
}

async function clearRestoreJobs(): Promise<void> {
  await ctx.repo.run("DELETE FROM jobs WHERE kind = 'backup_restore'");
}

async function insertJob(row: {
  id: string;
  status: string;
  payload: string | null;
  updatedAt: number;
  nextRunAt?: number | null;
  progressDone?: number;
  progressTotal?: number;
}): Promise<void> {
  await ctx.repo.run(
    "INSERT INTO jobs (id, kind, payload, status, attempts, created_at, updated_at, next_run_at, progress_done, progress_total) VALUES (?,?,?,?,?,?,?,?,?,?)",
    [
      row.id,
      "backup_restore",
      row.payload,
      row.status,
      0,
      row.updatedAt,
      row.updatedAt,
      row.nextRunAt ?? null,
      row.progressDone ?? 0,
      row.progressTotal ?? 0,
    ],
  );
}

describe("加密导出与轮换：口令拒绝与审计兜底", () => {
  it("导出无请求体 → 400 INVALID_PASSPHRASE（body 缺省按空对象处理）", async () => {
    const res = await app.inject({ method: "POST", url: "/api/backup/export" });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error).toBe("INVALID_PASSPHRASE");
  });

  it("口令超过 1024 位 → 400，文案报上限", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/export",
      payload: { passphrase: "x".repeat(1025) },
    });
    expect(res.statusCode).toBe(400);
    const body = JSON.parse(res.body);
    expect(body.error).toBe("INVALID_PASSPHRASE");
    expect(body.message).toContain("1024");
  });

  it("审计写失败不阻断加密导出（审计尽力而为）", async () => {
    const auditSpy = vi.spyOn(ctx.repo, "audit").mockRejectedValueOnce(new Error("audit down"));
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/export",
      payload: { passphrase: "branch-passphrase-1" },
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).encryption?.alg).toBe("AES-256-GCM");
    expect(auditSpy).toHaveBeenCalledTimes(1);
  });

  it("rewrap 无请求体 → 400 INVALID_PASSPHRASE", async () => {
    const res = await app.inject({ method: "POST", url: "/api/backup/rewrap" });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error).toBe("INVALID_PASSPHRASE");
  });

  it("rewrap 新口令过短 → 400 INVALID_PASSPHRASE", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/rewrap",
      payload: { backup: {}, newPassphrase: "short" },
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error).toBe("INVALID_PASSPHRASE");
  });

  it("rewrap 缺 backup → 400 invalid_structure，文案说明缺包", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/rewrap",
      payload: { newPassphrase: "branch-new-pass-1" },
    });
    expect(res.statusCode).toBe(400);
    const body = JSON.parse(res.body);
    expect(body.code).toBe("invalid_structure");
    expect(body.message).toContain("缺少 backup");
  });

  it("rewrap 接受 backup 字符串形态；oldPassphrase 非字符串按未提供处理（明文包可轮换）", async () => {
    const plainRes = await app.inject({ method: "GET", url: "/api/export/backup.json" });
    expect(plainRes.statusCode).toBe(200);
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/rewrap",
      payload: {
        backup: plainRes.body,
        oldPassphrase: 123,
        newPassphrase: "branch-new-pass-1",
      },
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).encryption?.alg).toBe("AES-256-GCM");
  });

  it("审计写失败不阻断轮换", async () => {
    const plainRes = await app.inject({ method: "GET", url: "/api/export/backup.json" });
    const auditSpy = vi.spyOn(ctx.repo, "audit").mockRejectedValueOnce(new Error("audit down"));
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/rewrap",
      payload: { backup: JSON.parse(plainRes.body), newPassphrase: "branch-new-pass-2" },
    });
    expect(res.statusCode).toBe(200);
    expect(auditSpy).toHaveBeenCalledTimes(1);
  });
});

describe("恢复入参形态：字符串体 / 数组体 / 包装字符串 / body 内 dryRun", () => {
  it("字符串体（text/plain 整段 JSON）可预演", async () => {
    const pack = v1Pack([v1Site("str-body-1", "https://str-body.example.com")]);
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/restore?dryRun=true",
      headers: { "content-type": "text/plain" },
      payload: JSON.stringify(pack),
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.integrity).toBe("unverified-legacy");
    expect(body.wouldRestore.sites).toBe(1);
  });

  it("数组体不是备份包 → 400 INVALID_BACKUP 且零写入", async () => {
    const before = await ctx.repo.raw("SELECT COUNT(*) AS n FROM sites WHERE deleted_at IS NULL");
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/restore?dryRun=false",
      payload: [1, 2, 3],
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error).toBe("INVALID_BACKUP");
    const after = await ctx.repo.raw("SELECT COUNT(*) AS n FROM sites WHERE deleted_at IS NULL");
    expect(Number(after[0]?.n)).toBe(Number(before[0]?.n));
  });

  it("包装体 { backup: JSON 字符串 } 可预演", async () => {
    const pack = v1Pack([v1Site("wrap-str-1", "https://wrap-str.example.com")]);
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/restore?dryRun=true",
      payload: { backup: JSON.stringify(pack) },
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).wouldRestore.sites).toBe(1);
  });

  it("dryRun 写在 body 里（无 query）同样生效：false 真写入", async () => {
    const pack = v1Pack([v1Site("body-flag-1", "https://body-flag.example.com")]);
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/restore",
      payload: { backup: pack, dryRun: false },
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).restored.sites).toBe(1);
    const rows = await ctx.repo.raw("SELECT id FROM sites WHERE url = ?", [
      "https://body-flag.example.com",
    ]);
    expect(rows.length).toBe(1);
  });

  it("备份分类标题与现有分类重名时，站点按旧 id 映射落到现有分类（不新建重复分类）", async () => {
    const existing = await ctx.repo.createCategory({ title: "映射分类", slug: "map-cat" });
    const pack = v1Pack(
      [v1Site("mapped-1", "https://mapped-cat.example.com", "old-map-id")],
      [{ id: "old-map-id", title: "映射分类" }],
    );
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/restore?dryRun=false",
      payload: pack,
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.restored.categories).toBe(0);
    expect(body.restored.sites).toBe(1);
    const rows = await ctx.repo.raw("SELECT category_id FROM sites WHERE url = ?", [
      "https://mapped-cat.example.com",
    ]);
    expect(String(rows[0]?.category_id)).toBe(existing.id);
  });

  it("分类条目超过 2000 上限 → 413 BACKUP_TOO_LARGE（校验通过后仍拦）", async () => {
    const categories = Array.from({ length: 2001 }, (_, i) => ({
      id: `big-cat-${i}`,
      title: `大类 ${i}`,
    }));
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/restore?dryRun=true",
      payload: v1Pack([], categories),
    });
    expect(res.statusCode).toBe(413);
    expect(JSON.parse(res.body).error).toBe("BACKUP_TOO_LARGE");
  });

  it("同步恢复后 reindex 入队失败不阻断恢复结果（reindexQueued=false）", async () => {
    const enqueueSpy = vi
      .spyOn(ctx.repo, "enqueueJob")
      .mockRejectedValueOnce(new Error("queue down"));
    const pack = v1Pack([v1Site("reindex-fail-1", "https://reindex-fail.example.com")]);
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/restore?dryRun=false",
      payload: pack,
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.restored.sites).toBe(1);
    expect(body.reindexQueued).toBe(false);
    expect(enqueueSpy).toHaveBeenCalledTimes(1);
  });
});

describe("异步恢复：入队/staging 失败与活跃任务判定", () => {
  it("入队失败 → 500 ENQUEUE_FAILED，不建任务", async () => {
    await clearRestoreJobs();
    const enqueueSpy = vi
      .spyOn(ctx.repo, "enqueueJob")
      .mockRejectedValueOnce(new Error("queue down"));
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/restore/async",
      payload: { backup: freshV2Pack("enqueuefail") },
    });
    expect(res.statusCode).toBe(500);
    expect(JSON.parse(res.body).error).toBe("ENQUEUE_FAILED");
    expect(enqueueSpy).toHaveBeenCalledTimes(1);
    const jobs = await ctx.repo.raw("SELECT id FROM jobs WHERE kind = 'backup_restore'");
    expect(jobs.length).toBe(0);
  });

  it("staging 目录不可写（路径是文件）→ 500 STAGING_WRITE_FAILED", async () => {
    await clearRestoreJobs();
    const filePath = join(dir, "staging-as-file");
    writeFileSync(filePath, "not a directory", "utf8");
    process.env.NAVHUB_RESTORE_STAGING_DIR = filePath;
    try {
      const res = await app.inject({
        method: "POST",
        url: "/api/backup/restore/async",
        payload: { backup: freshV2Pack("stagingfail") },
      });
      expect(res.statusCode).toBe(500);
      expect(JSON.parse(res.body).error).toBe("STAGING_WRITE_FAILED");
    } finally {
      process.env.NAVHUB_RESTORE_STAGING_DIR = stagingDir;
    }
  });

  it("审计写失败不阻断异步入队（202 照常返回）", async () => {
    await clearRestoreJobs();
    const auditSpy = vi.spyOn(ctx.repo, "audit").mockRejectedValueOnce(new Error("audit down"));
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/restore/async",
      payload: { backup: freshV2Pack("auditfail") },
    });
    expect(res.statusCode).toBe(202);
    expect(JSON.parse(res.body).jobId).toBeTruthy();
    // 入队审计是 void 调用：让微任务跑完再断言 spy 命中
    await new Promise((r) => setTimeout(r, 0));
    expect(auditSpy).toHaveBeenCalledTimes(1);
  });

  it("退避中的活跃任务 → 409 并报 retryAt 与自动重试秒数", async () => {
    await clearRestoreJobs();
    const now = Date.now();
    const nextRunAt = now + 120_000;
    await insertJob({
      id: "br-retrying-job",
      status: "retrying",
      payload: JSON.stringify({ stagingPath: join(stagingDir, "retrying.json") }),
      updatedAt: now,
      nextRunAt,
      progressDone: 3,
      progressTotal: 10,
    });
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/restore/async",
      payload: { backup: freshV2Pack("conflict") },
    });
    expect(res.statusCode).toBe(409);
    const body = JSON.parse(res.body);
    expect(body.error).toBe("CONFLICT_RESTORE_RUNNING");
    expect(body.jobId).toBe("br-retrying-job");
    expect(body.retryAt).toBe(nextRunAt);
    expect(body.message).toMatch(/秒后会自动重试/);
    expect(body.statusUrl).toBe("/api/backup/restore/status/br-retrying-job");
  });

  it("僵尸任务不锁死入口；其引用的 staging 受保护、无主过期 staging 被清", async () => {
    await clearRestoreJobs();
    const { mkdirSync } = await import("node:fs");
    mkdirSync(stagingDir, { recursive: true });
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
    const keptPath = join(stagingDir, "kept-old.json");
    const orphanPath = join(stagingDir, "orphan-old.json");
    writeFileSync(keptPath, "{}", "utf8");
    writeFileSync(orphanPath, "{}", "utf8");
    utimesSync(keptPath, old, old);
    utimesSync(orphanPath, old, old);

    const staleAt = Date.now() - 20 * 60 * 1000; // 超过 15 分钟僵尸线
    await insertJob({
      id: "br-stale-keep",
      status: "running",
      payload: JSON.stringify({ stagingPath: keptPath }),
      updatedAt: staleAt,
    });
    await insertJob({ id: "br-stale-null", status: "pending", payload: null, updatedAt: staleAt });
    await insertJob({
      id: "br-stale-broken",
      status: "pending",
      payload: "not-json{",
      updatedAt: staleAt,
    });

    const res = await app.inject({
      method: "POST",
      url: "/api/backup/restore/async",
      payload: { backup: freshV2Pack("zombie") },
    });
    expect(res.statusCode).toBe(202);
    expect(existsSync(keptPath)).toBe(true);
    expect(existsSync(orphanPath)).toBe(false);
  });

  it("状态端点：失败任务回报 error 文案且 retryable=true", async () => {
    await clearRestoreJobs();
    await insertJob({
      id: "br-status-failed",
      status: "failed",
      payload: "{}",
      updatedAt: Date.now(),
      progressDone: 1,
      progressTotal: 4,
    });
    await ctx.repo.run("UPDATE jobs SET error = ? WHERE id = ?", [
      "staging 读取失败 xyz",
      "br-status-failed",
    ]);
    const res = await app.inject({
      method: "GET",
      url: "/api/backup/restore/status/br-status-failed",
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.status).toBe("failed");
    expect(body.error).toBe("staging 读取失败 xyz");
    expect(body.retryable).toBe(true);
    expect(body.retryAfterMs).toBeNull();
    expect(body.progress).toEqual({ done: 1, total: 4 });
  });
});

describe("planRestore / sweepStaleStaging 直测（HTTP 难以构造的边界）", () => {
  it("空库且备份无分类：站点落默认类目；存量 url 为空的行不进去重集", async () => {
    const stubCtx = {
      repo: {
        listCategories: async () => [],
        raw: async () => [{ url: null }, { url: "https://dup.example.com" }],
      },
    } as unknown as AppContext;
    const plan = await planRestore(stubCtx, [], [
      v1Site("p-new", "https://brand-new.example.com"),
      v1Site("p-dup", "https://dup.example.com/"),
      v1Site("p-ftp", "ftp://files.example.com"),
    ]);
    expect(plan.plannedSites).toHaveLength(1);
    expect(plan.plannedSites[0]?.targetCatId).toBe("default");
    expect(plan.skipped.duplicateUrls).toBe(1);
    expect(plan.skipped.invalidUrls).toBe(1);
  });

  it("备份内同标题分类只计划一条，站点旧 id 映射到计划中的那条", async () => {
    const stubCtx = {
      repo: {
        listCategories: async () => [],
        raw: async () => [],
      },
    } as unknown as AppContext;
    const plan = await planRestore(
      stubCtx,
      [
        { id: "cat-a", title: "同名分类" },
        { id: "cat-b", title: "同名分类" },
      ] as any,
      [v1Site("p-map", "https://plan-map.example.com", "cat-b")],
    );
    expect(plan.plannedCategories).toHaveLength(1);
    expect(plan.skipped.duplicateCategories).toBe(1);
    expect(plan.plannedSites[0]?.targetCatId).toBe("cat-a");
  });

  it("sweepStaleStaging：keep 集合内的过期文件保留，无主过期删、非 json 与新文件不动", async () => {
    const sweepDir = join(dir, "sweep-direct");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(sweepDir, { recursive: true });
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
    const kept = join(sweepDir, "kept.json");
    const orphan = join(sweepDir, "orphan.json");
    const note = join(sweepDir, "note.txt");
    const fresh = join(sweepDir, "fresh.json");
    for (const p of [kept, orphan, note]) {
      writeFileSync(p, "{}", "utf8");
      utimesSync(p, old, old);
    }
    writeFileSync(fresh, "{}", "utf8");

    const removed = await sweepStaleStaging(sweepDir, Date.now(), new Set([resolve(kept)]));
    expect(removed).toBe(1);
    expect(existsSync(kept)).toBe(true);
    expect(existsSync(orphan)).toBe(false);
    expect(existsSync(note)).toBe(true);
    expect(existsSync(fresh)).toBe(true);
  });
});
