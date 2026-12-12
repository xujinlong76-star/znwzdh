/**
 * 推测规则编译 / 工具合成 / P2P 网格信令
 *
 * 由 server.ts 单体按域拆分而来（升级改造方案 P1-3，行为与原实现逐字节一致）。
 */
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import {
  compileSpeculationRules,
  generateFallbackLinkTags,
  parseOpenApiToSpecs,
  P2PMeshNode,
  renderSpeculationRulesScript,
  synthesizeRestTool,
  synthesizeSiteSearchTool,
  httpUrl,
  type MinimalOpenApiSpec,
  type P2PMessage,
} from "@navhub/core";
import { guardedFetch } from "@navhub/ai";
import { webMcp } from "./visual.ts";

import type { AppContext } from "../context.ts";
import { sendRateLimited } from "../error-envelope.ts";
import { identityAllowed, requestIdentityOf } from "./shared.ts";
import { scopeSatisfies } from "../auth.ts";
import { sendError } from "../error-envelope.ts";
/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

/** 动态 REST 工具允许的方法；HEAD/OPTIONS/TRACE 不注册，避免无意义的合成工具。 */
const REST_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
// 判定动态 REST 工具的方法是否受支持（仅 GET / POST / PUT / PATCH / DELETE）


function isSupportedRestSpec(spec: { method?: string }): boolean {
  return REST_METHODS.has((spec.method ?? "GET").toUpperCase());
}

function isTest(): boolean {
  return process.env.NODE_ENV === "test";
}

/**
 * R69 每身份速率与配额（进程内 Map，与 account.ts 的 loginFailures 同口径：
 * 单进程部署够用；多副本下每副本独立计数，仍比「只有限流」多一道按身份的闸）。
 *
 * 速率：每身份每小时最多 30 次注册尝试（注册是低频管理操作，正常用量远低于此）。
 * 配额：每身份最多持有 50 个私有工具（全局表上限 512，见 WebMcpBridge.maxTools；
 * 单身份 50 已足够个人/团队用，超了说明在刷表）。owner 为 null（实例级令牌
 * 未绑定身份）时不计配额，只走速率——全局表上限仍是最后一道闸。
 */
export const SYNTHESIZE_RATE_MAX_PER_HOUR = 30;
export const SYNTHESIZE_RATE_WINDOW_MS = 60 * 60 * 1000;
export const SYNTHESIZE_PER_OWNER_TOOL_QUOTA = 50;
const SYNTHESIZE_RATE_MAX_ENTRIES = 10_000;
const synthesizeAttempts = new Map<string, number[]>();

function evictExpiredSynthesizeAttempts(now: number): void {
  if (synthesizeAttempts.size < SYNTHESIZE_RATE_MAX_ENTRIES) return;
  for (const [k, v] of synthesizeAttempts) {
    // 时间戳按追加顺序排列，末尾即最新一次；空数组直接删
    const last = v[v.length - 1];
    if (last === undefined || now - last > SYNTHESIZE_RATE_WINDOW_MS) synthesizeAttempts.delete(k);
  }
  let overflow = synthesizeAttempts.size - SYNTHESIZE_RATE_MAX_ENTRIES + 1;
  for (const k of synthesizeAttempts.keys()) {
    if (overflow-- <= 0) break;
    synthesizeAttempts.delete(k);
  }
}

/**
 * 记一次注册尝试；超速返回 true。测试环境默认放开（与 accountRateLimit 同口径），
 * 速率本身由单元测试直接覆盖本函数验证（传 max 显式指定阈值）。
 */
export function isSynthesizeRateLimited(
  key: string,
  now = Date.now(),
  max: number = isTest() ? 10_000 : SYNTHESIZE_RATE_MAX_PER_HOUR,
): boolean {
  const fresh = (synthesizeAttempts.get(key) ?? []).filter((t) => now - t < SYNTHESIZE_RATE_WINDOW_MS);
  if (fresh.length >= max) {
    synthesizeAttempts.set(key, fresh);
    return true;
  }
  fresh.push(now);
  evictExpiredSynthesizeAttempts(now);
  synthesizeAttempts.set(key, fresh);
  return false;
}

/** 某身份当前持有的私有工具数（owner 为 null 时返回 0，即不计配额） */
function ownedToolCount(owner: string | null): number {
  if (!owner) return 0;
  return webMcp.listTools(owner).filter((t) => webMcp.ownerOf(t.name) === owner).length;
}

