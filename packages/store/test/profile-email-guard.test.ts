/**
 * 资料改邮箱守卫（fullscan-1211 F1）：资料路径此前绕过注册路径的保留域
 * 校验与 lowercase 归一——可绑 admin@navhub.local、可大小写双行、改邮箱
 * 不重置验证状态。守卫钉住三条：保留域拒绝、大小写变体算占用、改邮箱
 * 后 email_verified 归零且存小写。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";

describe("updateUserProfileInfo 邮箱校验（F1）", () => {
  let db: Db;
  let repo: Repository;
  let aliceId = "";
  let bobId = "";

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
    const a = await repo.createUserWithPassword("alice-f1", "alice-f1@example.com", "S3cret-Passw0rd!");
    const b = await repo.createUserWithPassword("bob-f1", "bob-f1@example.com", "S3cret-Passw0rd!");
    if (!a.ok || !b.ok) throw new Error("seed users failed");
    aliceId = a.user.id;
    bobId = b.user.id;
    // alice 先验证邮箱，改邮箱后应被重置
    await repo.run("UPDATE users SET email_verified = 1 WHERE id = ?", [aliceId]);
  });

  afterAll(async () => {
    await db.close();
  });

  it("保留域邮箱被拒绝（admin@navhub.local）", async () => {
    const r = await repo.updateUserProfileInfo(aliceId, { email: "admin@navhub.local" });
    expect(r.ok).toBe(false);
  });

  it("他人邮箱的大小写变体算占用", async () => {
    const r = await repo.updateUserProfileInfo(aliceId, { email: "BOB-F1@Example.COM" });
    expect(r).toEqual({ ok: false, reason: "email_taken" });
  });

  it("改邮箱存小写并重置验证状态", async () => {
    const r = await repo.updateUserProfileInfo(aliceId, { email: "Alice-New@Example.com" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.user.email).toBe("alice-new@example.com");
    expect(r.user.emailVerified).toBe(false);
    const row = (await repo.raw("SELECT email, email_verified FROM users WHERE id = ?", [aliceId]))[0];
    expect(String(row.email)).toBe("alice-new@example.com");
    expect(Number(row.email_verified)).toBe(0);
  });

  it("改回同邮箱（大小写不同）不算占用、验证状态不重置", async () => {
    await repo.run("UPDATE users SET email_verified = 1 WHERE id = ?", [aliceId]);
    const r = await repo.updateUserProfileInfo(aliceId, { email: "ALICE-NEW@example.com" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.user.emailVerified).toBe(true);
  });

  it("非法邮箱形状被拒绝", async () => {
    const r = await repo.updateUserProfileInfo(bobId, { email: "not-an-email" });
    expect(r.ok).toBe(false);
  });

  it("C2-F1 残余：credentials: 身份更新裸 UUID 注册行，不产生幻影行", async () => {
    const r = await repo.updateUserProfileInfo(`credentials:${bobId}`, { username: "bob-renamed" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.user.id).toBe(bobId);
    expect(r.user.username).toBe("bob-renamed");
    const phantom = (await repo.raw("SELECT id FROM users WHERE id = ? LIMIT 1", [`credentials:${bobId}`]))[0];
    expect(phantom).toBeUndefined();
  });

  it("C2-F1 残余：只存在于 better-auth user 表的邮箱也算占用", async () => {
    await repo.run(
      "INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES (?,?,?,?,?,?)",
      ["ba-only-1", "ba-only", "ba-only@example.com", 1, Date.now(), Date.now()],
    );
    const r = await repo.updateUserProfileInfo(aliceId, { email: "BA-Only@Example.com" });
    expect(r).toEqual({ ok: false, reason: "email_taken" });
  });
});
