/**
 * P1-5 线A：备份信封 v2 与恢复前校验链（真实 HTTP 路径）。
 *
 * 旧行为（基线 integrate/gate1-1205）的完整性缺口：
 *  - 冷备是明文 v1 JSON，无哈希：改一个站点标题照样恢复成功；
 *  - stats 计数从不比对：截断包（删尾部站点、JSON 闭合）照样恢复；
 *  - 无可选加密、无密钥轮换入口。
 *
 * 本文件只走 HTTP 表面（不 import 新 core 函数），这样在旧代码上跑就是
 * 行为级红例（篡改/截断得到 200、加密导出与 rewrap 404），而不是
 * 「模块不存在」式的假红。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

const OLD_PASSPHRASE = "old-backup-passphrase-1";
const NEW_PASSPHRASE = "new-backup-passphrase-2";

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-backup-envelope-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "envelope.db"),
    corsOrigins: ["*"],
  });
  ctx = await createContext(config);
  app = await buildServer(ctx);
  await app.ready();
  const cat = await ctx.repo.createCategory({
    title: "信封测试分类",
    slug: "envelope-test",
    description: "Envelope Test",
  });
  await ctx.repo.createSite({
    title: "信封站点甲",
    url: "https://envelope-a.example.com",
    description: "A",
    categoryId: cat.id,
    tags: ["envelope"],
  });
  await ctx.repo.createSite({
    title: "信封站点乙",
    url: "https://envelope-b.example.com",
    description: "B",
    categoryId: cat.id,
    tags: [],
  });
});

afterAll(async () => {
  if (app) await app.close();
  if (ctx) await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

async function siteCount(): Promise<number> {
  const rows = await ctx.repo.raw("SELECT COUNT(*) AS n FROM sites WHERE deleted_at IS NULL");
  return Number(rows[0]?.n ?? 0);
}

async function exportPlain(): Promise<any> {
  const res = await app.inject({ method: "GET", url: "/api/export/backup.json" });
  expect(res.statusCode).toBe(200);
  return JSON.parse(res.body);
}

/** 从导出包里取出站点数组（v2 在 payload.sites，v1 在 sites）——红例在旧代码上也要能构造篡改 */
function sitesOf(pack: any): any[] {
  return pack.payload?.sites ?? pack.sites;
}

describe("备份信封 v2 导出", () => {
  it("GET 导出 v2 信封：明文头带 counts 与 payloadSha256，counts 与载荷数组一致", async () => {
    const pack = await exportPlain();
    expect(pack.schemaVersion).toBe(2);
    expect(pack.encryption).toBeNull();
    expect(pack.payloadSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(pack.counts.sites).toBe(pack.payload.sites.length);
    expect(pack.counts.categories).toBe(pack.payload.categories.length);
    expect(pack.counts.sites).toBeGreaterThanOrEqual(2);
    expect(typeof pack.exportedAt).toBe("number");
  });

  it("明文信封预演通过并申报 integrity=verified", async () => {
    const pack = await exportPlain();
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/restore?dryRun=true",
      payload: pack,
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.integrity).toBe("verified");
    expect(body.encrypted).toBe(false);
  });
});

describe("恢复前校验链：篡改与截断必拒且零写入", () => {
  it("改一个站点标题一字节 → 400 hash_mismatch，库零变化", async () => {
    const pack = await exportPlain();
    const before = await siteCount();
    sitesOf(pack)[0].title = `${sitesOf(pack)[0].title}X`;
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/restore?dryRun=false",
      payload: pack,
    });
    expect(res.statusCode).toBe(400);
    const body = JSON.parse(res.body);
    expect(body.error).toBe("INVALID_BACKUP");
    expect(body.code).toBe("hash_mismatch");
    expect(await siteCount()).toBe(before);
  });

  it("截断包（删尾部站点、JSON 闭合）→ 400，库零变化", async () => {
    const pack = await exportPlain();
    const before = await siteCount();
    sitesOf(pack).pop();
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/restore?dryRun=false",
      payload: pack,
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error).toBe("INVALID_BACKUP");
    expect(await siteCount()).toBe(before);
  });

  it("只改 counts（载荷与哈希不动）→ 400 counts_mismatch", async () => {
    const pack = await exportPlain();
    pack.counts.sites = pack.counts.sites + 1;
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/restore?dryRun=true",
      payload: pack,
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).code).toBe("counts_mismatch");
  });

  it("异步恢复同样先校验：篡改包 400，不入队", async () => {
    const pack = await exportPlain();
    sitesOf(pack)[0].url = "https://tampered.example.com";
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/restore/async",
      payload: pack,
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).code).toBe("hash_mismatch");
  });
});

