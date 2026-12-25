/**
 * MCP Streamable HTTP 传输（标准协议实现）+ 兼容的 REST 便捷端点。
 *
 * ## 为什么要有这一层
 *
 * 旧实现只提供 `POST /tools/<name>` 这种"自定义 REST"，任何标准 MCP 客户端
 * （Claude Desktop 的 mcp-remote、Cursor、各种 SDK）都连不上——它们说的是
 * JSON-RPC 的 `initialize` / `tools/list` / `tools/call`。
 * 本文件用官方 SDK 的 `StreamableHTTPServerTransport` 实现 **MCP Streamable
 * HTTP 传输规范**（有状态会话 + SSE），同时保留旧端点不破坏既有脚本。
 *
 * ## 路由
 *
 *   GET    /health       进程存活（鉴权前，不泄露能力枚举）
 *   POST   /mcp          标准 MCP：客户端 -> 服务端 JSON-RPC（initialize/tools/list/tools/call…）
 *   GET    /mcp          标准 MCP：服务端 -> 客户端 SSE 流
 *   DELETE /mcp          标准 MCP：结束会话
 *   GET    /tools        兼容端点：工具清单
 *   POST   /tools/<name> 兼容端点：调用单个工具
 *
 * ## 安全措施（对齐 MCP Security Best Practices）
 *
 *  1. **默认只监听 127.0.0.1**（见 http.ts），不默认对外暴露。
 *  2. **必须提供 Bearer token**（NAVHUB_MCP_TOKEN），除非显式
 *     NAVHUB_MCP_ALLOW_INSECURE=true（仅供本地调试，且只放行 read）。
 *  3. **校验 Origin**：不在白名单的浏览器跨站请求一律拒绝，防 DNS rebinding / CSRF。
 *  4. token 的 scope 决定可见/可调用的工具集合，且**每个请求**都重新校验 token，
 *     token 一旦失效，已建立的会话也随之失效。
 *  5. 会话空闲超时自动回收，避免内存泄漏；请求体上限 1MB。
 *  6. 会话与并发流有上限（默认 100 会话 / 每会话 4 条流）：无上限时，一个
 *     客户端可以建无限会话、每会话挂无限条 SSE 流，把内存与文件描述符耗尽。
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomUUID, timingSafeEqual, createHash } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { AppContext } from "@navhub/api";
// 这两个 Origin 白名单函数由 @navhub/api 的 src/index.ts 再导出 apps/api/src/cors-origins.ts。
// 若本地 tsc 报 TS2305「has no exported member」，通常是共享 node_modules 的
// @navhub/api workspace 链接被并行 worktree 劫持；先核对链接目标再跑 pnpm install，
// 不要改这里的实现或断言（W937/W943/W951 已实证基线 6/6 绿）。
import {
  scopeSatisfies,
  hashToken,
  parseScopes,
  normalizeOriginAllowlist,
  parseOriginAllowlist,
} from "@navhub/api";
import { createHandlers } from "@navhub/mcp/handlers";
import { createMcpServer } from "@navhub/mcp/mcp-server";
import { TOOL_DEFS, type McpScope, type ToolContext } from "@navhub/mcp";
import {
  enforceEgressGates,
  toolCallNames,
  MCP_QUOTA_EXCEEDED,
  type EgressGateResult,
} from "./egress-gates.ts";

export interface McpHttpOptions {
  /** 应用上下文（数据库 / 检索 / AI），由调用方装配以便测试注入 */
  ctx: AppContext;
  /** Bearer token；为空且 allowInsecure 时进入只读调试模式 */
  token?: string;
  /** 允许的浏览器 Origin；为空表示拒绝一切带 Origin 的跨站请求（CLI 客户端无 Origin） */
  allowedOrigins?: string[];
  /** 已授权 token 的 scope（默认 read,write） */
  scopes?: McpScope[];
  /** 审计身份（默认 mcp:http） */
  actor?: string;
  /** 本地调试：无 token 时放行只读能力（默认关闭） */
  allowInsecure?: boolean;
  /** 会话空闲回收阈值（默认 30 分钟） */
  sessionIdleMs?: number;
  /**
   * 并存会话上限（默认 100）。达到上限时新的 initialize 回 429，
   * 已有会话不受影响；上限是「防资源耗尽」不是「配额」，配到 0 = 禁用新会话。
   */
  maxSessions?: number;
  /**
   * 每会话并存的服务端 → 客户端 SSE 流上限（默认 4）。
   * 一条流就是一个挂起的响应 + 文件描述符；单个会话挂几十条流通常是
   * 客户端泄漏或恶意占用，超限的 GET /mcp 回 429。
   */
  maxStreamsPerSession?: number;
  /**
   * 每窗口工具调用配额（默认 120/60s，环境变量 NAVHUB_MCP_RATE_LIMIT 覆盖）。
   * 配额门 + 审计门在此处统一挂载（ADR-0008 双签裁定③）。
   */
  rateLimit?: number;
}