// 请求头归一化为键值记录：Headers / 数组 / 对象三种形态
function headersToRecord(input: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!input) return out;
  if (input instanceof Headers) {
    input.forEach((value, key) => { setOwnRecordValue(out, key, value); });
    return out;
  }
  if (Array.isArray(input)) {
    for (const [key, value] of input as Array<[string, string]>) setOwnRecordValue(out, key, String(value));
    return out;
  }
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    setOwnRecordValue(out, key, String(value));
  }
  return out;
}

/**
 * 把 @navhub/ai 的 guardedFetch 适配成 fetch 形态供动态工具执行器使用。
 *
 * core 的执行器只做字面 IP/重定向校验，无法识别解析到私网的域名；
 * guardedFetch 会解析 DNS 并拒绝私网/环回/云元数据地址，堵住
 * `127.0.0.1.nip.io` 这类 SSRF 绕过。这里透传方法/请求头/请求体，但由
 * guardedFetch 统一做逐跳校验、跨源凭据剥离和 301/302/303 方法降级。
 */
const guardedToolFetch: typeof fetch = async (input, init = {}) => {
  const rawUrl =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;

  const method = (init.method ?? "GET").toUpperCase();
  if (!REST_METHODS.has(method)) {
    throw new Error("动态 REST 工具不支持该方法: " + method);
  }

  const body = init.body == null
    ? undefined
    : typeof init.body === "string"
      ? init.body
      : init.body instanceof URLSearchParams
        ? init.body
        : undefined;
  if (init.body != null && body === undefined) {
    throw new Error("动态 REST 工具仅支持字符串或表单请求体");
  }

  const result = await guardedFetch(rawUrl, {
    timeoutMs: 8_000,
    maxBytes: 512 * 1024,
    maxRedirects: 3,
    allowPrivateNetworks: false,
    userAgent: "NavHub-Agent/5.0 (Dynamic-Synthesizer; guarded)",
  }, {
    method,
    body,
    headers: headersToRecord(init.headers),
    accept: "application/json, text/plain, */*",
  });

  const headers = result.contentType
    ? { "content-type": result.contentType }
    : undefined;

  // Response 构造器禁止 204/205/304 携带 body。
  if (result.status === 204 || result.status === 205 || result.status === 304) {
    return new Response(null, headers ? { status: result.status, headers } : { status: result.status });
  }
  return new Response(result.body, headers ? { status: result.status, headers } : { status: result.status });
};

