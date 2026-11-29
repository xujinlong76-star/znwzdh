/**
 * 插件核心写端点的 `Idempotency-Key` 钩子。
 *
 * 覆盖（与 `apps/api/src/idempotency.ts` 的作用域/过期策略一致）：
 *   - POST /api/plugins（发布提交）
 *   - POST /api/plugins/import（导入即发布）
 *   - POST /api/plugins/:slug/install（安装）
 *   - POST /api/plugins/:slug/versions（版本创建）
 *   - POST /api/plugins/:slug/reviews（评价提交）
 *
 * 机制（两个钩子，注册在 `pluginRoutes` 组合入口、分段路由注册之前，
 * 只作用于本插件的路由，不影响站内其他写端点）：
 *   - `preHandler`：无键 → 放行；键非法 → 400；命中已完成信封且请求体一致 →
 *     直接回放首次响应（`idempotency-replayed: true` 头，处理器不执行）；
 *     同键不同体 → 409；命中进行中占位 → 409；未命中 → 写占位声明再放行业务。
 *   - `onSend`：重放的响应不重复落库；2xx 把首次响应写进幂等表；非 2xx
 *     删占位行，客户端修正后可用同一键重试。
 *
 * 时序：`preHandler` 在签名校验（`preValidation`）之后跑，身份已可信；
 * 作用域身份走 `resolveCanonicalIdentity`，与各路由处理器的落库身份同口径
 * （身份合并后旧 id 重放仍命中同一作用域）。无法确定身份时不做幂等保护、
 * 正常执行（宁可少保护，不可错隔离）。
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AppContext } from "../context.ts";
import {
  IDEMPOTENCY_REPLAYED_HEADER,
  claimIdempotency,
  deleteIdempotency,
  hashRequestBody,
  idempotencyTtlMs,
  lookupIdempotency,
  qualifyHttpIdempotencyKey,
  readIdempotencyKey,
  storeIdempotency,
  validateIdempotencyKey,
  type IdempotencyEnvelope,
} from "../idempotency.ts";
import { badRequest, conflict, requestIdentityOf, resolveCanonicalIdentity } from "./shared.ts";

/** 覆盖的插件核心写端点（`METHOD + 路由模板`）。 */
export const IDEMPOTENT_PLUGIN_ROUTES: ReadonlySet<string> = new Set([
  "POST /api/plugins",
  "POST /api/plugins/import",
  "POST /api/plugins/:slug/install",
  "POST /api/plugins/:slug/versions",
  "POST /api/plugins/:slug/reviews",
]);

interface IdempotencyRequestState {
  qualifiedKey: string;
  requestHash: string;
  replayed: boolean;
}

function requestState(req: FastifyRequest): IdempotencyRequestState | undefined {
  return (req as unknown as { __idempotency?: IdempotencyRequestState }).__idempotency;
}

function setRequestState(req: FastifyRequest, state: IdempotencyRequestState): void {
  (req as unknown as { __idempotency?: IdempotencyRequestState }).__idempotency = state;
}

/** 命中覆盖清单时返回 `METHOD + 路由模板`，否则 null（钩子直接放行）。 */
function idempotencyEndpointOf(req: FastifyRequest): string | null {
  const url = (req as { routeOptions?: { url?: string } }).routeOptions?.url;
  if (typeof url !== "string") return null;
  const endpoint = `${req.method} ${url}`;
  return IDEMPOTENT_PLUGIN_ROUTES.has(endpoint) ? endpoint : null;
}

/** 作用域身份：canonical 身份；管理员导入等无终端身份时用 token actor 兜底。 */
async function idempotencyScopeIdentity(ctx: AppContext, req: FastifyRequest): Promise<string | null> {
  const raw = requestIdentityOf(req as never);
  if (raw) return resolveCanonicalIdentity(ctx, raw);
  const actor = (req as { auth?: { actor?: string } }).auth?.actor;
  return actor ?? null;
}