/** MCP 规范：请求体大小上限（与旧 REST 端点一致） */
const MAX_BODY_BYTES = 1_000_000;
/** 会话与并发流的默认上限（M23） */
const DEFAULT_MAX_SESSIONS = 100;
const DEFAULT_MAX_STREAMS_PER_SESSION = 4;

interface McpSession {
  transport: StreamableHTTPServerTransport;
  /** 会话建立时的身份（token 未变则后续请求复用；每请求仍会重新校验 token） */
  toolCtx: ToolContext;
  /**
   * 会话绑定（2026-11-06 深扫 S-3）：记录建会话时的 token 指纹 / scopes / ownerIdentity。
   * 旧实现只校验「当前 token 有效」，一个持有**另一个有效只读 token** 的调用方，
   * 只要拿到泄露的 Mcp-Session-Id，就能复用创建时带 write/admin 的 server
   * （tools 清单与 requireScope 都闭包在旧 toolCtx 上），形成会话固定/权限提升。
   */
  binding: SessionBinding;
  lastSeen: number;
  /** 进行中的 GET SSE 流数量：有活跃流时不回收会话 */
  activeStreams: number;
}

interface SessionBinding {
  /** sha256(bearer) —— 不存明文 token */
  tokenHash: string;
  /** 排序后的 scopes，避免集合顺序差异导致误判 */
  scopesKey: string;
  ownerIdentity: string | null;
}

/** 从 bearer 与 toolCtx 构造绑定；bearer 为空（insecure 调试模式）时用固定哨兵 */
function makeBinding(bearer: string | null, toolCtx: ToolContext): SessionBinding {
  const tokenHash = bearer
    ? createHash("sha256").update(bearer, "utf8").digest("hex")
    : "insecure-no-token";
  return {
    tokenHash,
    scopesKey: [...toolCtx.scopes].sort().join(","),
    ownerIdentity: toolCtx.ownerIdentity ?? null,
  };
}

// 两份会话绑定是否同一身份：token 指纹、scopes 与归属人三者全等才算同一会话。
function bindingMatches(a: SessionBinding, b: SessionBinding): boolean {
  return a.tokenHash === b.tokenHash && a.scopesKey === b.scopesKey && a.ownerIdentity === b.ownerIdentity;
}

// 定长比较两个字符串，避免时序侧信道泄露 token 前缀。
function secureEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

// 校验 JSON-RPC 2.0 消息形态：批量须非空且逐条合法；响应消息无 method，只认 jsonrpc 版本。
function isValidJsonRpcMessage(body: unknown): boolean {
  if (Array.isArray(body)) return body.length > 0 && body.every(isValidJsonRpcMessage);
  if (typeof body !== "object" || body === null) return false;
  const m = body as { jsonrpc?: unknown; method?: unknown };
  // 响应消息没有 method，但有 result/error；只要 jsonrpc 版本对就放行，交给传输层判定
  return m.jsonrpc === "2.0";
}

// 判断请求体是否包含 initialize 方法（单条或批量中任一条）。
function isInitialize(body: unknown): boolean {
// 判断单条消息是否为 initialize 请求。
  const has = (m: unknown) =>
    typeof m === "object" && m !== null && (m as { method?: unknown }).method === "initialize";
  return Array.isArray(body) ? body.some(has) : has(body);
}

