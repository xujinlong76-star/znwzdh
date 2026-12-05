/**
 * 工作区预设空间 RBAC 回归测试（R89，2026-12-05 第二轮安全审计 W2）。
 *
 * 旧行为：`resolveWorkspaceMeta` 对预设空间直接返回写死的角色
 *（`ws-personal` 恒 owner、`ws-team-shared` 恒 maintainer），不查成员表——
 * 任意调用方在两个预设空间上都是 owner / maintainer。
 *
 * 新行为（选 (b) 路线，见修复笔记）：角色改由调用方自己的成员名册显式解析；
 * 名册里有调用方记录时以记录为准，无记录时回落到预设占位角色（展示用，
 * 不构成共享空间里的真实授权依据）；`DEFAULT_MEMBERS` 演示名单永不参与匹配。
 *
 * 名册直接经 `ctx.repo.saveWorkspaceBlob` 种植（键格式与 `membersKey` 一致：
 * `ws_members:<canonical 身份>:<空间 id>`；测试环境无别名映射，canonical
 * 身份即 `x-navhub-user-id` header 原值）。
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
  dir = mkdtempSync(join(tmpdir(), "navhub-workspaces-preset-rbac-r89-"));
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

const H = (userId: string) => ({ "x-navhub-user-id": userId });

function membersKey(identity: string, wsId: string): string {
  return `ws_members:${identity}:${wsId}`;
}

async function plantRoster(identity: string, wsId: string, members: Array<Record<string, unknown>>) {
  await ctx.repo.saveWorkspaceBlob(membersKey(identity, wsId), JSON.stringify(members));
}

function member(userId: string, username: string, role: string) {
  return { userId, username, role, joinedAt: 1760000000000 };
}

describe("R89 预设空间 RBAC：成员名册显式解析", () => {
  it("名册里是 viewer 的调用方：POST/DELETE 成员一律 403", async () => {
    const identity = "usr-r89-viewer";
    await plantRoster(identity, "ws-team-shared", [
      member(identity, "ViewerUser", "viewer"),
      member("usr-target-1", "TargetMember", "member"),
    ]);

    const addRes = await app.inject({
      method: "POST",
      url: "/api/workspaces/ws-team-shared/members",
      headers: H(identity),
      payload: { username: "Intruder", role: "member" },
    });
    expect(addRes.statusCode).toBe(403);

    const removeRes = await app.inject({
      method: "DELETE",
      url: "/api/workspaces/ws-team-shared/members/usr-target-1",
      headers: H(identity),
    });
    expect(removeRes.statusCode).toBe(403);
  });

  it("名册里是 member 的调用方：POST 成员 403（member 无 manage_members）", async () => {
    const identity = "usr-r89-member";
    await plantRoster(identity, "ws-team-shared", [member(identity, "MemberUser", "member")]);

    const addRes = await app.inject({
      method: "POST",
      url: "/api/workspaces/ws-team-shared/members",
      headers: H(identity),
      payload: { username: "Intruder", role: "member" },
    });
    expect(addRes.statusCode).toBe(403);
  });

  it("名册里是 maintainer 的调用方：POST 成员 200（名册角色为准）", async () => {
    const identity = "usr-r89-maintainer";
    await plantRoster(identity, "ws-team-shared", [member(identity, "MaintainerUser", "maintainer")]);

    const addRes = await app.inject({
      method: "POST",
      url: "/api/workspaces/ws-team-shared/members",
      headers: H(identity),
      payload: { username: "NewMember", role: "member" },
    });
    expect(addRes.statusCode).toBe(200);
    const added = addRes.json().members.find((m: { username: string }) => m.username === "NewMember");
    expect(added).toBeDefined();
    expect(added.role).toBe("member");
  });

  it("名册里是 viewer 的调用方：GET 成员权限矩阵不再谎称可管理成员", async () => {
    const identity = "usr-r89-viewer-get";
    await plantRoster(identity, "ws-team-shared", [member(identity, "ViewerUser", "viewer")]);

    const res = await app.inject({
      method: "GET",
      url: "/api/workspaces/ws-team-shared/members",
      headers: H(identity),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().permissions.canManageMembers).toBe(false);
    expect(res.json().permissions.canEditSites).toBe(false);
  });

  it("个人空间：调用方本人仍为 owner（名册给出，非写死值），POST 成员 200", async () => {
    const identity = "usr-r89-personal";

    const addRes = await app.inject({
      method: "POST",
      url: "/api/workspaces/ws-personal/members",
      headers: H(identity),
      payload: { username: "Pal", role: "member" },
    });
    expect(addRes.statusCode).toBe(200);
    const added = addRes.json().members.find((m: { username: string }) => m.username === "Pal");
    expect(added).toBeDefined();
  });

  it("无已存名册的新调用方：团队空间仍走预设占位 maintainer（既有调用方行为保留）", async () => {
    // 该用例锁定本次选 (b) 路线的 trade-off：预设团队空间没有共享成员表，
    // 新调用方在其按身份隔离的私有副本里仍可管理；跨用户影响为零（只写自己的
    // 名册 blob）。若未来建成真共享成员表，本用例须改为 403。
    const identity = "usr-r89-fresh";

    const addRes = await app.inject({
      method: "POST",
      url: "/api/workspaces/ws-team-shared/members",
      headers: H(identity),
      payload: { username: "FreshMember", role: "member" },
    });
    expect(addRes.statusCode).toBe(200);
    const added = addRes.json().members.find((m: { username: string }) => m.username === "FreshMember");
    expect(added).toBeDefined();
  });

  it("演示名单里的虚构 userId 不能冒充真实成员：usr-admin 不因演示名单得 owner", async () => {
    // DEFAULT_MEMBERS 含 userId "usr-admin" 的 owner 记录；若解析时误拿演示名单
    // 做匹配，冒用该身份的调用方会直接拿到 owner。正确行为：演示名单不参与
    // 匹配，该调用方走预设占位 maintainer——能加普通成员，但授 owner 须被拒。
    const identity = "usr-admin";

    const grantRes = await app.inject({
      method: "POST",
      url: "/api/workspaces/ws-team-shared/members",
      headers: H(identity),
      payload: { username: "FakeOwner", role: "owner" },
    });
    expect(grantRes.statusCode).toBe(403);
  });
});
