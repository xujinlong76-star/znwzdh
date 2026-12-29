import type { Repository } from "../repository.ts";
import type {
  AuditLogRecord,
} from "./records.ts";
import {
  rowToAuditLog,
} from "./dialect.ts";
import {
  buildKeysetPredicate,
  encodeKeysetCursor,
  parseKeysetCursor,
} from "../keyset.ts";

/**
 * 幂等键的可接受形态：有界、只含字母数字与 `-`/`_`。
 * 必须同时限制长度与字符集，否则它会变成 `meta LIKE ?` 预筛里的通配符载体。
 */
export const EVENT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * 幂等键的作用域是「同一个日桶」：`event_day = floor(created_at / 一天)`。
 *
 * 两处判定必须用同一个日桶（这里算的 `created` 与索引里的 `event_day`），
 * 否则会出现「预筛说重复、唯一索引说可以插」的家务事——预筛按 30 天、
 * 索引按天，跨天的同键事件就会一边拦一边放。
 *
 * 为什么键会过期：永久唯一意味着客户端一旦固定复用一个键，该站点的点击
 * 会被**永远**静默丢掉；有界的键让这类 bug 的破坏半径止于一天。
 * 出箱重放保住 `clientCreatedAt`，所以同一次动作即使隔天才补送，也落在
 * 它发生当天的桶里、仍会被去重。
 */
const EVENT_DAY_MS = 86_400_000;

/** 客户端时间可被接受的范围：往前 90 天、往后 5 分钟（时钟偏移容忍） */
const CLIENT_TS_MIN_LAG_MS = 90 * 24 * 60 * 60 * 1000;
const CLIENT_TS_MAX_SKEW_MS = 5 * 60 * 1000;

/**
 * 记录一条行为事件。
 *
 * 返回 `boolean`：`true` 已插入，`false` 因幂等键命中而跳过。
 * 调用方（`/api/events`）据此决定要不要再走 `bumpVisit` / 在线学习反馈——
 * 端侧出箱会重放同一 `eventId`，而 `visit_count` 是 `ORDER BY` 的次排序键
 * （本机实测 99.8% 站点该列为 0），重复 +1 会以极小分母被放大成错误排名。
 */
export async function recordEvent(
  repo: Repository,
  kind: string,
  payload: {
    siteId?: string | undefined;
    query?: string | undefined;
    categoryId?: string | undefined;
    identity?: string | undefined;
    meta?: unknown;
    /** 客户端生成的幂等键（有界、字符集受限）；非法值按「没有键」处理 */
    eventId?: string | undefined;
    /** 客户端事件时刻（毫秒）：重放时保住真实点击时间，不被服务端 now() 抹平 */
    clientCreatedAt?: number | undefined;
  } = {},
): Promise<boolean> {
  const eventId = typeof payload.eventId === "string" && EVENT_ID_RE.test(payload.eventId) ? payload.eventId : undefined;
  const metaIdentity = typeof payload.meta === "object" && payload.meta !== null
    ? (payload.meta as { identity?: unknown }).identity
    : undefined;
  const identity = payload.identity
    ?? (typeof metaIdentity === "string" ? metaIdentity : undefined)
    ?? null;
  const metaIsPlainObject = payload.meta === undefined
    || (typeof payload.meta === "object" && payload.meta !== null && !Array.isArray(payload.meta));
  const meta = eventId && metaIsPlainObject
    ? { ...(payload.meta as Record<string, unknown> | undefined), eventId }
    : payload.meta;

  const now = Date.now();
  const clientTs = payload.clientCreatedAt;
  const created = typeof clientTs === "number" && Number.isFinite(clientTs)
    && clientTs <= now + CLIENT_TS_MAX_SKEW_MS && clientTs >= now - CLIENT_TS_MIN_LAG_MS
    ? Math.floor(clientTs)
    : now;
  // 日桶：与 event_id 一起进部分唯一索引（见 migrate.ts 的 events_event_id_uniq）。
  // 只在这里算，保证「预筛看到的窗口」和「索引看到的事件日」是同一个数。
  const eventDay = eventId && payload.siteId ? Math.floor(created / EVENT_DAY_MS) : null;

  if (eventId && payload.siteId && eventDay !== null) {
    // 双方言通用的老路子（见 settings.ts:117）：LIKE 预筛 + 应用层解析。
    // 预筛条件把候选集压到「同一站点、同一个日桶内的同类事件」，`events_site_idx` 能吃上；
    // eventId 已过字符集白名单，不会把 `%`/`_` 带进 LIKE 模式。
    let duplicate = false;
    try {
      const rows = await repo.raw(
        "SELECT meta FROM events WHERE kind = ? AND site_id = ? AND created_at >= ? AND created_at < ? AND meta LIKE ? ORDER BY id DESC LIMIT 20",
        [kind, payload.siteId, eventDay * EVENT_DAY_MS, (eventDay + 1) * EVENT_DAY_MS, `%"eventId":"${eventId}"%`],
      );
      for (const row of rows) {
        const raw = row.meta;
        const parsed = typeof raw === "string" && raw
          ? (() => { try { return JSON.parse(raw) as unknown; } catch { return undefined; } })()
          : raw;
        if (parsed && typeof parsed === "object" && (parsed as { eventId?: unknown | undefined}).eventId === eventId) {
          duplicate = true;
          break;
        }
      }
    } catch (err) {
      // 读失败 ⇒ 放行插入（与「遥测不阻断主操作」的全仓容错语义一致）：
      // 宁可漏一次去重，也不要因为一次查询异常把整条证据链关掉。
      console.error("[navhub] 事件幂等预筛失败，按首次插入处理:", err);
    }
    if (duplicate) return false;
  }

  try {
    await repo.run(
      "INSERT INTO events (kind, site_id, query, category_id, meta, identity, created_at, event_id, event_day) VALUES (?,?,?,?,?,?,?,?,?)",
      [kind, payload.siteId ?? null, payload.query ?? null, payload.categoryId ?? null,
       meta === undefined ? null : JSON.stringify(meta), identity, created, eventId ?? null, eventDay],
    );
  } catch (err) {
    // 预筛是快速路径，这里是兜底：并发重放（两个请求同时读到「无重复」）或预筛异常放行后，
    // 唯一索引让第二条插入失败。把它翻译成「幂等命中」，其余错误照旧抛给调用方。
    if (eventId && isUniqueViolation(err)) return false;
    throw err;
  }
  return true;
}