/**
 * 回放首次响应并等待发送完成再返回。
 *
 * 必须 `await reply.send(...)`：Fastify 5 的 `reply.sent` 只在响应真正写完
 * （`raw.writableEnded`）后才为真，`reply.send()` 本身是异步启动 onSend
 * 管线、立即返回；不等它写完就从 preHandler 返回，`preHandlerCallback`
 * 里的 `if (reply.sent) return` 看不到已发送、会继续执行处理器——
 * 响应是重放的旧结果、落库却又执行了一次（探针实测：重放命中仍多出一行
 * `slug-2`）。`await reply` 等的是 Reply 的 thenable（写完才 resolve）。
 */
async function replayStored(
  reply: FastifyReply,
  req: FastifyRequest,
  qualifiedKey: string,
  requestHash: string,
  envelope: IdempotencyEnvelope,
): Promise<void> {
  setRequestState(req, { qualifiedKey, requestHash, replayed: true });
  reply.header(IDEMPOTENCY_REPLAYED_HEADER, "true");
  reply.code(envelope.status);
  await reply.send(envelope.body);
}

export function registerPluginIdempotencyHooks(app: FastifyInstance, ctx: AppContext): void {
  app.addHook("preHandler", async (req, reply) => {
    const endpoint = idempotencyEndpointOf(req);
    if (!endpoint) return;
    const clientKey = readIdempotencyKey(req.headers as Record<string, unknown>);
    if (!clientKey) return;
    const keyError = validateIdempotencyKey(clientKey);
    if (keyError) {
      // 同上：不等发送完成就返回，处理器会继续执行。
      await reply.send(badRequest(reply, keyError));
      return;
    }
    const identity = await idempotencyScopeIdentity(ctx, req);
    if (!identity) return;
    const qualifiedKey = qualifyHttpIdempotencyKey(endpoint, identity, clientKey);
    const requestHash = hashRequestBody(req.body);

    const lookup = await lookupIdempotency(ctx.repo, qualifiedKey);
    if (lookup.found && !lookup.pending) {
      if (lookup.envelope.requestHash !== requestHash) {
        await reply.send(
          conflict(reply, "同一 Idempotency-Key 对应不同的请求内容，请换一个新键重试", {
            code: "IDEMPOTENCY_KEY_CONFLICT",
          }),
        );
        return;
      }
      await replayStored(reply, req, qualifiedKey, requestHash, lookup.envelope);
      return;
    }
    if (lookup.found && lookup.pending) {
      await reply.send(
        conflict(reply, "同一 Idempotency-Key 的请求正在处理中，请稍后重试", {
          code: "IDEMPOTENCY_IN_PROGRESS",
        }),
      );
      return;
    }

    // 未命中：先写占位声明拿到执行权，再放行业务。并发同键在这一步被拦下。
    const claimed = await claimIdempotency(ctx.repo, qualifiedKey, requestHash);
    if (claimed.found && !claimed.pending) {
      if (claimed.envelope.requestHash !== requestHash) {
        await reply.send(
          conflict(reply, "同一 Idempotency-Key 对应不同的请求内容，请换一个新键重试", {
            code: "IDEMPOTENCY_KEY_CONFLICT",
          }),
        );
        return;
      }
      await replayStored(reply, req, qualifiedKey, requestHash, claimed.envelope);
      return;
    }
    if (claimed.found && claimed.pending) {
      await reply.send(
        conflict(reply, "同一 Idempotency-Key 的请求正在处理中，请稍后重试", {
          code: "IDEMPOTENCY_IN_PROGRESS",
        }),
      );
      return;
    }
    setRequestState(req, { qualifiedKey, requestHash, replayed: false });
  });

  app.addHook("onSend", async (req, reply, payload) => {
    const state = requestState(req);
    if (!state || state.replayed) return payload;
    if (reply.statusCode < 200 || reply.statusCode >= 300) {
      // 执行失败：删占位行，客户端修正后可用同一键重试。
      await deleteIdempotency(ctx.repo, state.qualifiedKey);
      return payload;
    }
    let body: unknown = null;
    try {
      body = typeof payload === "string" ? JSON.parse(payload) : payload;
    } catch {
      body = payload;
    }
    await storeIdempotency(ctx.repo, state.qualifiedKey, {
      version: 1,
      status: reply.statusCode,
      body,
      requestHash: state.requestHash,
      expiresAt: Date.now() + idempotencyTtlMs(),
    }).catch(() => {
      // 幂等落库失败不能把一次已成功的业务写翻成失败：下次重放会重新执行。
    });
    return payload;
  });
}
