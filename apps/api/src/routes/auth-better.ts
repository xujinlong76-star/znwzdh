/**
 * better-auth HTTP 宿主路由（ADR-0012 P2 段二）。
 *
 * 核心做成 Web Request→Response 纯函数（handleWeb），两个适配器共用：
 *  - node:http 适配器（handle）：端点实测用真 node:http server（非 mock）；
 *  - Fastify 适配器：用 buffer 内容解析器保住原始请求体后构造 Request。
 *
 * DS1204-A0（P0）：此前 Fastify 集成直接把 req.raw 交给 toNodeHandler，
 * 但 Fastify 的默认 JSON 解析器在 handler 运行前已消费请求流，better-auth
 * 读到空 body → 所有认证 POST（sign-in/sign-up/sign-out）恒 400
 * 「[body] expected object, received undefined」，真实栈上登录不可能成功。
 * node:http 实测绕过了 Fastify 解析层，所以旧测试全绿也测不出。
 * 修法：核心改走 auth.handler(Request)，Fastify 侧以 parseAs:'buffer'
 * 解析器把原始字节交给 handler 构造 Request，流不再被吞。
 *
 * 路径分派（对 Web 透明转发的契约）：
 *  - /api/auth/*         → better-auth 原生 handler（sign-up / sign-in / get-session / sign-out）
 *  - /api/auth/providers → 本仓登录方式探测（DS1204-A1）
 *  - /api/auth-nh/session → 本仓会话读取端点：返回治理字段，fail-closed
 *
 * Set-Cookie 保真：Response 的 set-cookie 用 getSetCookie() 取原始数组
 * 逐条写出，属性（__Secure- 前缀 / SameSite / Domain / HttpOnly / Path /
 * Max-Age）由 better-auth 依据 secret 与 baseURL 生成，本层不做重写；
 * Web 侧转发只透传 Set-Cookie 原文。
 */
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { fromNodeHeaders } from "better-auth/node";
import { z } from "zod";
import type { AppContext } from "../context.ts";
import { resolveAccountIdentifier } from "../account-identifier.ts";
import { buildErrorEnvelope, normalizeErrorBody } from "../error-envelope.ts";
import { assertSchemaReady, createBetterAuth, githubOAuthConfigured, loginLockQuotaLimit, loginLockRemainingSecondsForEmail, readSessionGovernance, runWithLoginClientIp, type SessionGovernance } from "../auth-better.ts";
import { ensureE2eAdminSeeded } from "../admin-seed.ts";
/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

export interface AuthHttpHandler {
  /** 处理一个 Node HTTP 请求；返回 true 表示路径已被本 handler 消费。 */
  handle(req: IncomingMessage, res: ServerResponse): Promise<boolean>;
  /** Web Request 入口；返回 null 表示路径不归本 handler（调用方自行 404）。 */
  handleWeb(request: Request, onLoginEmail?: (email: string) => void): Promise<Response | null>;
  /** 会话读取的纯函数入口（供 Fastify 侧复用，不必绕 HTTP）。 */
  readSessionFromHeaders(headers: Headers, tokenSubject: string | null | undefined): Promise<SessionGovernance | null>;
  /** 登录锁定剩余秒数（派发层组装 429 包络 quota/Retry-After 用）；未锁定 0。 */
  loginLockRemainingSeconds(email: string, ip?: string | null): Promise<number>;
  loginLockQuotaLimit(email: string, ip?: string | null): Promise<number>;
}

const SESSION_PATH = "/api/auth-nh/session";
const PROVIDERS_PATH = "/api/auth/providers";

