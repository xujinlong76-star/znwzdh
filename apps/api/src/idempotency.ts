/**
 * 插件核心写端点的客户端幂等键（`Idempotency-Key` 请求头）。
 *
 * 复用已有的 `idempotency` 表（`key TEXT PRIMARY KEY, response TEXT, created_at`），
 * 与 MCP 的 `withIdempotency`（`packages/mcp/src/handlers/shared.ts`）同一存储、
 * 同一作用域化思路：调用方给的键只是短字符串，裸键落库会跨端点/跨身份串味，
 * 所以先拼作用域再哈希成 64 位十六进制（顺带不把调用方原文与身份名存进表里）。
 *
 * 信封（`response` 列的 JSON）：
 *   `{ version: 1, status, body, requestHash, expiresAt, pending }`
 *   - `status` / `body`：首次执行的 HTTP 状态码与 JSON 响应体；
 *   - `requestHash`：请求体的稳定哈希——同键不同体是客户端误用/冲突，返回 409，
 *     而不是静默返回别人的结果；
 *   - `expiresAt`：过期时间戳（毫秒）。过期后键失效，视作未命中、重新执行并覆盖旧行；
 *   - `pending`：占位声明。并发同键请求在首次执行完成前到达时看到 pending，
 *     直接 409（`IDEMPOTENCY_IN_PROGRESS`），而不是各执行一次；执行失败
 *     （非 2xx）时占位行被删除，客户端修正后可用同一键重试。
 *
 * 作用域：`[endpoint, identity, clientKey]`——
 *   - `endpoint`：`METHOD + 路由模板`（如 `POST /api/plugins/:slug/install`），
 *     同一键换端点是新操作；
 *   - `identity`：调用方身份（canonical 身份；管理员导入用 token actor 兜底），
 *     跨用户同键隔离；
 *   - `clientKey`：客户端传的 `Idempotency-Key` 头（去首尾空白，1–128 字符）。
 *
 * TTL：环境变量 `NAVHUB_IDEMPOTENCY_TTL_MS`，默认 24 小时（86_400_000 毫秒）。
 *   非法/非正数时回退默认值。过期行在命中时懒删除，不另起清理任务。
 *
 * 无键 → 正常执行，不写幂等记录。只对 2xx 响应落库：4xx/5xx 不存，
 * 客户端修正请求后可用同一键重试。
 */
import { createHash } from "node:crypto";

/** 客户端幂等键头的最大长度（超长直接 400，避免无界键撑表）。 */
export const MAX_IDEMPOTENCY_KEY_LENGTH = 128;

/** 默认 TTL：24 小时。 */
export const DEFAULT_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

/** 并发占位声明的最长存活：进程中途退出时，后到的同键请求最多等这么久。 */
export const IDEMPOTENCY_CLAIM_TTL_MS = 60 * 1000;

export const IDEMPOTENCY_REPLAYED_HEADER = "idempotency-replayed";

/** 幂等存储的最小口径：仓储 `raw` / `run`（`ctx.repo` 直接满足）。 */
export interface IdempotencyStore {
  raw(sql: string, params?: unknown[]): Promise<Array<Record<string, unknown>>>;
  run(sql: string, params?: unknown[]): Promise<unknown>;
}

export interface IdempotencyEnvelope {
  version: 1;
  /** 首次执行的 HTTP 状态码（仅 2xx 会落库）。 */
  status: number;
  /** 首次执行的 JSON 响应体（按 JSON 值存取）。 */
  body: unknown;
  /** 请求体的稳定哈希（见 hashRequestBody）。 */
  requestHash: string;
  /** 过期时间戳（毫秒 epoch）。 */
  expiresAt: number;
  /** true = 执行中的占位声明，尚无结果。 */
  pending?: boolean;
}

export type IdempotencyLookup =
  | { found: false }
  | { found: true; pending: true }
  | { found: true; pending: false; envelope: IdempotencyEnvelope };

/** TTL（毫秒）：`NAVHUB_IDEMPOTENCY_TTL_MS`，非法/非正数时回退默认 24 小时。 */
export function idempotencyTtlMs(nowEnv: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(nowEnv.NAVHUB_IDEMPOTENCY_TTL_MS);
  if (Number.isFinite(raw) && raw > 0) return Math.floor(raw);
  return DEFAULT_IDEMPOTENCY_TTL_MS;
}

/** 读 `Idempotency-Key` 请求头：缺失/空串一律视为无键（正常执行）。 */
export function readIdempotencyKey(headers: Record<string, unknown>): string | null {
  const raw = headers["idempotency-key"] ?? headers["Idempotency-Key"];
  if (typeof raw !== "string") return null;
  const key = raw.trim();
  return key.length > 0 ? key : null;
}

/** 校验客户端键：返回错误文案，无错返回 null。 */
export function validateIdempotencyKey(key: string): string | null {
  if (key.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    return `Idempotency-Key 不能超过 ${MAX_IDEMPOTENCY_KEY_LENGTH} 个字符`;
  }
  if (/[\u0000-\u001f\u007f]/.test(key)) {
    return "Idempotency-Key 不能包含控制字符";
  }
  return null;
}