describe("v1 兼容", () => {
  it("旧 v1 包可恢复且申报 integrity=unverified-legacy", async () => {
    const pack = {
      version: "1.0",
      generator: "山羊胡 2026 Sovereign Backup Engine",
      exportedAt: Date.now(),
      categories: [],
      sites: [
        {
          id: "legacy-site-1",
          title: "旧包站点",
          url: "https://legacy-pack.example.com",
          description: "",
          categoryId: "",
          tags: [],
        },
      ],
      stats: { categoryCount: 0, siteCount: 1 },
    };
    const dry = await app.inject({
      method: "POST",
      url: "/api/backup/restore?dryRun=true",
      payload: pack,
    });
    expect(dry.statusCode).toBe(200);
    expect(JSON.parse(dry.body).integrity).toBe("unverified-legacy");

    const real = await app.inject({
      method: "POST",
      url: "/api/backup/restore?dryRun=false",
      payload: pack,
    });
    expect(real.statusCode).toBe(200);
    expect(JSON.parse(real.body).integrity).toBe("unverified-legacy");
    const rows = await ctx.repo.raw("SELECT title FROM sites WHERE url = ?", [
      "https://legacy-pack.example.com",
    ]);
    expect(rows.length).toBe(1);
  });

  it("v1 包 stats 与数组不一致（截断伪装）→ 400 counts_mismatch", async () => {
    const pack = {
      version: "1.0",
      generator: "山羊胡 2026 Sovereign Backup Engine",
      exportedAt: Date.now(),
      categories: [],
      sites: [
        {
          id: "legacy-site-2",
          title: "截断旧包站点",
          url: "https://legacy-truncated.example.com",
          description: "",
          categoryId: "",
          tags: [],
        },
      ],
      // stats 声称 5 个站点，数组只剩 1 个：截断包
      stats: { categoryCount: 0, siteCount: 5 },
    };
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/restore?dryRun=true",
      payload: pack,
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).code).toBe("counts_mismatch");
  });
});

describe("可选加密与密钥轮换", () => {
  async function exportEncrypted(passphrase: string): Promise<any> {
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/export",
      payload: { passphrase },
    });
    expect(res.statusCode).toBe(200);
    return JSON.parse(res.body);
  }

  it("加密导出：载荷是密文，明文头可读（counts/exportedAt 不解密可见）", async () => {
    const pack = await exportEncrypted(OLD_PASSPHRASE);
    expect(pack.schemaVersion).toBe(2);
    expect(pack.encryption?.alg).toBe("AES-256-GCM");
    expect(pack.encryption?.kdf).toBe("PBKDF2-SHA256");
    expect(pack.encryption?.iterations).toBeGreaterThanOrEqual(210_000);
    expect(typeof pack.payload).toBe("string");
    expect(pack.payload).not.toContain("envelope-a.example.com");
    expect(pack.counts.sites).toBeGreaterThanOrEqual(2);
    expect(typeof pack.exportedAt).toBe("number");
  });

  it("过短口令导出被拒（400）", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/export",
      payload: { passphrase: "short" },
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error).toBe("INVALID_PASSPHRASE");
  });

  it("加密包无口令恢复 → 400 passphrase_required；错口令 → 400 decrypt_failed；对口令预演通过", async () => {
    const pack = await exportEncrypted(OLD_PASSPHRASE);

    const noPass = await app.inject({
      method: "POST",
      url: "/api/backup/restore?dryRun=true",
      payload: { backup: pack },
    });
    expect(noPass.statusCode).toBe(400);
    expect(JSON.parse(noPass.body).code).toBe("passphrase_required");

    const wrong = await app.inject({
      method: "POST",
      url: "/api/backup/restore?dryRun=true",
      payload: { backup: pack, passphrase: "wrong-passphrase-9" },
    });
    expect(wrong.statusCode).toBe(400);
    expect(JSON.parse(wrong.body).code).toBe("decrypt_failed");

    const ok = await app.inject({
      method: "POST",
      url: "/api/backup/restore?dryRun=true",
      payload: { backup: pack, passphrase: OLD_PASSPHRASE },
    });
    expect(ok.statusCode).toBe(200);
    const body = JSON.parse(ok.body);
    expect(body.integrity).toBe("verified");
    expect(body.encrypted).toBe(true);
  });

  it("rewrap 轮换：新包新口令可恢复、旧口令对新包拒绝；轮换前另一旧包仍可凭旧口令恢复", async () => {
    const packA = await exportEncrypted(OLD_PASSPHRASE);
    const packB = await exportEncrypted(OLD_PASSPHRASE);

    const rewrapped = await app.inject({
      method: "POST",
      url: "/api/backup/rewrap",
      payload: { backup: packA, oldPassphrase: OLD_PASSPHRASE, newPassphrase: NEW_PASSPHRASE },
    });
    expect(rewrapped.statusCode).toBe(200);
    const packA2 = JSON.parse(rewrapped.body);
    expect(packA2.schemaVersion).toBe(2);
    expect(packA2.encryption?.alg).toBe("AES-256-GCM");
    // 轮换换盐：新包密文与旧包不同
    expect(packA2.payload).not.toBe(packA.payload);

    const withNew = await app.inject({
      method: "POST",
      url: "/api/backup/restore?dryRun=true",
      payload: { backup: packA2, passphrase: NEW_PASSPHRASE },
    });
    expect(withNew.statusCode).toBe(200);

    const withOldOnNew = await app.inject({
      method: "POST",
      url: "/api/backup/restore?dryRun=true",
      payload: { backup: packA2, passphrase: OLD_PASSPHRASE },
    });
    expect(withOldOnNew.statusCode).toBe(400);
    expect(JSON.parse(withOldOnNew.body).code).toBe("decrypt_failed");

    // 轮换前生成的另一旧包不受影响
    const oldPackStill = await app.inject({
      method: "POST",
      url: "/api/backup/restore?dryRun=true",
      payload: { backup: packB, passphrase: OLD_PASSPHRASE },
    });
    expect(oldPackStill.statusCode).toBe(200);
  });

  it("rewrap 旧口令错误 → 400，不产出新包", async () => {
    const pack = await exportEncrypted(OLD_PASSPHRASE);
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/rewrap",
      payload: { backup: pack, oldPassphrase: "wrong-passphrase-9", newPassphrase: NEW_PASSPHRASE },
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).code).toBe("decrypt_failed");
  });
});
