/**
 * /api/me/* 敏感写操作 CSRF 路由级测试（R06 收尾，2026-12-05 安全审计 W3b）。
 *
 * 覆盖：POST /api/me/tokens（建个人令牌）、DELETE /api/me/tokens/:id（吊销令牌）、
 * DELETE /api/me（注销账号）、DELETE /api/me/sessions/:id（踢出设备）。
 * 结构复用 hub-csrf.test.ts 的真实本地中枢桩服务：断言桩服务实际收到的请求，
 * 而不是 mock；无 token / 复用 token 时桩服务必须收到 0 个新增请求。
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

type Session = { user?: { id?: string; provider?: string; email?: string | null; name?: string | null; image?: string | null } } | null;

const mocks = vi.hoisted(() => ({
  readServerSession: vi.fn(),
  readGovernance: vi.fn(),
}));

vi.mock("@/lib/auth-server-session", () => ({
  readServerSession: mocks.readServerSession,
}));
vi.mock("../src/lib/session-governance", () => ({
  readRequestSessionGovernance: mocks.readGovernance,
}));

type MeRoute = typeof import("../src/app/api/me/[[...path]]/route");
let route: MeRoute;
let session: Session = null;
const savedEnv = new Map<string, string | undefined>();
const envKeys = [
  "NODE_ENV",
  "NAVHUB_STORAGE_BASE_URL",
  "NAVHUB_IDENTITY_SECRET",
  "NAVHUB_ADMIN_TOKEN",
  "NAVHUB_BOOTSTRAP_TOKEN",
  "NAVHUB_STORAGE_TOKEN",
  "NAVHUB_TRUSTED_ORIGINS",
  "NAVHUB_SITE_URL",
] as const;

interface CapturedRequest {
  method: string;
  url: string;
}
let hubRequests: CapturedRequest[] = [];
let hubServer: Server | undefined;

function setEnv(key: string, value: string | undefined) {
  if (value === undefined) delete (process.env as Record<string, string | undefined>)[key];
  else (process.env as Record<string, string | undefined>)[key] = value;
}

function request(
  method: string,
  path: string,
  options?: { headers?: Record<string, string>; body?: string },
) {
  return new NextRequest(`http://web.test/api/me${path}`, {
    method,
    headers: options?.headers,
    body: options?.body,
  });
}

function context(path?: string[]) {
  return { params: Promise.resolve(path === undefined ? {} : { path }) };
}

beforeAll(async () => {
  hubServer = createServer((req: IncomingMessage, res: ServerResponse) => {
    // P0-3：/api/me/* 每次先做一次会话吊销核对；它是路由内部的网守请求，
    // 不是被测业务请求，不记入 hubRequests，否则每条断言都会多算一条。
    if (req.method === "POST" && req.url === "/api/me/sessions/check") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ revoked: false }));
      return;
    }
    hubRequests.push({ method: req.method ?? "", url: req.url ?? "" });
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
  setEnv("NAVHUB_STORAGE_BASE_URL", `http://127.0.0.1:${port}`);
  route = await import("../src/app/api/me/[[...path]]/route");
});

beforeEach(() => {
  session = { user: { id: "user-1", provider: "github", email: null, name: null, image: null } };
  hubRequests = [];
  __clearCsrfTokens();
  mocks.readServerSession.mockReset().mockImplementation(async () => session);
  // 有 sid：通过会话吊销核对，只测 CSRF 门禁本身。
  mocks.readGovernance.mockReset().mockResolvedValue({ sid: "sid-123" });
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
  }
});

describe("POST /api/me/tokens CSRF", () => {
  it("无 token 返回 403 CSRF_TOKEN_REQUIRED，上游 0 请求", async () => {
    const response = await route.POST(
      request("POST", "/tokens", {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Raycast", permission: "read" }),
      }),
      context(["tokens"]),
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "CSRF_TOKEN_REQUIRED" });
    expect(hubRequests).toHaveLength(0);
  });

  it("有效 token 放行：上游收到 1 个 POST /api/me/tokens", async () => {
    const token = issueCsrfToken("github:user-1");

    const response = await route.POST(
      request("POST", "/tokens", {
        headers: { "content-type": "application/json", "x-csrf-token": token! },
        body: JSON.stringify({ name: "Raycast", permission: "read" }),
      }),
      context(["tokens"]),
    );

    expect(response.status).toBe(200);
    expect(hubRequests).toHaveLength(1);
    expect(hubRequests[0]).toEqual({ method: "POST", url: "/api/me/tokens" });
  });

  it("同一 token 复用返回 403 CSRF_TOKEN_INVALID，上游不再新增请求", async () => {
    const token = issueCsrfToken("github:user-1");
    const headers = { "content-type": "application/json", "x-csrf-token": token! };
    const body = JSON.stringify({ name: "Raycast", permission: "read" });

    expect((await route.POST(request("POST", "/tokens", { headers, body }), context(["tokens"]))).status).toBe(200);
    const replay = await route.POST(request("POST", "/tokens", { headers, body }), context(["tokens"]));
    expect(replay.status).toBe(403);
    expect(await replay.json()).toMatchObject({ code: "CSRF_TOKEN_INVALID" });
    expect(hubRequests).toHaveLength(1);
  });

  it("错身份 token 返回 403 CSRF_TOKEN_INVALID，上游 0 请求", async () => {
    const token = issueCsrfToken("github:other-user");

    const response = await route.POST(
      request("POST", "/tokens", {
        headers: { "content-type": "application/json", "x-csrf-token": token! },
        body: JSON.stringify({ name: "Raycast", permission: "read" }),
      }),
      context(["tokens"]),
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "CSRF_TOKEN_INVALID" });
    expect(hubRequests).toHaveLength(0);
  });
});

describe("DELETE /api/me CSRF（注销账号）", () => {
  it("无 token 返回 403 CSRF_TOKEN_REQUIRED，上游 0 请求", async () => {
    const response = await route.DELETE(
      request("DELETE", "", {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirm: "DELETE" }),
      }),
      context([]),
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "CSRF_TOKEN_REQUIRED" });
    expect(hubRequests).toHaveLength(0);
  });

  it("有效 token 放行：上游收到 1 个 DELETE /api/me", async () => {
    const token = issueCsrfToken("github:user-1");

    const response = await route.DELETE(
      request("DELETE", "", {
        headers: { "content-type": "application/json", "x-csrf-token": token! },
        body: JSON.stringify({ confirm: "DELETE" }),
      }),
      context([]),
    );

    expect(response.status).toBe(200);
    expect(hubRequests).toHaveLength(1);
    expect(hubRequests[0]).toEqual({ method: "DELETE", url: "/api/me" });
  });
});

describe("DELETE /api/me/tokens/:id CSRF（吊销令牌）", () => {
  it("无 token 返回 403 CSRF_TOKEN_REQUIRED，上游 0 请求", async () => {
    const response = await route.DELETE(request("DELETE", "/tokens/tok-1"), context(["tokens", "tok-1"]));

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "CSRF_TOKEN_REQUIRED" });
    expect(hubRequests).toHaveLength(0);
  });

  it("有效 token 放行：上游收到 1 个 DELETE", async () => {
    const token = issueCsrfToken("github:user-1");

    const response = await route.DELETE(
      request("DELETE", "/tokens/tok-1", { headers: { "x-csrf-token": token! } }),
      context(["tokens", "tok-1"]),
    );

    expect(response.status).toBe(200);
    expect(hubRequests).toHaveLength(1);
    expect(hubRequests[0]).toEqual({ method: "DELETE", url: "/api/me/tokens/tok-1" });
  });
});

describe("DELETE /api/me/sessions/:id CSRF（踢出设备）", () => {
  it("无 token 返回 403 CSRF_TOKEN_REQUIRED，上游 0 请求", async () => {
    const response = await route.DELETE(request("DELETE", "/sessions/abc123"), context(["sessions", "abc123"]));

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "CSRF_TOKEN_REQUIRED" });
    expect(hubRequests).toHaveLength(0);
  });

  it("有效 token 放行：上游收到 1 个 DELETE", async () => {
    const token = issueCsrfToken("github:user-1");

    const response = await route.DELETE(
      request("DELETE", "/sessions/abc123", { headers: { "x-csrf-token": token! } }),
      context(["sessions", "abc123"]),
    );

    expect(response.status).toBe(200);
    expect(hubRequests).toHaveLength(1);
    expect(hubRequests[0]).toEqual({ method: "DELETE", url: "/api/me/sessions/abc123" });
  });
});

describe("POST /api/me/prune CSRF（定向清理）", () => {
  const body = JSON.stringify({ domains: ["search_history"] });

  it("无 token 返回 403 CSRF_TOKEN_REQUIRED，上游 0 请求", async () => {
    const response = await route.POST(
      request("POST", "/prune", {
        headers: { "content-type": "application/json" },
        body,
      }),
      context(["prune"]),
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "CSRF_TOKEN_REQUIRED" });
    expect(hubRequests).toHaveLength(0);
  });

  it("有效 token 放行：上游收到 1 个 POST /api/me/prune", async () => {
    const token = issueCsrfToken("github:user-1");

    const response = await route.POST(
      request("POST", "/prune", {
        headers: { "content-type": "application/json", "x-csrf-token": token! },
        body,
      }),
      context(["prune"]),
    );

    expect(response.status).toBe(200);
    expect(hubRequests).toEqual([{ method: "POST", url: "/api/me/prune" }]);
  });

  it("同一 token 复用返回 403 CSRF_TOKEN_INVALID，上游不再新增请求", async () => {
    const token = issueCsrfToken("github:user-1");
    const headers = { "content-type": "application/json", "x-csrf-token": token! };

    expect(
      (await route.POST(request("POST", "/prune", { headers, body }), context(["prune"]))).status,
    ).toBe(200);
    const replay = await route.POST(request("POST", "/prune", { headers, body }), context(["prune"]));
    expect(replay.status).toBe(403);
    expect(await replay.json()).toMatchObject({ code: "CSRF_TOKEN_INVALID" });
    expect(hubRequests).toHaveLength(1);
  });
});

describe("POST /api/me/import CSRF（备份导入）", () => {
  const body = JSON.stringify({ version: 1, favorites: [], searches: [] });

  it("无 token 返回 403 CSRF_TOKEN_REQUIRED，上游 0 请求", async () => {
    const response = await route.POST(
      request("POST", "/import", {
        headers: { "content-type": "application/json" },
        body,
      }),
      context(["import"]),
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "CSRF_TOKEN_REQUIRED" });
    expect(hubRequests).toHaveLength(0);
  });

  it("有效 token 放行：上游收到 1 个 POST /api/me/import", async () => {
    const token = issueCsrfToken("github:user-1");

    const response = await route.POST(
      request("POST", "/import", {
        headers: { "content-type": "application/json", "x-csrf-token": token! },
        body,
      }),
      context(["import"]),
    );

    expect(response.status).toBe(200);
    expect(hubRequests).toEqual([{ method: "POST", url: "/api/me/import" }]);
  });
});

describe("非敏感操作不受 token 门禁影响", () => {
  it("GET /api/me 无 token 仍放行", async () => {
    const response = await route.GET(request("GET", ""), context([]));

    expect(response.status).toBe(200);
    expect(hubRequests).toHaveLength(1);
    expect(hubRequests[0]).toEqual({ method: "GET", url: "/api/me" });
  });

  it("PATCH /api/me/profile 无 token 仍放行（不在本次敏感清单内）", async () => {
    const response = await route.PATCH(
      request("PATCH", "/profile", {
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "新名字" }),
      }),
      context(["profile"]),
    );

    expect(response.status).toBe(200);
    expect(hubRequests).toHaveLength(1);
    expect(hubRequests[0]).toEqual({ method: "PATCH", url: "/api/me/profile" });
  });
});