/**
 * 创建 MCP Streamable HTTP 服务（含兼容 REST 端点）。
 * @param opts 服务选项：应用上下文、token、白名单、会话与配额上限等
 * @returns Node http.Server；会话空闲回收定时器随服务关闭一并清理
 */
export function createMcpHttpServer(opts: McpHttpOptions): Server {
  const token = opts.token ?? "";
  const allowInsecure = opts.allowInsecure === true;
  // 与 API NAVHUB_CORS_ORIGINS 同一解析口径（@navhub/api cors-origins）；
  // 默认值/语义不变：空 = 拒绝一切带 Origin 的浏览器请求，`*` 只是字面条目。
  const allowedOrigins = normalizeOriginAllowlist(opts.allowedOrigins ?? []);
  // ADR-0008 门三：静态引导 token 默认只读，要写权限须显式配置 scopes。
  const scopes = opts.scopes ?? (["read"] as McpScope[]);
  const actor = opts.actor ?? "mcp:http";
  const sessionIdleMs = opts.sessionIdleMs ?? 30 * 60 * 1000;
  const maxSessions = opts.maxSessions ?? DEFAULT_MAX_SESSIONS;
  const maxStreamsPerSession = opts.maxStreamsPerSession ?? DEFAULT_MAX_STREAMS_PER_SESSION;
  const rateLimit = opts.rateLimit ?? 120;

  const handlers = createHandlers(opts.ctx) as Record<string, (a: unknown, t: ToolContext) => Promise<unknown>>;
  const sessions = new Map<string, McpSession>();

  // 优雅关闭（§6.3）：在途请求计数（含 SSE 流——传输关闭后响应随之结束，
  // 计数自然回落）。shutdown 时先关传输再等计数归零，超时强关连接。
  let inFlightRequests = 0;
  let drainWaiters: Array<() => void> = [];
  const notifyDrain = () => {
    if (inFlightRequests > 0) return;
    const waiters = drainWaiters;
    drainWaiters = [];
    for (const w of waiters) w();
  };

  /** 提取 Bearer 明文（仅用于计算会话绑定指纹，不落日志、不回响应） */
  function bearerOf(req: IncomingMessage): string | null {
    const header = req.headers.authorization ?? "";
    const match = header.match(/^Bearer\s+(.+)$/i);
    return match?.[1]?.trim() || null;
  }

// 校验本次请求的身份：Origin 白名单 → insecure 调试模式 → 静态 token → 表内 token；任一失败返回 null。
  async function auth(req: IncomingMessage): Promise<ToolContext | null> {
    // Origin 校验：浏览器跨站请求只在白名单内放行
    const origin = req.headers.origin;
    if (typeof origin === "string" && origin && !allowedOrigins.includes(origin)) return null;

    if (allowInsecure && token === "") {
      // 调试模式：放行全部只读能力（仍拒绝写/管理）。警告日志见 http.ts 启动时输出。
      const list: McpScope[] = ["read"];
      return { actor: "mcp:insecure", scopes: list, has: (s) => scopeSatisfies(list, s), ownerIdentity: null };
    }

    const header = req.headers.authorization ?? "";
    const match = header.match(/^Bearer\s+(.+)$/i);
    const bearer = match?.[1]?.trim();
    if (!bearer) return null;

    // 1) 静态引导 token（内存比对，视同 admin）——与 REST 的 NAVHUB_BOOTSTRAP_TOKEN 同性质
    if (token !== "" && secureEqual(bearer, token)) {
      const list = [...new Set<McpScope>(scopes)];
      return { actor, scopes: list, has: (s) => scopeSatisfies(list, s), ownerIdentity: null };
    }

    // 2) 查 api_tokens 表（与 REST 同源同逻辑；findApiTokenByHash 已过滤吊销与过期）：
    //    管理页 /admin/tokens 签发的 token 必须同时适用于 REST 与 MCP HTTP，
    //    否则「凭据页声称供 MCP 使用、实际只看环境变量」的脱节会再次出现。
    try {
      const record = await opts.ctx.repo.findApiTokenByHash(hashToken(bearer));
      if (!record) return null;
      const tableScopes = parseScopes(record.scopes.join(","));
      if (tableScopes.length === 0) return null;
      const list = [...new Set<McpScope>(tableScopes as McpScope[])];
      // 用户级个人令牌带 owner_identity：用户域工具（list_favorites 等）据此限定可见范围
      return { actor: "mcp:" + record.name, scopes: list, has: (s) => scopeSatisfies(list, s), ownerIdentity: record.ownerIdentity };
    } catch {
      // DB 查询失败（如只读打开）——不让整条 MCP 链路崩掉，退回未授权
      return null;
    }
  }

// 攒够全量 Buffer 再整体解码：避免跨 socket 分片的多字节字符被拆成 U+FFFD；超 1MB 或非法 JSON 返回失败原因。
  async function readJsonBody(req: IncomingMessage): Promise<{ ok: true; body: unknown } | { ok: false; reason: "toolarge" | "invalid" }> {
    // 必须攒够再整体解码：`raw += chunk` 把每个 Buffer 单独按 UTF-8 转字符串，
    // 跨 socket 分片的多字节汉字被拆成 U+FFFD——JSON 照样解析成功，
    // 但写进库的中文标题/描述已经是坏的。
    const chunks: Buffer[] = [];
    let received = 0;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
      received += buf.length;
      if (received > MAX_BODY_BYTES) return { ok: false, reason: "toolarge" };
      chunks.push(buf);
    }
    const raw = Buffer.concat(chunks, received).toString("utf8");
    if (!raw.trim()) return { ok: true, body: {} };
    try {
      return { ok: true, body: JSON.parse(raw) };
    } catch {
      return { ok: false, reason: "invalid" };
    }
  }

