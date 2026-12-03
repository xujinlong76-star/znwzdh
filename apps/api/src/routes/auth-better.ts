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
import {
  assertSchemaReady,
  createBetterAuth,
  DEV_ADMIN_EMAIL,
  provisionDevAdmin as ensureDevAdmin,
  readSessionGovernance,
  type DevAdminProvision,
  type SessionGovernance,
} from "../auth-better.ts";

export interface AuthHttpHandler {
  /** 处理一个 Node HTTP 请求；返回 true 表示路径已被本 handler 消费。 */
  handle(req: IncomingMessage, res: ServerResponse): Promise<boolean>;
  /** 会话读取的纯函数入口（供 Fastify 侧复用，不必绕 HTTP）。 */
  readSessionFromHeaders(headers: Headers, tokenSubject: string | null | undefined): Promise<SessionGovernance | null>;
  /** 开发模式本地管理员自动开通（见 auth-better.ts provisionDevAdmin）；生产恒为 skipped。 */
  provisionDevAdmin(email: string, password: string): Promise<DevAdminProvision>;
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

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {    const url = new URL(req.url ?? "/", "http://" + (req.headers.host ?? "localhost"));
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

  async function provisionDevAdmin(email: string, password: string): Promise<DevAdminProvision> {
    return ensureDevAdmin(host.auth, email, password);
  }

  return { handle, readSessionFromHeaders, provisionDevAdmin };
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
      // P0 2026-12-04：Fastify 的默认 JSON 解析器在 handler 执行前已把请求流读完，
      // better-auth 的 toNodeHandler 拿到的 req.raw 是已耗尽的流（readableEnded=true，
      // 且 raw 上没有 .body），better-call 于是把 body 建成 undefined，
      // sign-in/sign-up 等 POST 端点一律 400 VALIDATION_ERROR
      //（[body] Invalid input: expected object, received undefined）。GET 端点无 body，不受影响。
      // 把 Fastify 已解析的 body 挂回 raw：better-call 的 getRequest 有现成的回退分支
      // （maybeConsumedReq.body），会把它重新序列化成流。
      const raw = req.raw as typeof req.raw & { body?: unknown };
      if (raw.body === undefined && req.body !== undefined) {
        raw.body = req.body;
      }
      // P2 丢失的本地管理员旁路恢复（2026-12-04）：空库的开发/E2E 环境没有
      // admin@navhub.local 用户，better-auth sign-in 永远 401。开发总闸开时，
      // 凭有效开发凭证的首次 sign-in 自动开通该用户（P2 前 authorize 在进程内
      // 合成同一身份）；已开通则原生 sign-in 自行校验口令。生产恒跳过。
      // 仅拦截 POST /api/auth/sign-in/email 这一条路径，其它 /api/auth/* 原样透传。
      if (
        req.method === "POST" &&
        (req.raw.url ?? "").split("?")[0] === "/api/auth/sign-in/email" &&
        req.body !== null &&
        typeof req.body === "object"
      ) {
        const signInBody = req.body as Record<string, unknown>;
        const email = typeof signInBody.email === "string" ? signInBody.email : "";
        const password = typeof signInBody.password === "string" ? signInBody.password : "";
        if (email !== "" && password !== "") {
          const provisioned = await handler.provisionDevAdmin(email, password);
          // 'admin' 简写 → 完整邮箱（与 overlay 客户端映射一致；直接调 API 的调用方同样受益）。
          // 只在开通逻辑生效时改写：其它邮箱/生产环境原样透传。
          // raw.body 与 req.body 是同一对象引用，改写自动带到 better-auth 侧。
          if (provisioned !== "skipped") {
            signInBody.email = DEV_ADMIN_EMAIL;
          }
        }
      }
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
