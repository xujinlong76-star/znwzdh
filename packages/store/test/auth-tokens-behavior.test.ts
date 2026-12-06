import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import {
  createAuthToken,
  consumeAuthToken,
  hasActiveAuthToken,
  pruneAuthTokens,
  type AuthTokenPurpose,
} from "../src/repository/auth-tokens.ts";

/**
 * 认证令牌仓储行为守卫：直接对 packages/store/src/repository/auth-tokens.ts
 * 的四个导出函数做行为断言（不是源码文本快照）。
 *
 * 覆盖不变量：只存入参 sha256、原子一次性消费、purpose 隔离、过期拒绝、
 * 重新发送节流、按 expires_at 清理（P1-4 线C1 口径）。变异实现任意一行都应让对应用例变红。
 */
describe("auth-tokens 行为守卫", () => {
  let db: Db;
  let repo: Repository;

  const hash = (plain: string) => createHash("sha256").update(plain).digest("hex");

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
    // openDb 的 migrate 路径通常已建表；此处幂等兜底，保证独立单文件可跑。
    await repo.run(
      "CREATE TABLE IF NOT EXISTS auth_tokens (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, " +
        "purpose TEXT NOT NULL, token_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, " +
        "consumed_at INTEGER, created_at INTEGER NOT NULL)",
    );
  });

  afterAll(async () => {
    await db.close();
  });

  async function row(id: string) {
    return (await repo.raw("SELECT * FROM auth_tokens WHERE id = ?", [id]))[0] as
      | { user_id: string; purpose: string; token_hash: string; expires_at: number; consumed_at: number | null; created_at: number }
      | undefined;
  }

  it("createAuthToken 落库的 token_hash 就是入参 sha256，且列不串位", async () => {
    const plain = "plain-token-create-guard";
    const h = hash(plain);
    const id = await createAuthToken(repo, {
      userId: "user-create-guard",
      purpose: "email_verification",
      tokenHash: h,
      expiresAt: 9_000_000,
    });
    const r = await row(id);
    expect(r).toBeDefined();
    expect(r!.token_hash).toBe(h);
    expect(r!.token_hash).not.toBe(plain);
    expect(r!.user_id).toBe("user-create-guard");
    expect(r!.purpose).toBe("email_verification");
    expect(r!.expires_at).toBe(9_000_000);
    expect(r!.consumed_at).toBeNull();
  });

  it("consumeAuthToken 原子一次性消费：首次 true 并写 consumed_at，重放 false", async () => {
    const h = hash("plain-token-replay");
    await createAuthToken(repo, {
      userId: "user-replay",
      purpose: "password_reset",
      tokenHash: h,
      expiresAt: 9_000_000,
    });
    const at = 1_000_000;
    expect(await consumeAuthToken(repo, { userId: "user-replay", purpose: "password_reset", tokenHash: h, now: at })).toBe(true);
    const consumed = (await repo.raw("SELECT consumed_at FROM auth_tokens WHERE token_hash = ?", [h]))[0];
    expect(Number(consumed.consumed_at)).toBe(at);
    // 重放必须失败（改坏 consumed_at IS NULL 门控后这里会变红）
    expect(await consumeAuthToken(repo, { userId: "user-replay", purpose: "password_reset", tokenHash: h, now: at + 1 })).toBe(false);
  });

  it("purpose 隔离：邮箱验证令牌不能当重置令牌消费", async () => {
    const h = hash("plain-token-purpose");
    await createAuthToken(repo, {
      userId: "user-purpose",
      purpose: "email_verification",
      tokenHash: h,
      expiresAt: 9_000_000,
    });
    const cross = await consumeAuthToken(repo, { userId: "user-purpose", purpose: "password_reset", tokenHash: h, now: 1000 });
    expect(cross).toBe(false);
    // 原用途仍可消费，证明行没被误改
    expect(await consumeAuthToken(repo, { userId: "user-purpose", purpose: "email_verification", tokenHash: h, now: 1001 })).toBe(true);
  });

  it("过期令牌不可消费；hasActiveAuthToken 对未消费/已消费/过期分别返回 true/false/false", async () => {
    const hActive = hash("plain-token-active");
    const hExpired = hash("plain-token-expired");
    await createAuthToken(repo, { userId: "u-active", purpose: "email_verification", tokenHash: hActive, expiresAt: 2000 });
    await createAuthToken(repo, { userId: "u-expired", purpose: "email_verification", tokenHash: hExpired, expiresAt: 1000 });

    expect(await hasActiveAuthToken(repo, "u-active", "email_verification", 1500)).toBe(true);
    expect(await hasActiveAuthToken(repo, "u-expired", "email_verification", 1500)).toBe(false);
    expect(await consumeAuthToken(repo, { userId: "u-expired", purpose: "email_verification", tokenHash: hExpired, now: 1500 })).toBe(false);

    expect(await consumeAuthToken(repo, { userId: "u-active", purpose: "email_verification", tokenHash: hActive, now: 1500 })).toBe(true);
    expect(await hasActiveAuthToken(repo, "u-active", "email_verification", 1500)).toBe(false);
  });

  // P1-4 线C1 口径修正（recon-p14 §6）：prune 按 expires_at 判过期，
  // 不再按 created_at——旧断言按 created_at 区分两行，会把「创建久但未过期」
  // 的令牌误清。此处按新行为改写：区分维度换成 expires_at，并加一行
  // 「创建久但未过期」证明不误清。断言意图（只删应删行+返回删除数）不变。
  it("pruneAuthTokens 只删 expires_at < before 的行，并返回删除数", async () => {
    const before = 1_700_000_000_000;
    const expiredId = "prune-expired";
    const freshId = "prune-fresh";
    const activeOldCreatedId = "prune-active-old-created";
    await repo.run(
      "INSERT INTO auth_tokens (id,user_id,purpose,token_hash,expires_at,consumed_at,created_at) VALUES (?,?,?,?,?,NULL,?)",
      [expiredId, "u-prune", "password_reset", hash("expired"), before - 1000, before - 1000],
    );
    await repo.run(
      "INSERT INTO auth_tokens (id,user_id,purpose,token_hash,expires_at,consumed_at,created_at) VALUES (?,?,?,?,?,NULL,?)",
      [freshId, "u-prune", "password_reset", hash("fresh"), before + 1000, before - 1000],
    );
    await repo.run(
      "INSERT INTO auth_tokens (id,user_id,purpose,token_hash,expires_at,consumed_at,created_at) VALUES (?,?,?,?,?,NULL,?)",
      [activeOldCreatedId, "u-prune", "password_reset", hash("active"), before + 86_400_000, before - 86_400_000],
    );
    // 同文件前序用例种了 expires_at=9_000_000（1970）的行，expires_at 口径下
    // 它们同样应被清——删除数按全表口径核对（先数应删集合，再断言 prune 返回同数），
    // 行级断言仍逐行验本用例三行。
    const expected = Number(
      ((await repo.raw("SELECT COUNT(*) AS c FROM auth_tokens WHERE expires_at < ?", [before]))[0] as { c: number }).c,
    );
    expect(expected).toBeGreaterThanOrEqual(1);
    expect(await pruneAuthTokens(repo, before)).toBe(expected);
    expect(await row(expiredId)).toBeUndefined();
    expect(await row(freshId)).toBeDefined();
    expect(await row(activeOldCreatedId)).toBeDefined();
  });
});
