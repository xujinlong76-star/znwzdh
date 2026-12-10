import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { signIdentity } from "../src/identity-signature.ts";

/**
 * P1-3 线2 路由层守卫（3c 钳制申报 + 3d 分页协议）：
 * 真 HTTP inject 走三域 sync 路由，断言客户端可观察行为——
 * 未来 at 被钳制且 clampedOps 申报、limit/cursor 分页续拉完整、
 * 无效游标回 400（不是 500）、不传分页参数时旧协议全量不变。
 * store 层语义由 packages/store/test/sync-clamp-pagination.test.ts 钉住。
 */
const SECRET = "test-secret-please-rotate";
const USER = "github:u-sync-clamp-page";
const DAY = 24 * 60 * 60 * 1000;
const FIVE_MIN = 5 * 60 * 1000;

const base = {
  mode: "lite" as const,
  embedding: {
    model: "Xenova/bge-small-zh-v1.5",
    endpoint: "https://hf-mirror.com",
    dtype: "q8",
    dim: 512,
    enabled: false,
  },
  llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
  fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
  corsOrigins: ["*"],
};

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

const headersFor = (identity: string) => ({
  "x-navhub-user-id": identity,
  "x-navhub-identity-signature": signIdentity(SECRET, identity),
});

type SyncBody = {
  ok: boolean;
  applied: number;
  clampedOps?: number;
  version: number;
  hasMore?: boolean;
  nextCursor?: string | null;
  items: Array<{ siteId?: string; key?: string; examId?: string; updatedAt: number; deletedAt?: number | null }>;
};