/**
 * 唯一约束冲突的跨方言识别。
 *
 * SQLite（better-sqlite3）给 `SQLITE_CONSTRAINT_UNIQUE`（表达式/主键冲突会是
 * `SQLITE_CONSTRAINT_PRIMARYKEY`），PG 给 SQLSTATE `23505`；libsql 只带文本。
 * 其余错误必须原样抛出——把「表不存在」也当成重复，会静默吞掉整条证据链。
 */
export function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = String((err as { code?: unknown }).code ?? "");
  if (code === "23505" || code === "SQLITE_CONSTRAINT_UNIQUE") return true;
  // better-sqlite3 在某些构建上只给通用码 + 文本；PG 的驱动也可能只带 message。
  const message = String((err as { message?: unknown }).message ?? "");
  return code === "SQLITE_CONSTRAINT" && /UNIQUE constraint failed/i.test(message);
}

/**
 * P1-4A 审计脱敏（单点）：audit() 落库前对 diff 做深度脱敏。
 *
 * 此前 diff 原样 JSON.stringify 落库：Tap 创建把完整 newTap（含可能带
 * `?token=` 的 URL）作 diff，门禁拒绝审计带 `path: req.url`（含 query），
 * 明文凭据就此进 audit_logs。脱敏在 audit() 单点做（而非逐调用点），
 * server.ts req.url、crawl-sources 源 URL 等同型面自动收口。
 *
 * 规则（闭集，掩码形态 `***`，保留参数名与主机路径，审计可读性不丢）：
 *  - 键名命中敏感闭集（token/secret/password/signature/api_key/auth 等）
 *    的值整体掩码；
 *  - 字符串值做 URL 感知处理：绝对/相对 URL 的 userinfo 口令与敏感
 *    query 参数值掩码；任意文本中残留的 `token=xxx` 裸参数值同样掩码。
 */
const AUDIT_SENSITIVE_KEYS = new Set([
  "token", "accesstoken", "refreshtoken", "idtoken", "authtoken",
  "apikey", "secret", "clientsecret", "password", "passwd", "pwd",
  "auth", "authorization", "signature", "sig", "session", "sessionid",
  "credential", "credentials", "privatekey", "accesskey", "secretkey",
]);

function isSensitiveAuditKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[-_]/g, "");
  if (AUDIT_SENSITIVE_KEYS.has(normalized)) return true;
  // 复合键名（accessToken / reset_token / x-api-key 等）：含敏感词根即掩码
  return /token|secret|password|passwd|signature|apikey|privatekey/.test(normalized);
}

