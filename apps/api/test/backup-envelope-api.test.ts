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
import { createHash } from "node:crypto";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { JobRunner } from "../src/jobs.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

const OLD_PASSPHRASE = "old-backup-passphrase-1";
const NEW_PASSPHRASE = "new-backup-passphrase-2";

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-backup-envelope-"));
  // 异步恢复成功路径会写 staging：指向临时目录，避免脏化仓库的 data/
  process.env.NAVHUB_RESTORE_STAGING_DIR = join(dir, "staging");
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "envelope.db"),
    // 与 backup-async-api 同口径关 embedding：异步恢复 tick 会连带触发
    // 索引类任务，开着会去拉模型网络请求把 tick 拖到超时
    embedding: {
      model: "Xenova/bge-small-zh-v1.5",
      endpoint: "https://hf-mirror.com",
      dtype: "q8",
      cacheDir: join(dir, "models"),
      dim: 512,
      enabled: false,
    },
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
  delete process.env.NAVHUB_RESTORE_STAGING_DIR;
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
      generator: "58q8 2026 Sovereign Backup Engine",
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
      generator: "58q8 2026 Sovereign Backup Engine",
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

/**
 * 恢复页（page.impl.tsx restoreBody）实际发出的线缆形态是包装体
 * `{ backup: 原包 }`（加密包再带 passphrase）。上面的明文用例走的是裸包
 * 形态，包装形态此前只有加密用例覆盖——E2E 断言按裸包读顶层 sites 时
 * 正是栽在这里（PR #582 run 48372673939）。这里把明文包装形态锁住：
 * 预演必须解包后按载荷逐项计数，v1 包装形态同样可预演。
 */
