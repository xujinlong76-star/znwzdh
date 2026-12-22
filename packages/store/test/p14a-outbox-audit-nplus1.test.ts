import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import type { NotificationEmailSender } from "../src/repository/notifications.ts";

/**
 * P1-4 线A 守卫（先红后绿，R7）：
 *  1. outbox 邮件租约：双实例并发 relay 同一行只发一次；租约过期回收重发且
 *     idempotencyKey 相同（= outbox id）。
 *  2. 审计脱敏：audit() 落库 diff 不含明文 token；存量 scrub 先归档再改写。
 *  3. N+1 批量仓储：站点摘要 / 工作区 blob 批量取的查询数与行数无关。
 */
describe("P1-4A outbox 租约", () => {
  let dbA: Db;
  let dbB: Db;
  let repoA: Repository;
  let repoB: Repository;
  let dbPath: string;

  beforeAll(async () => {
    dbPath = join(mkdtempSync(join(tmpdir(), "p14a-")), "test.db");
    dbA = await openDb({ dialect: "sqlite", sqlitePath: dbPath });
    dbB = await openDb({ dialect: "sqlite", sqlitePath: dbPath });
    repoA = new Repository(dbA);
    repoB = new Repository(dbB);
  });

  afterAll(async () => {
    await dbA.close();
    await dbB.close();
  });

  async function seedUser(repo: Repository, email: string) {
    const result = await repo.createUserWithPassword(
      email.split("@")[0],
      email,
      "p14a-test-password",
    );
    if (!result.ok) throw new Error("seed user failed");
    return result.user.id;
  }

  it("双实例并发 relay：屏障发送器下同一行恰发一次", async () => {
    const userId = await seedUser(repoA, "lease1@example.com");
    await repoA.emitNotification({
      identity: userId,
      idempotencyKey: "lease-1",
      kind: "sync_failed",
      title: "并发测试",
      body: "body",
      channels: ["email"],
    });

    const calls: Array<{ to: string; idempotencyKey?: string }> = [];
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => { release = resolve; });
    let entered = 0;
    const sender: NotificationEmailSender = {
      send: async (input) => {
        calls.push({ to: input.to, idempotencyKey: (input as { idempotencyKey?: string }).idempotencyKey });
        entered++;
        if (entered === 1) await barrier; // 第一个发送卡住，给第二个实例领取窗口
        return { ok: true };
      },
    };

    const relayA = repoA.relayNotifications(50, sender);
    // 等 A 进入发送（已领取、未回写）后再启动 B
    while (entered === 0) await new Promise((r) => setTimeout(r, 5));
    const relayB = repoB.relayNotifications(50, sender);
    // 给 B 领取机会
    await new Promise((r) => setTimeout(r, 200));
    release();
    const [resA, resB] = await Promise.all([relayA, relayB]);

    expect(calls.length).toBe(1);
    expect(resA.delivered + resB.delivered).toBe(1);
    const row = (await repoA.raw(
      "SELECT status FROM notification_outbox WHERE channel = 'email' AND identity = ?", [userId],
    ))[0];
    expect(String(row.status)).toBe("delivered");
    // idempotencyKey 透传且等于 outbox id
    const idRow = (await repoA.raw(
      "SELECT id FROM notification_outbox WHERE channel = 'email' AND identity = ?", [userId],
    ))[0];
    expect(calls[0].idempotencyKey).toBe(String(idRow.id));
  });

  it("租约过期后可回收重发，idempotencyKey 不变", async () => {
    const userId = await seedUser(repoA, "lease2@example.com");
    await repoA.emitNotification({
      identity: userId,
      idempotencyKey: "lease-2",
      kind: "sync_failed",
      title: "租约回收",
      body: "body",
      channels: ["email"],
    });
    // 模拟实例领取后崩溃：手工写一个已过期的租约
    await repoA.run(
      "UPDATE notification_outbox SET locked_until = ?, claim_token = 'dead-instance' WHERE identity = ? AND channel = 'email'",
      [Date.now() - 1000, userId],
    );
    const keys: Array<string | undefined> = [];
    const sender: NotificationEmailSender = {
      send: async (input) => {
        keys.push((input as { idempotencyKey?: string }).idempotencyKey);
        return { ok: true };
      },
    };
    const result = await repoB.relayNotifications(50, sender);
    expect(result.delivered).toBe(1);
    const idRow = (await repoA.raw(
      "SELECT id, status, claim_token FROM notification_outbox WHERE channel = 'email' AND identity = ?", [userId],
    ))[0];
    expect(String(idRow.status)).toBe("delivered");
    expect(keys[0]).toBe(String(idRow.id));
  });

  it("未过期租约的行不被其他实例领取", async () => {
    const userId = await seedUser(repoA, "lease3@example.com");
    await repoA.emitNotification({
      identity: userId,
      idempotencyKey: "lease-3",
      kind: "sync_failed",
      title: "租约占用",
      body: "body",
      channels: ["email"],
    });
    await repoA.run(
      "UPDATE notification_outbox SET locked_until = ?, claim_token = 'live-instance' WHERE identity = ? AND channel = 'email'",
      [Date.now() + 60_000, userId],
    );
    let calls = 0;
    const sender: NotificationEmailSender = {
      send: async () => { calls++; return { ok: true }; },
    };
    const result = await repoB.relayNotifications(50, sender);
    expect(calls).toBe(0);
    expect(result.delivered).toBe(0);
  });
});

