/**
 * 存量永久令牌回填（2026-12-14，A 线 P1-2 尾巴）：
 * expires_at=NULL 且未吊销 → 迁移时点 + 宽限期（默认 90 天）；
 * 已有过期点/已吊销不碰；宽限天数钳制 [7,365]。
 */
import { afterEach, describe, expect, it } from "vitest";
import { openDb } from "../src/driver.ts";
import {
  legacyTokenExpiryAt,
  resolveLegacyTokenGraceDays,
} from "../src/migrations/legacy-token-expiry.ts";
import { BUILTIN_MIGRATIONS, runVersionedMigrations } from "../src/migrations/schema-migrations.ts";

const VERSION = "20261214_legacy_token_expiry_backfill";
const DAY = 86_400_000;

afterEach(() => {
  delete process.env.NAVHUB_LEGACY_TOKEN_GRACE_DAYS;
});

describe("宽限期解析", () => {
  it("默认 90 天，env 覆盖并钳制 [7,365]，非法回落 90", () => {
    expect(resolveLegacyTokenGraceDays({})).toBe(90);
    expect(resolveLegacyTokenGraceDays({ NAVHUB_LEGACY_TOKEN_GRACE_DAYS: "30" })).toBe(30);
    expect(resolveLegacyTokenGraceDays({ NAVHUB_LEGACY_TOKEN_GRACE_DAYS: "1" })).toBe(7);
    expect(resolveLegacyTokenGraceDays({ NAVHUB_LEGACY_TOKEN_GRACE_DAYS: "9999" })).toBe(365);
    expect(resolveLegacyTokenGraceDays({ NAVHUB_LEGACY_TOKEN_GRACE_DAYS: "abc" })).toBe(90);
    expect(legacyTokenExpiryAt(1_000, {})).toBe(1_000 + 90 * DAY);
  });
});

describe("回填迁移", () => {
  it("只回填未吊销的 NULL 过期令牌，幂等", async () => {
    const db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    try {
      const mig = BUILTIN_MIGRATIONS.find((m) => m.version === VERSION);
      expect(mig).toBeDefined();
      const now = Date.now();
      const insert = db.sqlite!.prepare(
        "INSERT INTO api_tokens (id, name, token_hash, scopes, expires_at, created_at, revoked_at) VALUES (?, ?, ?, 'read', ?, ?, ?)",
      );
      insert.run("legacy-perm", "存量永久", "h1", null, now - 400 * DAY, null);
      insert.run("legacy-revoked", "已吊销永久", "h2", null, now - 400 * DAY, now - DAY);
      insert.run("has-expiry", "已有过期", "h3", now + 10 * DAY, now - DAY, null);
      // 模拟存量库：本迁移未记账
      db.sqlite!.prepare("DELETE FROM _schema_migrations WHERE version = ?").run(VERSION);

      const before = Date.now();
      const first = await runVersionedMigrations(db, { migrations: [mig!] });
      const after = Date.now();
      expect(first.applied).toEqual([VERSION]);

      const row = (id: string) =>
        db.sqlite!.prepare("SELECT expires_at, revoked_at FROM api_tokens WHERE id = ?").get(id) as {
          expires_at: number | null;
          revoked_at: number | null;
        };
      const perm = row("legacy-perm");
      expect(perm.expires_at).not.toBeNull();
      expect(perm.expires_at!).toBeGreaterThanOrEqual(before + 90 * DAY);
      expect(perm.expires_at!).toBeLessThanOrEqual(after + 90 * DAY);
      expect(row("legacy-revoked").expires_at).toBeNull();
      expect(row("has-expiry").expires_at).toBe(now + 10 * DAY);

      const second = await runVersionedMigrations(db, { migrations: [mig!] });
      expect(second.applied).toEqual([]);
      expect(second.skipped).toEqual([VERSION]);
      expect(row("legacy-perm").expires_at).toBe(perm.expires_at);
    } finally {
      await db.close();
    }
  });
});
