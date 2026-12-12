import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
/** 会话形状（P2 后不依赖 next-auth 类型） */
type Session = { user?: { id?: string; email?: string | null; name?: string | null } } | null;
import { NextRequest } from "next/server";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * 为什么不再 stub 全局 fetch（2026-11-28）：
 * ssrf-guard 已在 2026-11-27 22:46 重写为 node:http/node:https + pinnedLookup（连接级钉 IP），
 * 全文不再有任何全局 fetch 调用。此前这里用 `vi.stubGlobal('fetch', mocks.fetch)` 拦截上游，
 * 重写后 stub 完全打不到连接层 —— 路由拿不到 mock Response，8 条用例一路 403/502 假红，
 * 安全边界（会话核对失败 → 降级/拒绝）整体失明。
 *
 * 现在改为起一个真实本地中枢桩服务：让 guardedFetch 真的建连、真的走 pinnedLookup，
 * 再把桩服务实际收到的请求（method/url/headers）当作断言对象。这样测的是真实链路，
 * 而不是一个被 mock 掉的假链路。
 *
 * 2026-12-05 R65 收尾（W4b）：/api/me 路由最后三处固定 HUB_BASE 路径
 * （users/sync、me/sessions/check、me/sessions）也已改走 guardedFetch，
 * 全文件不再有任何全局 fetch 调用；本文件的全局 fetch stub 随之删除，
 * sessions/check 不可达改用「桩服务对该路径回 503」来模拟。
 */
const mocks = vi.hoisted(() => ({
  readServerSession: vi.fn(),
  verifyAdminSession: vi.fn(),
  hubSessionRevoked: vi.fn(),
  governance: {} as { sid?: string; issuedAt?: number },
}));

vi.mock("@/lib/auth", () => ({
  verifyAdminSession: mocks.verifyAdminSession,
}));
// P2 之后会话读取走 HTTP helper（readServerSession），不再是进程内 auth()
vi.mock("@/lib/auth-server-session", () => ({
  readServerSession: mocks.readServerSession,
}));
vi.mock("../src/lib/server/hub", () => ({
  hubSessionRevoked: mocks.hubSessionRevoked,
}));
vi.mock("../src/lib/session-governance", () => ({
  readRequestSessionGovernance: async () => mocks.governance,
}));
vi.mock("next/cache", () => ({ revalidateTag: vi.fn() }));

type HubRoute = typeof import("../src/app/api/hub/[...path]/route");
type MeRoute = typeof import("../src/app/api/me/[[...path]]/route");
let route: HubRoute;
let meRoute: MeRoute;
let session: Session = null;
const savedEnv = new Map<string, string | undefined>();
const envKeys = ["NODE_ENV", "AUTH_SECRET", "NAVHUB_STORAGE_BASE_URL", "NAVHUB_IDENTITY_SECRET"] as const;

/** 真实中枢桩服务收到的请求（hub 用例的断言对象） */
interface CapturedRequest {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
}
let hubRequests: CapturedRequest[] = [];
let hubServer: Server | undefined;
let hubBase = "";
/** 桩服务对 /api/me/sessions/check 的回码（200 以外 = 模拟核对服务不可用）。 */
let hubCheckStatus = 200;

function setEnv(key: string, value: string | undefined) {
  if (value === undefined) delete (process.env as Record<string, string | undefined>)[key];
  else (process.env as Record<string, string | undefined>)[key] = value;
}

function loggedInSession(provider = "github"): Session {
  return {
    user: { id: "oauth-user", name: "OAuth User", provider },
    expires: new Date(Date.now() + 60_000).toISOString(),
  } as Session;
}

const publicPath = ["account", "email-status"];
const privatePath = ["admin", "audit"];

function request(path: string[]) {
  const query = path === publicPath ? "?email=user@example.com" : "";
  return new NextRequest(`http://web.test/api/hub/${path.join("/")}${query}`, { method: "GET" });
}

function context(path: string[]) {
  return { params: Promise.resolve({ path }) };
}

/** 上游路径（不含 host）：桩服务按 path 收录，host 由 base 决定 */
function upstreamPath(path: string[]) {
  const query = path === publicPath ? "?email=user@example.com" : "";
  return `/api/${path.join("/")}${query}`;
}