/** 保留原媒体类型及 Origin，表单 CSRF、凭据校验、签发 cookie 仍由原生 handler 负责。 */
async function prepareSignIn(request: Request, repo: AppContext["repo"]) {
  const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  const form = type === "application/x-www-form-urlencoded";
  if (!form && type !== "application/json") return null;
  const text = await request.clone().text();
  let body: Record<string, unknown>;
  try {
    body = form ? Object.fromEntries(new URLSearchParams(text)) : JSON.parse(text);
  } catch {
    return null; // 非法请求交原生解析器处理
  }
  const identifier = body?.email ?? body?.identifier;
  if (typeof identifier !== "string") return null;
  const byUsername = !identifier.includes("@");
  const account = await resolveAccountIdentifier(repo, identifier);
  // 仅用一次的保留域地址：未命中、歧义及旧库畸形邮箱也走原生未知邮箱的
  // 哑哈希 + INVALID_EMAIL_OR_PASSWORD，不能以 INVALID_EMAIL 或快速返回暴露差异。
  const email = account && (!byUsername || z.email().safeParse(account.email).success)
    ? account.email
    : `${randomUUID()}@navhub.local`;
  if (body.email === email) return { request, email, byUsername };
  body.email = email;
  delete body.identifier;
  const headers = new Headers(request.headers);
  headers.delete("content-length");
  const forwarded = new Request(request, {
    headers,
    body: form ? new URLSearchParams(body as Record<string, string>).toString() : JSON.stringify(body),
  });
  return { request: forwarded, email, byUsername };
}