/** 稳定序列化：递归按键排序，同一请求体在不同键序下哈希一致。 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

/** 请求体哈希：body 为 undefined 时按 null 计（无 body 的写请求也能参与比对）。 */
export function hashRequestBody(body: unknown): string {
  return createHash("sha256").update(stableStringify(body ?? null)).digest("hex");
}

/**
 * 作用域化键：`sha256([endpoint, identity, clientKey])`，与 MCP 的
 * `qualifyIdempotencyKey` 同构（工具名 → 端点模板、actor → 身份）。
 */
export function qualifyHttpIdempotencyKey(endpoint: string, identity: string, key: string): string {
  return createHash("sha256").update(JSON.stringify([endpoint, identity, key])).digest("hex");
}

function parseEnvelope(raw: unknown): IdempotencyEnvelope | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<IdempotencyEnvelope>;
    if (
      parsed &&
      parsed.version === 1 &&
      typeof parsed.status === "number" &&
      typeof parsed.requestHash === "string" &&
      typeof parsed.expiresAt === "number" &&
      "body" in parsed
    ) {
      return parsed as IdempotencyEnvelope;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * 查键：命中且未过期返回信封；过期行懒删除后视作未命中；
 * pending 占位超期（`IDEMPOTENCY_CLAIM_TTL_MS`）同样视作未命中并清掉，
 * 让崩溃后残留的占位不至于永久堵住这个键。
 */
export async function lookupIdempotency(
  store: IdempotencyStore,
  qualifiedKey: string,
  nowMs: number = Date.now(),
): Promise<IdempotencyLookup> {
  const rows = await store.raw("SELECT response, created_at FROM idempotency WHERE key = ?", [qualifiedKey]);
  const row = rows[0];
  if (!row) return { found: false };
  const envelope = parseEnvelope(row.response);
  if (!envelope) {
    await store.run("DELETE FROM idempotency WHERE key = ?", [qualifiedKey]).catch(() => {
      // Best-effort cleanup: malformed cached responses are never replayed; a failed delete is treated as a cache miss.
    });
    return { found: false };
  }
  if (envelope.pending) {
    const createdAt = Number(row.created_at ?? 0);
    if (Number.isFinite(createdAt) && nowMs - createdAt > IDEMPOTENCY_CLAIM_TTL_MS) {
      await store.run("DELETE FROM idempotency WHERE key = ?", [qualifiedKey]).catch(() => {
        // Best-effort cleanup: expired claims are never replayed; the TTL check still rejects this row.
      });
      return { found: false };
    }
    return { found: true, pending: true };
  }
  if (envelope.expiresAt <= nowMs) {
    await store.run("DELETE FROM idempotency WHERE key = ?", [qualifiedKey]).catch(() => {
      // Best-effort cleanup: expired results are never replayed; lookup remains a cache miss.
    });
    return { found: false };
  }
  return { found: true, pending: false, envelope };
}

/** 占位声明：INSERT 成功即拿到执行权；唯一冲突说明并发同键已先占位，复查一次。 */
export async function claimIdempotency(
  store: IdempotencyStore,
  qualifiedKey: string,
  requestHash: string,
  nowMs: number = Date.now(),
): Promise<IdempotencyLookup> {
  const pending: IdempotencyEnvelope = {
    version: 1,
    status: 0,
    body: null,
    requestHash,
    expiresAt: nowMs + IDEMPOTENCY_CLAIM_TTL_MS,
    pending: true,
  };
  try {
    await store.run("INSERT INTO idempotency (key, response, created_at) VALUES (?,?,?)", [
      qualifiedKey,
      JSON.stringify(pending),
      nowMs,
    ]);
    return { found: false };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // 唯一冲突 = 并发同键已占位/已完成：复查一次，按查到的状态走（重放 / 进行中）。
    if (/UNIQUE|duplicate key/i.test(message)) return lookupIdempotency(store, qualifiedKey, nowMs);
    throw err;
  }
}

/** 落库首次结果（2xx 才调）：upsert 覆盖占位行或过期后残留行。 */
export async function storeIdempotency(
  store: IdempotencyStore,
  qualifiedKey: string,
  envelope: IdempotencyEnvelope,
  nowMs: number = Date.now(),
): Promise<void> {
  await store.run(
    "INSERT INTO idempotency (key, response, created_at) VALUES (?,?,?) ON CONFLICT (key) DO UPDATE SET response = excluded.response, created_at = excluded.created_at",
    [qualifiedKey, JSON.stringify(envelope), nowMs],
  );
}

/** 删键：执行失败（非 2xx）后放行，让客户端修正后可用同一键重试。 */
export async function deleteIdempotency(store: IdempotencyStore, qualifiedKey: string): Promise<void> {
  await store.run("DELETE FROM idempotency WHERE key = ?", [qualifiedKey]).catch(() => {
    // Best-effort cleanup after a failed operation: do not mask the original response/error; stale claims expire by TTL.
  });
}