const AUDIT_SENSITIVE_PARAM_RE =
  /([?&](?:token|access_token|refresh_token|id_token|api[-_]?key|secret|password|passwd|auth|signature|sig|session|session_id|credential|key)=)[^&#\s"'<>]*/gi;
const AUDIT_BARE_PARAM_RE =
  /\b((?:token|access_token|refresh_token|api[-_]?key|secret|password|passwd|signature|authorization)=)[^\s"'<>&]+/gi;

/** 对单个字符串做 URL 感知脱敏；无敏感形态时原样返回。 */
export function redactAuditString(value: string): string {
  let out = value;
  // 1. 绝对 URL：掩码 userinfo 口令与敏感 query 参数
  out = out.replace(/https?:\/\/[^\s"'<>]+/g, (url) => {
    let masked = url.replace(/^(https?:\/\/[^/@\s:]+):[^/@\s]*@/, "$1:***@");
    masked = masked.replace(AUDIT_SENSITIVE_PARAM_RE, "$1***");
    return masked;
  });
  // 2. 相对路径 / 任意文本中的敏感参数（?token= / &token= / 裸 token=）
  out = out.replace(AUDIT_SENSITIVE_PARAM_RE, "$1***");
  out = out.replace(AUDIT_BARE_PARAM_RE, "$1***");
  return out;
}

/** 深度脱敏任意 diff 值；返回新值（不改原对象）。深度封顶防环。 */
export function redactAuditDiff(value: unknown): unknown {
  const seen = new WeakSet<object>();
  const walk = (node: unknown, depth: number): unknown => {
    if (typeof node === "string") return redactAuditString(node);
    if (node === null || typeof node !== "object") return node;
    if (depth > 8) return "[truncated]";
    if (seen.has(node)) return "[circular]";
    seen.add(node);
    if (Array.isArray(node)) return node.map((item) => walk(item, depth + 1));
    // 经 Map + Object.fromEntries 建对象，不做 out[key]= 动态属性赋值：
    // diff 里出现 __proto__ 键时 fromEntries 按 CreateDataProperty 落为普通
    // 自有键（不改原型、不丢字段，JSON.stringify 照常输出），同时避开
    // CodeQL js/remote-property-injection 对动态键赋值的 sink（#294；
    // 此前 Object.create(null) 写法代码面安全但扫描仍报，2026-12-23 实测）。
    const entries = Object.entries(node as Record<string, unknown>).map(
      ([key, item]): [string, unknown] => [
        key,
        isSensitiveAuditKey(key) && item != null && item !== "" ? "***" : walk(item, depth + 1),
      ],
    );
    return Object.fromEntries(entries);
  };
  return walk(value, 0);
}

/** 写一条审计日志；写入失败只打日志，不影响主操作结果。diff 落库前深度脱敏（P1-4A）。 */
export async function audit(repo: Repository, entry: { actor: string; actorKind?: string | undefined; action: string; target?: string | undefined; diff?: unknown; ip?: string | undefined }): Promise<void> {
  try {
    await auditStrict(repo, entry);
  } catch (err) {
    console.error("[navhub] 审计写入失败（主操作结果不受影响）:", err);
  }
}

/** 强制审计：写入错误向调用方传播，供必须与业务写入原子提交的操作使用。 */
export async function auditStrict(repo: Repository, entry: { actor: string; actorKind?: string | undefined; action: string; target?: string | undefined; diff?: unknown; ip?: string | undefined }): Promise<void> {
  await repo.run(
    "INSERT INTO audit_logs (actor, actor_kind, action, target, diff, ip, created_at) VALUES (?,?,?,?,?,?,?)",
    [entry.actor, entry.actorKind ?? "user", entry.action,
     entry.target == null ? null : redactAuditString(entry.target),
     entry.diff === undefined ? null : JSON.stringify(redactAuditDiff(entry.diff)), entry.ip ?? null, Date.now()],
  );
}

export interface ScrubAuditLogDiffsOptions {
  dryRun?: boolean;
  batchSize?: number;
  archive?: (entry: { id: number; diff: string }) => void | Promise<void>;
}

export interface ScrubAuditLogDiffsResult {
  /** 预筛命中的行数（diff 含敏感参数形态） */
  scanned: number;
  /** 脱敏后确有变化的行数 */
  changed: number;
}

/**
 * P1-4A 存量 scrub：扫描 audit_logs.diff 中含敏感参数形态的历史行，
 * 脱敏回写（只改 diff 列，action/target/时间不动）。
 *
 * 脱敏不可逆：apply 必须先经 archive 回调导出命中行原 diff（运维归档，
 * 不进库不进 git），无 archive 回调时拒绝执行。dryRun 只计数不写。
 * 预筛用 LIKE 缩小候选集，真正的判定在解析+脱敏后（token=*** 的已脱敏
 * 行脱敏后不变，不计 changed，可重复运行）。
 */
export async function scrubAuditLogDiffs(
  repo: Repository,
  options: ScrubAuditLogDiffsOptions = {},
): Promise<ScrubAuditLogDiffsResult> {
  if (!options.dryRun && !options.archive) {
    throw new Error("scrubAuditLogDiffs: apply 需要 archive 回调先导出原 diff（脱敏不可逆）");
  }
  const batchSize = Math.min(Math.max(options.batchSize ?? 200, 1), 1000);
  let scanned = 0;
  let changed = 0;
  let lastId = 0;
  for (;;) {
    const rows = await repo.raw(
      "SELECT id, diff FROM audit_logs WHERE id > ? AND diff IS NOT NULL AND (" +
        "diff LIKE '%token=%' OR diff LIKE '%secret%' OR diff LIKE '%password%' OR " +
        "diff LIKE '%signature=%' OR diff LIKE '%api_key%' OR diff LIKE '%apikey%' OR " +
        "diff LIKE '%access_token%' OR diff LIKE '%authorization%' OR diff LIKE '%://%:%@%'" +
        ") ORDER BY id LIMIT ?",
      [lastId, batchSize],
    );
    if (rows.length === 0) break;
    for (const row of rows) {
      const id = Number(row.id);
      lastId = id;
      scanned++;
      const rawDiff = String(row.diff);
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawDiff);
      } catch {
        parsed = rawDiff; // 非 JSON 历史行按字符串脱敏
      }
      const redacted = JSON.stringify(redactAuditDiff(parsed));
      if (redacted === rawDiff) continue;
      changed++;
      if (!options.dryRun) {
        await options.archive!({ id, diff: rawDiff });
        await repo.run("UPDATE audit_logs SET diff = ? WHERE id = ?", [redacted, id]);
      }
    }
    if (rows.length < batchSize) break;
  }
  return { scanned, changed };
}

/**
 * 按身份的访问历史（T23）：events kind=click 就是按身份的站点浏览流水，
 * 此前只有画像摘要（visitedSiteIds 50 个）在消费它——数据已在采集，
 * 这里把它作为用户自己的数据暴露出来（数据主权：看得到才谈得上清理）。
 */
export interface VisitItem {
  id: number;
  siteId: string;
  at: number;
}