function jsonResponse(code: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: code,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

/**
 * 构造 auth HTTP handler（异步：先核对数据库四表 + 三列就绪，再构造实例）。
 */
export async function createAuthHttpHandler(ctx: AppContext): Promise<AuthHttpHandler> {
  await assertSchemaReady(ctx.repo);
  const host = createBetterAuth(ctx);
  // R44：providers 探针的答案在启动时与 better-auth 选项同一时刻固化——
  // 运行时 env 再变也不应让探针与实际接线漂移。
  const githubConfigured = githubOAuthConfigured();
  // E2E/dev 专用 admin 播种（env 门控，生产默认关；见 admin-seed.ts 安全边界）。
  // 显式开启时播种失败抛错，让 E2E 启动期 loud-fail 而非逐条超时。
  const seed = await ensureE2eAdminSeeded(ctx, host);
  if (seed.seeded) {
    console.info("[navhub-auth] E2E admin 已播种（NAVHUB_E2E_ADMIN_SEED=1）");
  }

// 从请求头读会话：cookie 换 better-auth 会话，再校验治理字段，失败返回 null。
  // tokenSubject 语义（§6.2 单跳化）：
  //  - 传了 subject（X-Navhub-Subject，网关/独立会话注入）→ 严格绑定校验，
  //    subject 必须与验签出的 user.id 相等，串号即 null；
  //  - 未传（null/undefined）→ 自解模式：身份只取本次 getSession 验签结果
  //    （与旧第一跳 /api/auth/get-session 完全相同的验签，现进程内完成），
  //    绝不接受客户端断言的身份；治理校验（sid/passwordVersion）照跑。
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
      const subject =
        tokenSubject != null && tokenSubject.length > 0
          ? tokenSubject
          : typeof raw.user?.id === "string" && raw.user.id.length > 0
            ? raw.user.id
            : null;
      return readSessionGovernance(
        { session: raw.session, user: raw.user },
        subject,
      );
    } catch {
      // 验签失败 / 会话损坏 → fail-closed
      return null;
    }
  }

  async function handleWeb(request: Request, onLoginEmail?: (email: string) => void): Promise<Response | null> {
    const url = new URL(request.url);
    if (url.pathname === SESSION_PATH) {
      // 会话读取：GET。带 X-Navhub-Subject → 严格绑定校验（网关注入 subject
      // 的调用方）；不带 → 自解模式，身份只取 cookie 验签结果（§6.2 单跳化，
      // Web 侧不再串行预取 get-session）。无 cookie / 验签失败 / 字段缺失 /
      // 串号一律 null（fail-closed，HTTP 401）。
      if (request.method !== "GET") {
        return jsonResponse(405, buildErrorEnvelope({ status: 405, message: "Method Not Allowed", requestId: request.headers.get("x-request-id") ?? undefined, retryable: false }));
      }
      const headers = new Headers();
      const cookie = request.headers.get("cookie");
      if (cookie) headers.set("cookie", cookie);
      const subject = request.headers.get("x-navhub-subject");
      const tokenSubject = subject && subject.length > 0 ? subject : null;
      const gov = await readSessionFromHeaders(headers, tokenSubject);
      if (!gov) {
        // 401 走统一错误包络（error-envelope-coverage 守卫）：本桥接 hijack 原始
        // 响应、绕过 server.ts 的 onSend 归一化，生产者必须自己给齐包络字段。
        return jsonResponse(401, buildErrorEnvelope({ status: 401, message: "未授权：无有效会话或身份不匹配", requestId: request.headers.get("x-request-id") ?? undefined, retryable: false }));
      }
      // provider 供 Web 侧 canonicalUserId 收敛身份（better-auth 邮箱用户
      // provider_id='credential'；缺省时 Web 会误加 github: 前缀致吊销核对串号）。
      let provider: string | null = null;
      try {
        const rows = await ctx.repo.raw(
          "SELECT provider_id FROM account WHERE user_id = ? ORDER BY created_at ASC LIMIT 1",
          [gov.userId],
        );
        const pid = rows[0]?.provider_id;
        provider = typeof pid === "string" && pid.length > 0 ? pid : null;
      } catch {
        provider = null;
      }
      return jsonResponse(200, { ...gov, provider });
    }
    if (url.pathname === PROVIDERS_PATH) {
      // 登录页探测可用登录方式（DS1204-A1）。此路径是 next-auth 时代的契约，
      // better-auth 无对应端点、恒 404，致 GitHub 入口永远显示「未配置」。
      // 这里按与 socialProviders 挂载同一判定（githubOAuthConfigured）返回，
      // 形状保持 next-auth 的「provider id 为键」口径，登录页零改动。
      if (request.method !== "GET") {
        return jsonResponse(405, buildErrorEnvelope({ status: 405, message: "Method Not Allowed", requestId: request.headers.get("x-request-id") ?? undefined, retryable: false }));
      }
      return jsonResponse(200, {
        credentials: { id: "credentials", name: "Credentials", type: "credentials" },
        ...(githubConfigured
          ? { github: { id: "github", name: "GitHub", type: "oauth" } }
          : {}),
      });
    }
    if (url.pathname.startsWith("/api/auth/")) {
      // 原生账号变更端点停用（fullscan-1211 C2-F9）：change-password 只改
      // account.password、不写 users.password_hash、不 bump password_version，
      // 后续投影同步会把旧密码写回；update-user/change-email 绕过资料改绑
      // 的保留域与验证流；delete-user 绕过 DELETE /api/me 的完整清理。
      // 这些操作一律走站内入口（/api/me/password、PATCH /api/me/profile、
      // DELETE /api/me），原生端点直接 404。
      const disabledNative = new Set([
        "/api/auth/change-password",
        "/api/auth/update-user",
        "/api/auth/change-email",
        "/api/auth/delete-user",
      ]);
      if (disabledNative.has(url.pathname)) {
        return jsonResponse(404, buildErrorEnvelope({ status: 404, message: "该入口已停用，请在账号设置中操作", requestId: request.headers.get("x-request-id") ?? undefined, retryable: false }));
      }
      if (request.method === "POST" && url.pathname === "/api/auth/sign-in/email") {
        const login = await prepareSignIn(request, ctx.repo);
        if (login) {
          onLoginEmail?.(login.email);
          const response = await host.auth.handler(login.request);
          if (!login.byUsername || !response.ok) return response;
          // better-auth 成功体默认包含 user.email；用户名入口不回显解析出的邮箱。
          const data = await response.json() as { user?: { email?: string } };
          if (data.user) delete data.user.email;
          const headers = new Headers(response.headers);
          headers.delete("content-length");
          return new Response(JSON.stringify(data), { status: response.status, headers });
        }
      }
      // better-auth 原生 handler：吃 Web Request，Set-Cookie 原样透传
      return host.auth.handler(request);
    }
    return null;
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const url = new URL(req.url ?? "/", "http://" + (req.headers.host ?? "localhost"));
    const method = (req.method ?? "GET").toUpperCase();
    let body: Buffer | undefined;
    if (method !== "GET" && method !== "HEAD") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
      }
      body = Buffer.concat(chunks);
    }
    const request = new Request(url, {
      method,
      headers: fromNodeHeaders(req.headers),
      body: body && body.length > 0 ? body : undefined,
    });
    const response = await runWithLoginClientIp(req.socket?.remoteAddress ?? null, () => handleWeb(request));
    if (!response) return false;
    writeResponse(res, response);
    return true;
  }

  return {
    handle,
    handleWeb,
    readSessionFromHeaders,
    loginLockRemainingSeconds: (email: string, ip?: string | null) => loginLockRemainingSecondsForEmail(ctx.repo, email, ip ?? null),
    loginLockQuotaLimit: async (email: string, ip?: string | null) => {
      const rows = await ctx.repo.raw(
        "SELECT a.password AS password FROM account a JOIN \"user\" u ON u.id = a.user_id WHERE u.email = ? AND a.provider_id = 'credential' LIMIT 1",
        [email],
      );
      const hash = rows[0]?.password as unknown;
      return typeof hash === "string" && hash.length > 0 ? loginLockQuotaLimit(hash, ip ?? null) : 0;
    },
  };
}

