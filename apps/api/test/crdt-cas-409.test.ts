/**
 * CRDT CAS 冲突与单 op 体积上限（P1-3 3e）。
 *
 * 旧行为两处缺陷：
 *   1. CAS 重试耗尽后无条件 saveUserVault 兜底写——payloadStr 是本轮基于
 *      旧读的合并结果，并发写者在最后一次读与兜底写之间合入的 op 被
 *      覆盖丢失，且响应仍报 ok，客户端无从知晓。
 *   2. payload 为 z.unknown() 无界——单条 op 可塞近 4MB（全局 bodyLimit）
 *      并长期驻留 vault 行。
 * 附带同型：op.timestamp 未钳制，未来时间戳 op 在 LWW 折叠中永久压制
 * 同实体真实 op（与 3c 同病）。
 *
 * 本文件锁四件事：
 *   1. CAS 耗尽返回 409 带最新 operations/state，绝不覆盖并发 op；
 *      客户端按 409 返回合并后重推，最终两边 op 都在（无丢失）。
 *   2. 并发只撞一次时重试合流成功（409 不是常态路径）。
 *   3. 单 op payload 超 16KB 整批 413 并申报超限 op id；限内 op 正常。
 *   4. 未来 timestamp 被钳制到服务端窗口内并计数申报，随后真实 op
 *      仍可覆盖该实体（未被毒化）。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

const base = {
  mode: "lite" as const,
  embedding: { model: "none", endpoint: "", dtype: "q8" as const, dim: 512, enabled: false },
  llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
  fetch: { timeoutMs: 1500, maxBytes: 65536, maxRedirects: 1, allowPrivateNetworks: false, userAgent: "NavHubCrdtCasTest/0.1" },
  corsOrigins: ["*"],
};

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

function headers(id: string) {
  return { "x-navhub-anon-id": id };
}

function pinOp(id: string, entityId: string, timestamp: number, isPinned = true, clientId = "client-a") {
  return {
    id,
    type: "SET_CATEGORY_PIN",
    entityId,
    payload: { isPinned },
    timestamp,
    clientId,
  };
}

async function postOps(id: string, operations: unknown[]) {
  return app.inject({
    method: "POST",
    url: "/api/crdt/sync",
    headers: headers(id),
    payload: { operations },
  });
}

async function getOps(id: string) {
  const res = await app.inject({ method: "GET", url: "/api/crdt/sync", headers: headers(id) });
  expect(res.statusCode).toBe(200);
  return res.json() as {
    operations: Array<{ id: string; timestamp: number }>;
    state: { pinnedCategoryIds: string[] };
  };
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-crdt-cas-"));
  ctx = await createContext(loadConfig({ ...base, sqlitePath: join(dir, "cas.db") } as never));
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await new Promise((r) => setTimeout(r, 30));
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Windows 上 SQLite 句柄释放有延迟：临时目录交给系统回收，不让清理失败判红
  }
});

describe("CRDT CAS 耗尽：409 而不是覆盖", () => {
  it("每次 CAS 都被并发写者推进版本：返回 409 带最新日志，并发 op 不丢、本次 op 不落库；重推后三方合流", async () => {
    const ID = "anon-cas-exhaust-0001";
    const now = Date.now();
    const opA = pinOp("op_a_1", "cat-a", now - 3000);
    const seed = await postOps(ID, [opA]);
    expect(seed.statusCode).toBe(200);

    // 模拟并发写者：在本请求每次 CAS 尝试时，先把自己的 opB 写进 vault
    // 并推进版本，再让本次条件写冲突——重试永远撞在同一竞争窗口。
    const opB = pinOp("op_b_1", "cat-b", now - 2000, true, "client-b");
    const repo = ctx.repo as unknown as {
      saveUserVaultIfUnchanged: (
        userId: string,
        payload: string,
        expectedVersion: number,
      ) => Promise<{ ok: boolean; conflict?: boolean; current?: unknown; version?: number }>;
      saveUserVault: (userId: string, payload: string) => Promise<unknown>;
      getUserVault: (userId: string) => Promise<{ payload?: string } | null>;
    };
    const original = repo.saveUserVaultIfUnchanged.bind(repo);
    repo.saveUserVaultIfUnchanged = async (userId, _payload, _expected) => {
      const existing = await repo.getUserVault(userId);
      let ops: unknown[] = [];
      try {
        const parsed = JSON.parse(existing?.payload ?? "{}") as { operations?: unknown[] };
        if (Array.isArray(parsed.operations)) ops = parsed.operations;
      } catch { /* 容错 */ }
      if (!ops.some((o) => (o as { id?: string }).id === opB.id)) {
        ops = [...ops, opB];
        await repo.saveUserVault(userId, JSON.stringify({ version: 1, operations: ops, updatedAt: Date.now() }));
      }
      return { ok: false, conflict: true, current: null };
    };

    try {
      const opC = pinOp("op_c_1", "cat-c", now - 1000, true, "client-c");
      const res = await postOps(ID, [opC]);
      expect(res.statusCode).toBe(409);
      const body = res.json() as {
        ok: boolean;
        code?: string;
        operations: Array<{ id: string }>;
        state: { pinnedCategoryIds: string[] };
      };
      expect(body.ok).toBe(false);
      expect(body.code).toBe("crdt_cas_conflict");
      // 409 必须带最新日志，客户端才能合并重放
      expect(body.operations.map((o) => o.id)).toContain("op_b_1");
      expect(body.state.pinnedCategoryIds).toContain("cat-b");

      // 关键断言：并发 opB 还在，本次 opC 没有被兜底写塞进去、更没有覆盖 opB
      const after = await getOps(ID);
      const ids = after.operations.map((o) => o.id);
      expect(ids).toContain("op_a_1");
      expect(ids).toContain("op_b_1");
      expect(ids).not.toContain("op_c_1");

      // 客户端重放：合并 409 返回的最新日志后重推 opC，最终三方都在
      repo.saveUserVaultIfUnchanged = original;
      const replay = await postOps(ID, [opC]);
      expect(replay.statusCode).toBe(200);
      const final = await getOps(ID);
      const finalIds = final.operations.map((o) => o.id);
      expect(finalIds).toContain("op_a_1");
      expect(finalIds).toContain("op_b_1");
      expect(finalIds).toContain("op_c_1");
      expect(final.state.pinnedCategoryIds).toEqual(
        expect.arrayContaining(["cat-a", "cat-b", "cat-c"]),
      );
    } finally {
      repo.saveUserVaultIfUnchanged = original;
    }
  });

  it("并发只撞一次：重试合流成功返回 200，两边 op 都在（409 不是常态路径）", async () => {
    const ID = "anon-cas-once-0001";
    const now = Date.now();
    const seed = await postOps(ID, [pinOp("op_a_2", "cat-a2", now - 3000)]);
    expect(seed.statusCode).toBe(200);

    const opB = pinOp("op_b_2", "cat-b2", now - 2000, true, "client-b");
    const repo = ctx.repo as unknown as {
      saveUserVaultIfUnchanged: (
        userId: string,
        payload: string,
        expectedVersion: number,
      ) => Promise<{ ok: boolean; conflict?: boolean; current?: unknown; version?: number }>;
      saveUserVault: (userId: string, payload: string) => Promise<unknown>;
      getUserVault: (userId: string) => Promise<{ payload?: string } | null>;
    };
    const original = repo.saveUserVaultIfUnchanged.bind(repo);
    let collided = false;
    repo.saveUserVaultIfUnchanged = async (userId, payload, expected) => {
      if (!collided) {
        collided = true;
        const existing = await repo.getUserVault(userId);
        let ops: unknown[] = [];
        try {
          const parsed = JSON.parse(existing?.payload ?? "{}") as { operations?: unknown[] };
          if (Array.isArray(parsed.operations)) ops = parsed.operations;
        } catch { /* 容错 */ }
        await repo.saveUserVault(
          userId,
          JSON.stringify({ version: 1, operations: [...ops, opB], updatedAt: Date.now() }),
        );
        return { ok: false, conflict: true, current: null };
      }
      return original(userId, payload, expected);
    };

    try {
      const res = await postOps(ID, [pinOp("op_c_2", "cat-c2", now - 1000, true, "client-c")]);
      expect(res.statusCode).toBe(200);
      const final = await getOps(ID);
      const ids = final.operations.map((o) => o.id);
      expect(ids).toContain("op_a_2");
      expect(ids).toContain("op_b_2");
      expect(ids).toContain("op_c_2");
    } finally {
      repo.saveUserVaultIfUnchanged = original;
    }
  });
});