describe("前端包装形态 { backup }：恢复页实际发出的请求体", () => {
  it("明文 v2 经包装体预演：verified，且预演逐项核对载荷计数", async () => {
    const pack = await exportPlain();
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/restore?dryRun=true",
      payload: { backup: pack },
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.dryRun).toBe(true);
    expect(body.integrity).toBe("verified");
    expect(body.encrypted).toBe(false);
    // 导出包的条目都已在库内：每条要么计入 wouldRestore、要么计入跳过，
    // 两者之和必须等于载荷条数——证明预演读的是解包后的载荷而不是信封头
    expect(body.wouldRestore.sites + body.skipped.duplicateUrls).toBe(pack.payload.sites.length);
    expect(body.wouldRestore.categories + body.skipped.duplicateCategories).toBe(
      pack.payload.categories.length,
    );
  });

  it("v1 旧包经包装体预演：unverified-legacy，新站点计入 wouldRestore", async () => {
    const pack = {
      version: "1.0",
      generator: "58q8 2026 Sovereign Backup Engine",
      exportedAt: Date.now(),
      categories: [],
      sites: [
        {
          id: "legacy-wrapper-site-1",
          title: "包装形态旧包站点",
          url: "https://legacy-wrapper.example.com",
          description: "",
          categoryId: "",
          tags: [],
        },
      ],
      stats: { categoryCount: 0, siteCount: 1 },
    };
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/restore?dryRun=true",
      payload: { backup: pack },
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.integrity).toBe("unverified-legacy");
    expect(body.wouldRestore.sites).toBe(1);
    expect(body.sample.sites).toContain("https://legacy-wrapper.example.com");
  });

  /**
   * 手工封一个含新站点的 v2 包：导出包里的站点都已在库内，测不了
   * 「真写入」。哈希按 core 的 canonicalJsonStringify 口径现算
   * （对象键递归排序 + sha256；算法本身由 core 单测锁定）。
   */
  function sealV2(payload: { categories: any[]; sites: any[] }): any {
    const canonical = (value: unknown): string => {
      if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
      if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
      const record = value as Record<string, unknown>;
      const parts = Object.keys(record)
        .sort()
        .filter((key) => record[key] !== undefined)
        .map((key) => JSON.stringify(key) + ":" + canonical(record[key]));
      return "{" + parts.join(",") + "}";
    };
    return {
      schemaVersion: 2,
      generator: "58q8 2026 Sovereign Backup Engine",
      exportedAt: Date.now(),
      counts: { categories: payload.categories.length, sites: payload.sites.length },
      payloadSha256: createHash("sha256").update(canonical(payload)).digest("hex"),
      encryption: null,
      payload,
    };
  }

  it("明文 v2 经包装体同步执行（dryRun=false）：真写入且申报 verified", async () => {
    const pack = sealV2({
      categories: [{ id: "v2w-sync-cat", title: "v2 包装同步分类", slug: "v2-wrapper-sync" }],
      sites: [
        {
          id: "v2w-sync-s1",
          title: "v2 包装同步站点",
          url: "https://v2-wrapper-sync.example.com",
          description: "",
          categoryId: "v2w-sync-cat",
          tags: [],
        },
      ],
    });
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/restore?dryRun=false",
      payload: { backup: pack },
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.integrity).toBe("verified");
    expect(body.restored.sites).toBe(1);
    const rows = await ctx.repo.raw("SELECT title FROM sites WHERE url = ?", [
      "https://v2-wrapper-sync.example.com",
    ]);
    expect(rows.length).toBe(1);
  });

  it("明文 v2 经包装体提交异步恢复：全部已存在时 200 nothingToDo，不建任务", async () => {
    const pack = await exportPlain();
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/restore/async",
      payload: { backup: pack },
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.nothingToDo).toBe(true);
    expect(body.integrity).toBe("verified");
    expect(body.jobId).toBeUndefined();
  });

  it("明文 v2 经包装体异步恢复全程：202 入队 → tick 执行 → done 且站点入库", async () => {
    await ctx.repo.run("DELETE FROM jobs WHERE kind = 'backup_restore'");
    const pack = sealV2({
      categories: [{ id: "v2w-async-cat", title: "v2 包装异步分类", slug: "v2-wrapper-async" }],
      sites: [
        {
          id: "v2w-async-s1",
          title: "v2 包装异步站点",
          url: "https://v2-wrapper-async.example.com",
          description: "",
          categoryId: "v2w-async-cat",
          tags: [],
        },
      ],
    });
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/restore/async",
      payload: { backup: pack },
    });
    expect(res.statusCode).toBe(202);
    const body = JSON.parse(res.body);
    expect(body.integrity).toBe("verified");
    expect(body.accepted.sites).toBe(1);
    expect(body.jobId).toBeTruthy();

    // 串行消费把长任务排队尾且每 tick 有上限：多轮 tick 直到终态（与生产调度同口径）
    const runner = new JobRunner(ctx, { enableCron: false });
    let status: any = null;
    for (let round = 0; round < 20; round++) {
      await runner.tick();
      const statusRes = await app.inject({
        method: "GET",
        url: `/api/backup/restore/status/${body.jobId}`,
      });
      expect(statusRes.statusCode).toBe(200);
      status = JSON.parse(statusRes.body);
      if (status.status === "done" || status.status === "failed") break;
    }
    expect(status.status).toBe("done");
    expect(status.progress.done).toBe(status.progress.total);
    const rows = await ctx.repo.raw("SELECT title FROM sites WHERE url = ?", [
      "https://v2-wrapper-async.example.com",
    ]);
    expect(rows.length).toBe(1);
  });

  it("v1 旧包经包装体异步恢复全程：202 入队 → tick 执行 → done 且站点入库", async () => {
    await ctx.repo.run("DELETE FROM jobs WHERE kind = 'backup_restore'");
    const pack = {
      version: "1.0",
      generator: "58q8 2026 Sovereign Backup Engine",
      exportedAt: Date.now(),
      categories: [{ id: "v1w-async-cat", title: "v1 包装异步分类", slug: "v1-wrapper-async" }],
      sites: [
        {
          id: "v1w-async-s1",
          title: "v1 包装异步站点",
          url: "https://v1-wrapper-async.example.com",
          description: "",
          categoryId: "v1w-async-cat",
          tags: [],
        },
      ],
      stats: { categoryCount: 1, siteCount: 1 },
    };
    const res = await app.inject({
      method: "POST",
      url: "/api/backup/restore/async",
      payload: { backup: pack },
    });
    expect(res.statusCode).toBe(202);
    const body = JSON.parse(res.body);
    expect(body.integrity).toBe("unverified-legacy");
    expect(body.accepted.sites).toBe(1);

    const runner = new JobRunner(ctx, { enableCron: false });
    let finalStatus = "";
    for (let round = 0; round < 20; round++) {
      await runner.tick();
      const statusRes = await app.inject({
        method: "GET",
        url: `/api/backup/restore/status/${body.jobId}`,
      });
      finalStatus = JSON.parse(statusRes.body).status;
      if (finalStatus === "done" || finalStatus === "failed") break;
    }
    expect(finalStatus).toBe("done");
    const rows = await ctx.repo.raw("SELECT title FROM sites WHERE url = ?", [
      "https://v1-wrapper-async.example.com",
    ]);
    expect(rows.length).toBe(1);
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

  it("加密导出：载荷是密文，明文头不带 counts/payloadSha256，只带 ciphertextSha256（A3 F5）", async () => {
    const pack = await exportEncrypted(OLD_PASSPHRASE);
    expect(pack.schemaVersion).toBe(2);
    expect(pack.encryption?.alg).toBe("AES-256-GCM");
    expect(pack.encryption?.kdf).toBe("PBKDF2-SHA256");
    expect(pack.encryption?.iterations).toBeGreaterThanOrEqual(210_000);
    expect(typeof pack.payload).toBe("string");
    expect(pack.payload).not.toContain("envelope-a.example.com");
    expect(pack).not.toHaveProperty("counts");
    expect(pack).not.toHaveProperty("payloadSha256");
    expect(pack.ciphertextSha256).toMatch(/^[0-9a-f]{64}$/);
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