beforeAll(async () => {
  // 必须先起桩服务拿到真实端口，再把 NAVHUB_STORAGE_BASE_URL 指过去：
  // 路由模块在 import 时就固化 HUB_BASE，晚一步设置就测不到本地服务。
  hubServer = createServer((req: IncomingMessage, res: ServerResponse) => {
    hubRequests.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers });
    if (req.url === "/api/me/sessions/check" && hubCheckStatus !== 200) {
      res.writeHead(hubCheckStatus, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((resolve) => hubServer!.listen(0, "127.0.0.1", resolve));
  const port = (hubServer.address() as AddressInfo).port;
  hubBase = `http://127.0.0.1:${port}`;

  for (const key of envKeys) {
    savedEnv.set(key, process.env[key]);
    setEnv(key, undefined);
  }
  setEnv("NODE_ENV", "test");
  setEnv("AUTH_SECRET", "s".repeat(40));
  setEnv("NAVHUB_STORAGE_BASE_URL", hubBase);
  setEnv("NAVHUB_IDENTITY_SECRET", "i".repeat(40));
  route = await import("../src/app/api/hub/[...path]/route");
  meRoute = await import("../src/app/api/me/[[...path]]/route");
});

beforeEach(() => {
  session = null;
  hubRequests = [];
  hubCheckStatus = 200;
  mocks.governance = { sid: "oauth-sid", issuedAt: 123 };
  mocks.readServerSession.mockReset().mockImplementation(async () => session);
  mocks.verifyAdminSession.mockReset().mockResolvedValue({ ok: true });
  mocks.hubSessionRevoked.mockReset().mockResolvedValue(false);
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

// mock 卫生兜底：isolate:false 下同 worker 的后续文件会看到本文件留下的
// 跨模块 mock 与 process.env 改写，这里统一清掉。
afterAll(() => {
  vi.resetModules();
});

describe("/api/hub 公共/私有路由会话边界", () => {
  it("私有路由：OAuth 会话在 sessions/check 不可达时返回 401，不转发上游", async () => {
    session = loggedInSession();
    mocks.hubSessionRevoked.mockResolvedValue(null);

    const response = await route.GET(request(privatePath), context(privatePath));

    expect(response.status).toBe(401);
    expect(mocks.hubSessionRevoked).toHaveBeenCalledWith("oauth-sid", "github:oauth-user", 123, undefined);
    // 断言桩服务零请求：比断言 mocks.fetch 更硬——它证明连接层真的没被触碰
    expect(hubRequests).toHaveLength(0);
  });

  it("私有路由：已明确吊销的会话返回 401", async () => {
    session = loggedInSession();
    mocks.hubSessionRevoked.mockResolvedValue(true);

    const response = await route.GET(request(privatePath), context(privatePath));

    expect(response.status).toBe(401);
    expect(hubRequests).toHaveLength(0);
  });

  it("私有路由：已登录但缺少服务端 sid 时拒绝，不降级成匿名", async () => {
    session = loggedInSession("github");
    mocks.governance = {};

    const response = await route.GET(request(privatePath), context(privatePath));

    expect(response.status).toBe(401);
    expect(mocks.hubSessionRevoked).not.toHaveBeenCalled();
    expect(hubRequests).toHaveLength(0);
  });

  // 行为变更（R07，2026-12-05 安全审计 W3）：sessions/check 不可用时，已登录请求
  // 在公共路由上也不再降级匿名，一律 401。旧行为是「public 路由降级匿名」，
  // 等于让一个无法核验（可能已被踢出）的会话继续以匿名身份使用全部 public 路由，
  // 且未配身份密钥时还是 fail-open。新的分流：
  //   - 核对不可用（null）→ 全部路由 401（本用例）；
  //   - 已确认吊销（true）→ public 路由仍降级匿名 + 记审计（见
  //     hub-public-session-fallback.test.ts），非 public 401；
  //   - 治理字段缺失（无 sid）→ 保持旧行为（public 降级匿名），与 R03 同源，不在本轮扩大。
  it("公共路由：sessions/check 不可达时已登录请求返回 401，不降级放行", async () => {
    session = loggedInSession();
    mocks.hubSessionRevoked.mockResolvedValue(null);

    const response = await route.GET(request(publicPath), context(publicPath));

    expect(response.status).toBe(401);
    expect(mocks.hubSessionRevoked).toHaveBeenCalledOnce();
    expect(mocks.verifyAdminSession).not.toHaveBeenCalled();
    // 桩服务零请求：拒绝发生在转发之前，不是「转发了但上游拒」
    expect(hubRequests).toHaveLength(0);
  });

  it("公共路由：已吊销会话降级匿名，不注入登录身份", async () => {
    session = loggedInSession();
    mocks.hubSessionRevoked.mockResolvedValue(true);

    const response = await route.GET(request(publicPath), context(publicPath));

    expect(response.status).toBe(200);
    expect(mocks.verifyAdminSession).not.toHaveBeenCalled();
    expect(hubRequests).toHaveLength(1);
    expect(hubRequests[0].url).toBe(upstreamPath(publicPath));
    expect(hubRequests[0].headers["x-navhub-user-id"]).toBeUndefined();
    expect(hubRequests[0].headers["x-user-id"]).toBeUndefined();
  });

  it("公共路由：已登录但缺少服务端 sid 时降级匿名，不注入登录身份", async () => {
    session = loggedInSession("github");
    mocks.governance = {};

    const response = await route.GET(request(publicPath), context(publicPath));

    expect(response.status).toBe(200);
    expect(mocks.hubSessionRevoked).not.toHaveBeenCalled();
    expect(mocks.verifyAdminSession).not.toHaveBeenCalled();
    expect(hubRequests).toHaveLength(1);
    expect(hubRequests[0].url).toBe(upstreamPath(publicPath));
    expect(hubRequests[0].headers["x-navhub-user-id"]).toBeUndefined();
    expect(hubRequests[0].headers["x-user-id"]).toBeUndefined();
  });

  it.each([
    { name: "公共", path: publicPath, admin: false },
    { name: "私有", path: privatePath, admin: true },
  ])("$name 路由：核对明确通过后才以会话身份转发", async ({ path, admin }) => {
    session = loggedInSession();

    const response = await route.GET(request(path), context(path));

    expect(response.status).toBe(200);
    // 真实建连到了桩服务：路径正确，且只带唯一裁决后的会话身份头
    expect(hubRequests).toHaveLength(1);
    expect(hubRequests[0].url).toBe(upstreamPath(path));
    expect(hubRequests[0].headers["x-navhub-user-id"]).toBe("github:oauth-user");
    if (admin) expect(mocks.verifyAdminSession).toHaveBeenCalled();
    else expect(mocks.verifyAdminSession).not.toHaveBeenCalled();
  });

  it("真正未登录的匿名公共请求仍可转发", async () => {
    session = null;

    const response = await route.GET(request(publicPath), context(publicPath));

    expect(response.status).toBe(200);
    expect(mocks.hubSessionRevoked).not.toHaveBeenCalled();
    expect(mocks.verifyAdminSession).not.toHaveBeenCalled();
    expect(hubRequests).toHaveLength(1);
    expect(hubRequests[0].url).toBe(upstreamPath(publicPath));
    expect(hubRequests[0].headers["x-navhub-user-id"]).toBeUndefined();
  });
});

describe("/api/me 匿名合并绑定", () => {
  const mergeRequest = (cookie?: string) => new NextRequest("http://web.test/api/me/merge", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(cookie ? { cookie: `navhub_anon=${cookie}` } : {}),
    },
    body: JSON.stringify({ anonId: "anon-9f8e7d6c-5b4a-3210-fedc-ba9876543210" }),
  });

  it("没有匿名绑定 cookie 时成功无操作，绝不代签任意 anonId（第36轮口径）", async () => {
    session = loggedInSession();

    const response = await meRoute.POST(mergeRequest(), { params: Promise.resolve({ path: ["merge"] }) });

    // 无绑定 = 本浏览器从未以匿名身份写过服务端数据，没有可合并的：
    // 200 无操作（旧 401 让直接登录的新浏览器每页重复打 merge），
    // 且不向中枢发任何请求、不为 body 里的 anonId 签名。
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, merged: false, reason: "no_anon_binding" });
    expect(hubRequests).toHaveLength(0);
  });

  it("绑定 cookie 与 body anonId 不一致时拒绝", async () => {
    session = loggedInSession();
    const cookie = "anon-11111111-1111-1111-1111-111111111111." + "a".repeat(64);

    const response = await meRoute.POST(mergeRequest(cookie), { params: Promise.resolve({ path: ["merge"] }) });

    expect(response.status).toBe(401);
    expect(hubRequests).toHaveLength(0);
  });
});

describe("/api/me 读请求会话核对 fail-closed", () => {
  it("已登录读请求在 sessions/check 不可达时返回 502，不继续读取用户数据", async () => {
    session = loggedInSession();
    // 桩服务对 sessions/check 回 503：模拟核对服务不可用。核对请求改走
    // guardedFetch（真实建连），不再经过全局 fetch；断言对象是桩服务实际
    // 收到的请求：核对确实发出去了（不是「没核对就放行」），且之后没有继续
    // 转发读用户数据。
    hubCheckStatus = 503;

    const response = await meRoute.GET(
      new NextRequest("http://web.test/api/me", { method: "GET" }),
      { params: Promise.resolve({ path: [] }) },
    );

    expect(response.status).toBe(502);
    expect(hubRequests.map((r) => r.url)).toEqual(["/api/me/sessions/check"]);
  });

  it("未登录用户仍返回 401，不调用中枢", async () => {
    session = null;

    const response = await meRoute.GET(
      new NextRequest("http://web.test/api/me", { method: "GET" }),
      { params: Promise.resolve({ path: [] }) },
    );

    expect(response.status).toBe(401);
    expect(hubRequests).toHaveLength(0);
  });
});