describe("CRDT 单 op 体积上限 16KB", () => {
  it("payload 100KB 的 op：整批 413 并申报超限 op id，vault 不落该 op", async () => {
    const ID = "anon-oversize-0001";
    const big = {
      id: "op_big_1",
      type: "UPSERT_CUSTOM_SITE",
      entityId: "site-big",
      payload: { site: { id: "site-big", title: "x".repeat(100_000), href: "https://example.com" }, categoryId: "cat-x" },
      timestamp: Date.now(),
      clientId: "client-a",
    };
    const ok = pinOp("op_ok_1", "cat-ok", Date.now() - 1000);
    const res = await postOps(ID, [ok, big]);
    expect(res.statusCode).toBe(413);
    const body = res.json() as {
      ok: boolean;
      code?: string;
      limitBytes?: number;
      oversizedOps: Array<{ id: string; bytes: number }>;
    };
    expect(body.ok).toBe(false);
    expect(body.code).toBe("op_payload_too_large");
    expect(body.limitBytes).toBe(16_384);
    expect(body.oversizedOps.map((o) => o.id)).toContain("op_big_1");
    expect(body.oversizedOps.find((o) => o.id === "op_big_1")!.bytes).toBeGreaterThan(16_384);

    // 整批拒绝：限内 op 也不落库（客户端按申报拆批重推，不静默丢）
    const after = await getOps(ID);
    expect(after.operations.map((o) => o.id)).not.toContain("op_big_1");
    expect(after.operations.map((o) => o.id)).not.toContain("op_ok_1");

    // 拆批重推限内 op 正常成功
    const retry = await postOps(ID, [ok]);
    expect(retry.statusCode).toBe(200);
    const final = await getOps(ID);
    expect(final.operations.map((o) => o.id)).toContain("op_ok_1");
  });

  it("payload 恰在 16KB 限内：正常接受", async () => {
    const ID = "anon-oversize-0002";
    // payload JSON 约 16KB：title 长度按序列化后字节数控制在限内
    const op = {
      id: "op_edge_1",
      type: "UPSERT_CUSTOM_SITE",
      entityId: "site-edge",
      payload: { site: { id: "site-edge", title: "y".repeat(16_000), href: "https://example.com" }, categoryId: "cat-x" },
      timestamp: Date.now(),
      clientId: "client-a",
    };
    expect(Buffer.byteLength(JSON.stringify(op.payload), "utf8")).toBeLessThanOrEqual(16_384);
    const res = await postOps(ID, [op]);
    expect(res.statusCode).toBe(200);
  });
});