export async function listVisitsPage(
  repo: Repository,
  identity: string,
  limit: number,
  offset: number,
  cursor?: string,
): Promise<{ items: VisitItem[]; hasMore: boolean; nextCursor: string | null }> {
  const capped = Math.min(Math.max(limit, 1), 50);
  // Keyset 键（M12）：id DESC 单键——events.id 是自增主键，本身就是全序。
  const keysetValues = parseKeysetCursor(cursor, [{ column: "id", direction: "DESC", valueType: "bigint" }]);
  const keyset = keysetValues
    ? buildKeysetPredicate([{ column: "id", direction: "DESC", valueType: "bigint" }], keysetValues)
    : null;
  const rows = await repo.raw(
    "SELECT id, site_id, created_at FROM events WHERE identity = ? AND kind = 'click' AND site_id IS NOT NULL" +
      (keyset ? ` AND ${keyset.sql}` : "") +
      ` ORDER BY id DESC LIMIT ?${keyset ? "" : " OFFSET ?"}`,
    keyset ? [identity, ...keyset.params, capped + 1] : [identity, capped + 1, Math.max(0, offset)],
  );
  const hasMore = rows.length > capped;
  const items = (hasMore ? rows.slice(0, capped) : rows).map((r) => ({
    id: Number(r.id ?? 0),
    siteId: String(r.site_id),
    at: Number(r.created_at ?? 0),
  }));
  // 有余行就给 nextCursor（offset 页也给，客户端可以从第 1 页直接切到游标翻页）。
  const last = hasMore ? items[items.length - 1] : undefined;
  return { items, hasMore, nextCursor: last ? encodeKeysetCursor([last.id]) : null };
}

export async function countVisits(repo: Repository, identity: string): Promise<number> {
  const row = (
    await repo.raw("SELECT COUNT(*) AS c FROM events WHERE identity = ? AND kind = 'click' AND site_id IS NOT NULL", [identity])
  )[0];
  return Number(row?.c ?? 0);
}

export async function listAuditLogs(repo: Repository, filter: {
    limit?: number | undefined;
    offset?: number | undefined;
    action?: string | undefined;
    actor?: string | undefined;
    cursor?: string | undefined;
  } = {}): Promise<{ items: AuditLogRecord[]; hasMore: boolean; nextCursor: string | null }> {
  const wheres: string[] = [];
  const params: unknown[] = [];
  if (filter.action) { wheres.push("action = ?"); params.push(filter.action); }
  if (filter.actor) { wheres.push("actor = ?"); params.push(filter.actor); }
  // Keyset 键（M12）：id DESC 单键——audit_logs.id 是自增主键，本身就是全序。
  const keysetValues = parseKeysetCursor(filter.cursor, [{ column: "id", direction: "DESC", valueType: "bigint" }]);
  const keyset = keysetValues
    ? buildKeysetPredicate([{ column: "id", direction: "DESC", valueType: "bigint" }], keysetValues)
    : null;
  if (keyset) {
    wheres.push(keyset.sql);
    params.push(...keyset.params);
  }
  const where = wheres.length ? " WHERE " + wheres.join(" AND ") : "";
  const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
  const offset = Math.max(0, filter.offset ?? 0);
  const rows = await repo.raw(
    `SELECT * FROM audit_logs${where} ORDER BY id DESC LIMIT ?${keyset ? "" : " OFFSET ?"}`,
    keyset ? [...params, limit + 1] : [...params, limit + 1, offset],
  );
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const items = page.map(rowToAuditLog);
  // 有余行就给 nextCursor（offset 页也给，客户端可以从第 1 页直接切到游标翻页）。
  const last = hasMore ? items[items.length - 1] : undefined;
  return { items, hasMore, nextCursor: last ? encodeKeysetCursor([last.id]) : null };
}

export async function listAuditActions(repo: Repository, limit = 50): Promise<string[]> {
  const rows = await repo.raw(
    "SELECT action, MAX(id) AS newest FROM audit_logs GROUP BY action ORDER BY newest DESC LIMIT ?",
    [limit],
  );
  return rows.map((r) => String(r.action));
}

/** copilot 事件读取窗口最多回溯的行数：管理端要的是比率，不是全表扫描 */
export const COPILOT_EVENT_READ_CAP = 5000;

/**
 * 「放弃前等待时长」分位数取样上限：只从 copilot_cancel 的 waited_ms 里取，
 * 与 COPILOT_EVENT_READ_CAP 分开，避免把整窗口的行数当成样本量。
 */
const WAIT_SAMPLE_CAP = 1000;

export interface CopilotEventSummary {
  windowDays: number;
  scanned: number;
  truncated: boolean;
  asks: number;
  cancels: number;
  /** cancels / (asks + cancels)，保留 3 位小数；无样本时为 null */
  cancelRate: number | null;
  /** 停止键落在调模型之前还是之后——pre_llm 多说明用户等不到首字 */
  cancelStage: { pre_llm: number; llm: number };
  /** 放弃前等待时长（ms），来自 copilot_cancel 的 waited_ms */
  waitMs: { p50: number | null; p95: number | null; max: number | null };
  /** 兜底应答占比（meta.degraded 非空即未经大模型） */
  degraded: number;
  degradedBy: Array<{ reason: string; count: number }>;
  quotaLimited: number;
  thinkingBy: Array<{ thinking: string; count: number }>;
  /** 本窗口 copilot 回答里「参考来源」的总条数（分母） */
  citations: number;
  /** 模型回答里指向候选集之外、被服务端降级成纯文本的链接数 */
  unverifiedLinks: number;
  /** citations / (citations + unverifiedLinks)，保留 3 位小数；无样本时为 null */
  citationValidityRate: number | null;
  /** 来源为 copilot_citation 的 click 事件数（分子） */
  citationClicks: number;
  /** citationClicks / citations，保留 3 位小数；无引用样本时为 null */
  citationClickRate: number | null;
}

