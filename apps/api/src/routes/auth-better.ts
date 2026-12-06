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
  /**
   * 标准 Request/Response 入口。Fastify 全局 JSON parser 会把 body 流读空，
   * 直连 toNodeHandler 时 better-auth 只能看到 body=undefined；Fastify 侧改用这个入口重放 body。
   */
  authRequest(request: Request): Promise<Response>;
}

const SESSION_PATH = "/api/auth-nh/session";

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
      // 会话读取：GET；token subject 从 X-Navhub-Subject 头取（Web 侧签名网关注入），
      // 无 cookie / 验签失败 / 字段缺失 / 串号一律 null（fail-closed，HTTP 401）。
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
    if (url.pathname.startsWith("/api/auth/")) {
      // better-auth 原生：直接写 raw res，Set-Cookie 原样透传
      await native(req, res);
      return true;
    }
    return false;
  }

  return { handle, readSessionFromHeaders, authRequest: (request) => host.auth.handler(request) };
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
        // Fastify 的全局 JSON parser（server.ts: parseAs:'string'）在进 handler 前就把
        // 请求体流读空了。直接把 req.raw 交给 toNodeHandler，better-auth 拿不到 body，
        // 所有 POST /api/auth/* 都会 400 VALIDATION_ERROR（登录、注册、登出一并失效）。
        // 所以这里用 Fastify 已解析好的 req.body 重放一个标准 Request，走 auth.handler。
        const method = (req.raw.method ?? "GET").toUpperCase();
        const origin = "http://" + (req.raw.headers.host ?? "localhost");
        const url = new URL(req.raw.url ?? "/", origin);
        const headers = new Headers();
        for (const [key, value] of Object.entries(req.raw.headers)) {
          if (typeof value === "string") headers.set(key, value);
          else if (Array.isArray(value)) for (const v of value) headers.append(key, v);
        }
        const rawBody = req.body;
        const bodyText =
          method === "GET" || method === "HEAD" || rawBody === undefined || rawBody === null
            ? undefined
            : typeof rawBody === "string"
              ? rawBody
              : Buffer.isBuffer(rawBody)
                ? rawBody.toString("utf8")
                : JSON.stringify(rawBody);
        const response = await handler.authRequest(
          new Request(url, { method, headers, body: bodyText, ...(bodyText ? { duplex: "half" } : {}) }),
        );
        const outHeaders: Array<[string, string]> = [];
        response.headers.forEach((value, key) => {
          if (key.toLowerCase() === "set-cookie") return;
          outHeaders.push([key, value]);
        });
        const cookies =
          typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
        if (cookies.length > 0) for (const c of cookies) outHeaders.push(["set-cookie", c]);
        else {
          const single = response.headers.get("set-cookie");
          if (single) outHeaders.push(["set-cookie", single]);
        }
        const payload = Buffer.from(await response.arrayBuffer());
        reply.raw.writeHead(response.status, outHeaders);
        reply.raw.end(payload);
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