/** 把 Web Response 写回 Node ServerResponse：set-cookie 逐条保真。导出仅供测试直接覆盖 arrayBuffer 拒收分支（零行为变更）。 */
export function writeResponse(res: ServerResponse, response: Response): void {
  if (res.writableEnded) return;
  const headers: Record<string, string | string[]> = {};
  response.headers.forEach((value, key) => {
    if (key.toLowerCase() === "set-cookie") return;
    setOwnRecordValue(headers, key, value);
  });
  const setCookies = response.headers.getSetCookie();
  if (setCookies.length > 0) headers["set-cookie"] = setCookies;
  res.writeHead(response.status, headers);
  void response.arrayBuffer().then(
    (buf) => res.end(Buffer.from(buf)),
    () => res.end(),
  );
}

/** Fastify 请求 → Web Request：body 已被 buffer 解析器保住（见插件内解析器注册）。 */
function toWebRequest(req: FastifyRequest): Request {
  const host = req.headers.host ?? "localhost";
  const url = new URL(req.url, "http://" + host);
  const method = req.method.toUpperCase();
  const rawBody = (req as { body?: unknown }).body;
  const body =
    method !== "GET" && method !== "HEAD" && Buffer.isBuffer(rawBody) && rawBody.length > 0
      ? rawBody
      : undefined;
  const headers = fromNodeHeaders(req.headers);
  // 包络 requestId 与 server.ts 的 onRequest 别名同源：桥接响应绕过 onSend
  // 归一化，请求 id 必须在这里注入，handleWeb 的错误包络才对得上日志。
  if (!headers.get("x-request-id")) {
    const rid = (req as { requestId?: string }).requestId ?? req.id;
    if (rid) headers.set("x-request-id", rid);
  }
  return new Request(url, {
    method,
    headers,
    body,
  });
}

