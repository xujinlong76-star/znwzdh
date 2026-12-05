/**
 * 认证端点转发守卫（ADR-0012 §4 · P2）。
 *
 * 锁的是**转发层**最容易出错的四件事，任何一条失守都表现为「生产登录成功即掉线」，
 * 且这类故障极难定位（浏览器有 cookie、服务端说没有）：
 *
 *   ① **Set-Cookie 逐字节透传**——不得被重写/合并/剥 `__Secure-` 前缀。
 *      尤其多条 Set-Cookie 必须保持多条（fetch 会把它们合并成一个逗号串，
 *      直接 `headers.get('set-cookie')` 拿到的就是坏的）。
 *   ② 请求方法、路径、查询串原样转发（`/api/auth/*` 全路径 + 原 search）。
 *   ③ 逐跳头必须剥掉（`host`/`content-length`/`accept-encoding` 等），
 *      否则 undici 会因长度不符而挂起或 400。
 *   ④ 上游不可达返回 **503** 而不是 500——这是依赖不可用，不是本服务的 bug。
 *   ⑤ 旧 next-auth 会话端点 `GET /api/auth/session` 必须映射到 better-auth 的
 *      `/api/auth/get-session`，并把 `{ session, user }` 还原成 `{ user, expires }`；
 *      直接原样转发会让浏览器拿到 404，客户端据此保留陈旧身份（→ 401 连环）。
 *
 * 这个文件是 M3 变异自检的落地凭据：把透传逻辑改坏（例如 `rawCookies = []`），
 * 下面「多条 Set-Cookie」用例必须变红。没有它，转发层等于没有测试。
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fetch: vi.fn() }));

import { GET, POST } from "../src/app/api/auth/[...nextauth]/route";

function makeRequest(opts: {
  method?: string
  path?: string
  search?: string
  headers?: Record<string, string>
  body?: string
}) {
  const method = opts.method ?? "GET"
  const url = "http://localhost:3000" + (opts.path ?? "/api/auth/session") + (opts.search ?? "")
  return {
    method,
    url,
    nextUrl: new URL(url),
    headers: new Headers(opts.headers ?? {}),
    arrayBuffer: async () => new TextEncoder().encode(opts.body ?? "").buffer,
  } as never
}

function ctx(rest: string[]) {
  return { params: Promise.resolve({ nextauth: rest }) }
}

function upstream(status: number, body: string, headers: [[string, string], ...[]] | Record<string, string> | Array<[string, string]>) {
  const h = new Headers()
  const entries = Array.isArray(headers) ? headers : Object.entries(headers)
  for (const [k, v] of entries) h.append(k, v)
  // 模拟 undici：getSetCookie 返回原始数组
  const setCookies = entries.filter(([k]) => k.toLowerCase() === "set-cookie").map(([, v]) => v)
  ;(h as unknown as { getSetCookie: () => string[] }).getSetCookie = () => setCookies
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: h,
    arrayBuffer: async () => new TextEncoder().encode(body).buffer,
  }
}

beforeEach(() => {
  mocks.fetch.mockReset()
  vi.stubGlobal("fetch", mocks.fetch)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

afterAll(() => {
  vi.resetModules()
})

describe("① Set-Cookie 逐字节透传（M3 变异靶点）", () => {
  it("单条 Set-Cookie 原样保留（含 HttpOnly/SameSite/Path 属性）", async () => {
    const cookie = "better-auth.session_token=abc; Max-Age=604800; Path=/; HttpOnly; SameSite=Lax"
    mocks.fetch.mockResolvedValue(upstream(200, "{}", [["set-cookie", cookie]]))
    const res = await GET(makeRequest({}), ctx(["session"]))
    const got = res.headers.getSetCookie()
    expect(got).toHaveLength(1)
    expect(got[0]).toBe(cookie)
  })

  it("多条 Set-Cookie 必须保持多条（不能被合并成一条逗号串）", async () => {
    const a = "better-auth.session_token=abc; Path=/; HttpOnly"
    const b = "better-auth.state=xyz; Path=/; HttpOnly"
    mocks.fetch.mockResolvedValue(
      upstream(200, "{}", [
        ["set-cookie", a],
        ["set-cookie", b],
      ]),
    )
    const res = await GET(makeRequest({}), ctx(["sign-in"]))
    const got = res.headers.getSetCookie()
    expect(got).toHaveLength(2)
    expect(got).toContain(a)
    expect(got).toContain(b)
    // 反向断言：不能是一条把两个 cookie 用逗号连起来的串
    expect(got.join(" ")).not.toMatch(/abc.*,.*state/)
  })

  it("__Secure- 前缀不得被剥掉（生产 https 的登录 cookie）", async () => {
    const cookie = "__Secure-better-auth.session_token=abc; Path=/; HttpOnly; Secure"
    mocks.fetch.mockResolvedValue(upstream(200, "{}", [["set-cookie", cookie]]))
    const res = await GET(makeRequest({}), ctx(["sign-in"]))
    expect(res.headers.getSetCookie()[0]).toContain("__Secure-better-auth.session_token")
    expect(res.headers.getSetCookie()[0]).toContain("Secure")
  })

  it("无 Set-Cookie 时不编造", async () => {
    mocks.fetch.mockResolvedValue(upstream(200, "{}", [["content-type", "application/json"]]))
    const res = await GET(makeRequest({}), ctx(["session"]))
    expect(res.headers.getSetCookie()).toHaveLength(0)
  })
})

describe("② 方法/路径/查询串原样转发", () => {
  it("POST 转发到 /api/auth/<rest> 并带 body", async () => {
    mocks.fetch.mockResolvedValue(upstream(200, "{}", {}))
    await POST(makeRequest({ method: "POST", body: '{"email":"a@b.c"}' }), ctx(["sign-in", "email"]))
    const [url, init] = mocks.fetch.mock.calls[0]
    expect(String(url)).toContain("/api/auth/sign-in/email")
    expect(init.method).toBe("POST")
    expect(init.body).toBeTruthy()
  })

  it("查询串保留（OAuth 回调靠它）", async () => {
    mocks.fetch.mockResolvedValue(upstream(200, "{}", {}))
    await GET(makeRequest({ search: "?code=abc&state=xyz" }), ctx(["callback", "github"]))
    expect(String(mocks.fetch.mock.calls[0][0])).toContain("code=abc")
  })

  it("GET 不带 body", async () => {
    mocks.fetch.mockResolvedValue(upstream(200, "{}", {}))
    await GET(makeRequest({}), ctx(["session"]))
    expect(mocks.fetch.mock.calls[0][1].body).toBeUndefined()
  })
})

describe("③ 逐跳头剥离（否则 undici 会挂起）", () => {
  it("不透传 host / content-length / accept-encoding", async () => {
    mocks.fetch.mockResolvedValue(upstream(200, "{}", {}))
    await GET(
      makeRequest({
        headers: {
          host: "localhost:3000",
          "content-length": "42",
          "accept-encoding": "gzip, br",
          cookie: "better-auth.session_token=x",
        },
      }),
      ctx(["session"]),
    )
    const sent = mocks.fetch.mock.calls[0][1].headers
    expect(sent.get("host")).toBeNull()
    expect(sent.get("content-length")).toBeNull()
    expect(sent.get("accept-encoding")).toBeNull()
    // 业务头必须保留
    expect(sent.get("cookie")).toBe("better-auth.session_token=x")
  })
})

describe("④ 上游不可达 → 503（依赖不可用，不是本服务 bug）", () => {
  it("fetch 抛错返回 503 而不是 500", async () => {
    mocks.fetch.mockRejectedValue(new Error("ECONNREFUSED"))
    const res = await GET(makeRequest({}), ctx(["session"]))
    expect(res.status).toBe(503)
  })

  it("503 响应体说明是上游不可用", async () => {
    mocks.fetch.mockRejectedValue(new Error("ECONNREFUSED"))
    const res = await GET(makeRequest({}), ctx(["session"]))
    const body = await res.json()
    expect(String(body.error)).toContain("upstream")
  })
})

describe("⑤ next-auth /session → better-auth /get-session（P2 遗留兼容）", () => {
  it("GET /api/auth/session 打到上游 /api/auth/get-session，不再原样转发", async () => {
    mocks.fetch.mockResolvedValue(upstream(200, "null", { "content-type": "application/json" }))
    await GET(makeRequest({}), ctx(["session"]))
    const url = String(mocks.fetch.mock.calls[0][0])
    expect(url).toContain("/api/auth/get-session")
    expect(url).not.toContain("/api/auth/session")
  })

  it("查询串跟着映射走（禁 cookie 缓存等参数不能丢）", async () => {
    mocks.fetch.mockResolvedValue(upstream(200, "null", { "content-type": "application/json" }))
    await GET(makeRequest({ search: "?disableCookieCache=true" }), ctx(["session"]))
    const url = String(mocks.fetch.mock.calls[0][0])
    expect(url).toContain("/api/auth/get-session")
    expect(url).toContain("disableCookieCache=true")
  })

  it("未登录 → 200 + 字面量 null（不是 404：客户端把非 2xx 当故障并保留陈旧身份）", async () => {
    mocks.fetch.mockResolvedValue(upstream(200, "null", { "content-type": "application/json" }))
    const res = await GET(makeRequest({}), ctx(["session"]))
    expect(res.status).toBe(200)
    expect(await res.text()).toBe("null")
  })

  it("已登录 → 还原成 next-auth 的 { user, expires }，且只带白名单字段", async () => {
    const payload = JSON.stringify({
      session: { expiresAt: "2026-12-10T00:00:00.000Z", token: "t", sid: "s", issuedAt: 1 },
      user: {
        id: "u-1",
        name: "张三",
        email: "a@b.co",
        image: "https://example.com/a.png",
        passwordVersion: 3,
        createdAt: "2026-12-01T00:00:00.000Z",
      },
    })
    mocks.fetch.mockResolvedValue(upstream(200, payload, { "content-type": "application/json" }))
    const res = await GET(makeRequest({}), ctx(["session"]))
    expect(res.status).toBe(200)
    const body = (await res.json()) as { user: Record<string, unknown>; expires: string }
    expect(body.user).toEqual({ id: "u-1", name: "张三", email: "a@b.co", image: "https://example.com/a.png" })
    // 治理列不得漏给浏览器
    expect(body.user.passwordVersion).toBeUndefined()
    expect(body.expires).toBe("2026-12-10T00:00:00.000Z")
    // 改写正文后 content-length 必须由框架重算
    expect(res.headers.get("content-length")).toBeNull()
    expect(res.headers.get("content-type")).toContain("application/json")
  })

  it("上游非 2xx 不改写正文（auth 的错误码原样交给调用方）", async () => {
    mocks.fetch.mockResolvedValue(upstream(500, '{"error":"boom"}', { "content-type": "application/json" }))
    const res = await GET(makeRequest({}), ctx(["session"]))
    expect(res.status).toBe(500)
    expect(await res.text()).toBe('{"error":"boom"}')
  })

  it("其他 /api/auth/* 路径照旧原样转发（映射只管 session 一个动词）", async () => {
    mocks.fetch.mockResolvedValue(upstream(200, "{}", { "content-type": "application/json" }))
    await GET(makeRequest({}), ctx(["get-session"]))
    expect(String(mocks.fetch.mock.calls[0][0])).toContain("/api/auth/get-session")
    mocks.fetch.mockClear()
    await GET(makeRequest({}), ctx(["csrf"]))
    expect(String(mocks.fetch.mock.calls[0][0])).toContain("/api/auth/csrf")
  })
})

describe("⑥ 状态码透传", () => {
  it("上游 401 原样返回 401（登录失败不能被吞成 200）", async () => {
    mocks.fetch.mockResolvedValue(upstream(401, '{"error":"invalid"}', { "content-type": "application/json" }))
    const res = await POST(makeRequest({ method: "POST", body: "{}" }), ctx(["sign-in", "email"]))
    expect(res.status).toBe(401)
  })
})

describe("⑦ R81 get-session / list-sessions 不再回显 token（BFF 线过滤）", () => {
  it("GET /api/auth/get-session：剥离 token/sid/issuedAt 与 user.passwordVersion，保留展示字段", async () => {
    const payload = JSON.stringify({
      session: {
        id: "sess-1",
        token: "test-token-xxx",
        sid: "test-sid-xxx",
        issuedAt: 1764900000000,
        expiresAt: "2026-12-10T00:00:00.000Z",
        createdAt: "2026-12-03T00:00:00.000Z",
        ipAddress: "203.0.113.7",
        userAgent: "TestAgent/1.0",
        userId: "u-1",
      },
      user: { id: "u-1", name: "张三", email: "a@b.co", image: null, passwordVersion: 3 },
    })
    mocks.fetch.mockResolvedValue(upstream(200, payload, { "content-type": "application/json" }))
    const res = await GET(makeRequest({}), ctx(["get-session"]))
    expect(res.status).toBe(200)
    const body = (await res.json()) as { session: Record<string, unknown>; user: Record<string, unknown> }
    expect(body.session).not.toHaveProperty("token")
    expect(body.session).not.toHaveProperty("sid")
    expect(body.session).not.toHaveProperty("issuedAt")
    expect(body.user).not.toHaveProperty("passwordVersion")
    expect(body.session.id).toBe("sess-1")
    expect(body.session.expiresAt).toBe("2026-12-10T00:00:00.000Z")
    expect(body.session.ipAddress).toBe("203.0.113.7")
    expect(body.session.userAgent).toBe("TestAgent/1.0")
    expect(body.user.id).toBe("u-1")
    expect(body.user.email).toBe("a@b.co")
    expect(JSON.stringify(body)).not.toContain("test-token-xxx")
    expect(JSON.stringify(body)).not.toContain("test-sid-xxx")
  })

  it("GET /api/auth/list-sessions：数组每条都剥离 token，保留展示字段", async () => {
    const payload = JSON.stringify([
      { id: "sess-1", token: "test-token-aaa", sid: "s1", issuedAt: 1, expiresAt: "2026-12-10T00:00:00.000Z", ipAddress: "203.0.113.7", userId: "u-1" },
      { id: "sess-2", token: "test-token-bbb", sid: "s2", issuedAt: 2, expiresAt: "2026-12-11T00:00:00.000Z", ipAddress: "198.51.100.9", userId: "u-1" },
    ])
    mocks.fetch.mockResolvedValue(upstream(200, payload, { "content-type": "application/json" }))
    const res = await GET(makeRequest({}), ctx(["list-sessions"]))
    expect(res.status).toBe(200)
    const body = (await res.json()) as Array<Record<string, unknown>>
    expect(body).toHaveLength(2)
    for (const item of body) {
      expect(item).not.toHaveProperty("token")
      expect(item).not.toHaveProperty("sid")
      expect(item).not.toHaveProperty("issuedAt")
      expect(typeof item.id).toBe("string")
      expect(item.expiresAt).toBeTruthy()
    }
    expect(JSON.stringify(body)).not.toContain("test-token-aaa")
    expect(JSON.stringify(body)).not.toContain("test-token-bbb")
  })

  it("未登录 → 200 + 字面量 null（过滤不改空会话语义）", async () => {
    mocks.fetch.mockResolvedValue(upstream(200, "null", { "content-type": "application/json" }))
    const res = await GET(makeRequest({}), ctx(["get-session"]))
    expect(res.status).toBe(200)
    expect(await res.text()).toBe("null")
  })

  it("上游非 2xx 不改写正文", async () => {
    mocks.fetch.mockResolvedValue(upstream(401, '{"error":"unauthorized"}', { "content-type": "application/json" }))
    const res = await GET(makeRequest({}), ctx(["get-session"]))
    expect(res.status).toBe(401)
    expect(await res.text()).toBe('{"error":"unauthorized"}')
  })

  it("sign-in 响应不过滤（本次登录签发的 token 是库设计，R81 范围只覆盖会话读取端点）", async () => {
    const payload = JSON.stringify({ token: "test-token-new", user: { id: "u-1", email: "a@b.co" } })
    mocks.fetch.mockResolvedValue(upstream(200, payload, { "content-type": "application/json" }))
    const res = await POST(makeRequest({ method: "POST", body: "{}" }), ctx(["sign-in", "email"]))
    expect(res.status).toBe(200)
    expect(await res.text()).toBe(payload)
  })
})
