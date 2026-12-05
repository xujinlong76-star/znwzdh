/**
 * better-auth HTTP 宿主路由（ADR-0012 P2 段二）。
 *
 * 做成独立 Node HTTP handler 工厂（不绑 Fastify），便于：
 *  - 端点实测用真 node:http server（非 mock）；
 *  - Fastify 集成时用 reply.hijack() 把 raw req/res 交给本 handler。
 *
 * 路径分派（对 Web 透明转发的契约）：
 *  - /api/auth/*         → better-auth 原生 handler（sign-up / sign-in / get-session / sign-out）
 *  - /api/auth-nh/session → 本仓会话读取端点：返回治理字段，fail-closed
 *
 * Set-Cookie 保真：better-auth 原生 handler 直接写 res，属性（__Secure- 前缀 /
 * SameSite / Domain / HttpOnly / Path / Max-Age）由 better-auth 依据 secret 与 baseURL
 * 生成，本层不做任何重写；Web 侧转发只透传 Set-Cookie 原文。
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { FastifyInstance } from "fastify";
import { toNodeHandler } from "better-auth/node";
import type { AppContext } from "../context.ts";
import { assertSchemaReady, createBetterAuth, readSessionGovernance, type SessionGovernance } from "../auth-better.ts";

export interface AuthHttpHandler {
  /** 处理一个 Node HTTP 请求；返回 true 表示路径已被本 handler 消费。 */
  handle(req: IncomingMessage, res: ServerResponse): Promise<boolean>;
  /** 会话读取的纯函数入口（供 Fastify 侧复用，不必绕 HTTP）。 */
  readSessionFromHeaders(headers: Headers, tokenSubject: string | null | undefined): Promise<SessionGovernance | null>;
}

const SESSION_PATH = "/api/auth-nh/session";

/**
 * R81：会话读取响应白名单过滤（`GET /api/auth/get-session` 与
 * `GET /api/auth/list-sessions`，api 侧 HTTP 线）。
 *
 * 只剥离四项：会话对象的 `token`（bearer 凭证本身）、`sid` / `issuedAt`
 * （治理列）与用户对象的 `passwordVersion`（治理列）。保留展示字段
 * id / userId / expiresAt / createdAt / updatedAt / ipAddress / userAgent
 * 与用户 id / name / email / image ——设备列表 UI 只需这些。
 *
 * 为什么不在库内剥离（`returned: false` / hooks.after 均已排除，见修复笔记）：
 * better-auth 把 get-session 端点复用为库内会话读取器
 * （`getSessionFromCtx` 调端点自身并把 `session.response` 存进
 * `ctx.context.session`）；`revokeOtherSessions` / `revokeSession` /
 * `updateSession` 都从 `ctx.context.session.session.token` 读当前会话
 * token。解析层一旦剥离 token，吊销其他会话会连当前会话一起吊销、
 * update-session 直接失效。线上过滤发生在库管线之外，库内形状不动，
 * `readSessionGovernance`（经 `auth.api.getSession` 直读）也不受影响。
 * 治理端点 `/api/auth-nh/session` 本就按设计返回 sid/issuedAt/
 * passwordVersion（服务端 BFF 消费），不在此剥离。
 */
const SESSION_READ_PATHS = new Set(["/api/auth/get-session", "/api/auth/list-sessions"]);

const SESSION_READ_DROPPED_SESSION_KEYS = ["token", "sid", "issuedAt"] as const;

function stripSessionReadSessionObject(session: unknown): unknown {
  if (!session || typeof session !== "object" || Array.isArray(session)) return session;
  const rest = { ...(session as Record<string, unknown>) };
  for (const key of SESSION_READ_DROPPED_SESSION_KEYS) delete rest[key];
  return rest;
}

function stripSessionReadUserObject(user: unknown): unknown {
  if (!user || typeof user !== "object" || Array.isArray(user)) return user;
  const { passwordVersion: _dropped, ...rest } = user as Record<string, unknown>;
  return rest;
}