describe("CRDT op.timestamp 钳制", () => {
  it("未来 365 天的 op：落库时间戳被钳到窗口内并计数，随后真实 op 仍能覆盖", async () => {
    const ID = "anon-tsclamp-0001";
    const now = Date.now();
    const poison = pinOp("op_poison_1", "cat-poison", now + 365 * 24 * 3600 * 1000, true);
    const res = await postOps(ID, [poison]);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { clampedOps?: number; operations: Array<{ id: string; timestamp: number }> };
    expect(body.clampedOps).toBeGreaterThanOrEqual(1);
    const stored = body.operations.find((o) => o.id === "op_poison_1")!;
    // 钳制上界 now+5min（留执行耗时余量）
    expect(stored.timestamp).toBeLessThanOrEqual(now + 5 * 60 * 1000 + 10_000);
    expect(stored.timestamp).toBeGreaterThan(now - 60_000);

    // 真实后续 op（时间晚于钳制值）必须能覆盖：未被未来时间戳毒化
    const unpin = pinOp("op_unpin_1", "cat-poison", stored.timestamp + 1000, false);
    const res2 = await postOps(ID, [unpin]);
    expect(res2.statusCode).toBe(200);
    const final = await getOps(ID);
    expect(final.state.pinnedCategoryIds).not.toContain("cat-poison");
  });

  it("窗口内正常时间戳不被钳制（clampedOps=0，时间戳原样保留）", async () => {
    const ID = "anon-tsclamp-0002";
    const ts = Date.now() - 60_000;
    const res = await postOps(ID, [pinOp("op_normal_1", "cat-normal", ts)]);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { clampedOps?: number; operations: Array<{ id: string; timestamp: number }> };
    expect(body.clampedOps).toBe(0);
    expect(body.operations.find((o) => o.id === "op_normal_1")!.timestamp).toBe(ts);
  });
});
