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
import { normalizeErrorBody } from "../error-envelope.ts";

export interface AuthHttpHandler {
  /** 处理一个 Node HTTP 请求；返回 true 表示路径已被本 handler 消费。 */
  handle(req: IncomingMessage, res: ServerResponse): Promise<boolean>;
  /** 会话读取的纯函数入口（供 Fastify 侧复用，不必绕 HTTP）。 */
  readSessionFromHeaders(headers: Headers, tokenSubject: string | null | undefined): Promise<SessionGovernance | null>;
}

const SESSION_PATH = "/api/auth-nh/session";

function json(res: ServerResponse, code: number, body: unknown, requestId = ""): void {
  if (res.writableEnded) return;
  // 本仓端点（会话读取）的错误体也要符合统一包络（DS1204-B4）：
  // raw 写出绕过 Fastify 的 onSend 归一化，这里在生产者处补齐。
  // better-auth 原生 /api/auth/* 不经本函数，不受影响。
  const finalBody =
    code >= 400 && body && typeof body === "object" && !Array.isArray(body)
      ? normalizeErrorBody(code, body as Record<string, unknown>, requestId || "req-raw")
      : body;
  const text = JSON.stringify(finalBody);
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
    // Fastify 集成时路由层把对外 requestId 挂在 raw req 上（见下方插件），
    // 独立 node:http 使用时退回客户端 x-request-id 头。
    const requestId =
      (req as unknown as { requestId?: string }).requestId ??
      (typeof req.headers["x-request-id"] === "string" ? req.headers["x-request-id"] : "");
    if (url.pathname === SESSION_PATH) {
      // 会话读取：GET；token subject 从 X-Navhub-Subject 头取（Web 侧签名网关注入），
      // 无 cookie / 验签失败 / 字段缺失 / 串号一律 null（fail-closed，HTTP 401）。
      if (req.method !== "GET") {
        json(res, 405, { error: "Method Not Allowed" }, requestId);
        return true;
      }
      const headers = new Headers();
      const cookie = req.headers.cookie;
      if (cookie) headers.set("cookie", cookie);
      const subject = req.headers["x-navhub-subject"];
      const tokenSubject = typeof subject === "string" && subject.length > 0 ? subject : null;
      const gov = await readSessionFromHeaders(headers, tokenSubject);
      if (!gov) {
        json(res, 401, { error: "未授权：无有效会话或身份不匹配" }, requestId);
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
      // 对外 requestId 挂到 raw req，供 handler 的错误包络使用（与日志同源）
      (req.raw as unknown as { requestId?: string }).requestId =
        (req as unknown as { requestId?: string }).requestId ?? req.id;
      try {
        await handler.handle(req.raw, reply.raw);
        if (!reply.raw.writableEnded) reply.raw.end();
      } catch (err) {
        if (!reply.raw.writableEnded) {
          reply.raw.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
          reply.raw.end(JSON.stringify(normalizeErrorBody(500, { error: "auth handler error", message: err instanceof Error ? err.message : String(err) }, (req as unknown as { requestId?: string }).requestId ?? req.id)));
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
      (req.raw as unknown as { requestId?: string }).requestId =
        (req as unknown as { requestId?: string }).requestId ?? req.id;
      try {
        await handler.handle(req.raw, reply.raw);
        if (!reply.raw.writableEnded) reply.raw.end();
      } catch {
        if (!reply.raw.writableEnded) {
          reply.raw.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
          reply.raw.end(JSON.stringify(normalizeErrorBody(500, { error: "session handler error" }, (req as unknown as { requestId?: string }).requestId ?? req.id)));
        }
      }
    },
  });
}
