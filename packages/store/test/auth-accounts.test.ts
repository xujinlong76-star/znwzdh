import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";
import { generateToken, hashToken } from "@navhub/core/password";
import { isValidEmailShape } from "../src/repository/users.ts";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

/**
 * 账号生命周期仓储测试（注册 / 邮箱验证 / 登录 / 找回密码）。
 *
 * 覆盖关键安全不变量：
 *  - 注册写入的是 scrypt 哈希，明文不落库；
 *  - 邮箱验证令牌一次性消费，重复使用失败；
 *  - 密码重置令牌一次性消费，且验证/重置用途隔离；
 *  - 登录对「用户不存在」与「密码错误」返回同一 null（防账号枚举）。
 */
describe("账号生命周期仓储", () => {
  let db: Db;
  let repo: Repository;

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
  });

  afterAll(async () => {
    await db.close();
  });

  it("注册创建用户，email_verified 默认 false，密码以哈希存储", async () => {
    const result = await repo.createUserWithPassword(
      "alice",
      "alice@example.com",
      "S3cret-Passw0rd!",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.user.emailVerified).toBe(false);
    expect(result.user.role).toBe("user");

    const row = (await repo.raw("SELECT password_hash, email_verified FROM users WHERE id = ?", [result.user.id]))[0];
    expect(String(row.password_hash)).toMatch(/^scrypt\$/);
    expect(String(row.password_hash)).not.toContain("S3cret");
    expect(Number(row.email_verified)).toBe(0);
  });

  it("注册返回值不携带凭据：逐字段公开对象，users 查询无整行读回（CodeQL 污点守卫）", async () => {
    const result = await repo.createUserWithPassword(
      "guarduser",
      "guarduser@example.com",
      "Guard-Passw0rd!",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // 返回值只能是 UserRecord 的公开字段集，逐项与插入值一致
    expect(Object.keys(result.user).sort()).toEqual(
      ["avatar", "email", "emailVerified", "id", "passwordVersion", "role", "source", "username"],
    );
    expect(result.user.username).toBe("guarduser");
    expect(result.user.email).toBe("guarduser@example.com");
    expect(result.user.avatar).toBeNull();
    expect(result.user.source).toBe("local");
    expect(result.user.passwordVersion).toBe(0);
    // 序列化结果不含库里的哈希、也不含明文口令
    const row = (await repo.raw("SELECT password_hash FROM users WHERE id = ?", [result.user.id]))[0];
    const serialized = JSON.stringify(result.user);
    expect(serialized).not.toContain(String(row.password_hash));
    expect(serialized).not.toContain("Guard-Passw0rd!");
    // 源码守卫：users.ts 不得再出现整行读回——含 password_hash 的行对象
    // 一旦喂给 rowToUser/返回值，CodeQL 密码污点就会沿返回值扩散到
    // emitNotification 的 identity（PR #574 第二轮告警的根因路径）。
    const usersSource = readFileSync(new URL("../src/repository/users.ts", import.meta.url), "utf8");
    expect(usersSource).not.toContain("SELECT * FROM users");
    // 源码守卫（第三轮）：createUserWithPassword/seedPrivilegedUser 必须保持
    // 分离参数签名。对象入参 {username,email,password} 时 CodeQL 按对象
    // 内容追踪污点，password 污染 input.username/email，返回值整体污染
    // 后 result.user.id 流进 emitNotification 的 identity 仍报告警——
    // 零读回也救不了（PR #574 第三轮根因）。分离参数下 password 只流向
    // validatePassword/hashPassword，与返回的 id/username/email 无数据流。
    expect(usersSource).not.toContain("input: { username: string; email: string; password: string }");
    expect(usersSource).toContain("usernameInput: string,\n  emailInput: string,\n  password: string,");
  });

  it("重复邮箱/用户名注册被拒", async () => {
    const dupEmail = await repo.createUserWithPassword(
      "bob",
      "alice@example.com",
      "S3cret-Passw0rd!",
    );
    expect(dupEmail.ok).toBe(false);
    if (dupEmail.ok) return;
    expect(dupEmail.reason).toBe("email_taken");

    const dupName = await repo.createUserWithPassword(
      "alice",
      "bob@example.com",
      "S3cret-Passw0rd!",
    );
    expect(dupName.ok).toBe(false);
    if (dupName.ok) return;
    expect(dupName.reason).toBe("username_taken");
  });

  it("保留用户名与系统域邮箱注册被拒（防特权冒领）", async () => {
    const adminUser = await repo.createUserWithPassword(
      "admin",
      "attacker@example.com",
      "S3cret-Passw0rd!",
    );
    expect(adminUser.ok).toBe(false);
    if (!adminUser.ok) expect(adminUser.reason).toBe("username_taken");

    const reservedDomain = await repo.createUserWithPassword(
      "attacker",
      "admin@navhub.local",
      "S3cret-Passw0rd!",
    );
    expect(reservedDomain.ok).toBe(false);
    if (!reservedDomain.ok) expect(reservedDomain.reason).toBe("invalid_email");
  });

  it("弱密码被拒", async () => {
    const weak = await repo.createUserWithPassword(
      "weak",
      "weak@example.com",
      "123",
    );
    expect(weak.ok).toBe(false);
    if (weak.ok) return;
    expect(weak.reason).toBe("invalid_password");
  });

  it("登录：正确口令通过，错误口令与不存在用户都返回 null", async () => {
    const user = await repo.createUserWithPassword(
      "carol",
      "carol@example.com",
      "S3cret-Passw0rd!",
    );
    expect(user.ok).toBe(true);
    if (!user.ok) return;

    const ok = await repo.verifyUserPassword("carol@example.com", "S3cret-Passw0rd!");
    expect(ok?.id).toBe(user.user.id);
    expect(ok?.passwordVersion).toBe(0);

    const wrong = await repo.verifyUserPassword("carol@example.com", "wrong-password");
    expect(wrong).toBeNull();

    const missing = await repo.verifyUserPassword("nobody@example.com", "whatever");
    expect(missing).toBeNull();
  });

  it("邮箱验证令牌一次性消费：首次成功，重复使用失败", async () => {
    const user = await repo.createUserWithPassword(
      "dave",
      "dave@example.com",
      "S3cret-Passw0rd!",
    );
    expect(user.ok).toBe(true);
    if (!user.ok) return;

    const token = generateToken(32);
    await repo.createAuthToken({
      userId: user.user.id,
      purpose: "email_verification",
      tokenHash: hashToken(token),
      expiresAt: Date.now() + 3_600_000,
    });

    const first = await repo.consumeAuthToken({
      userId: user.user.id,
      purpose: "email_verification",
      tokenHash: hashToken(token),
    });
    expect(first).toBe(true);
    expect(await repo.setUserEmailVerified(user.user.id)).toBe(true);

    const after = await repo.getUser(user.user.id);
    expect(after?.emailVerified).toBe(true);

    // 重放：同一令牌第二次消费必须失败
    const replay = await repo.consumeAuthToken({
      userId: user.user.id,
      purpose: "email_verification",
      tokenHash: hashToken(token),
    });
    expect(replay).toBe(false);
  });

  it("用途隔离：邮箱验证令牌不能当密码重置用", async () => {
    const user = await repo.createUserWithPassword(
      "erin",
      "erin@example.com",
      "S3cret-Passw0rd!",
    );
    expect(user.ok).toBe(true);
    if (!user.ok) return;

    const token = generateToken(32);
    await repo.createAuthToken({
      userId: user.user.id,
      purpose: "email_verification",
      tokenHash: hashToken(token),
      expiresAt: Date.now() + 3_600_000,
    });

    // 用 email_verification 的令牌去重置密码 → 必须失败（purpose 不匹配）
    const cross = await repo.consumeAuthToken({
      userId: user.user.id,
      purpose: "password_reset",
      tokenHash: hashToken(token),
    });
    expect(cross).toBe(false);
  });

  it("过期令牌不可用", async () => {
    const user = await repo.createUserWithPassword(
      "frank",
      "frank@example.com",
      "S3cret-Passw0rd!",
    );
    expect(user.ok).toBe(true);
    if (!user.ok) return;

    const token = generateToken(32);
    await repo.createAuthToken({
      userId: user.user.id,
      purpose: "password_reset",
      tokenHash: hashToken(token),
      expiresAt: Date.now() - 1, // 已过期
    });
    const consumed = await repo.consumeAuthToken({
      userId: user.user.id,
      purpose: "password_reset",
      tokenHash: hashToken(token),
    });
    expect(consumed).toBe(false);
  });

  it("重置密码后新口令可登录、旧口令失效，旧登录版本快照同步失效", async () => {
    const user = await repo.createUserWithPassword(
      "grace",
      "grace@example.com",
      "OldPassw0rd!",
    );
    expect(user.ok).toBe(true);
    if (!user.ok) return;

    const staleLogin = await repo.verifyUserPassword("grace@example.com", "OldPassw0rd!");
    expect(staleLogin?.passwordVersion).toBe(0);
    const canonical = "credentials:" + user.user.id;
    const staleSid = createHash("sha256").update("stale-login-before-reset").digest("hex");

    const token = generateToken(32);
    await repo.createAuthToken({
      userId: user.user.id,
      purpose: "password_reset",
      tokenHash: hashToken(token),
      expiresAt: Date.now() + 3_600_000,
    });
    const consumed = await repo.consumeAuthToken({
      userId: user.user.id,
      purpose: "password_reset",
      tokenHash: hashToken(token),
    });
    expect(consumed).toBe(true);

    expect(await repo.updateUserPassword(user.user.id, "NewPassw0rd!")).toBe(true);
    const freshLogin = await repo.verifyUserPassword("grace@example.com", "NewPassw0rd!");
    expect(freshLogin?.passwordVersion).toBe(1);
    expect(await repo.verifyUserPassword("grace@example.com", "OldPassw0rd!")).toBeNull();

    // 模拟旧密码已在重置前验完，但旧登录结果现在才去建立会话。
    expect(await repo.isSessionRevoked(staleSid, canonical, Date.now() + 1000, staleLogin?.passwordVersion)).toBe(true);
    const freshSid = createHash("sha256").update("fresh-login-after-reset").digest("hex");
    await repo.upsertSessionActivity({
      token: freshSid,
      userId: canonical,
      expiresAt: Date.now() + 86_400_000,
    });
    expect(await repo.isSessionRevoked(freshSid, canonical, Date.now() + 1000, freshLogin?.passwordVersion)).toBe(false);
  });

  it("better-auth 单数表用户：吊销核对回退单数表比对 password_version（DS1204-D）", async () => {
    // ADR-0012 后新注册用户只在单数 user 表，复数 users 无行；
    // 修复前 findUserByIdentity 查不到人 → 任何带 passwordVersion 的会话恒判吊销。
    const now = Date.now();
    db.sqlite!
      .prepare("INSERT INTO user (id,name,email,email_verified,created_at,updated_at,password_version) VALUES (?,?,?,?,?,?,?)")
      .run("baUser1", "BA", "ba@example.com", 0, now, now, 2);
    const sid = createHash("sha256").update("ba-session").digest("hex");
    expect(await repo.isSessionRevoked(sid, "credentials:baUser1", now, 2)).toBe(false);
    expect(await repo.isSessionRevoked(sid, "credentials:baUser1", now, 1)).toBe(true);
    expect(await repo.isSessionRevoked(sid, "credentials:missing", now, 0)).toBe(true);
  });

  it("按 id 查邮箱：无邮箱用户返回 null", async () => {
    const user = await repo.createUserWithPassword(
      "noemail",
      "noemail@example.com",
      "S3cret-Passw0rd!",
    );
    expect(user.ok).toBe(true);
    if (!user.ok) return;
    expect(await repo.findUserEmailById(user.user.id)).toBe("noemail@example.com");
    expect(await repo.findUserEmailById("does-not-exist")).toBeNull();
  });
});

