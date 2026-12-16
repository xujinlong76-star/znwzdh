/**
 * POST /api/navigation/restore CSRF 路由级测试（R06，2026-12-05 安全审计 W3）。
 *
 * 恢复导航是高危写操作（覆盖 navigation.json 并提交 GitHub）：Origin 门禁 +
 * 一次性 token 两道防线都在本文件断言。GitHub 调用只 mock，不真的提交。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  __clearCsrfTokens,
  issueCsrfToken,
} from "../src/lib/csrf-token";

const mocks = vi.hoisted(() => ({
  verifyAdminSession: vi.fn(),
  getFileContent: vi.fn(),
  commitFile: vi.fn(),
  // D-02 后恢复路径走带状态读 + 版本写，mock 须提供非降级读与版本
  getFileContentWithStatus: vi.fn(),
  getFileContentFreshWithStatus: vi.fn(),
  getStorageVersionStrict: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  verifyAdminSession: mocks.verifyAdminSession,
}));
vi.mock("@/lib/github", () => ({
  getFileContent: mocks.getFileContent,
  commitFile: mocks.commitFile,
  getFileContentWithStatus: mocks.getFileContentWithStatus,
  getFileContentFreshWithStatus: mocks.getFileContentFreshWithStatus,
  getStorageVersionStrict: mocks.getStorageVersionStrict,
}));

type RestoreRoute = typeof import("../src/app/api/navigation/restore/route");
let route: RestoreRoute;
const savedEnv = new Map<string, string | undefined>();

function setEnv(key: string, value: string | undefined) {
  if (value === undefined) delete (process.env as Record<string, string | undefined>)[key];
  else (process.env as Record<string, string | undefined>)[key] = value;
}

function adminOk() {
  return {
    ok: true as const,
    session: { user: { id: "admin-1" } },
    user: { id: "admin-1" },
    githubToken: "gh-test",
  };
}

beforeEach(async () => {
  for (const key of ["NAVHUB_TRUSTED_ORIGINS", "NAVHUB_SITE_URL"]) {
    savedEnv.set(key, process.env[key]);
    setEnv(key, undefined);
  }
  __clearCsrfTokens();
  mocks.verifyAdminSession.mockReset().mockResolvedValue(adminOk());
  mocks.getFileContent.mockReset().mockResolvedValue({ navigationItems: [{ id: "a" }] });
  mocks.commitFile.mockReset().mockResolvedValue(undefined);
  mocks.getFileContentWithStatus.mockReset().mockResolvedValue({ data: { navigationItems: [{ id: "a" }] }, degraded: false });
  mocks.getFileContentFreshWithStatus.mockReset().mockResolvedValue({ data: { navigationItems: [{ id: "a" }] }, degraded: false });
  mocks.getStorageVersionStrict.mockReset().mockResolvedValue(1);
  // 注意：这里不能 vi.resetModules()——token 存储是模块级单例，测试与路由必须
  // 共享同一份 csrf-token 模块实例（见 hub-csrf.test.ts 的说明）；reset 会让
  // 路由与测试各持一份存储，签发的 token 永远验不过。
  route = await import("../src/app/api/navigation/restore/route");
});

afterEach(() => {
  for (const [key, value] of savedEnv) setEnv(key, value);
});

function postRequest(headers?: Record<string, string>) {
  return new NextRequest("http://web.test/api/navigation/restore", { method: "POST", headers });
}

describe("POST /api/navigation/restore CSRF", () => {
  it("跨站 Origin 返回 403，不碰 GitHub", async () => {
    const response = await route.POST(
      postRequest({ origin: "https://evil.example", "sec-fetch-site": "cross-site" }),
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "CSRF_ORIGIN_REJECTED" });
    expect(mocks.getFileContent).not.toHaveBeenCalled();
    expect(mocks.commitFile).not.toHaveBeenCalled();
  });

  it("同源但无 token 返回 403 CSRF_TOKEN_REQUIRED，不碰 GitHub", async () => {
    const response = await route.POST(postRequest({ origin: "http://web.test" }));

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "CSRF_TOKEN_REQUIRED" });
    expect(mocks.commitFile).not.toHaveBeenCalled();
  });

  it("有效 token 放行：读默认数据并提交恢复", async () => {
    const token = issueCsrfToken("github:admin-1");

    const response = await route.POST(
      postRequest({ origin: "http://web.test", "x-csrf-token": token! }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      navigationItems: [{ id: "a" }],
      dbSyncNote: "navigation.json 已恢复为默认文件；库内导航尚未同步，请在前端保存一次导航以完成同步。",
    });
    expect(mocks.commitFile).toHaveBeenCalledOnce();
    expect(mocks.commitFile.mock.calls[0][0]).toBe("src/navsphere/content/navigation.json");
  });

  it("同一 token 重放返回 403，不再提交", async () => {
    const token = issueCsrfToken("github:admin-1");
    const headers = { origin: "http://web.test", "x-csrf-token": token! };

    expect((await route.POST(postRequest(headers))).status).toBe(200);
    const replay = await route.POST(postRequest(headers));
    expect(replay.status).toBe(403);
    expect(await replay.json()).toMatchObject({ code: "CSRF_TOKEN_INVALID" });
    expect(mocks.commitFile).toHaveBeenCalledOnce();
  });

  it("非管理员仍返回 401（鉴权在 token 校验之前）", async () => {
    mocks.verifyAdminSession.mockResolvedValue({ ok: false, error: "Unauthorized", status: 401 });

    const response = await route.POST(postRequest({ origin: "http://web.test" }));

    expect(response.status).toBe(401);
    expect(mocks.commitFile).not.toHaveBeenCalled();
  });
});
