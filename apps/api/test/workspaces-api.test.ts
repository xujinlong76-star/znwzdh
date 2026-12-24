/**
 * 多租户团队空间与 RBAC 权限 API 测试
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-workspaces-api-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "workspaces.db"),
    embedding: { enabled: false, cacheDir: join(dir, "models") },
    fetch: {
      timeoutMs: 2000,
      maxBytes: 262144,
      maxRedirects: 2,
      allowPrivateNetworks: false,
      userAgent: "NavHubTest/0.1",
    },
    corsOrigins: ["*"],
  });
  ctx = await createContext(config);
  app = await buildServer(ctx);
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("多租户工作空间与细粒度 RBAC 体系 API", () => {
  const H_USER = { "x-navhub-user-id": "usr-test-owner" };

  it("GET /api/workspaces 只返回个人预设空间（无虚构团队预设，C2-F6）", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/workspaces",
      headers: H_USER,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(Array.isArray(body.items)).toBe(true);

    const personal = body.items.find((w: any) => w.type === "personal");
    expect(personal).toBeDefined();
    expect(personal.isDefault).toBe(true);
    expect(personal.role).toBe("owner");

    // 旧版对所有人发放的虚构「团队空间」预设已下线
    expect(body.items.find((w: any) => w.id === "ws-team-shared")).toBeUndefined();
  });

  it("POST /api/workspaces 创建新团队空间并落库与审计", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers: H_USER,
      payload: {
        name: "技术研发协同中心",
        slug: "tech-rnd",
        description: "研发团队专属架构演进与文档导航",
        type: "team",
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.workspace.name).toBe("技术研发协同中心");
    expect(body.workspace.slug).toBe("tech-rnd");
    expect(body.workspace.role).toBe("owner");

    // 重新获取列表确认已持久化
    const listRes = await app.inject({
      method: "GET",
      url: "/api/workspaces",
      headers: H_USER,
    });
    const listBody = listRes.json();
    const created = listBody.items.find((w: any) => w.slug === "tech-rnd");
    expect(created).toBeDefined();
    expect(created.name).toBe("技术研发协同中心");
  });

  it("成员管理绑定真实账号并真实共享（C2-F6）", async () => {
    // 建真实成员账号
    const member = await ctx.repo.createUserWithPassword("qa-member", "qa-member@example.com", "S3cret-Passw0rd!");
    if (!member.ok) throw new Error("seed member failed");
    const memberId = member.user.id;
    const H_MEMBER = { "x-navhub-user-id": memberId };

    // 取上一用例创建的团队空间
    const listRes = await app.inject({ method: "GET", url: "/api/workspaces", headers: H_USER });
    const ws = listRes.json().items.find((w: any) => w.slug === "tech-rnd");
    expect(ws).toBeDefined();
    const wsId = ws.id as string;

    // 名册只有真实 owner，无虚构成员
    const membersRes = await app.inject({ method: "GET", url: `/api/workspaces/${wsId}/members`, headers: H_USER });
    expect(membersRes.statusCode).toBe(200);
    const membersBody = membersRes.json();
    expect(membersBody.members).toHaveLength(1);
    expect(membersBody.members[0].role).toBe("owner");
    expect(membersBody.permissions.canManageMembers).toBe(true);

    // 未注册用户不得加入（不再生成虚构成员）
    const ghostRes = await app.inject({
      method: "POST",
      url: `/api/workspaces/${wsId}/members`,
      headers: H_USER,
      payload: { username: "ghost-not-registered", role: "member" },
    });
    expect(ghostRes.statusCode).toBe(400);

    // 添加真实成员
    const addRes = await app.inject({
      method: "POST",
      url: `/api/workspaces/${wsId}/members`,
      headers: H_USER,
      payload: { username: "qa-member", role: "member" },
    });
    expect(addRes.statusCode).toBe(200);
    const added = addRes.json().members.find((m: any) => m.userId === memberId);
    expect(added).toBeDefined();
    expect(added.role).toBe("member");

    // 成员在自己的列表里看到共享空间
    const memberList = await app.inject({ method: "GET", url: "/api/workspaces", headers: H_MEMBER });
    const shared = memberList.json().items.find((w: any) => w.id === wsId);
    expect(shared).toBeDefined();
    expect(shared.role).toBe("member");

    // 更新角色为 maintainer
    const updateRes = await app.inject({
      method: "POST",
      url: `/api/workspaces/${wsId}/members`,
      headers: H_USER,
      payload: { username: "qa-member", role: "maintainer" },
    });
    expect(updateRes.statusCode).toBe(200);
    expect(updateRes.json().members.find((m: any) => m.userId === memberId).role).toBe("maintainer");

    // 保护 owner
    const ownerId = membersBody.members[0].userId as string;
    const removeOwnerRes = await app.inject({
      method: "DELETE",
      url: `/api/workspaces/${wsId}/members/${ownerId}`,
      headers: H_USER,
    });
    expect(removeOwnerRes.statusCode).toBe(400);

    // 移除成员后其列表不再有该空间
    const removeRes = await app.inject({
      method: "DELETE",
      url: `/api/workspaces/${wsId}/members/${memberId}`,
      headers: H_USER,
    });
    expect(removeRes.statusCode).toBe(200);
    expect(removeRes.json().members.find((m: any) => m.userId === memberId)).toBeUndefined();
    const afterList = await app.inject({ method: "GET", url: "/api/workspaces", headers: H_MEMBER });
    expect(afterList.json().items.find((w: any) => w.id === wsId)).toBeUndefined();
  });

  it("个人空间不支持成员管理", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/workspaces/ws-personal/members",
      headers: H_USER,
      payload: { username: "qa-member", role: "member" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("成员接口拒绝匿名与非空间成员（自定义空间 IDOR 防护）", async () => {
    const createRes = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers: H_USER,
      payload: { name: "Private Lab", slug: "private-lab", type: "team" },
    });
    expect(createRes.statusCode).toBe(201);
    const wsId = createRes.json().workspace.id as string;

    const anonymous = await app.inject({
      method: "GET",
      url: `/api/workspaces/${wsId}/members`,
    });
    expect(anonymous.statusCode).toBe(401);

    const other = { "x-navhub-user-id": "usr-test-other" };
    const readOther = await app.inject({
      method: "GET",
      url: `/api/workspaces/${wsId}/members`,
      headers: other,
    });
    expect(readOther.statusCode).toBe(404);

    const addOther = await app.inject({
      method: "POST",
      url: `/api/workspaces/${wsId}/members`,
      headers: other,
      payload: { username: "Intruder", role: "owner" },
    });
    expect(addOther.statusCode).toBe(404);

    const removeOther = await app.inject({
      method: "DELETE",
      url: `/api/workspaces/${wsId}/members/usr-member-1`,
      headers: other,
    });
    expect(removeOther.statusCode).toBe(404);
  });

  it("成员角色变更不能触碰 Owner，maintainer 不能授予 Owner", async () => {
    // 真实 owner 账号建空间
    const owner = await ctx.repo.createUserWithPassword("ws-owner", "ws-owner@example.com", "S3cret-Passw0rd!");
    const mate = await ctx.repo.createUserWithPassword("ws-mate", "ws-mate@example.com", "S3cret-Passw0rd!");
    if (!owner.ok || !mate.ok) throw new Error("seed users failed");
    const H_OWNER = { "x-navhub-user-id": owner.user.id };
    const H_MATE = { "x-navhub-user-id": mate.user.id };
    const created = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers: H_OWNER,
      payload: { name: "Owner Guard", slug: "owner-guard", type: "team" },
    });
    expect(created.statusCode).toBe(201);
    const wsId = created.json().workspace.id as string;

    // 降级 Owner 被拒
    const demote = await app.inject({
      method: "POST",
      url: `/api/workspaces/${wsId}/members`,
      headers: H_OWNER,
      payload: { username: "ws-owner", role: "viewer" },
    });
    expect(demote.statusCode).toBe(403);

    // maintainer 不能授予 Owner
    const addMate = await app.inject({
      method: "POST",
      url: `/api/workspaces/${wsId}/members`,
      headers: H_OWNER,
      payload: { username: "ws-mate", role: "maintainer" },
    });
    expect(addMate.statusCode).toBe(200);
    const grant = await app.inject({
      method: "POST",
      url: `/api/workspaces/${wsId}/members`,
      headers: H_MATE,
      payload: { username: "qa-member", role: "owner" },
    });
    expect(grant.statusCode).toBe(403);
  });

  it("默认个人空间使用短名「个人空间」且默认仅 1 位所有者（不混入团队示例成员）", async () => {
    const listRes = await app.inject({
      method: "GET",
      url: "/api/workspaces",
      headers: H_USER,
    });
    expect(listRes.statusCode).toBe(200);
    const items = listRes.json().items as Array<Record<string, any>>;
    const personal = items.find((w) => w.id === "ws-personal");
    expect(personal?.name).toBe("个人空间");
    expect(personal?.memberCount).toBe(1);
    expect(items.find((w) => w.id === "ws-team-shared")).toBeUndefined();

    const membersRes = await app.inject({
      method: "GET",
      url: "/api/workspaces/ws-personal/members",
      headers: H_USER,
    });
    expect(membersRes.statusCode).toBe(200);
    const members = membersRes.json().members as Array<{ userId: string; role: string }>;
    expect(members).toHaveLength(1);
    expect(members[0]?.userId).toBe("usr-test-owner");
    expect(members[0]?.role).toBe("owner");
  });

  it("并发添加两个成员时不会覆盖彼此的名册更新", async () => {
    const a = await ctx.repo.createUserWithPassword("conc-a", "conc-a@example.com", "S3cret-Passw0rd!");
    const b = await ctx.repo.createUserWithPassword("conc-b", "conc-b@example.com", "S3cret-Passw0rd!");
    if (!a.ok || !b.ok) throw new Error("seed users failed");
    const listRes = await app.inject({ method: "GET", url: "/api/workspaces", headers: H_USER });
    const wsId = listRes.json().items.find((w: any) => w.slug === "tech-rnd").id as string;
    const add = (username: string) => app.inject({
      method: "POST",
      url: `/api/workspaces/${wsId}/members`,
      headers: H_USER,
      payload: { username, role: "member" },
    });
    const results = await Promise.all([add("conc-a"), add("conc-b")]);
    expect(results.map((result) => result.statusCode)).toEqual([200, 200]);

    const listed = await app.inject({
      method: "GET",
      url: `/api/workspaces/${wsId}/members`,
      headers: H_USER,
    });
    expect(listed.statusCode).toBe(200);
    const names = (listed.json().members as Array<{ username: string }>).map((member) => member.username);
    expect(names).toContain("conc-a");
    expect(names).toContain("conc-b");
  });

  it("PATCH /api/workspaces/:id 与 DELETE /api/workspaces/:id 支持重命名与删除自定义空间并拦截默认空间及跨用户越权", async () => {
    const createdRes = await app.inject({
      method: "POST",
      url: "/api/workspaces",
      headers: H_USER,
      payload: { name: "实验导航", type: "team" },
    });
    expect(createdRes.statusCode).toBe(201);
    const wsId = createdRes.json().workspace.id as string;

    const patchRes = await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${wsId}`,
      headers: H_USER,
      payload: { name: "研发导航台", description: "架构与工程文档集合" },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().workspace.name).toBe("研发导航台");
    expect(patchRes.json().workspace.description).toBe("架构与工程文档集合");

    const patchDefault = await app.inject({
      method: "PATCH",
      url: "/api/workspaces/ws-personal",
      headers: H_USER,
      payload: { name: "改名测试" },
    });
    expect(patchDefault.statusCode).toBe(400);

    const other = { "x-navhub-user-id": "usr-test-other" };
    const patchOther = await app.inject({
      method: "PATCH",
      url: `/api/workspaces/${wsId}`,
      headers: other,
      payload: { name: "越权改名" },
    });
    expect(patchOther.statusCode).toBe(404);

    const delDefault = await app.inject({
      method: "DELETE",
      url: "/api/workspaces/ws-personal",
      headers: H_USER,
    });
    expect(delDefault.statusCode).toBe(400);

    const delOther = await app.inject({
      method: "DELETE",
      url: `/api/workspaces/${wsId}`,
      headers: other,
    });
    expect(delOther.statusCode).toBe(404);

    const delRes = await app.inject({
      method: "DELETE",
      url: `/api/workspaces/${wsId}`,
      headers: H_USER,
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().deletedId).toBe(wsId);

    const listAfter = await app.inject({
      method: "GET",
      url: "/api/workspaces",
      headers: H_USER,
    });
    expect((listAfter.json().items as Array<{ id: string }>).some((w) => w.id === wsId)).toBe(false);
  });
});