describe("邮箱线性校验与旧正则等价（PR #574 CodeQL 第四轮）", () => {
  // 旧实现 oracle：/^[^\s@]+@[^\s@]+\.[^\s@]+$/（多项式回溯 ReDoS，已退役）
  const OLD_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  it("合法/非法清单与旧正则零不一致（含对抗串与边界形态）", () => {
    const cases = [
      "alice@example.com", "a@b.co", "a@b.c", "a@b..c", "a@.b.c",
      "a@b.c.", "a@.b", "a@b.", "a@.bc", "a@b", "a@@b.c", "a@b@c.d",
      "@b.c", "a@", "a@b.c d", "a b@c.d", "a@b.c\t", "a@b.c\n",
      "!@!.", "!@!..!", "a@..", "a@...", "a@b..", "x@y.zz",
      "first.last+tag@sub.domain.example", "a@b.c\u00a0", "a\u3000@b.c",
      "", "a", "ab@cd.ef", "a@b-c.d_e", "a@1.2", "a@b.1",
      "ü@b.c", "a@ü.c", "a@b.c\ufeff", "a@b.c ", " a@b.c", "a@b.c\r\n",
      // 对抗串（CodeQL 报告形态）：新实现线性，旧正则在此长度仍可作 oracle
      "!@!." + "!.".repeat(100),
      "!@!." + "!.".repeat(100) + "x",
    ];
    for (const c of cases) {
      expect(isValidEmailShape(c), JSON.stringify(c)).toBe(OLD_EMAIL_RE.test(c));
    }
  });

  it("对抗串耗时线性：254 上限内与超长输入均快速返回", () => {
    const withinCap = "!@!." + "!.".repeat(120); // 244 字符
    const started = performance.now();
    expect(isValidEmailShape(withinCap)).toBe(OLD_EMAIL_RE.test(withinCap));
    expect(performance.now() - started).toBeLessThan(100);
    const huge = "!@!." + "!.".repeat(50_000);
    const started2 = performance.now();
    expect(isValidEmailShape(huge)).toBe(false);
    expect(performance.now() - started2).toBeLessThan(100);
  });

  it("源码守卫：users.ts 不得回归多项式邮箱正则", () => {
    const usersSource = readFileSync(new URL("../src/repository/users.ts", import.meta.url), "utf8");
    expect(usersSource).not.toContain("EMAIL_RE");
    expect(usersSource).toContain("export function isValidEmailShape");
  });
});