/** 画布生成质量读数：schema 一次通过率（结构无 issue 且未用保底布局） */
export interface CanvasQualitySummary {
  windowDays: number;
  generations: number;
  cleanGenerations: number;
  fallbackGenerations: number;
  droppedWidgets: number;
  /** cleanGenerations / generations，保留 3 位小数；无样本时为 null */
  firstPassRate: number | null;
}

/** 画布质量事件的读取上限：与 copilot 同口径，比率不需要全表扫描 */
export const CANVAS_EVENT_READ_CAP = 5000;

function percentile(sorted: number[], q: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[idx] ?? null;
}

function tallyTop(counter: Map<string, number>, limit: number): Array<{ key: string; count: number }> {
  return [...counter.entries()]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
    .slice(0, limit);
}

/**
 * copilot 遥测的读取侧：把 events 里 kind=copilot / copilot_cancel 的两行
 * 折成管理端能直接展示的比率。meta 是 JSON 文本，跨方言（SQLite / PostgreSQL）
 * 不做 JSON 抽取，统一取回后在内存里解析——读取窗口本身已按 COPILOT_EVENT_READ_CAP 封顶。
 */
export async function copilotEventSummary(
  repo: Repository,
  days: number,
): Promise<CopilotEventSummary> {
  const windowDays = Math.min(Math.max(Math.round(days) || 1, 1), 90);
  const since = Date.now() - windowDays * 24 * 60 * 60 * 1000;
  const rows = await repo.raw(
    "SELECT kind, meta FROM events WHERE kind IN ('copilot', 'copilot_cancel') AND created_at >= ? ORDER BY id DESC LIMIT ?",
    [since, COPILOT_EVENT_READ_CAP + 1],
  );
  const truncated = rows.length > COPILOT_EVENT_READ_CAP;
  const scanned = truncated ? rows.slice(0, COPILOT_EVENT_READ_CAP) : rows;

  let asks = 0;
  let cancels = 0;
  const cancelStage = { pre_llm: 0, llm: 0 };
  let degraded = 0;
  let quotaLimited = 0;
  let citations = 0;
  let unverifiedLinks = 0;
  const degradedBy = new Map<string, number>();
  const thinkingBy = new Map<string, number>();
  const waits: number[] = [];

  for (const row of scanned) {
    const kind = String(row.kind ?? "");
    let meta: Record<string, unknown> = {};
    const rawMeta = row.meta;
    if (typeof rawMeta === "string" && rawMeta) {
      try {
        const parsed = JSON.parse(rawMeta);
        if (parsed && typeof parsed === "object") meta = parsed as Record<string, unknown>;
      } catch {
        // 历史脏行：解析失败只说明这一行没有维度，不该让整块面板 500
      }
    } else if (rawMeta && typeof rawMeta === "object") {
      meta = rawMeta as Record<string, unknown>;
    }

    const thinking = meta.thinking == null ? "unknown" : String(meta.thinking);
    thinkingBy.set(thinking, (thinkingBy.get(thinking) ?? 0) + 1);
    if (meta.quota_limited === true) quotaLimited += 1;

    if (kind === "copilot_cancel") {
      cancels += 1;
      const stage = String(meta.stage ?? "");
      if (stage === "pre_llm" || stage === "llm") cancelStage[stage] += 1;
      const waited = Number(meta.waited_ms);
      if (Number.isFinite(waited) && waited >= 0) waits.push(waited);
      continue;
    }

    asks += 1;
    const cited = Number(meta.citations);
    if (Number.isFinite(cited) && cited > 0) citations += cited;
    const unverified = Number(meta.unverified_links);
    if (Number.isFinite(unverified) && unverified > 0) unverifiedLinks += unverified;
    const reason = meta.degraded;
    if (reason != null && reason !== "" && reason !== "null") {
      degraded += 1;
      const key = String(reason);
      degradedBy.set(key, (degradedBy.get(key) ?? 0) + 1);
    }
  }

  /**
   * 引用点击（分子）：kind=click 且 meta.source=copilot_citation。
   * 与上面同一条「取回内存解析」的路子：like 只是把窗口内的点击先缩到候选集，
   * 真正的判定在解析后的 source 字段上（meta 里出现这个子串的脏行不会被误计）。
   */
  const clickRows = await repo.raw(
    "SELECT meta FROM events WHERE kind = 'click' AND created_at >= ? AND meta LIKE ? ORDER BY id DESC LIMIT ?",
    [since, "%copilot_citation%", COPILOT_EVENT_READ_CAP],
  );
  let citationClicks = 0;
  for (const row of clickRows) {
    const rawMeta = row.meta;
    if (typeof rawMeta !== "string" || !rawMeta) continue;
    try {
      const parsed = JSON.parse(rawMeta);
      if (parsed && typeof parsed === "object" && (parsed as Record<string, unknown>).source === "copilot_citation") {
        citationClicks += 1;
      }
    } catch {
      // 脏行跳过：读数宁少不假
    }
  }

  const total = asks + cancels;
  waits.sort((a, b) => a - b);
  const waitSample = waits.slice(0, WAIT_SAMPLE_CAP);

  return {
    windowDays,
    scanned: scanned.length,
    truncated,
    asks,
    cancels,
    cancelRate: total > 0 ? Math.round((cancels / total) * 1000) / 1000 : null,
    cancelStage,
    waitMs: {
      p50: percentile(waitSample, 0.5),
      p95: percentile(waitSample, 0.95),
      max: waitSample.length ? (waitSample[waitSample.length - 1] ?? null) : null,
    },
    degraded,
    degradedBy: tallyTop(degradedBy, 8).map(({ key, count }) => ({ reason: key, count })),
    quotaLimited,
    thinkingBy: tallyTop(thinkingBy, 5).map(({ key, count }) => ({ thinking: key, count })),
    citations,
    unverifiedLinks,
    citationValidityRate:
      citations + unverifiedLinks > 0
        ? Math.round((citations / (citations + unverifiedLinks)) * 1000) / 1000
        : null,
    citationClicks,
    citationClickRate: citations > 0 ? Math.round((citationClicks / citations) * 1000) / 1000 : null,
  };
}