// 取请求头首值（数组形态只取第一个）。
  function headerValue(req: IncomingMessage, name: string): string | undefined {
    const v = req.headers[name];
    return Array.isArray(v) ? v[0] : v;
  }

  /**
   * ADR-0008 三道门的统一执行点：把识别出的工具名交给出口门模块做配额+审计。
   * 非工具调用（names 为空）直接放行。批量 tools/call 每个工具各计一次。
   */
  async function runGates(
    req: IncomingMessage,
    toolCtx: ToolContext,
    names: string[],
  ): Promise<EgressGateResult | null> {
    if (names.length === 0) return null;
    let last: EgressGateResult | null = null;
    for (const name of names) {
      last = await enforceEgressGates({
        repo: opts.ctx.repo,
        actor: toolCtx.actor,
        limit: rateLimit,
        ip: req.socket.remoteAddress ?? undefined,
      }, name);
      if (!last.allowed) return last; // 任一超限即拒绝整批
    }
    return last;
  }

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    inFlightRequests++;
    res.once("close", () => {
      inFlightRequests--;
      notifyDrain();
    });
// 回 JSON 响应：已结束的响应不再重复写。
    const send = (code: number, body: unknown) => {
      if (res.writableEnded) return;
      const text = JSON.stringify(body);
      res.writeHead(code, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": Buffer.byteLength(text),
      });
      res.end(text);
    };
    // ARCH-10 收口第一步（2026-12-14）：兼容端点 /tools* 标记弃用。
    // Sunset 给调用方明确迁移期限；到期后若调用计数为零再删端点，
    // 在此之前行为不变（旧脚本不被突然打断）。标准入口是 POST /mcp。
    const markLegacyTools = () => {
      res.setHeader("Deprecation", "true");
      res.setHeader("Sunset", "Mon, 14 Jun 2027 00:00:00 GMT");
      res.setHeader("Link", '</mcp>; rel="successor-version"');
    };

    try {
      let url: URL;
      try {
        url = new URL(req.url ?? "/", "http://" + (req.headers.host ?? "localhost"));
      } catch {
        return send(400, { error: "Invalid Host or URL" });
      }

    if (req.method === "GET" && url.pathname === "/health") {
      // 精简版健康检查：鉴权前不泄露 capabilities / 工具数（枚举攻击面）。
      return send(200, { ok: true });
    }

    // 每个请求都重新校验 token：token 失效则已建立的会话一起失效
    const toolCtx = await auth(req);
    if (!toolCtx) {
      res.setHeader("WWW-Authenticate", "Bearer");
      return send(401, { error: "未授权：需要有效的 Bearer token，且来源必须被允许" });
    }
    // 本次请求的会话绑定（S-3）：token 指纹 + scopes + ownerIdentity。
    const currentBinding = makeBinding(bearerOf(req), toolCtx);

    /* ---------------- 标准 MCP Streamable HTTP ---------------- */

    if (url.pathname === "/mcp") {
      const sid = headerValue(req, "mcp-session-id");
      // MCP 端点的错误一律用 JSON-RPC 2.0 错误体（id:null），标准客户端才能识别
      const rpcError = (code: number, message: string) =>
        send(code, { jsonrpc: "2.0", error: { code: -32000, message }, id: null });

      if (req.method === "GET") {
        // 服务端 -> 客户端 SSE 流：必须携带有效会话
        const session = sid ? sessions.get(sid) : undefined;
        if (!session) return rpcError(404, "Session not found");
        // S-3：会话必须绑定当前调用方身份，否则销毁并拒绝（防会话固定/权限提升）
        if (!bindingMatches(session.binding, currentBinding)) {
          sessions.delete(sid!);
          return rpcError(403, "Session identity mismatch：该会话属于另一个 token / scope / owner");
        }
        // M23：单会话并发流上限——一条流一个挂起响应，超限直接拒绝，不排队
        if (session.activeStreams >= maxStreamsPerSession) {
          return rpcError(429, "Too many concurrent streams for this session");
        }
        session.lastSeen = Date.now();
        session.activeStreams++;
        res.once("close", () => {
          session.activeStreams--;
          session.lastSeen = Date.now();
        });
        return await session.transport.handleRequest(req, res);
      }

      if (req.method === "DELETE") {
        const session = sid ? sessions.get(sid) : undefined;
        if (!session) return rpcError(404, "Session not found");
        if (!bindingMatches(session.binding, currentBinding)) {
          sessions.delete(sid!);
          return rpcError(403, "Session identity mismatch：无权结束该会话");
        }
        sessions.delete(sid!);
        return await session.transport.handleRequest(req, res);
      }

      if (req.method !== "POST") {
        res.setHeader("Allow", "GET, POST, DELETE");
        return rpcError(405, "Method Not Allowed");
      }

      const parsed = await readJsonBody(req);
      if (!parsed.ok) return rpcError(parsed.reason === "toolarge" ? 413 : 400, parsed.reason === "toolarge" ? "Request body too large" : "Parse error: Invalid JSON");
      if (!isValidJsonRpcMessage(parsed.body)) return rpcError(400, "Invalid JSON-RPC 2.0 message");

      // ADR-0008 门一/门二：识别 tools/call 后跑配额 + 审计（两通道统一）。
      // initialize / tools/list / ping / 响应消息不含 tools/call → names 为空 → 放行。
      const gateNames = toolCallNames(parsed.body);
      if (gateNames.length > 0) {
        const gate = await runGates(req, toolCtx, gateNames);
        if (gate && !gate.allowed) {
          res.setHeader("Retry-After", String(gate.retryAfterSeconds));
          return send(429, {
            jsonrpc: "2.0",
            error: { code: MCP_QUOTA_EXCEEDED, message: "MCP_QUOTA_EXCEEDED" },
            id: null,
          });
        }
      }

      // 已有会话：复用（传输层自行处理请求/通知/响应）
      if (sid) {
        const session = sessions.get(sid);
        if (!session) return rpcError(404, "Session not found（Mcp-Session-Id 无效或已过期）");
        // S-3：即使当前 token 有效，若与建会话时的身份不一致（不同 token /
        // 更窄 scopes / 不同 owner），也拒绝复用——闭包里的 toolCtx 仍带旧权限。
        if (!bindingMatches(session.binding, currentBinding)) {
          sessions.delete(sid!);
          return rpcError(403, "Session identity mismatch：该会话属于另一个 token / scope / owner");
        }
        session.lastSeen = Date.now();
        return await session.transport.handleRequest(req, res, parsed.body);
      }

      // 无会话：规范要求第一条消息只能是 initialize
      if (!isInitialize(parsed.body)) {
        return rpcError(400, "Bad Request: No valid session ID provided");
      }

      // M23：并存会话上限——建会话前判，满了就拒绝，不挤掉已有会话
      if (sessions.size >= maxSessions) {
        return rpcError(429, "Too many sessions：服务端并存会话已达上限，请稍后重试");
      }

      const transport = new StreamableHTTPServerTransport({
// 新会话 id 用随机 UUID 生成。
        sessionIdGenerator: () => randomUUID(),
        enableJsonResponse: true,
        maxRequestBodySize: MAX_BODY_BYTES,
// 会话建好后登记进会话表，开始记空闲时间。
        onsessioninitialized: (sessionId) => {
          sessions.set(sessionId, { transport, toolCtx, binding: currentBinding, lastSeen: Date.now(), activeStreams: 0 });
        },
      });
      // 注意：必须在 connect 之前挂 onclose——Protocol.connect 会把它串起来保留
      transport.onclose = () => {
        const id = transport.sessionId;
        if (id) sessions.delete(id);
      };
      const mcp = createMcpServer(opts.ctx, toolCtx);
      await mcp.connect(transport);
      return await transport.handleRequest(req, res, parsed.body);
    }

    /* ---------------- 兼容端点（旧脚本 / 简单探活） ---------------- */

    if (req.method === "GET" && url.pathname === "/tools") {
      markLegacyTools();
      return send(200, {
        tools: TOOL_DEFS.filter((t) => toolCtx.has(t.scope)).map((t) => ({
          name: t.name, description: t.description, scope: t.scope, mutating: t.mutating,
        })),
      });
    }

    if (req.method === "POST" && url.pathname.startsWith("/tools/")) {
      markLegacyTools();
      const name = url.pathname.slice("/tools/".length);
      const def = TOOL_DEFS.find((t) => t.name === name);
      if (!def) return send(404, { error: "未知工具：" + name });
      const handler = handlers[name];
      if (!handler) return send(501, { error: "工具未实现：" + name });

      const parsed = await readJsonBody(req);
      if (!parsed.ok) return send(parsed.reason === "toolarge" ? 413 : 400, { error: parsed.reason === "toolarge" ? "请求体过大" : "请求体不是合法 JSON" });

      // ADR-0008 门一/门二：兼容端点同样受配额 + 审计约束（防绕道）。
      const gate = await runGates(req, toolCtx, [name]);
      if (gate && !gate.allowed) {
        res.setHeader("Retry-After", String(gate.retryAfterSeconds));
        return send(429, { error: "MCP_QUOTA_EXCEEDED", retryAfterSeconds: gate.retryAfterSeconds });
      }

      try {
        return send(200, await handler(parsed.body, toolCtx));
      } catch (err) {
        // 原始 err.message 可能含内部路径/上游地址/堆栈片段，不回调用方
        // （CodeQL stack-trace-exposure）；详情只进服务端日志。权限类保持
        // 403 语义，其余 400，文案统一分类化。
        const message = err instanceof Error ? err.message : String(err);
        const status = message.includes("权限") ? 403 : 400;
        console.error(
          `[mcp] 兼容端点工具执行失败 name=${name.replace(/[\r\n]+/g, " ")} status=${status} err=${message.slice(0, 500).replace(/[\r\n]+/g, " ")}`,
        );
        return send(status, {
          error: status === 403 ? "权限不足：当前 token 无权执行该工具" : "工具执行失败（详情见服务端日志）",
        });
      }
    }

      return send(404, {
        error: "未知路径",
        hint: "MCP: POST /mcp（标准 Streamable HTTP）| GET /tools | POST /tools/<name> | GET /health",
      });
    } catch (fatalErr) {
      if (!res.writableEnded) {
        send(500, {
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal server error" },
          id: null,
        });
      }
    }
  });

  // 会话空闲回收：有活跃 SSE 流的会话不回收
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [id, s] of sessions) {
      if (s.activeStreams === 0 && now - s.lastSeen > sessionIdleMs) {
        sessions.delete(id);
        void s.transport.close().catch(() => undefined);
      }
    }
  }, Math.max(Math.floor(sessionIdleMs / 3), 30_000));
  sweep.unref?.();

  server.on("close", () => {
    clearInterval(sweep);
    for (const s of sessions.values()) void s.transport.close().catch(() => undefined);
    sessions.clear();
  });

  shutdownStates.set(server, {
    sessions,
    inFlight: () => inFlightRequests,
    waitDrain: () =>
      inFlightRequests === 0
        ? Promise.resolve()
        : new Promise<void>((resolve) => drainWaiters.push(resolve)),
    stopSweep: () => clearInterval(sweep),
  });

  return server;
}

