/**
 * POST /api/navigation/restore 回归测试（R79 + R06，2026-12-05 第二轮安全审计 W2）。
 *
 * R06 部分（Origin 门禁 + 一次性 token）移植自一轮修复分支
 * fix/security-audit-2026-12-05 的 navigation-restore-csrf.test.ts；
 * R79 部分新增：90% 缩水守卫、confirm:"RESTORE"、默认 dryRun=true 预演。
 * GitHub 调用只 mock，不真的提交；live/默认文件条目数由 mock 计数控制。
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
}));

vi.mock("@/lib/auth", () => ({
  verifyAdminSession: mocks.verifyAdminSession,
}));
vi.mock("@/lib/github", () => ({
  getFileContent: mocks.getFileContent,
  commitFile: mocks.commitFile,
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

function items(count: number) {
  return Array.from({ length: count }, (_, i) => ({ id: `item-${i}` }));
}

/** 按路径返回不同条目数的默认/live 文件。 */
function setCounts(defaultCount: number, liveCount: number) {
  mocks.getFileContent.mockImplementation(async (path: string) => {
    if (path.includes("navigation-default.json")) return { navigationItems: items(defaultCount) };
    if (path.includes("navigation.json")) return { navigationItems: items(liveCount) };
    throw new Error(`unexpected path: ${path}`);
  });
}

beforeEach(async () => {
  for (const key of ["NAVHUB_TRUSTED_ORIGINS", "NAVHUB_SITE_URL"]) {
    savedEnv.set(key, process.env[key]);
    setEnv(key, undefined);
  }
  __clearCsrfTokens();
  mocks.verifyAdminSession.mockReset().mockResolvedValue(adminOk());
  mocks.commitFile.mockReset().mockResolvedValue(undefined);
  setCounts(100, 100);
  // 注意：这里不能 vi.resetModules()——token 存储是模块级单例，测试与路由必须
  // 共享同一份 csrf-token 模块实例；reset 会让路由与测试各持一份存储，
  // 签发的 token 永远验不过。
  route = await import("../src/app/api/navigation/restore/route");
});

afterEach(() => {
  for (const [key, value] of savedEnv) setEnv(key, value);
});

function postRequest(opts?: { headers?: Record<string, string>; body?: unknown }) {
  const init: RequestInit & { headers?: Record<string, string> } = {
    method: "POST",
    headers: opts?.headers,
  };
  if (opts?.body !== undefined) init.body = JSON.stringify(opts.body);
  return new NextRequest("http://web.test/api/navigation/restore", init);
}

function sameOriginHeaders(token?: string): Record<string, string> {
  return token
    ? { origin: "http://web.test", "x-csrf-token": token }
    : { origin: "http://web.test" };
}

describe("POST /api/navigation/restore CSRF（R06 移植）", () => {
  it("跨站 Origin 返回 403，不碰 GitHub", async () => {
    const response = await route.POST(
      postRequest({ headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site" } }),
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "CSRF_ORIGIN_REJECTED" });
    expect(mocks.getFileContent).not.toHaveBeenCalled();
    expect(mocks.commitFile).not.toHaveBeenCalled();
  });

  it("同源但无 token 返回 403 CSRF_TOKEN_REQUIRED，不碰 GitHub", async () => {
    const response = await route.POST(postRequest({ headers: sameOriginHeaders() }));

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "CSRF_TOKEN_REQUIRED" });
    expect(mocks.commitFile).not.toHaveBeenCalled();
  });

  it("同一 token 重放返回 403，不再提交", async () => {
    const token = issueCsrfToken("github:admin-1");
    const headers = sameOriginHeaders(token!);
    const body = { confirm: "RESTORE", dryRun: false };

    expect((await route.POST(postRequest({ headers, body })))).toHaveProperty("status", 200);
    const replay = await route.POST(postRequest({ headers, body }));
    expect(replay.status).toBe(403);
    expect(await replay.json()).toMatchObject({ code: "CSRF_TOKEN_INVALID" });
    expect(mocks.commitFile).toHaveBeenCalledOnce();
  });

  it("非管理员仍返回 401（鉴权在 token 校验之前）", async () => {
    mocks.verifyAdminSession.mockResolvedValue({ ok: false, error: "Unauthorized", status: 401 });

    const response = await route.POST(postRequest({ headers: sameOriginHeaders() }));

    expect(response.status).toBe(401);
    expect(mocks.commitFile).not.toHaveBeenCalled();
  });
});

