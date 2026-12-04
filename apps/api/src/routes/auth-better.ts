/**
 * better-auth HTTP 宿主路由（ADR-0012 P2 段二）。
 *
 * 做成独立 Node HTTP handler 工厂（不绑 Fastify），便于：
 *  - 端点实测用真 node:http server（非 mock）；
 *  - Fastify 集成时用已解析的 req.body 组装 Fetch Request 走 handleFetch
 *   （不用 reply.hijack + toNodeHandler：Fastify 的 JSON 解析器已在路由前
 *    消费请求体，raw 流是空的，全部 POST 端点会 400，见 authBetterRoutes）。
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
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { toNodeHandler } from "better-auth/node";
import type { AppContext } from "../context.ts";
import {
  assertSchemaReady,
  createBetterAuth,
  githubOAuthConfig,
  readSessionGovernance,
  type SessionGovernance,
} from "../auth-better.ts";

export interface AuthHttpHandler {
  /** 处理一个 Node HTTP 请求；返回 true 表示路径已被本 handler 消费。 */
  handle(req: IncomingMessage, res: ServerResponse): Promise<boolean>;
  /**
   * Fetch 形态入口（供 Fastify 侧用）：better-auth 的 fetch handler 直接收
   * Request / 回 Response。Fastify 已在路由前消费并解析了请求体，`req.body`
   * 是解析后的对象；直接把耗尽的 raw 流交给 toNodeHandler 会读到空体，
   * 全部 POST 端点 400 VALIDATION_ERROR（2026-12-05 实测：原生 node:http
   * 走 handle 时 sign-in 200，同一请求走 Fastify hijack 时 400）。
   */
  handleFetch(request: Request): Promise<Response | null>;
  /** 会话读取的纯函数入口（供 Fastify 侧复用，不必绕 HTTP）。 */
  readSessionFromHeaders(headers: Headers, tokenSubject: string | null | undefined): Promise<SessionGovernance | null>;
}

const SESSION_PATH = "/api/auth-nh/session";
const PROVIDERS_PATH = "/api/auth/providers";