async function fastifyDispatch(
  handler: AuthHttpHandler,
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  reply.hijack();
  try {
    // 只在本次派发内保留实际送验的邮箱，429 不再从原始请求体读用户名或二次解析。
    let email = "";
    const response = await runWithLoginClientIp(req.ip ?? null, () =>
      handler.handleWeb(toWebRequest(req), (resolved) => { email = resolved; }),
    );
    if (!response) {
      reply.raw.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
      reply.raw.end(JSON.stringify({ error: "not found" }));
      return;
    }
    // 登录锁定 429（R43）：better-auth 原生形状只有 {code,message}，B9 契约
    // 要求统一包络 + 真实剩余锁定时长（quota/Retry-After 同源）。剩余秒数按
    // 请求邮箱查锁定表实算（与 verify 同一进程内计数），不写死窗口值。
    if (response.status === 429 && req.url.startsWith("/api/auth/sign-in/")) {
      const text = await response.text();
      let parsed: Record<string, unknown> = {};
      try {
        const p = JSON.parse(text) as unknown;
        if (p && typeof p === "object" && !Array.isArray(p)) parsed = p as Record<string, unknown>;
      } catch {
        parsed = {};
      }
      const remaining = await handler.loginLockRemainingSeconds(email, req.ip ?? null);
      const quotaLimit = await handler.loginLockQuotaLimit(email, req.ip ?? null);
      const requestId = (req as unknown as { requestId?: string }).requestId ?? req.id;
      const envelope = buildErrorEnvelope({
        status: 429,
        code: "RATE_LIMITED",
        message: typeof parsed.message === "string" ? parsed.message : "登录失败次数过多，请 15 分钟后再试",
        requestId,
        retryable: true,
        quota: { limit: quotaLimit || 5, remaining: 0, resetAfterSeconds: remaining, retryAfterSeconds: remaining },
      });
      reply.raw.writeHead(429, {
        "Content-Type": "application/json; charset=utf-8",
        "Retry-After": String(remaining),
        "Cache-Control": "no-store",
      });
      reply.raw.end(JSON.stringify(envelope));
      return;
    }
    // hijack 后 onSend 归一化安全网不生效：本仓自有端点（会话读取/登录方式
    // 探测）的 JSON 错误体在这里补齐统一包络；/api/auth/* 是 better-auth
    // 原生形状，与 server.ts onSend 豁免同口径，原样透传。
    if (response.status >= 400 && !req.url.startsWith("/api/auth/")) {
      const ctype = response.headers.get("content-type") ?? "";
      if (ctype.includes("json")) {
        const text = await response.text();
        let parsed: unknown = null;
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = null;
        }
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const requestId = (req as unknown as { requestId?: string }).requestId ?? req.id;
          const normalized = normalizeErrorBody(
            response.status,
            parsed as Record<string, unknown>,
            requestId,
          );
          const headers = new Headers(response.headers);
          headers.delete("content-length");
          writeResponse(
            reply.raw,
            new Response(JSON.stringify(normalized), { status: response.status, headers }),
          );
          return;
        }
        writeResponse(
          reply.raw,
          new Response(text, { status: response.status, headers: response.headers }),
        );
        return;
      }
    }
    writeResponse(reply.raw, response);
  } catch (err) {
    // D-08：兜底只回固定文案 + requestId；err.message 可能含内网地址/上游细节，
    // 只进服务端日志，不回未认证的公开 auth 调用方。
    const requestId = (req as { requestId?: string }).requestId ?? req.id;
    console.error("auth handler error [%s]:", requestId, err);
    if (!reply.raw.writableEnded) {
      reply.raw.writeHead(500, { "Content-Type": "application/json; charset=utf-8", "x-request-id": requestId });
      reply.raw.end(JSON.stringify({ ok: false, error: "INTERNAL", code: "INTERNAL", message: "认证服务暂时不可用，请稍后重试", requestId }));
    }
  }
}

/**
 * Fastify 插件：把 /api/auth/* 与 /api/auth-nh/* 交给 auth handler。
 * 用 reply.hijack() 接管原始 res，Set-Cookie 逐条保真、不被 Fastify 重写。
 * scope=public：better-auth 自己管 cookie 会话，不走 Bearer token 门槛。
 *
 * DS1204-A0：本插件在自己的封装上下文里把 JSON 与兜底内容类型都注册为
 * buffer 解析器——Fastify 默认 JSON 解析器会先消费请求流，better-auth 再
 * 读 raw 流只能读到空 body。buffer 解析后 handler 用原始字节构造
 * Web Request，请求体完整到达 better-auth。
 */
export async function authBetterRoutes(app: FastifyInstance, opts: { ctx: AppContext }): Promise<void> {
  const handler = await createAuthHttpHandler(opts.ctx);
  const bufferParser = (
    _req: FastifyRequest,
    body: Buffer,
    done: (err: Error | null, body?: Buffer) => void,
  ) => done(null, body);
  // 内置 JSON 解析器须先移除才能同名替换（Fastify 不允许重复注册）
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "buffer" }, bufferParser);
  app.addContentTypeParser("*", { parseAs: "buffer" }, bufferParser);
  app.route({
    method: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    url: "/api/auth/*",
    config: { scope: "public" },
    handler: (req, reply) => fastifyDispatch(handler, req, reply),
  });
  app.route({
    method: "GET",
    url: "/api/auth-nh/session",
    config: { scope: "public" },
    handler: (req, reply) => fastifyDispatch(handler, req, reply),
  });
}