describe("POST /api/navigation/restore 缩水守卫与预演（R79）", () => {
  it("56 条默认恢复 1635 条 live：409 拒绝，不写盘", async () => {
    setCounts(56, 1635);
    const token = issueCsrfToken("github:admin-1");

    const response = await route.POST(
      postRequest({
        headers: sameOriginHeaders(token!),
        body: { confirm: "RESTORE", dryRun: false },
      }),
    );

    expect(response.status).toBe(409);
    const data = await response.json();
    expect(data).toMatchObject({
      code: "NAVIGATION_RESTORE_SHRINK_REJECTED",
      liveCount: 1635,
      defaultCount: 56,
      minAllowed: 1472,
    });
    expect(mocks.commitFile).not.toHaveBeenCalled();
  });

  it("缺 confirm 的真恢复：400 拒绝，不写盘", async () => {
    const token = issueCsrfToken("github:admin-1");

    const response = await route.POST(
      postRequest({ headers: sameOriginHeaders(token!), body: { dryRun: false } }),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "CONFIRM_REQUIRED" });
    expect(mocks.commitFile).not.toHaveBeenCalled();
  });

  it("confirm 值不对的真恢复：400 拒绝，不写盘", async () => {
    const token = issueCsrfToken("github:admin-1");

    const response = await route.POST(
      postRequest({
        headers: sameOriginHeaders(token!),
        body: { confirm: "YES", dryRun: false },
      }),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "CONFIRM_REQUIRED" });
    expect(mocks.commitFile).not.toHaveBeenCalled();
  });

  it("默认 dryRun（空体）：返回预演 200，不写盘", async () => {
    setCounts(56, 1635);
    const token = issueCsrfToken("github:admin-1");

    const response = await route.POST(postRequest({ headers: sameOriginHeaders(token!) }));

    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data).toMatchObject({
      ok: true,
      dryRun: true,
      liveCount: 1635,
      defaultCount: 56,
      allowed: false,
    });
    expect(data.shrinkGuard).toMatchObject({ passed: false, minAllowed: 1472 });
    expect(mocks.commitFile).not.toHaveBeenCalled();
  });

  it("显式 dryRun:true + confirm 也只做预演，不写盘", async () => {
    const token = issueCsrfToken("github:admin-1");

    const response = await route.POST(
      postRequest({
        headers: sameOriginHeaders(token!),
        body: { confirm: "RESTORE", dryRun: true },
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, dryRun: true, allowed: true });
    expect(mocks.commitFile).not.toHaveBeenCalled();
  });

  it("守卫通过 + confirm 齐全的真恢复：200 且提交一次", async () => {
    setCounts(100, 100);
    const token = issueCsrfToken("github:admin-1");

    const response = await route.POST(
      postRequest({
        headers: sameOriginHeaders(token!),
        body: { confirm: "RESTORE", dryRun: false },
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      dryRun: false,
      liveCount: 100,
      defaultCount: 100,
    });
    expect(mocks.commitFile).toHaveBeenCalledOnce();
    expect(mocks.commitFile.mock.calls[0][0]).toBe("src/navsphere/content/navigation.json");
  });

  it("边界：默认 90 条 vs live 100 条（恰好 90%）放行；89 条拒绝", async () => {
    setCounts(90, 100);
    const token90 = issueCsrfToken("github:admin-1");
    const okRes = await route.POST(
      postRequest({
        headers: sameOriginHeaders(token90!),
        body: { confirm: "RESTORE", dryRun: false },
      }),
    );
    expect(okRes.status).toBe(200);
    expect(mocks.commitFile).toHaveBeenCalledOnce();

    mocks.commitFile.mockClear();
    setCounts(89, 100);
    const token89 = issueCsrfToken("github:admin-1");
    const noRes = await route.POST(
      postRequest({
        headers: sameOriginHeaders(token89!),
        body: { confirm: "RESTORE", dryRun: false },
      }),
    );
    expect(noRes.status).toBe(409);
    expect(await noRes.json()).toMatchObject({ code: "NAVIGATION_RESTORE_SHRINK_REJECTED" });
    expect(mocks.commitFile).not.toHaveBeenCalled();
  });
});
