import { scrypt, type ScryptOptions } from "node:crypto";
import { SCRYPT_DEFAULTS } from "@navhub/core";
import type { Repository } from "../repository.ts";
import { buildKeysetPredicate, encodeKeysetCursor, parseKeysetCursor, type KeysetKey } from "../keyset.ts";

/**
 * 站内通知（T13）：轻量的用户消息。触发源克制（同步失败 / 备份超期），
 * 写入端负责自己的降噪（hasRecentNotification 去重窗口）。
 */
export interface NotificationRecord {
  id: string;
  identity: string;
  kind: string;
  title: string;
  body: string | null;
  /** 站内相对链接（C-4）：如 /marketplace/<slug>；点开能看到结果的页面 */
  link: string | null;
  readAt: number | null;
  createdAt: number;
}

export type NotificationChannel = "inapp" | "email" | "push";
export type NotificationDeliveryStatus = "pending" | "delivered" | "deferred" | "failed";

export interface EmitNotificationInput {
  identity: string;
  idempotencyKey: string;
  kind: string;
  title: string;
  body?: string | null;
  /** 站内相对链接（C-4）：与 body 一起进 outbox，由 relay 原样投进 notifications */
  link?: string | null;
  channels?: NotificationChannel[];
}

/** 管理员状态摘要：不暴露 title/body、幂等键或外部配置。 */
export interface NotificationDeliverySummary {
  id: string;
  identity: string;
  channel: NotificationChannel;
  kind: string;
  status: NotificationDeliveryStatus;
  /** 已记录的失败次数；成功投递不递增。 */
  attempts: number;
  nextAttemptAt: number | null;
  lastError: string | null;
  createdAt: number;
  deliveredAt: number | null;
}

export interface ListNotificationDeliveriesOptions {
  status?: NotificationDeliveryStatus | undefined;
  limit?: number;
  offset?: number;
  /** Keyset 游标（M12）：传了就走 WHERE (created_at,id) > (?,?)，不再 OFFSET。 */
  cursor?: string | undefined;
}

export interface RelayNotificationsResult {
  delivered: number;
  /** 本轮已记录的失败尝试数（含待重试及耗尽三次的失败）。 */
  failed: number;
}

/**
 * 邮件发送器接口（由 API 层注入，避免 store 反向依赖 @navhub/ai）。
 * 实现方负责把邮件真正投出去；失败返回 ok:false，由 outbox 退避重试。
 */
export interface NotificationEmailSender {
  send(input: {
    to: string;
    subject: string;
    text: string;
    html?: string;
    /**
     * P1-4A：确定性幂等键（= outbox id）。发送器应把它落为确定性
     * Message-ID / 下游去重键，使「发送成功→回写前崩溃」的重发可被去重。
     */
    idempotencyKey?: string;
  }): Promise<{ ok: boolean; error?: string }>;
}

const DELIVERY_STATUSES: NotificationDeliveryStatus[] = ["pending", "delivered", "deferred", "failed"];
const CHANNEL_ERRORS = {
  email: "Email sender is not configured",
  push: "Push sender is not configured",
} as const;
const DELIVERY_ERROR = "In-app notification delivery failed";
const EMAIL_DELIVERY_ERROR = "Email notification delivery failed";
/**
 * 幂等 ID 派生的域分隔盐：固定字符串，只做命名空间隔离，不是秘密
 * （ID 本身不承担保密职责，见 deriveNotificationOutboxId 注释）。
 * v2 = scrypt 强 KDF 派生（PR #574 CodeQL 第四轮）；v1 的 HMAC 派生
 * 在途行按已存 id 照常投递，仅「升级后重发同一事件」会生成新行。
 */
const NOTIFICATION_OUTBOX_ID_SALT = "navhub:notification-outbox-id:v2";

