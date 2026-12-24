/**
 * better-auth 核心四表（从 schema.ts 拆出，文件行数棘轮真实拆分；表定义原样移动，
 * schema.ts 转出并组装 schema 对象，导出面不变）。
 */
import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";


/**
 * better-auth 1.7.29 核心四表（ADR-0012 P2）。
 *
 * 用复数/单数区分两套会话栈：本组四表是单数 user/session/account/verification，
 * 与上面的 users/sessions（next-auth JWT 栈）并存、互不干扰。字段与 driver.ts 的
 * DDL 及 migrate.ts 的 migrateBetterAuthTables 一一对应；供 apps 侧
 * drizzleAdapter({ schema: { user, session, account, verification }, provider: 'sqlite' })
 * 直接接线，避免 apps 再写一份漂移的 schema。
 *
 * 时间列用 integer('...', { mode: 'timestamp_ms' })：better-auth 官方生成器对
 * SQLite 的 date 字段就是该映射，读写走 Date 对象、库里存 epoch ms。
 */
export const baUser = sqliteTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("email_verified", { mode: "boolean" }).notNull().default(false),
  image: text("image"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  /** P2 段二补列：改密后旧会话失效锚点（搬迁时从复数 users.password_version 带过来） */
  passwordVersion: integer("password_version").notNull().default(0),
});
export const baSession = sqliteTable("session", {
  id: text("id").primaryKey(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  token: text("token").notNull().unique(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id").notNull().references(() => baUser.id, { onDelete: "cascade" }),
  /** P2 段二补列：设备吊销锚点（原 JWT 的 sid）与签发时刻（与 revoked_before 比对） */
  sid: text("sid"),
  issuedAt: integer("issued_at", { mode: "timestamp_ms" }),
}, (t) => [index("ba_session_user_id_idx").on(t.userId)]);
export const baAccount = sqliteTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id").notNull().references(() => baUser.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: integer("access_token_expires_at", { mode: "timestamp_ms" }),
  refreshTokenExpiresAt: integer("refresh_token_expires_at", { mode: "timestamp_ms" }),
  scope: text("scope"),
  password: text("password"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
}, (t) => [index("ba_account_user_id_idx").on(t.userId)]);
export const baVerification = sqliteTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
}, (t) => [index("ba_verification_identifier_idx").on(t.identifier)]);

/** better-auth drizzleAdapter 直接消费的 schema 子集（键名必须是官方模型名单数） */
export const betterAuthSchema = {
  user: baUser,
  session: baSession,
  account: baAccount,
  verification: baVerification,
};
