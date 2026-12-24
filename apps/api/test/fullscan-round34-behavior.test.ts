/**
 * 第 34 轮 R5：F1/F2/F4 行为级回归钉（词法守卫之外补 API 级证据）。
 *
 * - F1：slug 为原型名（constructor/toString）的已上架包，其体检摘要
 *   不得被 summaries 裸读判重静默吞掉（合并回归恢复后钉住）。
 * - F2：read 档令牌包外深度诊断 → 400 且不写审计行；write 档放行。
 * - F4：旧队列文件迁移时非数值 progress.cursor/ok 归 0（NaN 不传播），
 *   任务可从 0 续跑。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateAndCleanPluginManifest } from "@navhub/core";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { getAuditQueue, migrateLegacyAuditQueue } from "../src/audit-queue-service.ts";

const BOOTSTRAP = "r34-behavior-boot-secret";
const ADMIN_STATIC = "r34-behavior-admin-secret";
const PACK_URL = "https://r34-pack.example.com/only-here";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let adminToken = "";
let readToken = "";
let writeToken = "";

function packManifest(name: string, urls: string[]) {
  const raw = {
    manifestVersion: 1,
    kind: "site-pack",
    name,
    description: "第34轮行为回归测试用网址包",
    version: "1.0.0",
    tags: ["测试"],
    payload: {
      categories: [{ title: "测试类目" }],
      sites: urls.map((url, i) => ({ url, title: `测试站点 ${i}`, category: "测试类目" })),
    },
  };
  const validated = validateAndCleanPluginManifest(raw as never);
  if (!validated.ok) throw new Error(`测试清单不合法：${validated.errors.join("; ")}`);
  return validated.manifest;
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

async function mintToken(name: string, scopes: string): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/api/tokens",
    payload: { name, scopes },
    headers: bearer(BOOTSTRAP),
  });
  expect(res.statusCode).toBe(201);
  return res.json().token as string;
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-r34-behavior-"));
  process.env.NAVHUB_AUDIT_QUEUE_PATH = join(dir, "audit-jobs.json");
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "r34.db"),
    authRequired: true,
    bootstrapToken: BOOTSTRAP,
    adminToken: ADMIN_STATIC,
    embedding: { enabled: false },
  } as never);
  ctx = await createContext(config);
  app = await buildServer(ctx);
  await app.ready();

  adminToken = await mintToken("r34-admin", "admin");
  readToken = await mintToken("r34-read", "read");
  writeToken = await mintToken("r34-write", "read,write");

  // F1 夹具：原型名 slug 的已上架包 + 体检审计行
  for (const slug of ["constructor", "toString"]) {
    await ctx.repo.createPlugin(
      {
        manifest: packManifest(`R34 ${slug} 包`, [PACK_URL]),
        slug,
        status: "published",
        source: "seed",
        author: "R34 作者",
      },
      { actor: "test", actorKind: "system" },
    );
    await ctx.repo.audit({
      actor: "test",
      actorKind: "system",
      action: "audit.plugin_url_audit",
      target: slug,
      diff: { slug, declared: 1, sampled: 1, ok: 1, blocked: 0, suspicious: 0, broken: 0, reachability: 1 },
    });
  }
  // F2 夹具：普通已上架包
  await ctx.repo.createPlugin(
    {
      manifest: packManifest("R34 诊断包", [PACK_URL]),
      slug: "r34-diagnose-pack",
      status: "published",
      source: "seed",
      author: "R34 作者",
    },
    { actor: "test", actorKind: "system" },
  );
});

afterAll(async () => {
  await app?.close();
  await ctx?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("F1 行为：原型名 slug 的体检摘要不丢", () => {
  it("GET /api/plugins/url-health/summary 含 constructor 与 toString 的 own 键摘要", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/plugins/url-health/summary",
      headers: bearer(adminToken),
    });
    expect(res.statusCode).toBe(200);
    const summaries = res.json().summaries as Record<string, { okCount: number | null }>;
    expect(Object.hasOwn(summaries, "constructor")).toBe(true);
    expect(Object.hasOwn(summaries, "toString")).toBe(true);
    expect(summaries["constructor"]?.okCount).toBe(1);
    expect(summaries["toString"]?.okCount).toBe(1);
  });
});

describe("F2 行为：包外深度诊断 write/admin 门禁", () => {
  it("read 档包外诊断 400 且不写审计；write 档放行并写审计", async () => {
    const countDiagnoseAudits = async () => {
      const rows = await ctx.repo.raw(
        "SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'audit.plugin_url_deep_diagnose'",
      );
      return Number((rows[0] as { n?: unknown })?.n ?? -1);
    };
    const before = await countDiagnoseAudits();

    const denied = await app.inject({
      method: "POST",
      url: "/api/plugins/r34-diagnose-pack/url-deep-diagnose",
      payload: { url: "https://outside-r34.example.com/x", allowExternal: true },
      headers: bearer(readToken),
    });
    expect(denied.statusCode).toBe(400);
    expect(denied.body).toContain("诊断包外地址需要 write 或 admin 凭据");
    if (before >= 0) expect(await countDiagnoseAudits()).toBe(before);

    const allowed = await app.inject({
      method: "POST",
      url: "/api/plugins/r34-diagnose-pack/url-deep-diagnose",
      payload: { url: "https://outside-r34.example.com/x", allowExternal: true },
      headers: bearer(writeToken),
    });
    expect(allowed.statusCode).toBe(200);
    if (before >= 0) expect(await countDiagnoseAudits()).toBeGreaterThan(before);
  });
});

describe("F4 行为：旧文件迁移非数值进度归 0", () => {
  it("cursor/ok 为字符串时导入后 progress 归 0 且任务可读", async () => {
    const legacyPath = join(dir, "audit-jobs.json");
    const legacy = {
      version: 1,
      jobs: [
        {
          id: "job_r34_nan",
          slug: "r34-diagnose-pack",
          idempotencyKey: "r34-nan-key",
          urls: ["https://r34-nan.example.com/1", "https://r34-nan.example.com/2"],
          state: "pending",
          progress: { cursor: "x", total: 2, ok: "y", blocked: null, suspicious: 0, broken: 0 },
          results: [null, null],
          createdAt: 1000,
          updatedAt: 2000,
          attempt: "z",
        },
      ],
    };
    writeFileSync(legacyPath, JSON.stringify(legacy), "utf8");
    const result = await migrateLegacyAuditQueue(ctx.repo);
    expect(result.imported).toBe(1);
    const job = await getAuditQueue(ctx.repo).get("job_r34_nan");
    expect(job).not.toBeNull();
    expect(job?.progress.cursor).toBe(0);
    expect(job?.progress.ok).toBe(0);
    expect(Number.isFinite(job?.progress.cursor)).toBe(true);
    expect(job?.attempt).toBe(0);
  });
});