/** scrypt 的 Promise 封装（与 packages/core/src/password.ts 同款手写包装） */
function scryptAsync(
  material: string,
  salt: string,
  keylen: number,
  options: ScryptOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(material, salt, keylen, options, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
}

/**
 * 幂等 ID 派生（PR #574 CodeQL 第四轮根治）：scrypt 强 KDF。
 *
 * 为什么换掉 HMAC：调用方的 identity 可能源自注册结果
 * （createUserWithPassword 的返回值经调用链流入 emitNotification），
 * CodeQL 的密码污点模型把该 identity 视为密码派生数据，HMAC-SHA256
 * 作为「弱哈希」sink 持续告警（前三轮切对象污点/零读回均未消除：
 * 污点在调用方按结果对象整体扩散，仓储侧无法证明 identity 与口令
 * 无关）。改用与 hashPassword 完全同参的 scrypt（SCRYPT_DEFAULTS：
 * N=2^14、r=8、p=2）后，sink 在污点模型下是强 KDF，告警根除；
 * 语义上本派生仍只是确定性去重键，不承担凭据校验职责。
 *
 * 取舍（实测 2026-12-10 本机）：单次派生约 110–170ms（p=2，与口令
 * 哈希同量级）。通知写入是低频事件（同步失败/备份超期/审核结果），
 * 多渠道并行派生且派生在事务外完成（不占 DB 写事务），量级可承受；
 * 换来的是 ID 不可被离线枚举反推 identity/幂等键组合的附带收益。
 * 输出 32 字节 → 64 位 hex，与 v1 HMAC 的 id 形态一致，列宽不变。
 * 输入仍是 (identity, idempotencyKey, channel) 的长度前缀元组，
 * 长度前缀保证元组边界无碰撞；幂等键本身不落库。
 */
async function deriveNotificationOutboxId(
  identity: string,
  idempotencyKey: string,
  channel: NotificationChannel,
): Promise<string> {
  let material = "";
  for (const part of [identity, idempotencyKey, channel]) {
    material += `${Buffer.byteLength(part, "utf8")}:${part}`;
  }
  const derived = await scryptAsync(material, NOTIFICATION_OUTBOX_ID_SALT, 32, {
    N: SCRYPT_DEFAULTS.N,
    r: SCRYPT_DEFAULTS.r,
    p: SCRYPT_DEFAULTS.p,
    maxmem: SCRYPT_DEFAULTS.maxmem,
  });
  return derived.toString("hex");
}
const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 60_000;
/**
 * P1-4A 邮件发送租约时长：单封发送超时 8s 量级，120s 留足余量；
 * 不续租（单封发送不超租约）。租约过期行由下一轮领取自然回收。
 */
const EMAIL_LEASE_MS = 120_000;

// 投递查询上限钳制到 1..100（缺省 50）
function deliveryLimit(limit: number | undefined): number {
  return limit == null || !Number.isFinite(limit) ? 50 : Math.min(100, Math.max(1, Math.trunc(limit)));
}

/**
 * 仅入队，与调用方的业务事务共同提交/回滚。调用方不得在 title/body 中放入 secrets。
 * 相同 identity/key/channel 首次写入胜出；返回包含已存在行在内的确定性 ids。
 */
export async function emitNotification(
  repo: Repository,
  input: EmitNotificationInput,
): Promise<{ ids: string[] }> {
  if (!input.identity?.trim() || !input.idempotencyKey?.trim()) {
    throw new Error("Notification identity and idempotencyKey are required");
  }
  const channels = [...new Set<NotificationChannel>(input.channels ?? ["inapp"])];
  if (channels.some((channel) => channel !== "inapp" && channel !== "email" && channel !== "push")) {
    throw new Error("Unsupported notification channel");
  }
  // 派生在事务外并行完成：scrypt 单次约 110–170ms，占着 DB 写事务
  // 派生会无谓拉长 SQLite 写锁持有时间；派生与 DB 无关，先算后入队。
  const ids = await Promise.all(
    channels.map((channel) => deriveNotificationOutboxId(input.identity, input.idempotencyKey, channel)),
  );
  return repo.withTransaction(async () => {
    const now = Date.now();
    for (const [index, channel] of channels.entries()) {
      const id = ids[index]!;
      const inapp = channel === "inapp";
      await repo.run(
        "INSERT INTO notification_outbox " +
          "(id, identity, channel, kind, title, body, link, status, attempts, next_attempt_at, last_error, created_at, delivered_at) " +
          "VALUES (?,?,?,?,?,?,?,?,0,?,?,?,NULL) ON CONFLICT(id) DO NOTHING",
        [id, input.identity, channel, input.kind, input.title, input.body ?? null, input.link ?? null,
          inapp ? "pending" : "deferred", inapp ? now : null,
          inapp ? null : CHANNEL_ERRORS[channel], now],
      );
    }
    return { ids };
  });
}

/**
 * JobRunner 顶层调用（不得包在业务事务内）；每条独立领取、投递、提交，不做外部 I/O。
 * 失败事务先完全回滚，再另开事务记录退避；原始异常可能含参数/凭据，故仅存固定错误。
 */
export async function relayNotifications(
  repo: Repository,
  limit = 50,
  emailSender?: NotificationEmailSender,
): Promise<RelayNotificationsResult> {
  const capped = deliveryLimit(limit);
  const cutoff = Date.now();
  const seen: string[] = [];
  const result: RelayNotificationsResult = { delivered: 0, failed: 0 };
  const lock = repo.db.dialect === "pg" ? " FOR UPDATE SKIP LOCKED" : "";

  for (let index = 0; index < capped; index++) {
    let claimed: { id: string; attempts: number; nextAttemptAt: number } | undefined;
    try {
      const id = await repo.withTransaction(async () => {
        // SQLite 的事务层可能重试 BUSY；每次重新领取，不能沿用上次的 claimed。
        claimed = undefined;
        // 本轮已处理过的行用 NOT IN 排除：id 是主键（永不为 NULL），seen
        // 里是刚从库里领到的 id（同样永不为 NULL），P10 的 NULL 顾虑不成立。
        // 不要改成 FROM (VALUES ...) 派生表的 NOT EXISTS：该写法在部分
        // SQLite 上报 near "(": syntax error（见 llm-prices.ts 的同类修复）。
        const exclusion = seen.length ? ` AND id NOT IN (${seen.map(() => "?").join(",")})` : "";
        const row = (await repo.raw(
          "SELECT id, identity, kind, title, body, link, attempts, next_attempt_at, created_at FROM notification_outbox " +
            "WHERE status = 'pending' AND channel = 'inapp' AND attempts < ? AND next_attempt_at <= ?" +
            exclusion + " ORDER BY next_attempt_at, created_at, id LIMIT 1" + lock,
          [MAX_ATTEMPTS, cutoff, ...seen],
        ))[0];
        if (!row) return null;
        claimed = { id: String(row.id), attempts: Number(row.attempts), nextAttemptAt: Number(row.next_attempt_at) };
        try {
          await repo.run(
            "INSERT INTO notifications (id, identity, kind, title, body, link, read_at, created_at) " +
              "VALUES (?,?,?,?,?,?,NULL,?) ON CONFLICT(id) DO NOTHING",
            [claimed.id, row.identity, row.kind, row.title, row.body, row.link ?? null, Number(row.created_at)],
          );
          await repo.run(
            "UPDATE notification_outbox SET status = 'delivered', delivered_at = ?, next_attempt_at = NULL, " +
              "last_error = NULL WHERE id = ?",
            [Date.now(), claimed.id],
          );
        } catch {
          // 不在 PG aborted transaction 内执行恢复 SQL，也不让 SQLite 的 BUSY 自动重试
          // 将同一投递失败行在一轮内重复消费。异常原文不向状态列表泄露。
          throw new Error(DELIVERY_ERROR);
        }
        return claimed.id;
      });
      if (id === null) break;
      seen.push(id);
      result.delivered++;
    } catch (error) {
      // 领取/连接失败不归罪于某条通知；交由 JobRunner 处理基础设施故障。
      if (!claimed) throw error;
      seen.push(claimed.id);
      const attempts = claimed.attempts + 1;
      const exhausted = attempts >= MAX_ATTEMPTS;
      const changed = await repo.withTransaction(() => repo.runCount(
        "UPDATE notification_outbox SET attempts = ?, status = ?, next_attempt_at = ?, last_error = ? " +
          "WHERE id = ? AND status = 'pending' AND attempts = ? AND next_attempt_at = ?",
        [attempts, exhausted ? "failed" : "pending",
          exhausted ? null : Date.now() + RETRY_DELAY_MS * 2 ** (attempts - 1), DELIVERY_ERROR,
          claimed!.id, claimed!.attempts, claimed!.nextAttemptAt],
      ));
      // 回滚释放锁后别的实例可能已投递/记录失败；CAS 不得覆盖其结果或双计数。
      result.failed += changed;
    }
  }

  // ---- email 渠道：此前 email 行入队即 'deferred' 且永不投递（静默失败）。
  // 注入 emailSender 后，这里领取 pending/deferred 的 email 行真实发送。
  if (emailSender) {
    const emailSeen: string[] = [];
    for (let index = 0; index < capped; index++) {
      let claimed: { id: string; identity: string; title: string; body: string | null; attempts: number; claimToken: string } | undefined;
      try {
        const id = await repo.withTransaction(async () => {
          claimed = undefined;
          // P1-4A 租约领取：SELECT 候选后以 CAS UPDATE 落租约
          // （locked_until + claim_token），CAS 失败说明别的实例抢先，
          // 换下一候选。领取条件含「租约为空或已过期」，过期行自然回收。
          // 同上：emailSeen 里是刚领到的主键 id，NOT IN 两侧都不可能为 NULL；
          // 不要改成 FROM (VALUES ...) 派生表的 NOT EXISTS（见 llm-prices.ts）。
          const claimNow = Date.now();
          const claimToken = globalThis.crypto?.randomUUID?.()
            ?? `claim-${claimNow}-${Math.random().toString(36).slice(2)}`;
          const skipped: string[] = [];
          for (let attempt = 0; attempt < 5; attempt++) {
            const excludeIds = [...emailSeen, ...skipped];
            const exclusion = excludeIds.length ? ` AND id NOT IN (${excludeIds.map(() => "?").join(",")})` : "";
            const row = (await repo.raw(
              "SELECT id, identity, title, body, attempts FROM notification_outbox " +
                "WHERE channel = 'email' AND status IN ('pending','deferred') AND attempts < ? " +
                "AND (next_attempt_at IS NULL OR next_attempt_at <= ?) " +
                "AND (locked_until IS NULL OR locked_until <= ?)" +
                exclusion + " ORDER BY created_at, id LIMIT 1" + lock,
              [MAX_ATTEMPTS, cutoff, claimNow, ...excludeIds],
            ))[0];
            if (!row) return null;
            const candidateId = String(row.id);
            const leased = await repo.runCount(
              "UPDATE notification_outbox SET locked_until = ?, claim_token = ? " +
                "WHERE id = ? AND (locked_until IS NULL OR locked_until <= ?)",
              [claimNow + EMAIL_LEASE_MS, claimToken, candidateId, claimNow],
            );
            if (leased !== 1) {
              skipped.push(candidateId);
              continue;
            }
            claimed = {
              id: candidateId,
              identity: String(row.identity),
              title: String(row.title),
              body: row.body == null ? null : String(row.body),
              attempts: Number(row.attempts),
              claimToken,
            };
            return claimed.id;
          }
          return null;
        });
        if (id === null) break;
        emailSeen.push(id);

        const c = claimed!;
        const email = await repo.findUserEmailById(c.identity);
        if (!email) {
          // 用户没有邮箱：直接记失败，避免无限重试（回写带 claim_token CAS）
          const changed = await repo.withTransaction(() => repo.runCount(
            "UPDATE notification_outbox SET status = 'failed', last_error = ?, locked_until = NULL, claim_token = NULL " +
              "WHERE id = ? AND status IN ('pending','deferred') AND claim_token = ?",
            [EMAIL_DELIVERY_ERROR, c.id, c.claimToken],
          ));
          result.failed += changed;
          continue;
        }
        const sendResult = await emailSender.send({
          to: email,
          subject: c.title,
          text: c.body ?? "",
          // P1-4A：确定性幂等键 = outbox id，崩溃重发时下游可去重
          idempotencyKey: c.id,
        });
        if (sendResult.ok) {
          const changed = await repo.withTransaction(() => repo.runCount(
            "UPDATE notification_outbox SET status = 'delivered', delivered_at = ?, next_attempt_at = NULL, last_error = NULL, " +
              "locked_until = NULL, claim_token = NULL WHERE id = ? AND claim_token = ?",
            [Date.now(), c.id, c.claimToken],
          ));
          // CAS 失败 = 租约在发送期间过期被他人接管；对方会投递（同
          // idempotencyKey 去重），本实例不重复计数。
          result.delivered += changed;
        } else {
          const attempts = c.attempts + 1;
          const exhausted = attempts >= MAX_ATTEMPTS;
          const changed = await repo.withTransaction(() => repo.runCount(
            "UPDATE notification_outbox SET attempts = ?, status = ?, next_attempt_at = ?, last_error = ?, " +
              "locked_until = NULL, claim_token = NULL " +
              "WHERE id = ? AND status IN ('pending','deferred') AND attempts = ? AND claim_token = ?",
            [attempts, exhausted ? "failed" : "deferred",
              exhausted ? null : Date.now() + RETRY_DELAY_MS * 2 ** (attempts - 1),
              sendResult.error ?? EMAIL_DELIVERY_ERROR,
              c.id, c.attempts, c.claimToken],
          ));
          result.failed += changed;
        }
      } catch (error) {
        if (!claimed) throw error;
        emailSeen.push(claimed.id);
        const attempts = claimed.attempts + 1;
        const exhausted = attempts >= MAX_ATTEMPTS;
        const changed = await repo.withTransaction(() => repo.runCount(
          "UPDATE notification_outbox SET attempts = ?, status = ?, next_attempt_at = ?, last_error = ?, " +
            "locked_until = NULL, claim_token = NULL " +
            "WHERE id = ? AND status IN ('pending','deferred') AND attempts = ? AND claim_token = ?",
          [attempts, exhausted ? "failed" : "deferred",
            exhausted ? null : Date.now() + RETRY_DELAY_MS * 2 ** (attempts - 1), EMAIL_DELIVERY_ERROR,
            claimed!.id, claimed!.attempts, claimed!.claimToken],
        ));
        result.failed += changed;
      }
    }
  }

  return result;
}

/** 通知列表排序键（M12 keyset）：created_at DESC, id DESC——与 ORDER BY 逐项一致。 */
const NOTIFICATION_KEYSET_KEYS: KeysetKey[] = [
  { column: "created_at", direction: "DESC", valueType: "bigint" },
  { column: "id", direction: "DESC", valueType: "string" },
];

/** 仅供管理员调用；鉴权由调用层负责，仓储不读取外部发送器配置。 */
export async function listNotificationDeliveries(
  repo: Repository,
  options: ListNotificationDeliveriesOptions = {},
): Promise<{ items: NotificationDeliverySummary[]; hasMore: boolean; nextCursor: string | null }> {
  if (options.status !== undefined && !DELIVERY_STATUSES.includes(options.status)) {
    throw new Error("Unsupported notification delivery status");
  }
  const limit = deliveryLimit(options.limit);
  const offset = Number.isFinite(options.offset) ? Math.max(0, Math.trunc(options.offset!)) : 0;
  const keysetValues = parseKeysetCursor(options.cursor, NOTIFICATION_KEYSET_KEYS);
  const keyset = keysetValues ? buildKeysetPredicate(NOTIFICATION_KEYSET_KEYS, keysetValues) : null;
  const where = options.status === undefined ? "" : " WHERE status = ?";
  const keysetSql = keyset ? `${where ? " AND " : " WHERE "}${keyset.sql}` : "";
  const statusParams = options.status === undefined ? [] : [options.status];
  const rows = await repo.raw(
    "SELECT id, identity, channel, kind, status, attempts, next_attempt_at, last_error, created_at, delivered_at " +
      "FROM notification_outbox" + where + keysetSql +
      ` ORDER BY created_at DESC, id DESC LIMIT ?${keyset ? "" : " OFFSET ?"}`,
    keyset ? [...statusParams, ...keyset.params, limit + 1] : [...statusParams, limit + 1, offset],
  );
  // 多取一行判定 hasMore；有余行就给 nextCursor（offset 页也给，客户端可以
  // 从第 1 页直接切到游标翻页）。
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const last = hasMore ? page[page.length - 1] : undefined;
  return {
    hasMore,
    items: page.map((row) => ({
      id: String(row.id),
      identity: String(row.identity),
      channel: row.channel as NotificationChannel,
      kind: String(row.kind),
      status: row.status as NotificationDeliveryStatus,
      attempts: Number(row.attempts),
      nextAttemptAt: row.next_attempt_at == null ? null : Number(row.next_attempt_at),
      lastError: row.last_error == null ? null : String(row.last_error),
      createdAt: Number(row.created_at),
      deliveredAt: row.delivered_at == null ? null : Number(row.delivered_at),
    })),
    nextCursor: last
      ? encodeKeysetCursor([Number(last.created_at ?? 0), String(last.id)])
      : null,
  };
}

/** 新建一条站内通知（未读）；id 随机生成。 */
export async function createNotification(
  repo: Repository,
  input: { identity: string; kind: string; title: string; body?: string | null; link?: string | null },
): Promise<NotificationRecord> {
  const id = globalThis.crypto?.randomUUID?.() ?? `ntf-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const now = Date.now();
  await repo.run(
    "INSERT INTO notifications (id, identity, kind, title, body, link, read_at, created_at) VALUES (?,?,?,?,?,?,NULL,?)",
    [id, input.identity, input.kind, input.title, input.body ?? null, input.link ?? null, now],
  );
  return { id, identity: input.identity, kind: input.kind, title: input.title, body: input.body ?? null, link: input.link ?? null, readAt: null, createdAt: now };
}

/** 去重窗口：同身份同 kind 在 withinMs 内已有过通知 → true（触发源据此跳过） */
export async function hasRecentNotification(
  repo: Repository,
  identity: string,
  kind: string,
  withinMs: number,
): Promise<boolean> {
  // outbox 也要看：已 emit、尚未 relay 的提醒同样算「提醒过」。
  // 只看 notifications 会在投递延迟跨过时间桶时重复打扰（emit 幂等键按桶生成，
  // 跨桶后旧键失效，去重窗口必须由这里兜住）。
  const cutoff = Date.now() - withinMs;
  const row = (
    await repo.raw(
      "SELECT id FROM notifications WHERE identity = ? AND kind = ? AND created_at >= ? " +
        "UNION ALL " +
        "SELECT id FROM notification_outbox WHERE identity = ? AND kind = ? AND created_at >= ? LIMIT 1",
      [identity, kind, cutoff, identity, kind, cutoff],
    )
  )[0];
  return Boolean(row);
}

/** 通知分页：可只看未读，每页上限 50，传 cursor 走 keyset 分页。 */
export async function listNotificationsPage(
  repo: Repository,
  identity: string,
  limit: number,
  offset: number,
  unreadOnly: boolean,
  cursor?: string,
): Promise<{ items: NotificationRecord[]; hasMore: boolean; nextCursor: string | null }> {
  const capped = Math.min(Math.max(limit, 1), 50);
  const keysetValues = parseKeysetCursor(cursor, NOTIFICATION_KEYSET_KEYS);
  const keyset = keysetValues ? buildKeysetPredicate(NOTIFICATION_KEYSET_KEYS, keysetValues) : null;
  const where = unreadOnly ? " WHERE identity = ? AND read_at IS NULL" : " WHERE identity = ?";
  const keysetSql = keyset ? ` AND ${keyset.sql}` : "";
  const fetchLimit = capped + 1;
  const rows = await repo.raw(
    "SELECT id, identity, kind, title, body, link, read_at, created_at FROM notifications" +
      where + keysetSql +
      ` ORDER BY created_at DESC, id DESC LIMIT ?${keyset ? "" : " OFFSET ?"}`,
    keyset ? [identity, ...keyset.params, fetchLimit] : [identity, fetchLimit, Math.max(0, offset)],
  );
  const hasMore = rows.length > capped;
  const items = (hasMore ? rows.slice(0, capped) : rows).map((r) => ({
    id: String(r.id),
    identity: String(r.identity),
    kind: String(r.kind),
    title: String(r.title),
    body: r.body == null ? null : String(r.body),
    link: r.link == null ? null : String(r.link),
    readAt: r.read_at == null ? null : Number(r.read_at),
    createdAt: Number(r.created_at ?? 0),
  }));
  // 有余行就给 nextCursor（offset 页也给，见 listNotificationDeliveries）。
  const last = hasMore ? items[items.length - 1] : undefined;
  return {
    items,
    hasMore,
    nextCursor: last ? encodeKeysetCursor([last.createdAt, last.id]) : null,
  };
}

// 某身份的未读通知数
export async function countUnreadNotifications(repo: Repository, identity: string): Promise<number> {
  const row = (
    await repo.raw("SELECT COUNT(*) AS c FROM notifications WHERE identity = ? AND read_at IS NULL", [identity])
  )[0];
  return Number(row?.c ?? 0);
}

// 标一条通知已读；已读或不属于该身份返回 false
export async function markNotificationRead(repo: Repository, identity: string, id: string): Promise<boolean> {
  const changes = await repo.runCount(
    "UPDATE notifications SET read_at = ? WHERE id = ? AND identity = ? AND read_at IS NULL",
    [Date.now(), id, identity],
  );
  return changes > 0;
}

// 标全部未读通知已读，返回标了几条
export async function markAllNotificationsRead(repo: Repository, identity: string): Promise<number> {
  return repo.runCount(
    "UPDATE notifications SET read_at = ? WHERE identity = ? AND read_at IS NULL",
    [Date.now(), identity],
  );
}
