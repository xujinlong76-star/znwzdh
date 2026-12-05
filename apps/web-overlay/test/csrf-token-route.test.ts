/**
 * POST /api/csrf-token 路由级测试（R06，2026-12-05 安全审计 W3）。
 *
 * 只 mock 会话读取；token 存储用真实模块（与路由同一实例，见 hub-csrf.test.ts
 * 的模块实例一致性说明），消费一次即作废由本文件直接断言。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  __clearCsrfTokens,
  consumeCsrfToken,
} from "../src/lib/csrf-token";

const mocks = vi.hoisted(() => ({
  readServerSession: vi.fn(),
}));

vi.mock("@/lib/auth-server-session", () => ({
  readServerSession: mocks.readServerSession,
}));

type CsrfRoute = typeof import("../src/app/api/csrf-token/route");
let route: CsrfRoute;
const savedEnv = new Map<string, string | undefined>();

function setEnv(key: string, value: string | undefined) {
  if (value === undefined) delete (process.env as Record<string, string | undefined>)[key];
  else (process.env as Record<string, string | undefined>)[key] = value;
}

beforeEach(async () => {
  for (const key of ["NAVHUB_TRUSTED_ORIGINS", "NAVHUB_SITE_URL"]) {
    savedEnv.set(key, process.env[key]);
    setEnv(key, undefined);
  }
  __clearCsrfTokens();
  mocks.readServerSession.mockReset().mockResolvedValue(null);
  // 注意：这里不能 vi.resetModules()——token 存储是模块级单例，测试与路由必须
  // 共享同一份 csrf-token 模块实例（见 hub-csrf.test.ts 的说明）；reset 会让
  // 路由与测试各持一份存储，签发的 token 永远验不过。
  route = await import("../src/app/api/csrf-token/route");
});

afterEach(() => {
  for (const [key, value] of savedEnv) setEnv(key, value);
});

function postRequest(headers?: Record<string, string>) {
  return new NextRequest("http://web.test/api/csrf-token", { method: "POST", headers });
}

describe("POST /api/csrf-token", () => {
  it("登录会话同源调用签发 token，且 token 绑定该身份、一次一用", async () => {
    mocks.readServerSession.mockResolvedValue({ user: { id: "oauth-user" } });

    const response = await route.POST(postRequest({ origin: "http://web.test" }));

    expect(response.status).toBe(200);
    const data = (await response.json()) as { csrfToken?: unknown };
    expect(typeof data.csrfToken).toBe("string");
    const token = data.csrfToken as string;
    expect(consumeCsrfToken(token, "github:oauth-user")).toBe(true);
    expect(consumeCsrfToken(token, "github:oauth-user")).toBe(false);
  });

  it("未登录返回 401，不签发", async () => {
    mocks.readServerSession.mockResolvedValue(null);

    const response = await route.POST(postRequest({ origin: "http://web.test" }));

    expect(response.status).toBe(401);
  });

  it("跨站 Origin 返回 403，不签发", async () => {
    mocks.readServerSession.mockResolvedValue({ user: { id: "oauth-user" } });

    const response = await route.POST(
      postRequest({ origin: "https://evil.example", "sec-fetch-site": "cross-site" }),
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "CSRF_ORIGIN_REJECTED" });
  });

  it("无 Origin 时放行（非浏览器客户端）", async () => {
    mocks.readServerSession.mockResolvedValue({ user: { id: "oauth-user" } });

    const response = await route.POST(postRequest());

    expect(response.status).toBe(200);
  });
});
