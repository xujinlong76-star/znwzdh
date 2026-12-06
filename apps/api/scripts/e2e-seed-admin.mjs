#!/usr/bin/env node
/**
 * E2E 专用：在空库里播一条本地管理员（credential 账号），供 admin-* spec 登录。
 *
 * 为什么要这个脚本（2026-12-05）：
 *   better-auth 迁过来之后，`/auth/signin` 的「以管理员身份一键进入」走的是
 *   `signInWithPassword({ identifier:'admin', password:'' })`，而服务端 verify 桥
 *   （apps/api/src/auth-better.ts）对空口令直接 `return { ok:false }`；同时全仓
 *   没有任何播种管理员的地方——E2E 库每轮重置后 `user`/`account` 是空的。
 *   两条同时成立 → 这条免密通道在 dev 与 CI 下都不可能通（admin-token 6 个实例
 *   每次尝试烧 32s、共 576s，是 E2E 墙钟里最大的一块）。
 *
 * 做法：用 better-auth 自己的 hashPassword 生成口令哈希，往 better-auth 核心四表
 *   里的 user + account 各写一行。产品代码零改动；这个脚本只被 e2e/global-setup.ts
 *   调用，且必须放在 apps/api/ 下才能解析到 better-auth（仓库是严格 pnpm 布局）。
 *
 * 幂等：ON CONFLICT 更新口令，重复跑不会报「已存在」。
 */
import { DatabaseSync } from 'node:sqlite';
import { hashPassword } from 'better-auth/crypto';

const dbPath = process.env.NAVHUB_E2E_DB_PATH;
if (!dbPath) {
  console.error('[e2e-seed-admin] 缺 NAVHUB_E2E_DB_PATH');
  process.exit(1);
}

const userId = process.env.E2E_ADMIN_ID || 'admin';
const email = (process.env.E2E_ADMIN_EMAIL || 'admin@navhub.local').toLowerCase();
const password = process.env.E2E_ADMIN_PASSWORD || 'navhub-e2e-admin-pass';

const db = new DatabaseSync(dbPath);
db.exec('PRAGMA busy_timeout = 10000');

const hasUser = db
  .prepare(`select name from sqlite_master where type='table' and name in ('user','account')`)
  .all();

if (hasUser.length < 2) {
  db.close();
  // 迁移还没跑（API 未起完）或库被换掉了——直接失败，别造半张表。
  console.error(`[e2e-seed-admin] better-auth 表缺失（已有：${hasUser.map((r) => r.name).join(',') || '无'}）`);
  process.exit(1);
}

const now = Date.now();
const hash = await hashPassword(password);

db.prepare(
  `INSERT INTO "user" (id, name, email, email_verified, image, created_at, updated_at, password_version)
   VALUES (?,?,?,?,?,?,?,?)
   ON CONFLICT(id) DO UPDATE SET
     name = excluded.name,
     email = excluded.email,
     email_verified = excluded.email_verified,
     updated_at = excluded.updated_at`,
).run(userId, 'admin', email, 1, null, now, now, 0);

db.prepare(
  `INSERT INTO account (id, account_id, provider_id, user_id, password, created_at, updated_at)
   VALUES (?,?,?,?,?,?,?)
   ON CONFLICT(id) DO UPDATE SET
     password = excluded.password,
     updated_at = excluded.updated_at`,
).run(`e2e-credential:${userId}`, userId, 'credential', userId, hash, now, now);

/**
 * 兼容表 users（legacy）：会话吊销核对（repo.isSessionRevoked）只认这张表。
 * 不补这一行，登录能成功、页面能打开，但所有受保护 API 一律 401：
 *   findUserByIdentity('credentials:admin') 找不到用户 → 当作已吊销。
 * password_hash 用同一个 better-auth 哈希（不存在第二套口令）。
 */
const hasLegacyUsers = db
  .prepare(`select name from sqlite_master where type='table' and name = 'users'`)
  .all().length > 0;
if (hasLegacyUsers) {
  db.prepare(
    `INSERT INTO users (id, username, password_hash, role, email, source, email_verified, password_version, created_at)
     VALUES (?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET
       username = excluded.username,
       password_hash = excluded.password_hash,
       email = excluded.email`,
  ).run(userId, 'admin', hash, 'admin', email, 'local', 1, 0, now);
}

const rows = db.prepare(`select id, email from "user" where id = ?`).all(userId);
db.close();
console.log(`[e2e-seed-admin] 已播种 ${JSON.stringify(rows)}（口令哈希长度 ${hash.length}）`);