/**
 * 画布生成质量（schema 一次通过率）。
 *
 * 写入侧是 `/api/user/ai/canvas/generate` 的 `canvas_generate` 事件：
 * meta 只带结构维度（widgets/issues/dropped/fallback），不带 prompt 与布局内容。
 * 一次生成被判定为「一次通过」= 校验零 issue 且没有触发保底布局：
 * 用了保底布局的生成即使 issue 为 0，也不是模型规划的结果。
 */
export async function canvasQualitySummary(
  repo: Repository,
  days: number,
): Promise<CanvasQualitySummary> {
  const windowDays = Math.min(Math.max(Math.round(days) || 1, 1), 90);
  const since = Date.now() - windowDays * 24 * 60 * 60 * 1000;
  const rows = await repo.raw(
    "SELECT meta FROM events WHERE kind = 'canvas_generate' AND created_at >= ? ORDER BY id DESC LIMIT ?",
    [since, CANVAS_EVENT_READ_CAP],
  );

  let generations = 0;
  let cleanGenerations = 0;
  let fallbackGenerations = 0;
  let droppedWidgets = 0;

  for (const row of rows) {
    const rawMeta = row.meta;
    let meta: Record<string, unknown> = {};
    if (typeof rawMeta === "string" && rawMeta) {
      try {
        const parsed = JSON.parse(rawMeta);
        if (parsed && typeof parsed === "object") meta = parsed as Record<string, unknown>;
      } catch {
        // 脏行跳过：读数宁少不假
        continue;
      }
    } else if (rawMeta && typeof rawMeta === "object") {
      meta = rawMeta as Record<string, unknown>;
    }

    generations += 1;
    const issues = Number(meta.issues);
    const dropped = Number(meta.dropped);
    const fallback = meta.fallback === true;
    if (fallback) fallbackGenerations += 1;
    if (Number.isFinite(dropped) && dropped > 0) droppedWidgets += dropped;
    if ((!Number.isFinite(issues) || issues === 0) && !fallback) cleanGenerations += 1;
  }

  return {
    windowDays,
    generations,
    cleanGenerations,
    fallbackGenerations,
    droppedWidgets,
    firstPassRate: generations > 0 ? Math.round((cleanGenerations / generations) * 1000) / 1000 : null,
  };
}

/** 场景事件读取上限：与 copilot 同口径，看板要比率与漏斗，不全表扫描 */
export const SCENE_EVENT_READ_CAP = 5000;

export interface SceneEventSummary {
  windowDays: number;
  scanned: number;
  truncated: boolean;
  /** scene_start 次数（漏斗分母） */
  starts: number;
  /** scene_step_done 次数 */
  stepDone: number;
  /** scene_outbound 次数（从场景步出站到工具） */
  outbound: number;
  /** scene_favorite 次数 */
  favorites: number;
  /** scene_tool_select 次数（完成漏斗第 2 步：点步内工具标题进详情） */
  toolSelects: number;
  /** scene_compare_view 次数（完成漏斗第 3 步：点平替/图谱入口，code 区分） */
  compareViews: number;
  /**
   * 场景完成漏斗四步（2026-12-21）：进入 starts → 选工具 toolSelects →
   * 看对比/平替 compareViews → 完成发现 completions（= ETD 去重数）。
   * rateOfStart = 该步次数 / starts（分母为 0 时 null，不编造）；
   * dropFromPrev = 1 - 该步/上一步（上一步为 0 时 null）。四步非严格嵌套
   * （可跳过中间步直接出站），dropFromPrev 为负表示跳步多于按序，读数时
   * 以 rateOfStart 为主、dropFromPrev 只定位相对流失最大的相邻段。
   * 完成率 = completions / starts，与 etdPerStart 同值。
   */
  completionFunnel: Array<{
    stage: "enter" | "select_tool" | "compare" | "complete";
    count: number;
    rateOfStart: number | null;
    dropFromPrev: number | null;
  }>;
  /**
   * 有效工具发现次数 ETD（北极星）：outbound + favorite 按
   * 身份（identity，缺失用 sessionId，再缺失按事件计）× 场景 × 站点去重，
   * 同一人同场景反复点同一工具只算一次发现。无身份事件不去重（如实计数）。
   */
  effectiveToolDiscoveries: number;
  /** stepDone / starts，保留 3 位；无启动样本为 null */
  stepDonePerStart: number | null;
  /** ETD / starts，保留 3 位；无启动样本为 null */
  etdPerStart: number | null;
  byScene: Array<{
    sceneId: string;
    starts: number;
    stepDone: number;
    outbound: number;
    favorites: number;
    toolSelects: number;
    compareViews: number;
    effectiveToolDiscoveries: number;
    /** 该场景完成率 = ETD / starts；starts 为 0 时 null */
    completionRate: number | null;
  }>;
  /** 步骤完成分布（stepIndex -> 次数），看用户卡在哪一步 */
  stepFunnel: Array<{ stepIndex: number; count: number }>;
}

