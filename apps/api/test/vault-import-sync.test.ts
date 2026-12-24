/**
 * POST /api/vault/import-sync（commit 6 Step 4）与导入信封仓储。
 *
 * 锁五件事（与 PUT /api/vault/sync 的 vault-conflict-reason.test.ts 同款 harness）：
 *   1. 成功保存 revision+1（新建 rev1、带正确 revision 覆盖、无前置条件覆盖）；
 *   2. 冲突 409 且冲突快照已写（快照 id 与回执一致、信封为服务端现行信封）；
 *   3. 云端无行带正 revision → IMPORT_VAULT_CLEARED，不写快照；
 *   4. 墓碑 30 天语义（删后行仍在、过期硬删、带墓碑 revision 重推复活）；
 *   5. 超限 512KB 拒绝（413 PAYLOAD_TOO_LARGE）；非法信封 400。
 * 另附真实体积实测：encryptVaultV2 真加密 100/1000/5000 条样本书签，
 * 量序列化后 envelope JSON 字节数，结论见测试输出与提交说明。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { encryptVaultV2, decryptVaultV2WithRecoveryKey, type VaultItem } from "@navhub/core";
import { IMPORT_VAULT_TOMBSTONE_TTL_MS } from "@navhub/store";

const ID = "anon-import-sync-0001";
const H = { "x-navhub-anon-id": ID };
const ID_CLEARED = "anon-import-sync-cleared-0001";
const H_CLEARED = { "x-navhub-anon-id": ID_CLEARED };
const ID_REPO = "anon-import-sync-repo-0001";

const LIMIT = 512 * 1024;

function makeEnvelope(itemCount = 3, cipher = "QUJD") {
  return {
    version: 2,
    cipherTextBase64: cipher,
    ivHex: "00112233445566778899aabb",
    itemCount,
    updatedAt: 1700000000000,
    dekAlg: "AES-256-GCM",
    kdf: { name: "PBKDF2", hash: "SHA-256", iterations: 600000 },
    wrappedDek: {
      password: { saltHex: "00112233445566778899aabbccddeeff", ivHex: "00112233445566778899aabb", cipherTextBase64: "QUJD" },
      recovery: { saltHex: "ffeeddccbbaa99887766554433221100", ivHex: "00112233445566778899aabb", cipherTextBase64: "REVG" },
    },
  };
}

const post = (headers: Record<string, string>, payload: unknown) =>
  app.inject({ method: "POST", url: "/api/vault/import-sync", headers, payload });

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-vault-import-sync-"));
  ctx = await createContext(
    loadConfig({ mode: "lite", sqlitePath: join(dir, "import-sync.db"), corsOrigins: ["*"] }),
  );
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  if (app) await app.close();
  if (ctx) await ctx.close();
  await new Promise((r) => setTimeout(r, 30));
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Windows SQLite 句柄延迟释放
  }
});

describe("POST /api/vault/import-sync 成功保存 revision+1", () => {
  it("expectedRevision=0 新建 → revision 1，带 etag", async () => {
    const res = await post(H, { envelope: makeEnvelope(3), expectedRevision: 0 });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, revision: 1, envelopeVersion: 2 });
    expect(res.headers.etag).toBe('"1"');
  });

  it("带正确 revision 覆盖 → revision 2", async () => {
    const res = await post(H, { envelope: makeEnvelope(4), expectedRevision: 1 });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, revision: 2 });
  });

  it("不带 expectedRevision 无条件覆盖 → revision 3", async () => {
    const res = await post(H, { envelope: makeEnvelope(5) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, revision: 3 });
  });
});

describe("POST /api/vault/import-sync 冲突 409 且冲突快照已写", () => {
  it("陈旧 revision → IMPORT_VERSION_CONFLICT，快照 id 一致、信封为服务端现行版", async () => {
    const res = await post(H, { envelope: makeEnvelope(9), expectedRevision: 1 });
    expect(res.statusCode).toBe(409);
    const body = res.json();
    expect(body.code).toBe("IMPORT_VERSION_CONFLICT");
    expect(body.current.revision).toBe(3);
    expect(body.current.deletedAt).toBeNull();
    expect(body.conflictSnapshotId).toBeTruthy();
    expect(res.headers.etag).toBe('"3"');
    // 409 之前已写快照：id 与回执一致，信封是冲突前的服务端现行信封（itemCount 5）
    const snap = await ctx.repo.getLatestImportVaultConflictSnapshot(ID);
    expect(snap?.id).toBe(body.conflictSnapshotId);
    expect(snap?.revision).toBe(3);
    expect(JSON.parse(snap!.envelope).itemCount).toBe(5);
    // 按返回的 revision 重推 → 成功
    const retry = await post(H, { envelope: makeEnvelope(9), expectedRevision: 3 });
    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toMatchObject({ ok: true, revision: 4 });
  });

  it("云端无行带正 revision → IMPORT_VAULT_CLEARED，且不写快照", async () => {
    const res = await post(H_CLEARED, { envelope: makeEnvelope(1), expectedRevision: 3 });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("IMPORT_VAULT_CLEARED");
    expect(res.json().current).toBeNull();
    expect(await ctx.repo.getLatestImportVaultConflictSnapshot(ID_CLEARED)).toBeNull();
    // 按引导以 expectedRevision=0 重建 → revision 1
    const rebuilt = await post(H_CLEARED, { envelope: makeEnvelope(1), expectedRevision: 0 });
    expect(rebuilt.statusCode).toBe(200);
    expect(rebuilt.json()).toMatchObject({ ok: true, revision: 1 });
  });
});

describe("POST /api/vault/import-sync 入参校验与上限", () => {
  it("非法信封 → 400（version 非 2 / KDF 越界 / 缺 recovery 路径）", async () => {
    const badVersion = await post(H, { envelope: { ...makeEnvelope(), version: 1 }, expectedRevision: 4 });
    expect(badVersion.statusCode).toBe(400);
    const badKdf = await post(H, {
      envelope: { ...makeEnvelope(), kdf: { name: "PBKDF2", hash: "SHA-256", iterations: 0 } },
      expectedRevision: 4,
    });
    expect(badKdf.statusCode).toBe(400);
    const { recovery: _drop, ...noRecoveryWrapped } = makeEnvelope().wrappedDek as Record<string, unknown>;
    void _drop;
    const missingPath = await post(H, {
      envelope: { ...makeEnvelope(), wrappedDek: noRecoveryWrapped },
      expectedRevision: 4,
    });
    expect(missingPath.statusCode).toBe(400);
  });

  it("超限 512KB → 413 PAYLOAD_TOO_LARGE，含 limitBytes/sizeBytes", async () => {
    const big = await post(H, {
      envelope: makeEnvelope(1, "QUJD".repeat(200 * 1024)),
      expectedRevision: 4,
    });
    expect(big.statusCode).toBe(413);
    const body = big.json();
    expect(body.code).toBe("PAYLOAD_TOO_LARGE");
    expect(body.limitBytes).toBe(LIMIT);
    expect(body.sizeBytes).toBeGreaterThan(LIMIT);
  });
});

describe("导入信封墓碑 30 天语义（经路由复活 + 仓储清理）", () => {
  it("删后墓碑仍在、带墓碑 revision 经路由重推复活", async () => {
    const del = await ctx.repo.deleteImportVaultEnvelope(ID);
    expect(del).toMatchObject({ tombstoned: true, revision: 5 });
    const tomb = await ctx.repo.getImportVaultEnvelope(ID);
    expect(tomb?.deletedAt).not.toBeNull();
    expect(tomb?.revision).toBe(5);
    // 墓碑行带正确 revision 重推 → 复活，revision 6，deletedAt 清空
    const revived = await post(H, { envelope: makeEnvelope(6), expectedRevision: 5 });
    expect(revived.statusCode).toBe(200);
    expect(revived.json()).toMatchObject({ ok: true, revision: 6 });
    expect((await ctx.repo.getImportVaultEnvelope(ID))?.deletedAt).toBeNull();
  });

  it("新墓碑不被清理，31 天前的墓碑被硬删", async () => {
    await ctx.repo.deleteImportVaultEnvelope(ID);
    expect(await ctx.repo.purgeImportVaultTombstones()).toBe(0);
    expect(await ctx.repo.getImportVaultEnvelope(ID)).not.toBeNull();
    await ctx.repo.run("UPDATE user_import_vault_sync SET deleted_at = ? WHERE user_id = ?", [
      Date.now() - IMPORT_VAULT_TOMBSTONE_TTL_MS - 1000,
      ID,
    ]);
    expect(await ctx.repo.purgeImportVaultTombstones()).toBe(1);
    expect(await ctx.repo.getImportVaultEnvelope(ID)).toBeNull();
  });
});

describe("GET /api/vault/import-sync 拉取当前信封（三态）", () => {
  const ID_GET = "anon-import-sync-get-0001";
  const H_GET = { "x-navhub-anon-id": ID_GET };
  const ID_GET_NONE = "anon-import-sync-get-none-0001";
  const H_GET_NONE = { "x-navhub-anon-id": ID_GET_NONE };
  const ID_GET_TOMB = "anon-import-sync-get-tomb-0001";
  const H_GET_TOMB = { "x-navhub-anon-id": ID_GET_TOMB };

  const get = (headers: Record<string, string>) =>
    app.inject({ method: "GET", url: "/api/vault/import-sync", headers });

  it("有信封 → 200，信封与 POST 的一致、revision 与 etag 一致", async () => {
    const saved = await post(H_GET, { envelope: makeEnvelope(7), expectedRevision: 0 });
    expect(saved.statusCode).toBe(200);
    const res = await get(H_GET);
    expect(res.statusCode).toBe(200);
    expect(res.headers.etag).toBe('"1"');
    const body = res.json();
    expect(body).toMatchObject({ ok: true, revision: 1, envelopeVersion: 2 });
    expect(body.envelope).toMatchObject({ version: 2, itemCount: 7, dekAlg: "AES-256-GCM" });
    expect(body.envelope.wrappedDek.recovery.cipherTextBase64).toBe("REVG");
  });

  it("无信封 → 404 IMPORT_VAULT_CLEARED，current null、revision null", async () => {
    const res = await get(H_GET_NONE);
    expect(res.statusCode).toBe(404);
    const body = res.json();
    expect(body.code).toBe("IMPORT_VAULT_CLEARED");
    expect(body.current).toBeNull();
    expect(body.revision).toBeNull();
  });

  it("已墓碑 → 404 IMPORT_VAULT_CLEARED，附墓碑 revision", async () => {
    const saved = await post(H_GET_TOMB, { envelope: makeEnvelope(2), expectedRevision: 0 });
    expect(saved.statusCode).toBe(200);
    const del = await ctx.repo.deleteImportVaultEnvelope(ID_GET_TOMB);
    expect(del).toMatchObject({ tombstoned: true, revision: 2 });
    const res = await get(H_GET_TOMB);
    expect(res.statusCode).toBe(404);
    const body = res.json();
    expect(body.code).toBe("IMPORT_VAULT_CLEARED");
    expect(body.current).toBeNull();
    expect(body.revision).toBe(2);
  });
});

describe("导入信封仓储乐观并发", () => {
  it("同一 expectedRevision 双写竞胜唯一", async () => {
    await ctx.repo.saveImportVaultEnvelope(ID_REPO, JSON.stringify(makeEnvelope(1)), 2, 0);
    const [w1, w2] = await Promise.all([
      ctx.repo.saveImportVaultEnvelope(ID_REPO, JSON.stringify(makeEnvelope(2)), 2, 1),
      ctx.repo.saveImportVaultEnvelope(ID_REPO, JSON.stringify(makeEnvelope(3)), 2, 1),
    ]);
    expect([w1.ok, w2.ok].filter(Boolean)).toHaveLength(1);
    expect((await ctx.repo.getImportVaultEnvelope(ID_REPO))?.revision).toBe(2);
  });
});

describe("端到端：1000 条锁 → POST 落库 → GET 拉取 → 恢复密钥解密（commit 6 Step 4）", () => {
  const ID_E2E = "anon-import-sync-e2e-0001";
  const H_E2E = { "x-navhub-anon-id": ID_E2E };
  const e2eItems = (n: number): VaultItem[] =>
    Array.from({ length: n }, (_, i) => ({
      id: `bm-${i}`,
      title: `示例书签标题 ${i} 常用网站收藏`,
      url: `https://example-${i}.com/some/path/to/page?x=1`,
      description: "这是一条中等长度的书签描述，用于估算真实导入体积。",
      tags: ["工具", "收藏"],
      category: "常用",
      createdAt: 1700000000000 + i,
    }));

  it("解密后明文与原文一致（1000 条，在 512KB 内）", async () => {
    const original = e2eItems(1000);
    const { envelope, recoveryKey } = await encryptVaultV2(original, "e2e-passphrase-123");
    const bytes = Buffer.byteLength(JSON.stringify(envelope), "utf8");
    // eslint-disable-next-line no-console
    console.info(`[import-vault-e2e] items=1000 envelopeJsonBytes=${bytes} limit=${LIMIT} over=${bytes > LIMIT}`);
    expect(bytes).toBeLessThan(LIMIT);
    const saved = await post(H_E2E, { envelope, expectedRevision: 0 });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ ok: true, revision: 1, envelopeVersion: 2 });
    // 换设备拉取：GET 回的信封与 POST 的是同一份（revision 一致）
    const fetched = await app.inject({ method: "GET", url: "/api/vault/import-sync", headers: H_E2E });
    expect(fetched.statusCode).toBe(200);
    expect(fetched.json()).toMatchObject({ ok: true, revision: 1, envelopeVersion: 2 });
    expect(fetched.json().envelope.itemCount).toBe(1000);
    // 恢复密钥路径解密：明文与原文逐条一致
    const decrypted = await decryptVaultV2WithRecoveryKey(fetched.json().envelope, recoveryKey);
    expect(decrypted).toEqual(original);
  }, 60000);

  it("5000 条全量本次不做端到端：信封超限约 3.7 倍（只量体积，不 POST）", async () => {
    // 上限 512KB 不改、分片不擅自做：5000 条全量 E2E 本次做不了，
    // 分片/压缩/增量三选项已汇报给协调者定夺。此处只留实测数作证据。
    const { envelope } = await encryptVaultV2(e2eItems(5000), "e2e-passphrase-123");
    const bytes = Buffer.byteLength(JSON.stringify(envelope), "utf8");
    // eslint-disable-next-line no-console
    console.info(`[import-vault-e2e] items=5000 envelopeJsonBytes=${bytes} limit=${LIMIT} over=${bytes > LIMIT}`);
    expect(bytes).toBeGreaterThan(LIMIT);
  }, 60000);
});

describe("真实信封体积实测（encryptVaultV2 真加密）", () => {
  const items = (n: number): VaultItem[] =>
    Array.from({ length: n }, (_, i) => ({
      id: `bm-${i}`,
      title: `示例书签标题 ${i} 常用网站收藏`,
      url: `https://example-${i}.com/some/path/to/page?x=1`,
      description: "这是一条中等长度的书签描述，用于估算真实导入体积。",
      tags: ["工具", "收藏"],
      category: "常用",
      createdAt: 1700000000000 + i,
    }));

  it.each([100, 1000, 5000])("%s 条样本书签的信封 JSON 字节数", async (n) => {
    const { envelope } = await encryptVaultV2(items(n), "test-passphrase-123");
    expect(envelope.version).toBe(2);
    expect(envelope.itemCount).toBe(n);
    const bytes = Buffer.byteLength(JSON.stringify(envelope), "utf8");
    // eslint-disable-next-line no-console
    console.info(`[import-vault-size] items=${n} envelopeJsonBytes=${bytes} limit=${LIMIT} over=${bytes > LIMIT}`);
    if (n <= 1000) expect(bytes).toBeLessThan(LIMIT);
  }, 60000);
});

describe("import-sync 错误包络（2026-12-12 深审：旧形状 error=人话迁移）", () => {
  it("缺身份 400：ok=false 且 error 与 code 同为机器码，message 是人话", async () => {
    const res = await app.inject({ method: "GET", url: "/api/vault/import-sync" });
    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body.ok).toBe(false);
    expect(body.error).toBe("BAD_REQUEST");
    expect(body.code).toBe("BAD_REQUEST");
    expect(body.message).toContain("缺少");
    expect(body.requestId).toBeTruthy();
  });

  it("云端无信封 404：error 与 code 同为 IMPORT_VAULT_CLEARED，附加字段保留", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/vault/import-sync",
      headers: { "x-navhub-anon-id": "anon-import-sync-envelope-404" },
    });
    expect(res.statusCode).toBe(404);
    const body = res.json();
    expect(body.ok).toBe(false);
    expect(body.error).toBe("IMPORT_VAULT_CLEARED");
    expect(body.code).toBe("IMPORT_VAULT_CLEARED");
    expect(body.message).toContain("云端");
    expect(body.current).toBeNull();
    expect(body.hint).toBeTruthy();
  });
});