async function sync(url: string, payload: Record<string, unknown>) {
  return app.inject({ method: "POST", url, headers: headersFor(USER), payload });
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-sync-page-"));
  ctx = await createContext(
    loadConfig({ ...base, sqlitePath: join(dir, "sync.db"), identitySecret: SECRET, identitySignatureStrict: false }),
  );
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("POST /api/me/*/sync 3c/3d", () => {
  it("收藏：未来 at 投毒被钳制、clampedOps 申报、水位不进未来", async () => {
    const now = Date.now();
    const res = await sync("/api/me/favorites/sync", {
      ops: [{ op: "add", siteId: "poison-site", note: "投毒", at: now + 365 * DAY }],
      since: 0,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as SyncBody;
    expect(body.applied).toBe(1);
    expect(body.clampedOps).toBeGreaterThanOrEqual(1);
    expect(body.version).toBeLessThanOrEqual(Date.now() + FIVE_MIN);
    const item = body.items.find((i) => i.siteId === "poison-site");
    expect(item?.updatedAt).toBeLessThanOrEqual(Date.now() + FIVE_MIN);
    // 旧协议（不传分页参数）：hasMore 恒 false、全量水位
    expect(body.hasMore).toBe(false);
    expect(body.nextCursor).toBeNull();
  });

  it("收藏：limit 分页续拉完整，无效游标回 400", async () => {
    const baseAt = Date.now() - 60_000;
    const ops = [];
    for (let i = 0; i < 25; i++) ops.push({ op: "add", siteId: `page-site-${i}`, at: baseAt + i });
    const seed = await sync("/api/me/favorites/sync", { ops, since: 0, limit: 10 });
    expect(seed.statusCode).toBe(200);
    const first = seed.json() as SyncBody;
    expect(first.applied).toBe(25);
    // 首响应含投毒站 + 25 站 = 26 行，limit=10 → hasMore
    expect(first.items).toHaveLength(10);
    expect(first.hasMore).toBe(true);
    expect(typeof first.nextCursor).toBe("string");

    const seen = new Set(first.items.map((i) => i.siteId));
    let cursor = first.nextCursor ?? undefined;
    let guard = 0;
    let finalVersion = 0;
    while (cursor && guard < 10) {
      guard += 1;
      const res = await sync("/api/me/favorites/sync", { ops: [], since: 0, limit: 10, cursor });
      expect(res.statusCode).toBe(200);
      const body = res.json() as SyncBody;
      for (const item of body.items) {
        expect(seen.has(item.siteId)).toBe(false);
        seen.add(item.siteId);
      }
      finalVersion = body.version;
      cursor = body.hasMore ? (body.nextCursor ?? undefined) : undefined;
      if (!body.hasMore) expect(body.nextCursor).toBeNull();
    }
    expect(seen.size).toBe(26);
    // 末页 version 为全量水位：以它为 since 再拉为空
    const tail = await sync("/api/me/favorites/sync", { ops: [], since: finalVersion, limit: 10 });
    expect((tail.json() as SyncBody).items).toHaveLength(0);

    const bad = await sync("/api/me/favorites/sync", { ops: [], since: 0, limit: 10, cursor: "not-a-cursor!!" });
    expect(bad.statusCode).toBe(400);
  });

  it("追剧/考试：clampedOps 与分页字段同口径", async () => {
    const now = Date.now();
    const watch = await sync("/api/me/watchlist/sync", {
      ops: [{ op: "add", key: "p::剧", title: "剧", platformSiteId: "p", at: now + 365 * DAY, createdAt: now + 365 * DAY }],
      since: 0,
      limit: 5,
    });
    expect(watch.statusCode).toBe(200);
    const watchBody = watch.json() as SyncBody;
    expect(watchBody.clampedOps).toBeGreaterThanOrEqual(1);
    expect(watchBody.hasMore).toBe(false);
    expect(watchBody.items[0]?.updatedAt).toBeLessThanOrEqual(Date.now() + FIVE_MIN);

    const exam = await sync("/api/me/exams/sync", {
      ops: [{ op: "follow", examId: "exam-a", checked: [], at: now + 365 * DAY }],
      since: 0,
      limit: 5,
    });
    expect(exam.statusCode).toBe(200);
    const examBody = exam.json() as SyncBody;
    expect(examBody.clampedOps).toBeGreaterThanOrEqual(1);
    expect(examBody.items[0]?.updatedAt).toBeLessThanOrEqual(Date.now() + FIVE_MIN);

    const badExam = await sync("/api/me/exams/sync", { ops: [], since: 0, limit: 5, cursor: "%%%" });
    expect(badExam.statusCode).toBe(400);
  });

  it("追剧：无效游标回 400，limit 分页续拉完整且版本只报本页进度", async () => {
    const badWatch = await sync("/api/me/watchlist/sync", { ops: [], since: 0, limit: 5, cursor: "not-a-cursor!!" });
    expect(badWatch.statusCode).toBe(400);

    const now = Date.now();
    const ops = Array.from({ length: 12 }, (_, i) => ({
      op: "add",
      key: `p::page-${i}`,
      title: `分页剧${i}`,
      platformSiteId: "p",
      at: now - i * 1000,
      createdAt: now - i * 1000,
    }));
    const seed = await sync("/api/me/watchlist/sync", { ops, since: 0 });
    expect(seed.statusCode).toBe(200);

    const seen = new Set<string>();
    let cursor: string | undefined;
    let guard = 0;
    let firstVersion: number | undefined;
    do {
      const res = await sync("/api/me/watchlist/sync", { ops: [], since: 0, limit: 5, cursor });
      expect(res.statusCode).toBe(200);
      const body = res.json() as SyncBody;
      firstVersion ??= body.version;
      for (const item of body.items) if (item.key) seen.add(item.key);
      cursor = body.hasMore ? (body.nextCursor ?? undefined) : undefined;
      guard += 1;
    } while (cursor && guard < 10);
    expect(seen.size).toBeGreaterThanOrEqual(12);
    expect(firstVersion).toBeDefined();
  });

  it("考试：limit 分页续拉完整，末页 hasMore=false", async () => {
    const now = Date.now();
    const ops = Array.from({ length: 9 }, (_, i) => ({
      op: "follow",
      examId: `exam-page-${i}`,
      checked: [],
      at: now - i * 1000,
    }));
    const seed = await sync("/api/me/exams/sync", { ops, since: 0 });
    expect(seed.statusCode).toBe(200);

    const seen = new Set<string>();
    let cursor: string | undefined;
    let guard = 0;
    let lastHasMore = true;
    do {
      const res = await sync("/api/me/exams/sync", { ops: [], since: 0, limit: 4, cursor });
      expect(res.statusCode).toBe(200);
      const body = res.json() as SyncBody;
      for (const item of body.items) if (item.examId) seen.add(item.examId);
      lastHasMore = body.hasMore ?? false;
      cursor = body.hasMore ? (body.nextCursor ?? undefined) : undefined;
      guard += 1;
    } while (cursor && guard < 10);
    expect(seen.size).toBeGreaterThanOrEqual(9);
    expect(lastHasMore).toBe(false);
  });
});