/**
 * 场景工作流漏斗的读取侧（2026-12-16 战略落地线4）。
 * 此前场景完成率埋点为零：启动/步骤完成/出站/收藏四类 scene_* 事件
 * 写入后由这里折成看板读数。meta 跨方言不做 JSON 抽取，取回内存解析，
 * 读取窗口按 SCENE_EVENT_READ_CAP 封顶（与 copilotEventSummary 同纪律）。
 */
export async function sceneEventSummary(
  repo: Repository,
  days: number,
): Promise<SceneEventSummary> {
  const windowDays = Math.min(Math.max(Math.round(days) || 1, 1), 90);
  const since = Date.now() - windowDays * 24 * 60 * 60 * 1000;
  const rows = await repo.raw(
    "SELECT kind, site_id, identity, meta FROM events WHERE kind IN ('scene_start', 'scene_step_done', 'scene_outbound', 'scene_favorite', 'scene_tool_select', 'scene_compare_view') AND created_at >= ? ORDER BY id DESC LIMIT ?",
    [since, SCENE_EVENT_READ_CAP + 1],
  );
  const truncated = rows.length > SCENE_EVENT_READ_CAP;
  const scanned = truncated ? rows.slice(0, SCENE_EVENT_READ_CAP) : rows;

  let starts = 0;
  let stepDone = 0;
  let outbound = 0;
  let favorites = 0;
  let toolSelects = 0;
  let compareViews = 0;
  const etdKeys = new Set<string>();
  let etdAnonymous = 0;
  const perScene = new Map<string, { starts: number; stepDone: number; outbound: number; favorites: number; toolSelects: number; compareViews: number; etd: Set<string>; etdAnon: number }>();
  const funnel = new Map<number, number>();

  for (const row of scanned) {
    const kind = String(row.kind ?? "");
    let meta: Record<string, unknown> = {};
    const rawMeta = row.meta;
    if (typeof rawMeta === "string" && rawMeta) {
      try {
        const parsed = JSON.parse(rawMeta);
        if (parsed && typeof parsed === "object") meta = parsed as Record<string, unknown>;
      } catch {
        // 脏行只丢维度不丢计数：kind 本身仍是真实发生的事件
      }
    } else if (rawMeta && typeof rawMeta === "object") {
      meta = rawMeta as Record<string, unknown>;
    }
    const sceneId = typeof meta.sceneId === "string" && meta.sceneId ? meta.sceneId : "(unknown)";
    let bucket = perScene.get(sceneId);
    if (!bucket) {
      bucket = { starts: 0, stepDone: 0, outbound: 0, favorites: 0, toolSelects: 0, compareViews: 0, etd: new Set(), etdAnon: 0 };
      perScene.set(sceneId, bucket);
    }
    if (kind === "scene_start") { starts += 1; bucket.starts += 1; continue; }
    if (kind === "scene_step_done") {
      stepDone += 1; bucket.stepDone += 1;
      const idx = Number(meta.stepIndex);
      if (Number.isInteger(idx) && idx >= 0 && idx <= 31) funnel.set(idx, (funnel.get(idx) ?? 0) + 1);
      continue;
    }
    if (kind === "scene_tool_select") { toolSelects += 1; bucket.toolSelects += 1; continue; }
    if (kind === "scene_compare_view") { compareViews += 1; bucket.compareViews += 1; continue; }
    if (kind === "scene_outbound") { outbound += 1; bucket.outbound += 1; }
    else if (kind === "scene_favorite") { favorites += 1; bucket.favorites += 1; }
    else continue;
    // ETD 去重：身份 × 场景 × 站点；无身份无会话则如实逐条计
    const who = typeof row.identity === "string" && row.identity
      ? row.identity
      : typeof meta.sessionId === "string" && meta.sessionId ? meta.sessionId : "";
    const siteId = typeof row.site_id === "string" ? row.site_id : "";
    if (who) {
      const key = `${who}|${sceneId}|${siteId}`;
      etdKeys.add(key);
      bucket.etd.add(key);
    } else {
      etdAnonymous += 1;
      bucket.etdAnon += 1;
    }
  }

  const effectiveToolDiscoveries = etdKeys.size + etdAnonymous;
  const round3 = (n: number) => Math.round(n * 1000) / 1000;
  const stageCounts: Array<{ stage: "enter" | "select_tool" | "compare" | "complete"; count: number }> = [
    { stage: "enter", count: starts },
    { stage: "select_tool", count: toolSelects },
    { stage: "compare", count: compareViews },
    { stage: "complete", count: effectiveToolDiscoveries },
  ];
  const completionFunnel = stageCounts.map((s, i) => {
    const prevCount = i === 0 ? 0 : (stageCounts[i - 1]?.count ?? 0);
    return {
      stage: s.stage,
      count: s.count,
      rateOfStart: starts > 0 ? round3(s.count / starts) : null,
      dropFromPrev: prevCount === 0 ? null : round3(1 - s.count / prevCount),
    };
  });
  return {
    windowDays,
    scanned: scanned.length,
    truncated,
    starts,
    stepDone,
    outbound,
    favorites,
    toolSelects,
    compareViews,
    completionFunnel,
    effectiveToolDiscoveries,
    stepDonePerStart: starts > 0 ? Math.round((stepDone / starts) * 1000) / 1000 : null,
    etdPerStart: starts > 0 ? Math.round((effectiveToolDiscoveries / starts) * 1000) / 1000 : null,
    byScene: [...perScene.entries()]
      .map(([sceneId, b]) => ({
        sceneId,
        starts: b.starts,
        stepDone: b.stepDone,
        outbound: b.outbound,
        favorites: b.favorites,
        toolSelects: b.toolSelects,
        compareViews: b.compareViews,
        effectiveToolDiscoveries: b.etd.size + b.etdAnon,
        completionRate: b.starts > 0 ? Math.round(((b.etd.size + b.etdAnon) / b.starts) * 1000) / 1000 : null,
      }))
      .sort((a, b) => b.effectiveToolDiscoveries - a.effectiveToolDiscoveries || b.starts - a.starts)
      .slice(0, 12),
    stepFunnel: [...funnel.entries()]
      .map(([stepIndex, count]) => ({ stepIndex, count }))
      .sort((a, b) => a.stepIndex - b.stepIndex),
  };
}