/** R81：会话读取载荷白名单过滤（`{ session, user }` 或会话数组；其他形状原样返回）。 */
export function stripSessionReadPayload(payload: unknown): unknown {
  if (Array.isArray(payload)) return payload.map((item) => stripSessionReadSessionObject(item));
  if (payload && typeof payload === "object") {
    const obj = payload as Record<string, unknown>;
    if (!obj.session || typeof obj.session !== "object") return payload;
    return {
      ...obj,
      session: stripSessionReadSessionObject(obj.session),
      ...(obj.user && typeof obj.user === "object" ? { user: stripSessionReadUserObject(obj.user) } : {}),
    };
  }
  return payload;
}

function firstHeaderValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * R81：会话读取走 `auth.handler` 直调 + 线上过滤后写回 Node res（不走
 * `toNodeHandler` 的原样透传）。只接 GET——`get-session` 的 POST 在未开
 * `deferSessionRefresh` 时库内恒 405（无 token 可漏），`list-sessions`
 * 本就是 GET-only；其他方法落回原生透传。
 * 状态码与响应头（含会话刷新 `Set-Cookie`）全部保留，只重算
 * `content-length`（过滤后正文变短）。
 */
async function handleSessionReadFiltered(
  req: IncomingMessage,
  res: ServerResponse,
  host: ReturnType<typeof createBetterAuth>,
): Promise<boolean> {
  const proto =
    firstHeaderValue(req.headers["x-forwarded-proto"]) ??
    ((req.socket as { encrypted?: boolean }).encrypted ? "https" : "http");
  const hostHeader = firstHeaderValue(req.headers[":authority"]) ?? firstHeaderValue(req.headers.host) ?? "localhost";
  const webHeaders = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) value.forEach((v) => webHeaders.append(key, v));
    else webHeaders.set(key, value);
  }
  const webReq = new Request(`${proto}://${hostHeader}${req.url ?? "/api/auth/get-session"}`, {
    method: "GET",
    headers: webHeaders,
  });
  const upstream = await host.auth.handler(webReq);
  const text = await upstream.text();
  let body = text;
  if (upstream.ok && (upstream.headers.get("content-type") ?? "").includes("application/json")) {
    try {
      body = JSON.stringify(stripSessionReadPayload(text.trim() === "" ? null : JSON.parse(text)));
    } catch {
      // 非 JSON 原样透传（不因解析失败丢响应）。
    }
  }
  const outHeaders: Record<string, string | string[]> = {};
  upstream.headers.forEach((value: string, key: string) => {
    if (key.toLowerCase() === "set-cookie") return;
    outHeaders[key] = value;
  });
  const cookies =
    typeof upstream.headers.getSetCookie === "function" ? upstream.headers.getSetCookie() : [];
  if (cookies.length > 0) outHeaders["set-cookie"] = cookies;
  else {
    const single = upstream.headers.get("set-cookie");
    if (single) outHeaders["set-cookie"] = single;
  }
  outHeaders["content-length"] = String(Buffer.byteLength(body));
  if (res.writableEnded) return true;
  res.writeHead(upstream.status, outHeaders);
  res.end(body);
  return true;
}

function json(res: ServerResponse, code: number, body: unknown): void {
  if (res.writableEnded) return;
  const text = JSON.stringify(body);
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
  });
  res.end(text);
}

/**
 * 构造 auth HTTP handler（异步：先核对数据库四表 + 三列就绪，再构造实例）。
 */
