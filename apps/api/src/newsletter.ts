/**
 * 快讯订阅（newsletter）核心状态机 —— 分发资产种子（战略审计 2026-12-16）。
 *
 * 双重确认（double opt-in）是立身之本：
 * - 订阅请求只产生 pending 记录并向该邮箱发一封确认邮件；未点击确认链接
 *   的邮箱永远不会收到任何快讯，也不会被当作订阅者计数。
 * - 令牌只经邮件传递，库里只存 SHA-256 哈希；确认令牌 48 小时过期、
 *   一次性（确认后即失效）；退订令牌在确认时轮换生成、长期有效，
 *   退订后全部令牌失效。
 * - 存储复用 system_states KV（一邮箱一键，键为邮箱哈希，键名不含明文
 *   邮箱），不新增表、不触迁移 checksum 链；名单规模大了再迁专用表。
 * - 本模块不做群发：发送管线是后续切片，且只能发给 status=confirmed。
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export type NewsletterStatus = "pending" | "confirmed" | "unsubscribed";

export interface NewsletterRecord {
  email: string;
  status: NewsletterStatus;
  /** 确认令牌哈希（pending 时有效，确认/退订后清空） */
  confirmTokenHash: string | null;
  confirmExpiresAt: number | null;
  /** 退订令牌哈希（confirmed 时有效） */
  unsubscribeTokenHash: string | null;
  createdAt: number;
  confirmedAt: number | null;
  updatedAt: number;
}

export interface NewsletterStore {
  get(key: string): Promise<NewsletterRecord | null>;
  set(key: string, value: NewsletterRecord): Promise<void>;
}

export const CONFIRM_TTL_MS = 48 * 60 * 60 * 1000;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;

/** 邮箱规范化：去空白转小写；非法返回 null */
export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  if (email.length > 254 || !EMAIL_RE.test(email)) return null;
  return email;
}

/** KV 键：邮箱哈希，键名不泄漏明文邮箱 */
export function subscriberKey(email: string): string {
  return "newsletter:sub:v1:" + createHash("sha256").update(email).digest("hex");
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function tokenMatches(token: string, expectedHash: string | null): boolean {
  if (!expectedHash) return false;
  const a = Buffer.from(hashToken(token), "hex");
  const b = Buffer.from(expectedHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

function newToken(): string {
  return randomBytes(32).toString("base64url");
}

export interface SubscribeOutcome {
  /** 是否需要发确认邮件（已确认订阅者重复订阅时为 false，防骚扰） */
  sendConfirmMail: boolean;
  confirmToken: string | null;
}

/**
 * 发起订阅：新建/刷新 pending 记录并轮换确认令牌。
 * 已 confirmed 的邮箱不重发确认信、不降级状态。
 */
export async function requestSubscribe(
  store: NewsletterStore,
  emailRaw: string,
  now = Date.now(),
): Promise<SubscribeOutcome> {
  const email = normalizeEmail(emailRaw);
  if (!email) return { sendConfirmMail: false, confirmToken: null };
  const key = subscriberKey(email);
  const existing = await store.get(key);
  if (existing?.status === "confirmed") {
    return { sendConfirmMail: false, confirmToken: null };
  }
  const token = newToken();
  const record: NewsletterRecord = {
    email,
    status: "pending",
    confirmTokenHash: hashToken(token),
    confirmExpiresAt: now + CONFIRM_TTL_MS,
    unsubscribeTokenHash: null,
    createdAt: existing?.createdAt ?? now,
    confirmedAt: null,
    updatedAt: now,
  };
  await store.set(key, record);
  return { sendConfirmMail: true, confirmToken: token };
}

export interface ConfirmOutcome {
  ok: boolean;
  /** 确认成功时新生成的退订令牌（随欢迎语/首封快讯下发，此处只回给调用方组装链接） */
  unsubscribeToken: string | null;
}

/** 点击确认链接：校验令牌与过期，pending → confirmed，轮换退订令牌。 */
export async function confirmSubscribe(
  store: NewsletterStore,
  emailRaw: string,
  token: string,
  now = Date.now(),
): Promise<ConfirmOutcome> {
  const email = normalizeEmail(emailRaw);
  if (!email) return { ok: false, unsubscribeToken: null };
  const key = subscriberKey(email);
  const record = await store.get(key);
  if (!record || record.status !== "pending") return { ok: false, unsubscribeToken: null };
  if (!record.confirmExpiresAt || record.confirmExpiresAt < now) {
    return { ok: false, unsubscribeToken: null };
  }
  if (!tokenMatches(token, record.confirmTokenHash)) {
    return { ok: false, unsubscribeToken: null };
  }
  const unsubscribeToken = newToken();
  await store.set(key, {
    ...record,
    status: "confirmed",
    confirmTokenHash: null,
    confirmExpiresAt: null,
    unsubscribeTokenHash: hashToken(unsubscribeToken),
    confirmedAt: now,
    updatedAt: now,
  });
  return { ok: true, unsubscribeToken };
}

/**
 * 订阅状态自查：必须凭本人令牌（确认/退订任一），无令牌或令牌错一律 null，
 * 不提供按邮箱裸查——否则任何人都能枚举谁订阅了。
 */
export async function subscriptionStatus(
  store: NewsletterStore,
  emailRaw: string,
  token: string,
): Promise<NewsletterStatus | null> {
  const email = normalizeEmail(emailRaw);
  if (!email || typeof token !== "string" || !token) return null;
  const record = await store.get(subscriberKey(email));
  if (!record) return null;
  const matched =
    tokenMatches(token, record.unsubscribeTokenHash) ||
    tokenMatches(token, record.confirmTokenHash);
  return matched ? record.status : null;
}

/** 退订：凭退订令牌（或 pending 的确认令牌）注销，全部令牌失效。 */
export async function unsubscribe(
  store: NewsletterStore,
  emailRaw: string,
  token: string,
  now = Date.now(),
): Promise<boolean> {
  const email = normalizeEmail(emailRaw);
  if (!email) return false;
  const key = subscriberKey(email);
  const record = await store.get(key);
  if (!record || record.status === "unsubscribed") return false;
  const matched =
    tokenMatches(token, record.unsubscribeTokenHash) ||
    tokenMatches(token, record.confirmTokenHash);
  if (!matched) return false;
  await store.set(key, {
    ...record,
    status: "unsubscribed",
    confirmTokenHash: null,
    confirmExpiresAt: null,
    unsubscribeTokenHash: null,
    updatedAt: now,
  });
  return true;
}
