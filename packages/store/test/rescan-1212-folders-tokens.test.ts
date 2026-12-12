/**
 * 复扫新发现守卫（2026-12-12）：
 * 3. 收藏夹改名查同名去重；并发双建/双改同名只成一个（事务串行化，
 *    等效唯一约束——不加表达式唯一索引，避免存量重名夹让启动迁移崩）。
 * 6. 重发冷却+令牌轮换原子化：并发双发只有一个 rotated，冷却期内不轮换，
 *    冷却后轮换且旧令牌作废。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { rotateAuthToken } from "../src/repository/auth-tokens.ts";

const hash = (plain: string) => createHash("sha256").update(plain).digest("hex");

describe("复扫 1212：收藏夹同名 + 令牌轮换原子化", () => {
  let db: Db;
  let repo: Repository;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
  });
  afterAll(async () => {
    await db.close();
  });

  it("改名撞已有同名（大小写/空白不敏感）→ name_taken 且原名不变", async () => {
    const user = "rescan-folder-rename";
    const a = await repo.createFavoriteFolder(user, "工作");
    const b = await repo.createFavoriteFolder(user, "生活");
    const r = await repo.updateFavoriteFolder(user, b.id, { name: " 工作 " });
    expect(r).toEqual({ ok: false, reason: "name_taken" });
    const folders = await repo.listFavoriteFolders(user);
    expect(folders.find((f) => f.id === b.id)?.name).toBe("生活");
    expect(folders.find((f) => f.id === a.id)?.name).toBe("工作");
  });

  it("改名成自己的现名 / 改成新名照常成功；只改 sort 不受同名检查影响", async () => {
    const user = "rescan-folder-rename-ok";
    const a = await repo.createFavoriteFolder(user, "甲");
    await repo.createFavoriteFolder(user, "乙");
    expect((await repo.updateFavoriteFolder(user, a.id, { name: "甲" })).ok).toBe(true);
    expect((await repo.updateFavoriteFolder(user, a.id, { name: "丙" })).ok).toBe(true);
    expect((await repo.updateFavoriteFolder(user, a.id, { sort: 9 })).ok).toBe(true);
  });

  it("不同用户的同名夹互不影响", async () => {
    const a = await repo.createFavoriteFolder("rescan-folder-u1", "同名");
    const b = await repo.createFavoriteFolder("rescan-folder-u2", "别的");
    expect((await repo.updateFavoriteFolder("rescan-folder-u2", b.id, { name: "同名" })).ok).toBe(true);
    expect(a.id).not.toBe(b.id);
  });

  it("并发双建同名只落一个夹", async () => {
    const user = "rescan-folder-concurrent-create";
    const [x, y] = await Promise.all([
      repo.createFavoriteFolder(user, "并发夹"),
      repo.createFavoriteFolder(user, "并发夹"),
    ]);
    expect(x.id).toBe(y.id);
    expect(await repo.listFavoriteFolders(user)).toHaveLength(1);
  });

  it("并发双改同名只有一个成功", async () => {
    const user = "rescan-folder-concurrent-rename";
    const a = await repo.createFavoriteFolder(user, "一");
    const b = await repo.createFavoriteFolder(user, "二");
    const results = await Promise.all([
      repo.updateFavoriteFolder(user, a.id, { name: "目标" }),
      repo.updateFavoriteFolder(user, b.id, { name: "目标" }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok && r.reason === "name_taken")).toHaveLength(1);
    const names = (await repo.listFavoriteFolders(user)).map((f) => f.name);
    expect(names.filter((n) => n === "目标")).toHaveLength(1);
  });

  it("令牌轮换：无活跃令牌时 rotated，冷却期内不轮换，冷却后轮换并作废旧令牌", async () => {
    const user = "rescan-token-user";
    const t0 = 1_800_000_000_000;
    const first = await rotateAuthToken(repo, {
      userId: user, purpose: "email_verification",
      tokenHash: hash("tok-1"), expiresAt: t0 + 86_400_000, cooldownMs: 60_000, now: t0,
    });
    expect(first.rotated).toBe(true);

    const inCooldown = await rotateAuthToken(repo, {
      userId: user, purpose: "email_verification",
      tokenHash: hash("tok-2"), expiresAt: t0 + 86_400_000, cooldownMs: 60_000, now: t0 + 30_000,
    });
    expect(inCooldown.rotated).toBe(false);
    // 冷却期内旧令牌仍可用、新令牌没有落库
    expect(await repo.hasActiveAuthToken(user, "email_verification", t0 + 30_000)).toBe(true);
    const rowsInCooldown = await repo.raw(
      "SELECT token_hash FROM auth_tokens WHERE user_id = ? AND purpose = 'email_verification'",
      [user],
    );
    expect(rowsInCooldown.map((r) => String(r.token_hash))).toEqual([hash("tok-1")]);

    const after = await rotateAuthToken(repo, {
      userId: user, purpose: "email_verification",
      tokenHash: hash("tok-3"), expiresAt: t0 + 86_400_000, cooldownMs: 60_000, now: t0 + 61_000,
    });
    expect(after.rotated).toBe(true);
    // 旧链接作废、新链接可消费
    expect(await repo.consumeAuthToken({ userId: user, purpose: "email_verification", tokenHash: hash("tok-1"), now: t0 + 62_000 })).toBe(false);
    expect(await repo.consumeAuthToken({ userId: user, purpose: "email_verification", tokenHash: hash("tok-3"), now: t0 + 62_000 })).toBe(true);
  });

  it("并发双发只有一个 rotated（防双发邮件）", async () => {
    const user = "rescan-token-concurrent";
    const t0 = 1_800_000_100_000;
    const results = await Promise.all([
      rotateAuthToken(repo, {
        userId: user, purpose: "password_reset",
        tokenHash: hash("race-a"), expiresAt: t0 + 3_600_000, cooldownMs: 60_000, now: t0,
      }),
      rotateAuthToken(repo, {
        userId: user, purpose: "password_reset",
        tokenHash: hash("race-b"), expiresAt: t0 + 3_600_000, cooldownMs: 60_000, now: t0,
      }),
    ]);
    expect(results.filter((r) => r.rotated)).toHaveLength(1);
    const active = await repo.raw(
      "SELECT token_hash FROM auth_tokens WHERE user_id = ? AND purpose = 'password_reset' AND consumed_at IS NULL",
      [user],
    );
    expect(active).toHaveLength(1);
  });

  it("purpose 隔离：验证令牌冷却不挡重置令牌", async () => {
    const user = "rescan-token-purpose";
    const t0 = 1_800_000_200_000;
    await rotateAuthToken(repo, {
      userId: user, purpose: "email_verification",
      tokenHash: hash("pv-1"), expiresAt: t0 + 86_400_000, cooldownMs: 60_000, now: t0,
    });
    const reset = await rotateAuthToken(repo, {
      userId: user, purpose: "password_reset",
      tokenHash: hash("pr-1"), expiresAt: t0 + 3_600_000, cooldownMs: 60_000, now: t0 + 1_000,
    });
    expect(reset.rotated).toBe(true);
  });
});
