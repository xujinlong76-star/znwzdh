/**
 * P1-4 线C1：无界表 TTL + wal_checkpoint 的真实路径守卫。
 *
 * 覆盖（recon-p14 §6/§7，William 2026-12-06 已批三项数据清理）：
 *   - 用户资产（notifications 已读 90d / 未读 365d、comparison_snapshots 365d）
 *     走 retention targets：CLI 归档先行删除，任务侧只预览计数；
 *   - 运营耗材（outbox 终态 30d、idempotency 30d、auth_tokens 过期+7d、
 *     sessions/BA session 7d、jobs 终态每日 prune）走 side-effects 直删；
 *   - favorites 墓碑 90d 接 purge_trash 自动物理清理（D6 门禁已获批解除）；
 *   - apply 后 wal_checkpoint(TRUNCATE)，-wal 字节实测回落。
 *
 * 每表预置边界行（阈值两侧 ±60s）：删错一侧（误删/漏删）都会变红。
 * 用真实 sqlite 文件库 + 真实迁移 + 真实 repo，不用 mock 自证。
 */
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, Repository, runRetention, DEFAULT_RETENTION_TARGETS, type Db } from "@navhub/store";
import {
  applyRetentionSideEffects,
  createRetentionAdapter,
  handleDataRetention,
  previewDataRetention,
} from "../src/jobs/tasks/data-retention.task.ts";
import type { AppContext } from "../src/context.ts";

const DAY = 86_400_000;
const NOW = Date.now();
/** 阈值两侧：olderThan(days) = 恰好越过保留期 60 秒（应删）；youngerThan = 差 60 秒未到期（应留）。 */
const olderThan = (days: number) => NOW - days * DAY - 60_000;
const youngerThan = (days: number) => NOW - days * DAY + 60_000;

let dir: string;
let dbPath: string;
let db: Db;
let ctx: AppContext;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-retention-ttl-"));
  dbPath = join(dir, "api.db");
  db = await openDb({ dialect: "sqlite", sqlitePath: dbPath });
  ctx = { db, repo: new Repository(db) } as AppContext;
});

