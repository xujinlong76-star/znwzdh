/**
 * /api/hub CSRF 路由级测试（R06，2026-12-05 安全审计 W3）。
 *
 * 结构复用 hub-session-fail-closed.test.ts 的真实本地中枢桩服务：
 * `guardedFetch` 是连接级钉 IP，`vi.stubGlobal('fetch')` 打不到连接层，
 * 故断言桩服务实际收到的请求（method/url/headers），而不是 mock。
 *
 * 注意模块实例一致性：测试与路由必须 import 同一份 `csrf-token` 模块，
 * 否则签发的 token 落在另一个进程内 Map 里、路由永远验不过。本文件用相对路径
 * `../src/lib/csrf-token`（与路由的 `@/lib/csrf-token` 在镜像运行后解析到同一文件）。
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  __clearCsrfTokens,
  issueCsrfToken,
} from "../src/lib/csrf-token";

type Session = { user?: { id?: string; email?: string | null; name?: string | null } } | null;

const mocks = vi.hoisted(() => ({
  readServerSession: vi.fn(),
  readGovernance: vi.fn(),
  verifyAdminSession: vi.fn(),
  hubSessionRevoked: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  verifyAdminSession: mocks.verifyAdminSession,
}));
vi.mock("@/lib/auth-server-session", () => ({
  readServerSession: mocks.readServerSession,
}));
vi.mock("../src/lib/session-governance", () => ({
  readRequestSessionGovernance: mocks.readGovernance,
}));
vi.mock("../src/lib/server/hub", () => ({
  hubSessionRevoked: mocks.hubSessionRevoked,
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ cookie: "authjs.session-token=test" }),
}));
vi.mock("next/cache", () => ({ revalidateTag: vi.fn() }));

type HubRoute = typeof import("../src/app/api/hub/[...path]/route");
let route: HubRoute;
let session: Session = null;
const savedEnv = new Map<string, string | undefined>();
const envKeys = ["NODE_ENV", "AUTH_SECRET", "NAVHUB_STORAGE_BASE_URL", "NAVHUB_IDENTITY_SECRET", "NAVHUB_TRUSTED_ORIGINS", "NAVHUB_SITE_URL"] as const;

interface CapturedRequest {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
}
let hubRequests: CapturedRequest[] = [];
let hubServer: Server | undefined;

function setEnv(key: string, value: string | undefined) {
  if (value === undefined) delete (process.env as Record<string, string | undefined>)[key];
  else (process.env as Record<string, string | undefined>)[key] = value;
}

function adminSession(): { ok: true; session: { user: { id: string } }; user: { id: string } } {
  return {
    ok: true as const,
    session: { user: { id: "admin-1" } },
    user: { id: "admin-1" },
  };
}

function postRequest(path: string, headers?: Record<string, string>) {
  return new NextRequest(`http://web.test/api/hub/${path}`, { method: "POST", headers });
}

function context(path: string[]) {
  return { params: Promise.resolve({ path }) };
}

beforeAll(async () => {
  hubServer = createServer((req: IncomingMessage, res: ServerResponse) => {
    hubRequests.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((resolve) => hubServer!.listen(0, "127.0.0.1", resolve));
  const port = (hubServer.address() as AddressInfo).port;

  for (const key of envKeys) {
    savedEnv.set(key, process.env[key]);
    setEnv(key, undefined);
  }
  setEnv("NODE_ENV", "test");
  setEnv("AUTH_SECRET", "s".repeat(40));
  setEnv("NAVHUB_STORAGE_BASE_URL", `http://127.0.0.1:${port}`);
  setEnv("NAVHUB_IDENTITY_SECRET", "i".repeat(40));
  route = await import("../src/app/api/hub/[...path]/route");
});

beforeEach(() => {
  session = null;
  hubRequests = [];
  __clearCsrfTokens();
  mocks.readServerSession.mockReset().mockImplementation(async () => session);
  mocks.verifyAdminSession.mockReset().mockResolvedValue({ ok: true });
  mocks.hubSessionRevoked.mockReset().mockResolvedValue(false);
  mocks.readGovernance.mockReset().mockResolvedValue({ sid: "oauth-sid", issuedAt: 123, passwordVersion: 1 });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(async () => {
  for (const [key, value] of savedEnv) setEnv(key, value);
  vi.resetModules();
  if (hubServer) {
    hubServer.closeAllConnections?.();
    await new Promise<void>((resolve) => hubServer!.close(() => resolve()));
    hubServer = undefined;
  }
});

describe("/api/hub 写请求 Origin 门禁（R06）", () => {
  it("跨站 Origin 的 POST 一律 403，不转发上游", async () => {
    const response = await route.POST(
      postRequest("favorites", { origin: "https://evil.example", "sec-fetch-site": "cross-site" }),
      context(["favorites"]),
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "CSRF_ORIGIN_REJECTED" });
    expect(hubRequests).toHaveLength(0);
  });

  it("同源 Origin 的 POST 正常转发", async () => {
    const response = await route.POST(
      postRequest("favorites", { origin: "http://web.test", "sec-fetch-site": "same-origin" }),
      context(["favorites"]),
    );

    expect(response.status).toBe(200);
    expect(hubRequests).toHaveLength(1);
    expect(hubRequests[0].method).toBe("POST");
    expect(hubRequests[0].url).toBe("/api/favorites");
  });

  it("无 Origin/Referer 的 POST 放行（非浏览器客户端：curl/服务端调用）", async () => {
    const response = await route.POST(postRequest("favorites"), context(["favorites"]));

    expect(response.status).toBe(200);
    expect(hubRequests).toHaveLength(1);
  });

  it("Sec-Fetch-Site: cross-site 的 POST 一律 403（即使 Origin 缺失）", async () => {
    const response = await route.POST(
      postRequest("favorites", { "sec-fetch-site": "cross-site" }),
      context(["favorites"]),
    );

    expect(response.status).toBe(403);
    expect(hubRequests).toHaveLength(0);
  });

  it("GET 不受 Origin 门禁影响（读方法不校验来源）", async () => {
    const response = await route.GET(
      new NextRequest("http://web.test/api/hub/collections", {
        method: "GET",
        headers: { origin: "https://evil.example" },
      }),
      context(["collections"]),
    );

    expect(response.status).toBe(200);
    expect(hubRequests).toHaveLength(1);
  });
});

describe("/api/hub 备份恢复一次性 token（R06）", () => {
  it("管理员会话无 token 时 403 CSRF_TOKEN_REQUIRED，不转发上游", async () => {
    mocks.verifyAdminSession.mockResolvedValue(adminSession());

    const response = await route.POST(
      postRequest("backup/restore", { origin: "http://web.test" }),
      context(["backup", "restore"]),
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "CSRF_TOKEN_REQUIRED" });
    expect(hubRequests).toHaveLength(0);
  });

  it("有效 token 放行一次，同一 token 重放时 403 CSRF_TOKEN_INVALID", async () => {
    mocks.verifyAdminSession.mockResolvedValue(adminSession());
    const token = issueCsrfToken("github:admin-1");
    const headers = { origin: "http://web.test", "x-csrf-token": token! };

    const first = await route.POST(postRequest("backup/restore", headers), context(["backup", "restore"]));
    expect(first.status).toBe(200);
    expect(hubRequests).toHaveLength(1);

    const replay = await route.POST(postRequest("backup/restore", headers), context(["backup", "restore"]));
    expect(replay.status).toBe(403);
    expect(await replay.json()).toMatchObject({ code: "CSRF_TOKEN_INVALID" });
    expect(hubRequests).toHaveLength(1);
  });

  it("绑定他人身份的 token 无效", async () => {
    mocks.verifyAdminSession.mockResolvedValue(adminSession());
    const token = issueCsrfToken("github:someone-else");

    const response = await route.POST(
      postRequest("backup/restore", { origin: "http://web.test", "x-csrf-token": token! }),
      context(["backup", "restore"]),
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "CSRF_TOKEN_INVALID" });
    expect(hubRequests).toHaveLength(0);
  });

  it("异步恢复路径同样要 token", async () => {
    mocks.verifyAdminSession.mockResolvedValue(adminSession());

    const response = await route.POST(
      postRequest("backup/restore/async", { origin: "http://web.test" }),
      context(["backup", "restore", "async"]),
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "CSRF_TOKEN_REQUIRED" });
    expect(hubRequests).toHaveLength(0);
  });

  it("普通写端点不要 token（登录会话写收藏也不叠加 token）", async () => {
    // 无 provider 时 canonicalUserId 默认 github，与 hub 路由的派生口径一致
    session = { user: { id: "oauth-user" } };

    const response = await route.POST(
      postRequest("favorites", { origin: "http://web.test" }),
      context(["favorites"]),
    );

    expect(response.status).toBe(200);
    expect(hubRequests).toHaveLength(1);
    expect(hubRequests[0].headers["x-navhub-user-id"]).toBe("github:oauth-user");
  });
});