describe("P1-4A 审计脱敏", () => {
  let db: Db;
  let repo: Repository;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
  });

  afterAll(async () => {
    await db.close();
  });

  it("audit() 落库 diff 不含明文 token，保留 token=***", async () => {
    await repo.audit({
      actor: "admin",
      action: "plugin.tap.create",
      target: "tap-1",
      diff: {
        url: "https://example.com/feed?token=SECRET123&format=json",
        nested: { callback: "https://user:p4ss@example.com/hook?signature=SIG456" },
        path: "/api/admin/x?access_token=AT789&page=2",
        apiKey: "KEY-PLAIN",
        title: "正常标题",
      },
    });
    const row = (await repo.raw(
      "SELECT diff FROM audit_logs WHERE action = 'plugin.tap.create' ORDER BY id DESC LIMIT 1",
    ))[0];
    const diff = String(row.diff);
    expect(diff).not.toContain("SECRET123");
    expect(diff).not.toContain("SIG456");
    expect(diff).not.toContain("AT789");
    expect(diff).not.toContain("KEY-PLAIN");
    expect(diff).not.toContain("p4ss");
    expect(diff).toContain("token=***");
    expect(diff).toContain("access_token=***");
    expect(diff).toContain("format=json");
    expect(diff).toContain("正常标题");
  });

  it("diff 含 __proto__ 键时不改原型、不丢键（CodeQL remote-property-injection）", async () => {
    const diff = JSON.parse('{"__proto__":{"polluted":true},"constructor":"x","title":"正常"}') as unknown;
    await repo.audit({ actor: "admin", action: "proto.key", target: "t", diff });
    const row = (await repo.raw(
      "SELECT diff FROM audit_logs WHERE action = 'proto.key' ORDER BY id DESC LIMIT 1",
    ))[0];
    const stored = String(row.diff);
    expect(stored).toContain('"__proto__"');
    expect(stored).toContain('"polluted":true');
    expect(stored).toContain('"constructor":"x"');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("存量 scrub：dry-run 只计数，apply 先归档原 diff 再改写", async () => {
    // 绕过 audit() 直接写一行历史明文（模拟旧代码落库）
    await repo.run(
      "INSERT INTO audit_logs (actor, actor_kind, action, target, diff, ip, created_at) VALUES (?,?,?,?,?,?,?)",
      ["admin", "user", "legacy.tap", "tap-old",
        JSON.stringify({ url: "https://example.com/x?token=LEGACY-SECRET" }), null, Date.now()],
    );
    const scrub = (repo as unknown as {
      scrubAuditLogDiffs: (opts: {
        dryRun?: boolean;
        archive?: (entry: { id: number; diff: string }) => void;
      }) => Promise<{ scanned: number; changed: number }>;
    }).scrubAuditLogDiffs;
    expect(typeof scrub).toBe("function");

    const dry = await scrub.call(repo, { dryRun: true });
    expect(dry.changed).toBeGreaterThanOrEqual(1);
    let row = (await repo.raw(
      "SELECT diff FROM audit_logs WHERE action = 'legacy.tap' LIMIT 1",
    ))[0];
    expect(String(row.diff)).toContain("LEGACY-SECRET"); // dry-run 不改

    const archived: Array<{ id: number; diff: string }> = [];
    const applied = await scrub.call(repo, {
      archive: (entry) => { archived.push(entry); },
    });
    expect(applied.changed).toBeGreaterThanOrEqual(1);
    expect(archived.some((a) => a.diff.includes("LEGACY-SECRET"))).toBe(true);
    row = (await repo.raw(
      "SELECT diff FROM audit_logs WHERE action = 'legacy.tap' LIMIT 1",
    ))[0];
    expect(String(row.diff)).not.toContain("LEGACY-SECRET");
    expect(String(row.diff)).toContain("token=***");

    // apply 无归档回调必须拒绝（先导出归档再改）
    await expect(scrub.call(repo, {})).rejects.toThrow();
  });
});