export async function createAuthHttpHandler(ctx: AppContext): Promise<AuthHttpHandler> {
  await assertSchemaReady(ctx.repo);
  const host = createBetterAuth(ctx);
  const native = toNodeHandler(host.auth);

  async function readSessionFromHeaders(
    headers: Headers,
    tokenSubject: string | null | undefined,
  ): Promise<SessionGovernance | null> {
    try {
      const result = await host.auth.api.getSession({ headers });
      if (!result) return null;
      // result 形状：{ session, user }。治理字段来自 additionalFields（落真列）；
      // email/name 是 better-auth user 标准字段（user 表现成列，零新查询）。
      const raw = result as {
        session?: { sid?: string | null; issuedAt?: number | null };
        user?: { id?: string; email?: string | null; name?: string | null; passwordVersion?: number | null };
      };
      return readSessionGovernance(
        { session: raw.session, user: raw.user },
        tokenSubject,
      );
    } catch {
      // 验签失败 / 会话损坏 → fail-closed
      return null;
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const url = new URL(req.url ?? "/", "http://" + (req.headers.host ?? "localhost"));
    if (url.pathname === SESSION_PATH) {
      // 会话读取：GET；token subject 从 X-Navhub-Subject 头取（Web 侧签名网关注入）。
      // R77 契约：subject 缺失时只验 cookie（三个 Web 调用方调用时还没有 user.id
      // 可传）；subject 一旦提供仍做常量时间比对。无 cookie / 验签失败 /
      // 字段缺失 / 串号一律 null（fail-closed，HTTP 401）。
      if (req.method !== "GET") {
        json(res, 405, { error: "Method Not Allowed" });
        return true;
      }
      const headers = new Headers();
      const cookie = req.headers.cookie;
      if (cookie) headers.set("cookie", cookie);
      const subject = req.headers["x-navhub-subject"];
      const tokenSubject = typeof subject === "string" && subject.length > 0 ? subject : null;
      const gov = await readSessionFromHeaders(headers, tokenSubject);
      if (!gov) {
        json(res, 401, { error: "未授权：无有效会话或身份不匹配" });
        return true;
      }
      json(res, 200, gov);
      return true;
    }
    if (SESSION_READ_PATHS.has(url.pathname) && req.method === "GET") {
      // R81：会话读取先线上过滤再回包（token/sid/issuedAt/passwordVersion
      // 不进浏览器可读的响应）；非 GET 落回原生透传（库内恒 405，无 token 可漏）。
      return handleSessionReadFiltered(req, res, host);
    }
    if (url.pathname.startsWith("/api/auth/")) {
      // better-auth 原生：直接写 raw res，Set-Cookie 原样透传
      await native(req, res);
      return true;
    }
    return false;
  }

  return { handle, readSessionFromHeaders };
}

/**
 * Fastify 插件：把 /api/auth/* 与 /api/auth-nh/* 交给 Node handler。
 * 用 reply.hijack() 接管原始 res，better-auth 直接写 Set-Cookie，逐字节不被 Fastify 重写。
 * scope=public：better-auth 自己管 cookie 会话，不走 Bearer token 门槛。
 */
export async function authBetterRoutes(app: FastifyInstance, opts: { ctx: AppContext }): Promise<void> {
  const handler = await createAuthHttpHandler(opts.ctx);
  app.route({
    method: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    url: "/api/auth/*",
    config: { scope: "public" },
    handler: async (req, reply) => {
      reply.hijack();
      try {
        await handler.handle(req.raw, reply.raw);
        if (!reply.raw.writableEnded) reply.raw.end();
      } catch (err) {
        if (!reply.raw.writableEnded) {
          reply.raw.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
          reply.raw.end(JSON.stringify({ error: "auth handler error", message: err instanceof Error ? err.message : String(err) }));
        }
      }
    },
  });
  app.route({
    method: "GET",
    url: "/api/auth-nh/session",
    config: { scope: "public" },
    handler: async (req, reply) => {
      reply.hijack();
      try {
        await handler.handle(req.raw, reply.raw);
        if (!reply.raw.writableEnded) reply.raw.end();
      } catch {
        if (!reply.raw.writableEnded) {
          reply.raw.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
          reply.raw.end(JSON.stringify({ error: "session handler error" }));
        }
      }
    },
  });
}