/** AI 找站事件读取上限：与 scene/copilot 同口径，看板要比率不全表扫描 */
export const AI_FIND_EVENT_READ_CAP = 5000;

export interface AiFindEventSummary {
  windowDays: number;
  scanned: number;
  truncated: boolean;
  /** ai_find_query 次数（漏斗分母） */
  queries: number;
  /** 有推荐的查询（outcome=success） */
  queriesWithResults: number;
  /** 无推荐的查询（outcome=empty） */
  queriesEmpty: number;
  /** 请求失败的查询（outcome=failed） */
  queriesFailed: number;
  /** mode 分布（code 字段）：ai=模型推荐 / local=本地检索降级 / none=无结果 */
  byMode: { ai: number; local: number; none: number; unknown: number };
  /** 推荐出站点击（kind=click 且 meta.source=ai_find，漏斗分子） */
  outboundClicks: number;
  /**
   * 有效工具发现（找站口径）：出站点击按身份（identity，缺失用 sessionId）
   * × 站点去重；无身份无会话逐条计。同场景口径 ETD 分开报，不混加。
   */
  effectiveToolDiscoveries: number;
  /** outboundClicks / queries，保留 3 位；无查询样本为 null */
  clicksPerQuery: number | null;
  /** ETD / queries，保留 3 位；无查询样本为 null */
  etdPerQuery: number | null;
}

/**
 * AI 找站漏斗的读取侧（2026-12-16 战略轮次9）。
 * 分母 ai_find_query（outcome/code 在 meta），分子 click+source=ai_find；
 * 两类事件一次取回内存折算，meta 跨方言不做 JSON 抽取（与 scene 同纪律）。
 */
export async function aiFindEventSummary(
  repo: Repository,
  days: number,
): Promise<AiFindEventSummary> {
  const windowDays = Math.min(Math.max(Math.round(days) || 1, 1), 90);
  const since = Date.now() - windowDays * 24 * 60 * 60 * 1000;
  const rows = await repo.raw(
    "SELECT kind, site_id, identity, meta FROM events WHERE (kind = 'ai_find_query' OR (kind = 'click' AND meta LIKE ?)) AND created_at >= ? ORDER BY id DESC LIMIT ?",
    ["%ai_find%", since, AI_FIND_EVENT_READ_CAP + 1],
  );
  const truncated = rows.length > AI_FIND_EVENT_READ_CAP;
  const scanned = truncated ? rows.slice(0, AI_FIND_EVENT_READ_CAP) : rows;

  let queries = 0;
  let queriesWithResults = 0;
  let queriesEmpty = 0;
  let queriesFailed = 0;
  const byMode = { ai: 0, local: 0, none: 0, unknown: 0 };
  let outboundClicks = 0;
  const etdKeys = new Set<string>();
  let etdAnonymous = 0;

  for (const row of scanned) {
    const kind = String(row.kind ?? "");
    let meta: Record<string, unknown> = {};
    const rawMeta = row.meta;
    if (typeof rawMeta === "string" && rawMeta) {
      try {
        const parsed = JSON.parse(rawMeta);
        if (parsed && typeof parsed === "object") meta = parsed as Record<string, unknown>;
      } catch {
        // 脏行只丢维度不丢计数
      }
    } else if (rawMeta && typeof rawMeta === "object") {
      meta = rawMeta as Record<string, unknown>;
    }
    if (kind === "ai_find_query") {
      queries += 1;
      if (meta.outcome === "success") queriesWithResults += 1;
      else if (meta.outcome === "empty") queriesEmpty += 1;
      else if (meta.outcome === "failed") queriesFailed += 1;
      if (meta.code === "ai") byMode.ai += 1;
      else if (meta.code === "local") byMode.local += 1;
      else if (meta.code === "none") byMode.none += 1;
      else byMode.unknown += 1;
      continue;
    }
    // click 行：LIKE 只是粗筛，meta 解析后精确认 source，防子串误伤
    if (kind !== "click" || meta.source !== "ai_find") continue;
    outboundClicks += 1;
    const who = typeof row.identity === "string" && row.identity
      ? row.identity
      : typeof meta.sessionId === "string" && meta.sessionId ? meta.sessionId : "";
    const siteId = typeof row.site_id === "string" ? row.site_id : "";
    if (who) etdKeys.add(`${who}|${siteId}`);
    else etdAnonymous += 1;
  }

  const effectiveToolDiscoveries = etdKeys.size + etdAnonymous;
  return {
    windowDays,
    scanned: scanned.length,
    truncated,
    queries,
    queriesWithResults,
    queriesEmpty,
    queriesFailed,
    byMode,
    outboundClicks,
    effectiveToolDiscoveries,
    clicksPerQuery: queries > 0 ? Math.round((outboundClicks / queries) * 1000) / 1000 : null,
    etdPerQuery: queries > 0 ? Math.round((effectiveToolDiscoveries / queries) * 1000) / 1000 : null,
  };
}
