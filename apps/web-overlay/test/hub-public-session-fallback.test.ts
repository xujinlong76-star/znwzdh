import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
/** 会话形状（P2 后不依赖 next-auth 类型） */
type Session = { user?: { id?: string; email?: string | null; name?: string | null } } | null;
import { NextRequest } from "next/server";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * 同 hub-session-fail-closed.test.ts：ssrf-guard 重写为 node:http + pinnedLookup 之后，
 * `vi.stubGlobal('fetch')` 打不到连接层，改用真实本地中枢桩服务断言上游实际收到的请求。
 */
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
// P2 后治理字段来自 HTTP 端点（session-governance），不再解 JWE cookie
vi.mock("@/lib/session-governance", () => ({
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
const envKeys = ["NODE_ENV", "AUTH_SECRET", "NAVHUB_STORAGE_BASE_URL", "NAVHUB_IDENTITY_SECRET"] as const;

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

function loggedInSession(): Session {
  return {
    user: { id: "oauth-user", name: "OAuth User", provider: "github" },
    sessionSid: "oauth-sid",
    sessionIssuedAt: 123,
    expires: new Date(Date.now() + 60_000).toISOString(),
  } as Session;
}

function request(path: string, headers?: Record<string, string>) {
  return new NextRequest("http://web.test/api/hub/" + path, { method: "GET", headers });
}

function context(path: string[]) {
  return { params: Promise.resolve({ path }) };
}

beforeAll(async () => {
  // 先起桩服务拿端口，再固化 NAVHUB_STORAGE_BASE_URL（路由 import 时就读走）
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

describe("/api/hub public 路由会话降级", () => {
  it("会话缺少 sid 时仍返回公共合集，不带登录身份", async () => {
    session = loggedInSession();
    delete (session as Session & { sessionSid?: string }).sessionSid;
    mocks.readGovernance.mockResolvedValue({});

    const response = await route.GET(request("collections"), context(["collections"]));

    expect(response.status).toBe(200);
    // 真实建连到了桩服务：只有一条请求，且没有注入任何登录身份头
    expect(hubRequests).toHaveLength(1);
    expect(hubRequests[0].url).toBe("/api/collections");
    expect(hubRequests[0].headers["x-navhub-user-id"]).toBeUndefined();
  });

  it("会话被吊销时搜索历史降级为匿名身份", async () => {
    session = loggedInSession();
    mocks.hubSessionRevoked.mockResolvedValue(true);

    const response = await route.GET(
      request("search-history?limit=8", { "x-navhub-anon-id": "anon-public12" }),
      context(["search-history"]),
    );

    expect(response.status).toBe(200);
    expect(hubRequests).toHaveLength(1);
    expect(hubRequests[0].url).toBe("/api/search-history?limit=8");
    expect(hubRequests[0].headers["x-navhub-anon-id"]).toBe("anon-public12");
    expect(hubRequests[0].headers["x-navhub-user-id"]).toBeUndefined();
  });

  it("管理面会话被吊销时仍然 401，不降级放行", async () => {
    session = loggedInSession();
    mocks.hubSessionRevoked.mockResolvedValue(true);

    const response = await route.GET(request("admin/audit"), context(["admin", "audit"]));

    expect(response.status).toBe(401);
    // 桩服务零请求：拒绝发生在转发之前，不是「转发了但上游拒」
    expect(hubRequests).toHaveLength(0);
  });
});
