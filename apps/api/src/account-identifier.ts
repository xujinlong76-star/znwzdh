import type { AppContext } from "./context.ts";

/** 仅在服务端解析账号，不作为公开的用户名查询接口。 */
export async function resolveAccountIdentifier(
  repo: AppContext["repo"],
  raw: string,
): Promise<{ email: string; userId?: string } | null> {
  const identifier = raw.trim();
  if (!identifier || identifier.includes("\0")) return null;
  if (identifier.includes("@")) return { email: identifier.toLowerCase() };
  if (identifier.toLowerCase() === "admin") return { email: "admin@navhub.local" };

  // 注册按原大小写写 users_username_idx。保留未投影的行参与计数：旧库若有
  // 重名、空邮箱或投影串号，不能凭 LIMIT 1 选一个账号交给 better-auth。
  const rows = await repo.raw(
    'SELECT u.id, u.email, b.email AS auth_email FROM users u LEFT JOIN "user" b ON b.id = u.id WHERE u.username = ? LIMIT 2',
    [identifier],
  );
  const row = rows[0];
  if (rows.length !== 1 || typeof row?.email !== "string" || !row.email) return null;
  const email = row.email.trim().toLowerCase();
  if (!email || row.auth_email !== email) return null;
  return { email, userId: String(row.id) };
}