interface McpShutdownState {
  sessions: Map<string, McpSession>;
  inFlight: () => number;
  waitDrain: () => Promise<void>;
  stopSweep: () => void;
}

const shutdownStates = new WeakMap<Server, McpShutdownState>();

/**
 * MCP HTTP 服务优雅关闭（§6.3，SIGTERM 路径）：
 *  1. 停会话回收定时器、停接受新连接（server.close）；
 *  2. 关闭全部活跃传输——SSE 流随之结束，客户端收到流终止而非连接重置；
 *  3. 等在途请求（含在途工具调用）排空，至多等 timeoutMs；
 *  4. 超时仍未排空则强关全部连接（在途调用被明确终止，不无限挂起进程）。
 * @param server createMcpHttpServer 返回的服务
 * @param timeoutMs 排空上限毫秒（默认 10s）
 * @returns drained=true 表示在途请求在上限内全部完成
 */
export async function shutdownMcpHttpServer(
  server: Server,
  timeoutMs = 10_000,
): Promise<{ drained: boolean }> {
  const state = shutdownStates.get(server);
  state?.stopSweep();

  const closed = new Promise<void>((resolve) => {
    server.close(() => resolve());
  });

  if (state) {
    const transports = [...state.sessions.values()].map((s) => s.transport);
    state.sessions.clear();
    await Promise.all(transports.map((t) => t.close().catch(() => undefined)));
  }

  let drained = true;
  if (state && state.inFlight() > 0) {
    drained = await Promise.race([
      state.waitDrain().then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), Math.max(0, timeoutMs))),
    ]);
  }

  if (!drained) {
    server.closeAllConnections?.();
  }
  await closed;
  return { drained };
}