describe("P1-4A N+1 批量仓储查询计数", () => {
  let db: Db;
  let repo: Repository;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
  });

  afterAll(async () => {
    await db.close();
  });

  function countQueries(): { count: () => number; restore: () => void } {
    let n = 0;
    const origRaw = repo.raw.bind(repo);
    const origRun = repo.run.bind(repo);
    (repo as unknown as { raw: typeof repo.raw }).raw = (async (...args: Parameters<typeof repo.raw>) => {
      n++;
      return origRaw(...args);
    }) as typeof repo.raw;
    (repo as unknown as { run: typeof repo.run }).run = (async (...args: Parameters<typeof repo.run>) => {
      n++;
      return origRun(...args);
    }) as typeof repo.run;
    return {
      count: () => n,
      restore: () => {
        (repo as unknown as { raw: typeof repo.raw }).raw = origRaw;
        (repo as unknown as { run: typeof repo.run }).run = origRun;
      },
    };
  }

  it("getSiteSummariesByIds：50 站 ≤3 查询，软删/别名语义保持", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 50; i++) {
      const site = await repo.createSite({
        title: `站${i}`,
        url: `https://s${i}.example.com/`,
        categoryId: "test", source: "test",
      } as never);
      ids.push(site.id);
    }
    // 一条软删、一 条别名（旧 id → 第 0 站）
    await repo.run("UPDATE sites SET deleted_at = ? WHERE id = ?", [Date.now(), ids[49]]);
    await repo.run(
      "CREATE TABLE IF NOT EXISTS site_id_aliases (old_site_id TEXT PRIMARY KEY, canonical_site_id TEXT NOT NULL)",
    ).catch(() => undefined);
    await repo.run(
      "INSERT INTO site_id_aliases (old_site_id, canonical_site_id, merged_at) VALUES (?, ?, ?) ON CONFLICT(old_site_id) DO NOTHING",
      ["old-id-0", ids[0], Date.now()],
    );

    const counter = countQueries();
    const getSummaries = (repo as unknown as {
      getSiteSummariesByIds: (ids: string[]) => Promise<Map<string, { title: string; url: string }>>;
    }).getSiteSummariesByIds;
    expect(typeof getSummaries).toBe("function");
    const map = await getSummaries.call(repo, [...ids, "old-id-0", "missing-id"]);
    const queries = counter.count();
    counter.restore();

    expect(queries).toBeLessThanOrEqual(3);
    expect(map.get(ids[0])?.title).toBe("站0");
    expect(map.has(ids[49])).toBe(false); // 软删 → 缺席（路由层 site=null）
    expect(map.get("old-id-0")?.title).toBe("站0"); // 别名兜底
    expect(map.has("missing-id")).toBe(false);
  });

  it("getWorkspaceBlobs：50 键 1 查询", async () => {
    const keys: string[] = [];
    for (let i = 0; i < 50; i++) {
      const key = `ws_members:u1:ws${i}`;
      keys.push(key);
      await repo.saveWorkspaceBlob(key, JSON.stringify([1, 2, 3]));
    }
    const counter = countQueries();
    const getBlobs = (repo as unknown as {
      getWorkspaceBlobs: (keys: string[]) => Promise<Map<string, { payload: string }>>;
    }).getWorkspaceBlobs;
    expect(typeof getBlobs).toBe("function");
    const map = await getBlobs.call(repo, [...keys, "ws_members:u1:missing"]);
    const queries = counter.count();
    counter.restore();
    expect(queries).toBeLessThanOrEqual(1);
    expect(map.size).toBe(50);
    expect(JSON.parse(map.get(keys[3])!.payload)).toEqual([1, 2, 3]);
  });

  it("batchSetSitesEnabled：存在性+批量更新 ≤4 查询，别名解析到 canonical", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 30; i++) {
      const site = await repo.createSite({
        title: `可见${i}`,
        url: `https://v${i}.example.com/`,
        categoryId: "test", source: "test",
      } as never);
      ids.push(site.id);
    }
    const counter = countQueries();
    const batchSet = (repo as unknown as {
      batchSetSitesEnabled: (ids: string[], enabled: boolean) => Promise<Set<string>>;
    }).batchSetSitesEnabled;
    expect(typeof batchSet).toBe("function");
    const resolved = await batchSet.call(repo, [...ids, "no-such-id"], false);
    const queries = counter.count();
    counter.restore();
    expect(queries).toBeLessThanOrEqual(4);
    expect(resolved.size).toBe(30);
    expect(resolved.has("no-such-id")).toBe(false);
    const row = (await repo.raw("SELECT enabled FROM sites WHERE id = ?", [ids[0]]))[0];
    expect(Number(row.enabled)).toBe(0);
  });
});