function jsonResponse(code: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: code,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

// 写 JSON 响应：已结束的响应直接返回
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
  // R44：providers 探针的答案在启动时与 better-auth 选项同一时刻固化——
  // 运行时 env 再变也不应让探针与实际接线漂移。
  const githubConfigured = githubOAuthConfig() !== null;

// 从请求头读会话：cookie 换 better-auth 会话，再校验治理字段，失败返回 null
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
        session?: { sid?: string | null; issuedAt?: number | Date | null };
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

  async function handleFetch(request: Request): Promise<Response | null> {
    const url = new URL(request.url);
    if (url.pathname === PROVIDERS_PATH) {
      // 与 node handle 的 providers 分支同一答案（启动时固化的 githubConfigured）。
      if (request.method !== "GET") return jsonResponse(405, { error: "Method Not Allowed" });
      return jsonResponse(200, githubConfigured ? { credentials: true, github: true } : { credentials: true });
    }
    if (url.pathname === SESSION_PATH) {
      if (request.method !== "GET") return jsonResponse(405, { error: "Method Not Allowed" });
      const subject = request.headers.get("x-navhub-subject");
      const tokenSubject = subject && subject.length > 0 ? subject : null;
      const gov = await readSessionFromHeaders(request.headers, tokenSubject);
      if (!gov) return jsonResponse(401, { error: "未授权：无有效会话或身份不匹配" });
      return jsonResponse(200, gov);
    }
    if (url.pathname.startsWith("/api/auth/")) {
      // better-auth 的 fetch handler：直接收 Request，不读 Node 流。
      return host.auth.handler(request);
    }
    return null;
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const url = new URL(req.url ?? "/", "http://" + (req.headers.host ?? "localhost"));
    if (url.pathname === PROVIDERS_PATH) {
      // R44：登录页的能力探针（signin/page.tsx fetch /api/auth/providers）。
      // better-auth 原生没有 providers 端点（此前 404 → 页面的 availableProviders
      // 恒为空，GitHub 入口永远显示“未配置”）。这里按 api 侧真实配置回答：
      // credentials 恒为 true；github 仅当 socialProviders.github 已注册时出现，
      // 与 createBetterAuth 用同一份 env 口径判断，永不漂移。
      if (req.method !== "GET") {
        json(res, 405, { error: "Method Not Allowed" });
        return true;
      }
      json(res, 200, githubConfigured ? { credentials: true, github: true } : { credentials: true });
      return true;
    }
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

  return { handle, handleFetch, readSessionFromHeaders };
}

/**
 * Fastify 插件：把 /api/auth/* 与 /api/auth-nh/* 交给 better-auth。
 * 用 reply.hijack() 接管原始 res，better-auth 的响应逐字节写回，
 * Set-Cookie 不被 Fastify 重写。
 * scope=public：better-auth 自己管 cookie 会话，不走 Bearer token 门槛。
 *
 * 关键：**不**把耗尽的 raw 流交给 toNodeHandler。Fastify 的 JSON 解析器在
 * 路由前已消费请求体（server.ts 的自定义解析器），`req.body` 是解析后的
 * 对象；直接 hijack + toNodeHandler 会让 better-auth 读到空体，全部 POST
 * 端点 400 VALIDATION_ERROR（2026-12-05 实测）。所以这里用 Fastify 已
 * 解析的 body 重新组装一个 Fetch Request，走 `host.auth.handler`（fetch
 * 形态），响应再逐字节写回 raw res。
 */
export async function authBetterRoutes(app: FastifyInstance, opts: { ctx: AppContext }): Promise<void> {
  const handler = await createAuthHttpHandler(opts.ctx);

  async function serveViaFetch(req: FastifyRequest, reply: FastifyReply): Promise<void> {
    reply.hijack();
    try {
      const raw = req.raw;
      const url = new URL(raw.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (value === undefined) continue;
        const lower = key.toLowerCase();
        // host 由 URL 派生；长度/编码类头由 undici 按实际 body 重算，原样透传会挂起。
        if (lower === "host" || lower === "content-length" || lower === "transfer-encoding" || lower === "connection") continue;
        if (Array.isArray(value)) {
          for (const item of value) headers.append(key, item);
        } else {
          headers.set(key, value);
        }
      }
      const method = (req.method ?? "GET").toUpperCase();
      let body: string | undefined;
      if (method !== "GET" && method !== "HEAD" && req.body !== undefined && req.body !== null) {
        // 空 JSON 体时自定义解析器给的是 {}，序列化后是 "{}"，better-auth 可接受。
        body = typeof req.body === "string" ? req.body : JSON.stringify(req.body);
      }
      const request = new Request(url.toString(), { method, headers, body, redirect: "manual" });
      const response = await handler.handleFetch(request);
      if (!response) {
        reply.raw.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
        reply.raw.end(JSON.stringify({ error: "Not Found" }));
        return;
      }
      const outHeaders: Record<string, string | string[]> = {};
      response.headers.forEach((value, key) => {
        if (key.toLowerCase() !== "set-cookie") outHeaders[key] = value;
      });
      const cookies = response.headers.getSetCookie();
      if (cookies.length > 0) outHeaders["set-cookie"] = cookies;
      const buf = Buffer.from(await response.arrayBuffer());
      reply.raw.writeHead(response.status, outHeaders);
      reply.raw.end(buf);
    } catch (err) {
      if (!reply.raw.writableEnded) {
        reply.raw.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
        reply.raw.end(JSON.stringify({ error: "auth handler error", message: err instanceof Error ? err.message : String(err) }));
      }
    }
  }

  app.route({
    method: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    url: "/api/auth/*",
    config: { scope: "public" },
    handler: serveViaFetch,
  });
  app.route({
    method: "GET",
    url: "/api/auth-nh/session",
    config: { scope: "public" },
    handler: serveViaFetch,
  });
}