/** 从环境变量构造选项（http.ts 的启动入口使用；测试直接传 options） */
export function mcpHttpOptionsFromEnv(ctx: AppContext): McpHttpOptions {
  // ADR-0008 门三：默认 read（原 read,write）——静态 token 默认只读，写须显式开启。
  const scopes = (process.env.NAVHUB_MCP_SCOPES ?? "read")
    .split(",").map((s) => s.trim()).filter(Boolean) as McpScope[];
  // 非法/非正数回退默认：上限配错（0 除外，0 = 显式禁用新会话）不能把服务变成「谁都连不上还不报错」
  const envInt = (key: string, fallback: number): number => {
    const raw = process.env[key]?.trim();
    if (raw === undefined || raw === "") return fallback;
    const n = Number(raw);
    return Number.isInteger(n) && n >= 0 ? n : fallback;
  };
  return {
    ctx,
    token: process.env.NAVHUB_MCP_TOKEN ?? "",
    allowInsecure: process.env.NAVHUB_MCP_ALLOW_INSECURE === "true",
    allowedOrigins: parseOriginAllowlist(process.env.NAVHUB_MCP_ALLOWED_ORIGINS),
    scopes,
    actor: process.env.NAVHUB_MCP_ACTOR ?? "mcp:http",
    maxSessions: envInt("NAVHUB_MCP_MAX_SESSIONS", DEFAULT_MAX_SESSIONS),
    maxStreamsPerSession: envInt("NAVHUB_MCP_MAX_STREAMS_PER_SESSION", DEFAULT_MAX_STREAMS_PER_SESSION),
    rateLimit: envInt("NAVHUB_MCP_RATE_LIMIT", 120),
  };
}