// 注册 Agent 路由：推测规则、动态工具合成、P2P 信令（SSRF 守卫）
export const agentRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  /**
   * 原生 W3C Speculation Rules 预渲染与预取规则编译器端点
   */
  app.post("/api/speculation/rules", { config: { scope: "public" } }, async (req, reply) => {
    const body = z.object({
      candidates: z.array(z.object({
        url: httpUrl(),
        confidence: z.number().min(0).max(1),
        predictedArrivalMs: z.number().nonnegative(),
      })).min(1).max(200),
      prerenderConfidenceThreshold: z.number().min(0).max(1).optional(),
      prefetchConfidenceThreshold: z.number().min(0).max(1).optional(),
      maxPrerenderCount: z.number().int().min(1).max(5).optional(),
      maxPrefetchCount: z.number().int().min(1).max(10).optional(),
    }).safeParse(req.body ?? {});

    if (!body.success) {
      return sendError(reply, 400, undefined, "参数无效", body.error.issues);
    }

    const payload = compileSpeculationRules(body.data.candidates, {
      prerenderConfidenceThreshold: body.data.prerenderConfidenceThreshold,
      prefetchConfidenceThreshold: body.data.prefetchConfidenceThreshold,
      maxPrerenderCount: body.data.maxPrerenderCount,
      maxPrefetchCount: body.data.maxPrefetchCount,
    });

    return {
      ok: true,
      hasRules: Boolean(payload),
      rules: payload,
      script: payload ? renderSpeculationRulesScript(payload) : "",
      fallbackTags: payload ? generateFallbackLinkTags(payload) : [],
    };
  });

  /**
   * 动态 WebMCP 智能体工具合成器端点 (支持 REST 单端点、站点检索动作与 OpenAPI 规格合成)
   *
   * 路由级限流（每 IP 60 次/分钟，测试环境放开）是防洪水的第一道；每身份速率
   * 与配额见 handler 内的 isSynthesizeRateLimited / SYNTHESIZE_PER_OWNER_TOOL_QUOTA。
   */
  app.post("/api/tools/synthesize", { config: { scope: "public", rateLimit: { max: isTest() ? 10_000 : 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    // 公共写入面：开放模式保持可用；开启鉴权后必须带有效 token（防注册表被匿名滥用）。
    if (!identityAllowed(ctx, req as never)) { return sendError(reply, 401, undefined, "需要 Bearer token"); }
    /**
     * R69：注册工具 = 写进程级共享状态，默认要求持 write 权限的真实令牌，
     * **不限于鉴权开启时**（二选一中取较强的一档）。
     *
     * 依据：
     *  1. 仅凭 scope 校验拦不住匿名：开放模式下 `identityAllowed` 对匿名恒真，
     *     匿名身份 ANONYMOUS_IDENTITY 默认 scopes: []（R04），开放模式的有效 scope
     *     由 server.ts hook 赋 OPEN_MODE_SCOPES（auth.ts）；因此单靠 scope 不能识别
     *     匿名操作者，必须同时要求 `kind !== "anonymous"`——即真实持票身份。
     *  2. 只拦「非 GET/HEAD 注册」的弱档不够：GET 工具同样能把任意公网 URL +
     *     自定义头注入所有客户端可见的工具表（tool poisoning），执行时走服务端
     *     出口 IP 代发请求（开放代理式滥用、借服务端 IP 绕过目标方限流），
     *     且查询串可携带敏感参数外泄。GET 与写方法同判。
     *  3. 代码自身的既定不变量（routes/shared.ts）："不要用 identityAllowed 替换
     *     「写进程级共享状态」这类路由的闸门（POST /api/tools/synthesize），
     *     那些要求的确实是持票"——本次修复只是把该不变量从注释落实为代码。
     * 行为：无令牌匿名 → 401；read 令牌 → 403；write/admin 令牌 → 放行。
     * 开放模式下个人/NAS 部署须用个人令牌（write）注册，不再匿名可用。
     */
    const auth = req.auth;
    if (auth?.kind === "anonymous") {
      return sendError(reply, 401, undefined, "注册动态工具需要 Bearer token（write 权限）");
    }
    if (!scopeSatisfies(auth?.scopes ?? [], "write")) {
      return sendError(reply, 403, undefined, "注册动态工具需要 write 权限（当前令牌不足）");
    }
    // 每身份速率：同一令牌/身份一小时内注册尝试超限即 429（不写审计行，
    // 否则刷 429 请求会把 audit_logs 撑爆——见 server.ts 的同款考量）。
    const rateKey = auth?.tokenId ?? requestIdentityOf(req as never) ?? auth?.actor ?? "unknown";
    if (isSynthesizeRateLimited(rateKey)) {
      return sendError(reply, 429, undefined, "动态工具注册过于频繁，请稍后再试");
    }
    // 私有工具按注册者隔离：同一 owner 才能覆盖同名工具，其他人既看不到也调不到。
    const owner = requestIdentityOf(req as never);
    const body = z.object({
      kind: z.enum(["rest", "site_search", "openapi"]).default("rest"),
      restSpec: z.object({
        name: z.string(),
        description: z.string(),
        url: z.string(),
        method: z.enum(["GET", "POST", "PUT", "DELETE", "PATCH"]).default("GET"),
        headers: z.record(z.string(), z.string()).optional(),
        parameters: z.array(z.object({
          name: z.string(),
          type: z.enum(["string", "number", "boolean"]),
          description: z.string().optional(),
          required: z.boolean().optional(),
          in: z.enum(["query", "path", "body", "header"]),
          default: z.union([z.string(), z.number(), z.boolean()]).optional(),
        })).max(50).optional(),
        bodyType: z.enum(["json", "form"]).optional(),
      }).optional(),
      siteSearchSpec: z.object({
        siteId: z.string(),
        siteName: z.string(),
        searchUrlTemplate: z.string().regex(/^https?:\/\//i, "searchUrlTemplate 必须以 http:// 或 https:// 开头").optional(),
        apiEndpoint: z.string().regex(/^https?:\/\//i, "apiEndpoint 必须以 http:// 或 https:// 开头").optional(),
        category: z.string().optional(),
      }).optional(),
      openApiSpec: z.record(z.string(), z.unknown()).optional(),
    }).safeParse(req.body ?? {});

    if (!body.success) {
      return sendError(reply, 400, undefined, "参数无效", body.error.issues);
    }

    if (body.data.kind === "site_search" && body.data.siteSearchSpec) {
      if (ownedToolCount(owner) >= SYNTHESIZE_PER_OWNER_TOOL_QUOTA) {
        reply.code(429);
        return { error: "每身份动态工具配额已满（上限 " + SYNTHESIZE_PER_OWNER_TOOL_QUOTA + " 个），请先清理旧工具" };
      }
      const syn = synthesizeSiteSearchTool(body.data.siteSearchSpec);
      const reg = webMcp.registerOwnedTool(syn.definition, (p) => syn.handler(p), owner);
      if (!reg.ok) {
        if (reg.reason === "conflict") {
          return sendError(reply, 409, undefined, "同名工具已被其他身份注册（工具名在同一实例内必须唯一）");
        }
        // B9：注册表满也是 429，走统一包络；quota 是注册表的真实容量与剩余（0）
        return sendRateLimited(reply, {
          message: "工具注册表已满（上限 " + webMcp.maxToolCount + "），请联系管理员清理",
          quota: { limit: webMcp.maxToolCount, remaining: 0 },
        });
      }
      // R69 审计日志：只记成功注册（拒绝路径不写行，防刷日志撑爆 audit_logs）。
      // diff 只记工具名/种类/属主，不记完整 URL（查询串可能含敏感参数）。
      await ctx.repo.audit({
        actor: auth?.actor ?? "api",
        actorKind: auth?.kind,
        action: "tools.synthesize.register",
        target: syn.definition.name,
        diff: { kind: "site_search", owner },
        ip: req.ip,
      });
      return {
        ok: true,
        kind: "site_search",
        tool: syn.definition,
        registered: true,
        owner,
      };
    }

    if (body.data.kind === "openapi" && body.data.openApiSpec) {
      const allSpecs = parseOpenApiToSpecs(body.data.openApiSpec as MinimalOpenApiSpec);
      // 只注册受支持的方法；写请求同样走 guardedFetch 的逐跳 SSRF 校验。
      const specs = allSpecs.filter(isSupportedRestSpec);
      // 配额按本次批量将新增的数量预扣，避免一次 openapi 调用绕过单身份上限。
      if (ownedToolCount(owner) + specs.length > SYNTHESIZE_PER_OWNER_TOOL_QUOTA) {
        reply.code(429);
        return { error: "每身份动态工具配额已满（上限 " + SYNTHESIZE_PER_OWNER_TOOL_QUOTA + " 个），请先清理旧工具" };
      }
      const tools = [];
      let conflicts = 0;
      for (const s of specs) {
        const syn = synthesizeRestTool(s, { fetchFn: guardedToolFetch });
        const reg = webMcp.registerOwnedTool(syn.definition, (p) => syn.handler(p), owner);
        if (!reg.ok) {
          if (reg.reason === "conflict") { conflicts++; continue; }
          break;
        }
        tools.push(syn.definition);
      }
      if (tools.length > 0) {
        await ctx.repo.audit({
          actor: auth?.actor ?? "api",
          actorKind: auth?.kind,
          action: "tools.synthesize.register",
          target: `openapi:${tools.length}`,
          diff: { kind: "openapi", owner, tools: tools.map((t) => t.name) },
          ip: req.ip,
        });
      }
      return {
        ok: true,
        kind: "openapi",
        count: tools.length,
        tools,
        registered: tools.length > 0,
        skipped: allSpecs.length - specs.length,
        conflicts,
        capped: tools.length + conflicts < specs.length,
        owner,
      };
    }

    if (body.data.restSpec) {
      if (!isSupportedRestSpec(body.data.restSpec)) {
        return sendError(reply, 400, undefined, "动态 REST 工具仅支持 GET/POST/PUT/PATCH/DELETE 请求");
      }
      if (ownedToolCount(owner) >= SYNTHESIZE_PER_OWNER_TOOL_QUOTA) {
        reply.code(429);
        return { error: "每身份动态工具配额已满（上限 " + SYNTHESIZE_PER_OWNER_TOOL_QUOTA + " 个），请先清理旧工具" };
      }
      const syn = synthesizeRestTool(body.data.restSpec, { fetchFn: guardedToolFetch });
      const reg = webMcp.registerOwnedTool(syn.definition, (p) => syn.handler(p), owner);
      if (!reg.ok) {
        if (reg.reason === "conflict") {
          return sendError(reply, 409, undefined, "同名工具已被其他身份注册（工具名在同一实例内必须唯一）");
        }
        // B9：注册表满也是 429，走统一包络；quota 是注册表的真实容量与剩余（0）
        return sendRateLimited(reply, {
          message: "工具注册表已满（上限 " + webMcp.maxToolCount + "），请联系管理员清理",
          quota: { limit: webMcp.maxToolCount, remaining: 0 },
        });
      }
      await ctx.repo.audit({
        actor: auth?.actor ?? "api",
        actorKind: auth?.kind,
        action: "tools.synthesize.register",
        target: syn.definition.name,
        diff: { kind: "rest", owner, method: body.data.restSpec.method },
        ip: req.ip,
      });
      return {
        ok: true,
        kind: "rest",
        tool: syn.definition,
        registered: true,
        owner,
      };
    }

    return sendError(reply, 400, undefined, "缺少 restSpec、siteSearchSpec 或 openApiSpec 有效配置");
  });

  /**
   * P2P 信令中继端点（内存 broker 转发节点状态消息；服务端中继，
   * 非 WebRTC 直连协商——本站无 RTCPeerConnection 传输，见 U-3 排查登记）
   */
  const p2pBrokerNodes = new Map<string, P2PMeshNode>();
  // 信令 broker 容量与空闲驱逐：Map 无上限增长 = 内存耗尽风险。
  // 驱逐是惰性的（每次请求顺带检查，避免挂 setInterval 导致测试多实例泄漏 timer）。
  const MAX_P2P_NODES = 1000;
  const P2P_NODE_IDLE_MS = 30 * 60 * 1000;
  const P2P_SWEEP_INTERVAL_MS = 5 * 60 * 1000;
  const p2pLastSeen = new Map<string, number>();
  let p2pLastSweep = 0;

  app.post("/api/p2p/signal", { config: { scope: "public", rateLimit: { max: process.env.NODE_ENV === "test" ? 10_000 : 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    // 公共写入面：开放模式保持可用；开启鉴权后必须带有效 token。
    if (!identityAllowed(ctx, req as never)) { return sendError(reply, 401, undefined, "需要 Bearer token"); }
    const body = z.object({
      nodeId: z.string().min(1).max(128),
      message: z.object({
        type: z.enum(["HELLO", "SYNC_REQUEST", "DELTA_BATCH", "ACK", "HEARTBEAT"]),
        senderId: z.string().min(1),
        targetId: z.string().optional(),
        seq: z.number().int().nonnegative(),
        timestamp: z.number().int().positive(),
        payload: z.unknown(),
      }),
    }).safeParse(req.body ?? {});

    if (!body.success) {
      return sendError(reply, 400, undefined, "参数无效", body.error.issues);
    }

    let node = p2pBrokerNodes.get(body.data.nodeId);
    if (!node) {
      const now = Date.now();
      // 惰性驱逐：超过清扫间隔时，删掉空闲超时的节点
      if (now - p2pLastSweep > P2P_SWEEP_INTERVAL_MS) {
        p2pLastSweep = now;
        for (const [id, seen] of p2pLastSeen) {
          if (now - seen > P2P_NODE_IDLE_MS) {
            p2pLastSeen.delete(id);
            p2pBrokerNodes.delete(id);
          }
        }
      }
      if (p2pBrokerNodes.size >= MAX_P2P_NODES) {
        // B9：信令节点满也是 429，走统一包络；quota 是节点表的真实容量与剩余（0）
        return sendRateLimited(reply, {
          message: "信令节点已满（上限 " + MAX_P2P_NODES + "），请稍后重试",
          quota: { limit: MAX_P2P_NODES, remaining: 0 },
        });
      }
      node = new P2PMeshNode(body.data.nodeId);
      p2pBrokerNodes.set(body.data.nodeId, node);
    }
    p2pLastSeen.set(body.data.nodeId, Date.now());

    const outgoing = node.handleIncomingMessage(body.data.message as P2PMessage<any>);
    const peer = node.getPeer(body.data.message.senderId);

    return {
      ok: true,
      nodeId: body.data.nodeId,
      receivedType: body.data.message.type,
      peerState: peer?.state ?? "READY",
      outgoingResponse: outgoing,
      vectorClock: node.store.getVectorClock(),
      activePeers: node.listPeers().length,
    };
  });
};
