import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/driver.ts";
import { Repository } from "../src/repository.ts";

/**
 * /me 概览身份解析回归（2026-12-11 公网实测）：
 * 管理员以 credentials:<uuid> 身份登录后，GET /api/me 返回 user:null，
 * /me 把已登录用户显示成「未绑定邮箱」。根因：getUserCenterOverview 用
 * repo.getUser(canonical) 直查 id/username，而 users.id 存裸 UUID、
 * canonical 是 credentials:<uuid>，直查恒扑空。必须走别名感知查找。
 */
describe("用户中心概览：credentials 身份必须解析到用户行", () => {
  let db: Db;
  let repo: Repository;
  const uuid = "fc6f2bc7-2016-487c-a7a6-997940e78859";

  beforeAll(async () => {
    db = await openDb({ dialect: "sqlite", sqlitePath: ":memory:" });
    repo = new Repository(db);
    await repo.run(
      "INSERT INTO users (id, username, password_hash, role, created_at, email, source, email_verified, password_version) VALUES (?,?,?,?,?,?,?,?,?)",
      [uuid, "admin58q8", "scrypt$test", "admin", Date.now(), "admin@58q8.com", "e2e-seed", 1, 0],
    );
  });

  afterAll(async () => {
    await db.close?.();
  });

  it("credentials:<uuid> 身份返回用户（含邮箱与管理员角色）", async () => {
    const overview = await repo.getUserCenterOverview(`credentials:${uuid}`);
    expect(overview.user).not.toBeNull();
    expect(overview.user?.email).toBe("admin@58q8.com");
    expect(overview.user?.username).toBe("admin58q8");
    expect(overview.user?.role).toBe("admin");
  });

  it("裸 UUID 身份同样返回用户", async () => {
    const overview = await repo.getUserCenterOverview(uuid);
    expect(overview.user?.email).toBe("admin@58q8.com");
  });

  it("匿名身份仍返回 user:null（契约不变）", async () => {
    const overview = await repo.getUserCenterOverview("anon-00000000-0000-0000-0000-000000000000");
    expect(overview.user).toBeNull();
  });
});