afterAll(async () => {
  if (db) await db.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const run = (sql: string, ...params: unknown[]) => db.sqlite!.prepare(sql).run(...(params as never[]));
const count = (table: string, where: string, ...params: unknown[]) =>
  (db.sqlite!.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...(params as never[])) as { n: number }).n;
const exists = (table: string, keyCol: string, key: string) => count(table, `${keyCol} = ?`, key) === 1;

describe("P1-4 线C1 · 用户资产 TTL（归档先行，任务只预览）", () => {
  it("notifications/comparison 边界行：预览计数精确、归档先行删除集合精确", async () => {
    run("INSERT INTO notifications (id, identity, kind, title, read_at, created_at) VALUES (?,?,?,?,?,?)",
      "n-read-old", "u1", "k", "t", olderThan(90), olderThan(120));
    run("INSERT INTO notifications (id, identity, kind, title, read_at, created_at) VALUES (?,?,?,?,?,?)",
      "n-read-fresh", "u1", "k", "t", youngerThan(90), olderThan(120));
    run("INSERT INTO notifications (id, identity, kind, title, read_at, created_at) VALUES (?,?,?,?,?,?)",
      "n-unread-old", "u1", "k", "t", null, olderThan(365));
    run("INSERT INTO notifications (id, identity, kind, title, read_at, created_at) VALUES (?,?,?,?,?,?)",
      "n-unread-fresh", "u1", "k", "t", null, youngerThan(365));
    run("INSERT INTO notifications (id, identity, kind, title, read_at, created_at) VALUES (?,?,?,?,?,?)",
      "n-unread-mid", "u1", "k", "t", null, olderThan(100));
    run("INSERT INTO comparison_snapshots (id, owner_identity, site_ids, snapshot_json, created_at) VALUES (?,?,?,?,?)",
      "cs-old", "u1", "[]", "{}", olderThan(365));
    run("INSERT INTO comparison_snapshots (id, owner_identity, site_ids, snapshot_json, created_at) VALUES (?,?,?,?,?)",
      "cs-fresh", "u1", "[]", "{}", youngerThan(365));

    // 任务侧预览：只计数不删
    const preview = await previewDataRetention(ctx, { mode: "cleanup" });
    expect(exists("notifications", "id", "n-read-old")).toBe(true);
    expect(exists("comparison_snapshots", "id", "cs-old")).toBe(true);
    expect(Number(preview.scanned)).toBeGreaterThanOrEqual(3);

    // CLI 归档先行路：runRetention apply + archive 回调
    const archived: { table: string; id: unknown }[] = [];
    const res = await runRetention(createRetentionAdapter(ctx), {
      targets: DEFAULT_RETENTION_TARGETS.filter(
        (t) => t.table === "notifications" || t.table === "comparison_snapshots",
      ),
      dryRun: false,
      archive: (table, row) => archived.push({ table, id: row.id }),
    });
    const deleted = res.tables.reduce((sum, t) => sum + t.deleted, 0);
    expect(deleted).toBe(3);
    expect(archived.map((a) => a.id).sort()).toEqual(["cs-old", "n-read-old", "n-unread-old"]);

    expect(exists("notifications", "id", "n-read-old")).toBe(false);
    expect(exists("notifications", "id", "n-unread-old")).toBe(false);
    expect(exists("comparison_snapshots", "id", "cs-old")).toBe(false);
    expect(exists("notifications", "id", "n-read-fresh")).toBe(true);
    expect(exists("notifications", "id", "n-unread-fresh")).toBe(true);
    expect(exists("notifications", "id", "n-unread-mid")).toBe(true);
    expect(exists("comparison_snapshots", "id", "cs-fresh")).toBe(true);
  });
});

describe("P1-4 线C1 · 运营耗材 TTL（side-effects 直删）", () => {
  it("outbox/idempotency/auth_tokens/sessions/session/jobs 边界行精确删除，预览不删", async () => {
    const insOutbox = (id: string, status: string, createdAt: number, deliveredAt: number | null = null) =>
      run("INSERT INTO notification_outbox (id, identity, channel, kind, title, status, created_at, delivered_at) VALUES (?,?,?,?,?,?,?,?)",
        id, "u1", "email", "k", "t", status, createdAt, deliveredAt);
    insOutbox("ob-delivered-old", "delivered", olderThan(31), olderThan(31));
    insOutbox("ob-delivered-fresh", "delivered", youngerThan(30), youngerThan(30));
    insOutbox("ob-failed-old", "failed", olderThan(31));
    insOutbox("ob-pending-old", "pending", olderThan(60));
    insOutbox("ob-deferred-old", "deferred", olderThan(60));

    run("INSERT INTO idempotency (key, response, created_at) VALUES (?,?,?)", "idem-old", "{}", olderThan(30));
    run("INSERT INTO idempotency (key, response, created_at) VALUES (?,?,?)", "idem-fresh", "{}", youngerThan(30));

    const insToken = (id: string, expiresAt: number, createdAt: number) =>
      run("INSERT INTO auth_tokens (id, user_id, purpose, token_hash, expires_at, consumed_at, created_at) VALUES (?,?,?,?,?,NULL,?)",
        id, "u1", "password_reset", `h-${id}`, expiresAt, createdAt);
    insToken("at-expired-old", olderThan(7), olderThan(30));
    insToken("at-expired-fresh", youngerThan(7), olderThan(30));
    insToken("at-active-old-created", NOW + DAY, olderThan(30));

    const insSession = (token: string, expiresAt: number, revokedAt: number | null) =>
      run("INSERT INTO sessions (token, user_id, expires_at, created_at, revoked_at) VALUES (?,?,?,?,?)",
        token, "u1", expiresAt, olderThan(60), revokedAt);
    insSession("sess-expired-old", olderThan(7), null);
    insSession("sess-expired-fresh", youngerThan(7), null);
    insSession("sess-revoked-old", NOW + DAY, olderThan(7));
    insSession("sess-active", NOW + DAY, null);

    // BA session 有 FK → user：先种 user 行（foreign_keys=ON）
    run("INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES (?,?,?,?,?,?)",
      "u1", "U", "u1@x.local", 0, NOW, NOW);
    const insBa = (id: string, expiresAt: number) =>
      run("INSERT INTO session (id, expires_at, token, created_at, updated_at, user_id) VALUES (?,?,?,?,?,?)",
        id, expiresAt, `tok-${id}`, olderThan(60), olderThan(60), "u1");
    insBa("ba-expired-old", olderThan(7));
    insBa("ba-expired-fresh", youngerThan(7));

    const insJob = (id: string, kind: string, status: string, updatedAt: number) =>
      run("INSERT INTO jobs (id, kind, status, payload, created_at, updated_at) VALUES (?,?,?,?,?,?)",
        id, kind, status, "{}", olderThan(60), updatedAt);
    insJob("job-done-old", "health_check", "done", olderThan(7));
    insJob("job-done-fresh", "health_check", "done", youngerThan(7));
    insJob("job-kv-old", "kv", "done", olderThan(30));
    insJob("job-running-old", "health_check", "running", olderThan(30));

    // 预览：计数可见、零删除
    const preview = await previewDataRetention(ctx, { mode: "cleanup" });
    expect(preview.operational).toBeDefined();
    expect(exists("notification_outbox", "id", "ob-delivered-old")).toBe(true);
    expect(exists("idempotency", "key", "idem-old")).toBe(true);

    const applied = await applyRetentionSideEffects(ctx, {});
    expect(applied.operational).toBeDefined();

    expect(exists("notification_outbox", "id", "ob-delivered-old")).toBe(false);
    expect(exists("notification_outbox", "id", "ob-failed-old")).toBe(false);
    expect(exists("notification_outbox", "id", "ob-delivered-fresh")).toBe(true);
    expect(exists("notification_outbox", "id", "ob-pending-old")).toBe(true);
    expect(exists("notification_outbox", "id", "ob-deferred-old")).toBe(true);

    expect(exists("idempotency", "key", "idem-old")).toBe(false);
    expect(exists("idempotency", "key", "idem-fresh")).toBe(true);

    expect(exists("auth_tokens", "id", "at-expired-old")).toBe(false);
    expect(exists("auth_tokens", "id", "at-expired-fresh")).toBe(true);
    expect(exists("auth_tokens", "id", "at-active-old-created")).toBe(true);

    expect(exists("sessions", "token", "sess-expired-old")).toBe(false);
    expect(exists("sessions", "token", "sess-revoked-old")).toBe(false);
    expect(exists("sessions", "token", "sess-expired-fresh")).toBe(true);
    expect(exists("sessions", "token", "sess-active")).toBe(true);

    expect(exists("session", "id", "ba-expired-old")).toBe(false);
    expect(exists("session", "id", "ba-expired-fresh")).toBe(true);

    expect(exists("jobs", "id", "job-done-old")).toBe(false);
    expect(exists("jobs", "id", "job-done-fresh")).toBe(true);
    expect(exists("jobs", "id", "job-kv-old")).toBe(true);
    expect(exists("jobs", "id", "job-running-old")).toBe(true);
  });

  it("favorites 墓碑 90d：过期墓碑物理清理，边界内墓碑与活跃行保留", async () => {
    const insFav = (id: string, deletedAt: number | null) =>
      run("INSERT INTO favorites (id, user_id, site_id, created_at, updated_at, deleted_at) VALUES (?,?,?,?,?,?)",
        id, "u1", `site-${id}`, olderThan(200), olderThan(200), deletedAt);
    insFav("fav-tomb-old", olderThan(90));
    insFav("fav-tomb-fresh", youngerThan(90));
    insFav("fav-active", null);

    const res = await ctx.repo.purgeExpiredDeletedFavorites(90 * DAY);
    expect(res.purged).toBe(1);
    expect(exists("favorites", "id", "fav-tomb-old")).toBe(false);
    expect(exists("favorites", "id", "fav-tomb-fresh")).toBe(true);
    expect(exists("favorites", "id", "fav-active")).toBe(true);
  });
});

describe("P1-4 线C1 · wal_checkpoint", () => {
  it("apply 后 wal_checkpoint(TRUNCATE)：summary 带结果且 -wal 字节回落", async () => {
    // 灌入足够多的大行让 -wal 膨胀（超过自动 checkpoint 页数亦可，truncate 仍须归零 log）
    const body = "x".repeat(2048);
    const ins = db.sqlite!.prepare(
      "INSERT INTO notification_outbox (id, identity, channel, kind, title, body, status, created_at, delivered_at) VALUES (?,?,?,?,?,?,?,?,?)",
    );
    const tx = db.sqlite!.transaction(() => {
      for (let i = 0; i < 1500; i++) {
        ins.run(`wal-${i}`, "u1", "email", "k", "t", body, "delivered", olderThan(31), olderThan(31));
      }
    });
    tx();
    const walBefore = statSync(`${dbPath}-wal`).size;
    expect(walBefore).toBeGreaterThan(0);

    const fakeRun = { jobId: "test-wal", shouldStop: () => false } as never;
    await handleDataRetention(ctx, { mode: "rollup", apply: true }, fakeRun);

    const walAfter = statSync(`${dbPath}-wal`).size;
    expect(walAfter).toBeLessThan(walBefore);

    const evt = (await ctx.repo.raw(
      "SELECT meta FROM events WHERE kind = 'data_retention' ORDER BY created_at DESC LIMIT 1",
    ))[0] as { meta: string } | undefined;
    expect(evt).toBeDefined();
    const meta = JSON.parse(evt!.meta) as Record<string, unknown>;
    expect(meta.walCheckpoint).toMatchObject({ ok: true });
  });
});
