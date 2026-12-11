/**
 * P14-C2：plugins:taps 整包 Blob → plugin_taps 独立表 + 版本增量更新 + 同步行租约。
 *
 * 旧实现的三个真实缺陷（本文件守卫，旧代码上必须红）：
 *  1. 同步在长抓取后整包回写抓取前的陈旧数组——同步期间并发的创建/删除被静默覆盖；
 *  2. updatedCount 只声明从不递增：清单里已存在插件的新版本永远被当重名跳过；
 *  3. 同步无认领：两个并发同步各跑各的（双导入/互相覆盖）。
 *
 * guardedFetch 的 SSRF 守卫会拦 127.0.0.1，这里替换该导出把「远端清单」变成
 * 可控字符串，并支持用 gate 屏障把同步停在抓取中途，制造真实并发交错。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const hoisted = vi.hoisted(() => {
  return {
    body: "[]",
    calls: 0,
    gate: null as null | { promise: Promise<void>; release: () => void },
  };
});

vi.mock("@navhub/ai", async (importOriginal) => {
  const mod = (await importOriginal()) as Record<string, unknown>;
  return {
    ...mod,
    // 创建订阅源时的 SEC-10 DNS 复检（resolveAndCheck）依赖运行环境 DNS：
    // 合成 DNS 环境会把夹具域名解析到 198.18/15 而误拦。本文件守卫的是拆表/
    // 租约/增量语义，SSRF 判定本身由 ssrf 与 plugins-api 测试覆盖，这里放行。
    resolveAndCheck: async () => ["93.184.216.34"],
    guardedFetch: async () => {
      hoisted.calls++;
      if (hoisted.gate) await hoisted.gate.promise;
      return { status: 200, body: hoisted.body, url: "mocked://tap", redirects: [], headers: {} };
    },
  };
});

const { validateAndCleanPluginManifest } = await import("@navhub/core");
const { buildServer } = await import("../src/server.ts");
const { createContext } = await import("../src/context.ts");
const { loadConfig } = await import("../src/config.ts");

let dir: string;
let ctx: any;
let app: any;

function themeManifest(name: string, version = "1.0.0") {
  const validated = validateAndCleanPluginManifest({
    manifestVersion: 1,
    kind: "theme",
    name,
    description: "集成测试用主题",
    version,
    homepage: "https://example.com/tap-theme",
    tags: ["测试"],
    payload: { accent: "violet", tokens: { "--primary": "262 83% 58%" } },
  });
  if (!validated.ok) throw new Error("清单不合法：" + validated.errors.join("; "));
  return validated.manifest;
}

function tapPayload(entries: Array<{ name: string; version?: string }>): string {
  return JSON.stringify(
    entries.map((e) => ({
      manifestVersion: 1,
      kind: "theme",
      name: e.name,
      description: "远端清单条目",
      version: e.version ?? "1.0.0",
      homepage: "https://example.com/tap-theme",
      tags: ["测试"],
      payload: { accent: "violet", tokens: { "--primary": "262 83% 58%" } },
    })),
  );
}

async function createTap(name: string, url: string): Promise<any> {
  const res = await app.inject({ method: "POST", url: "/api/plugins/taps", payload: { name, url } });
  expect(res.statusCode).toBe(200);
  return res.json().tap;
}

/** B3 异步化 + P14-C2 并集后：POST 只入队（202），tick 跑完后从状态端点取结果 */
async function tick(): Promise<void> {
  const { JobRunner } = await import("../src/jobs.ts");
  await new JobRunner(ctx, { enableCron: false }).tick();
}

async function postSync(id: string): Promise<any> {
  const res = await app.inject({ method: "POST", url: `/api/plugins/taps/${id}/sync` });
  return { status: res.statusCode, body: res.json() };
}

async function syncTap(id: string): Promise<any> {
  const posted = await postSync(id);
  expect(posted.status).toBe(202);
  await tick();
  const st = await app.inject({ method: "GET", url: `/api/plugins/taps/sync/status/${posted.body.jobId}` });
  expect(st.statusCode).toBe(200);
  expect(st.json().status).toBe("done");
  return { status: 200, body: st.json().result };
}

async function listTaps(): Promise<any[]> {
  const res = await app.inject({ method: "GET", url: "/api/plugins/taps" });
  expect(res.statusCode).toBe(200);
  return res.json().items;
}

function expectLedgerBalances(body: any) {
  expect(
    body.importedCount + body.updatedCount + body.skippedDuplicate + body.rejectedInvalid + body.failedWrite,
  ).toBe(body.processedCount);
}

function armGate(): void {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  hoisted.gate = { promise, release };
}

function releaseGate(): void {
  hoisted.gate?.release();
  hoisted.gate = null;
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-tap-table-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "api.db"),
    auth: { enabled: false },
    embedding: { enabled: false },
  });
  ctx = await createContext(config);
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  releaseGate();
  vi.resetModules();
  if (app) await app.close();
  if (ctx) await ctx.close();
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Windows 上 SQLite 文件句柄异步释放
  }
});

describe("版本增量更新", () => {
  it("清单版本递增时更新已存在插件、计 updatedCount、回 pending 并入队 plugin_audit 复检", async () => {
    const tap = await createTap("增量源", "https://tap.invalid/incremental.json");

    hoisted.body = tapPayload([{ name: "增量主题", version: "1.0.0" }]);
    const first = await syncTap(tap.id);
    expect(first.status).toBe(200);
    expect(first.body.importedCount).toBe(1);
    expect(first.body.updatedCount).toBe(0);

    const imported = await ctx.repo.getPluginBySlug(
      (await ctx.repo.listPlugins({ q: "增量主题", limit: 5 })).items[0].slug,
    );
    expect(imported.version).toBe("1.0.0");
    // P0-1 口径：Tap 同步导入默认 pending，未经审计不上架
    expect(imported.status).toBe("pending");
    expect(imported.source).toBe("tap");

    hoisted.body = tapPayload([{ name: "增量主题", version: "1.1.0" }]);
    const second = await syncTap(tap.id);
    expect(second.status).toBe(200);
    // 旧代码：updatedCount 恒 0、新版本被当重名跳过（skippedDuplicate=1）
    expect(second.body.updatedCount).toBe(1);
    expect(second.body.skippedDuplicate).toBe(0);
    expect(second.body.importedCount).toBe(0);
    expectLedgerBalances(second.body);

    const updated = await ctx.repo.getPluginBySlug(imported.slug);
    expect(updated.version).toBe("1.1.0");
    expect(updated.status).toBe("pending");

    // 复检任务入队：jobs 表里有该 slug 的 plugin_audit 行
    const jobs = await ctx.repo.raw("SELECT kind, payload FROM jobs WHERE kind = 'plugin_audit'");
    const mine = jobs.filter((j: any) => JSON.parse(String(j.payload)).slug === imported.slug);
    expect(mine.length).toBeGreaterThanOrEqual(1);

    // 同版本再同步：不重复更新
    const third = await syncTap(tap.id);
    expect(third.body.updatedCount).toBe(0);
    expect(third.body.skippedDuplicate).toBe(1);
    expect(third.body.tap.pluginCount).toBe(1);
  });

  it("同名用户插件不被 Tap 同步劫持更新", async () => {
    await ctx.repo.createPlugin({
      manifest: themeManifest("用户主题", "1.0.0"),
      status: "published",
      source: "user",
      author: "测试作者",
    });
    const tap = await createTap("劫持源", "https://tap.invalid/hijack.json");
    hoisted.body = tapPayload([{ name: "用户主题", version: "2.0.0" }]);
    const res = await syncTap(tap.id);
    expect(res.status).toBe(200);
    expect(res.body.updatedCount).toBe(0);
    expect(res.body.skippedDuplicate).toBe(1);

    const rows = await ctx.repo.listPlugins({ q: "用户主题", limit: 5 });
    const mine = rows.items.find((p: any) => p.name === "用户主题");
    expect(mine.version).toBe("1.0.0");
    expect(mine.status).toBe("published");
  });
});

describe("同步行租约", () => {
  it("同一订阅源的并发同步只有一个能跑：路由去重同 job、服务层租约拒 busy", async () => {
    const tap = await createTap("租约源", "https://tap.invalid/lease.json");
    hoisted.body = tapPayload([{ name: "租约主题" }]);
    // 路由层（B3）：同源二次提交去重到同一个 jobId，不另起任务
    // （顺序提交：路由去重是查在途→入队，真并发下两个请求可能都查不到在途，
    // 那时由下面的行租约兜底不双跑——与 plugin-tap-sync-async.test.ts 同口径）
    const p1 = await postSync(tap.id);
    const p2 = await postSync(tap.id);
    expect(p1.status).toBe(202);
    expect(p2.status).toBe(202);
    expect(p2.body.jobId).toBe(p1.body.jobId);
    expect([p1.body.deduplicated, p2.body.deduplicated].sort()).toEqual([false, true]);

    // 服务层（P14-C2 行租约）：租约被占时 syncPluginTap 直接 busy 拒绝，不双跑
    const { syncPluginTap, TapSyncError } = await import("../src/tap-sync-service.ts");
    const lease = await ctx.repo.claimPluginTapSync(tap.id, 60_000);
    expect(lease).not.toBeNull();
    const busyErr = await syncPluginTap(ctx, tap.id).catch((e: unknown) => e);
    expect(busyErr).toBeInstanceOf(TapSyncError);
    expect((busyErr as InstanceType<typeof TapSyncError>).kind).toBe("busy");
    await ctx.repo.releasePluginTapSync(tap.id, lease);

    // 放行后 tick 只跑一轮：该源的 plugin_tap_sync 任务只有一条，插件只导入一条
    // （guardedFetch 计数还包含 plugin_audit 复检探活，不拿它当同步次数判据）
    await tick();
    const tapJobs = await ctx.repo.raw(
      "SELECT payload FROM jobs WHERE kind = 'plugin_tap_sync'",
    );
    expect(
      tapJobs.filter((j: any) => JSON.parse(String(j.payload)).tapId === tap.id),
    ).toHaveLength(1);
    const st = await app.inject({ method: "GET", url: `/api/plugins/taps/sync/status/${p1.body.jobId}` });
    expect(st.json().status).toBe("done");
    const rows = await ctx.repo.listPlugins({ q: "租约主题", limit: 5 });
    expect(rows.items.filter((p: any) => p.name === "租约主题")).toHaveLength(1);
  });

  it("同步抓取期间的创建/删除不被同步收尾覆盖", async () => {
    const tapA = await createTap("并发源甲", "https://tap.invalid/concurrent-a.json");
    const tapB = await createTap("并发源乙", "https://tap.invalid/concurrent-b.json");
    hoisted.body = tapPayload([{ name: "并发主题" }]);
    const callsBefore = hoisted.calls;
    armGate();
    const posted = await postSync(tapA.id);
    expect(posted.status).toBe(202);
    const syncing = tick();
    // 确保同步已进到抓取中途（长抓取窗口内）再做并发写
    for (let i = 0; i < 200 && hoisted.calls === callsBefore; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(hoisted.calls).toBe(callsBefore + 1);
    // 同步停在抓取中途时：新建一个源、删掉另一个源
    const tapC = await createTap("并发源丙", "https://tap.invalid/concurrent-c.json");
    const del = await app.inject({ method: "DELETE", url: `/api/plugins/taps/${tapB.id}` });
    expect(del.statusCode).toBe(200);
    releaseGate();
    await syncing;
    const done = await app.inject({ method: "GET", url: `/api/plugins/taps/sync/status/${posted.body.jobId}` });
    expect(done.json().status).toBe("done");

    const items = await listTaps();
    const ids = items.map((t: any) => t.id);
    // 旧代码整包回写陈旧数组：丙会被冲掉、乙会被复活
    expect(ids).toContain(tapA.id);
    expect(ids).toContain(tapC.id);
    expect(ids).not.toContain(tapB.id);
    const a = items.find((t: any) => t.id === tapA.id);
    expect(a.pluginCount).toBe(1);
    expect(a.lastSyncedAt).toBeGreaterThan(0);
  });
});

describe("存量迁移与回滚", () => {
  it("blob 存量逐行迁入表：去重、缺省补齐、原 key 移除并留备份", async () => {
    await ctx.repo.setSystemState("plugins:taps", [
      { id: "legacy-1", name: "旧源一", url: "https://legacy.invalid/one.json", description: "旧一" },
      { id: "legacy-2", name: "旧源二", url: "https://legacy.invalid/two.json", enabled: true, pluginCount: 7, lastSyncedAt: 123, createdAt: 100, updatedAt: 200 },
      // 与 legacy-1 同 URL（仅大小写不同）：旧内存判重同样按小写比，迁移须去重
      { id: "legacy-3", name: "旧源三", url: "HTTPS://LEGACY.INVALID/one.json" },
    ]);

    const items = await listTaps();
    const legacy = items.filter((t: any) => String(t.id).startsWith("legacy-"));
    expect(legacy.map((t: any) => t.id).sort()).toEqual(["legacy-1", "legacy-2"]);
    const one = legacy.find((t: any) => t.id === "legacy-1");
    expect(one.enabled).toBe(true);
    expect(one.pluginCount).toBe(0);
    // 契约形态：未同步过则省略 lastSyncedAt 键（optional 非 nullable）
    expect(one.lastSyncedAt).toBeUndefined();
    const two = legacy.find((t: any) => t.id === "legacy-2");
    expect(two.pluginCount).toBe(7);
    expect(two.lastSyncedAt).toBe(123);

    // 原 key 已移除，备份 key 留底
    const keys = await ctx.repo.raw("SELECT key FROM system_states WHERE key LIKE 'plugins:taps%'");
    const keyNames = keys.map((r: any) => String(r.key));
    expect(keyNames).not.toContain("plugins:taps");
    expect(keyNames.some((k: string) => k.startsWith("plugins:taps:backup-"))).toBe(true);

    const tableRows = await ctx.repo.raw("SELECT id FROM plugin_taps WHERE id LIKE 'legacy-%'");
    expect(tableRows).toHaveLength(2);
  });

  it("回滚把表重建回 blob 形态，旧代码可读", async () => {
    expect(typeof ctx.repo.rollbackPluginTapsToBlob).toBe("function");
    const before = await listTaps();
    const result = await ctx.repo.rollbackPluginTapsToBlob();
    expect(result.count).toBe(before.length);

    const blob = await ctx.repo.getSystemState<any[]>("plugins:taps");
    expect(Array.isArray(blob)).toBe(true);
    expect(blob).toHaveLength(before.length);
    const legacy2 = blob.find((t: any) => t.id === "legacy-2");
    expect(legacy2.pluginCount).toBe(7);
    expect(legacy2.url).toBe("https://legacy.invalid/two.json");
    // 表本身不被回滚破坏
    const items = await listTaps();
    expect(items).toHaveLength(before.length);
  });
});

describe("tap_sync 每日任务", () => {
  it("只同步 enabled 的源；租约被占的源跳过并计数", async () => {
    const { runTapSyncJob } = await import("../src/tap-sync-service.ts");
    const enabledTap = await createTap("任务源", "https://tap.invalid/job.json");
    const disabledTap = await createTap("停用源", "https://tap.invalid/disabled.json");
    await ctx.repo.run("UPDATE plugin_taps SET enabled = 0 WHERE id = ?", [disabledTap.id]);

    hoisted.body = tapPayload([{ name: "任务主题" }]);
    const summary = await runTapSyncJob(ctx, { shouldStop: () => false });
    expect(summary.synced).toBeGreaterThanOrEqual(1);
    const items = await listTaps();
    expect(items.find((t: any) => t.id === enabledTap.id).pluginCount).toBe(1);
    expect(items.find((t: any) => t.id === disabledTap.id).lastSyncedAt).toBeUndefined();

    // 人工占住租约后跑任务：该源被跳过
    const lease = await ctx.repo.claimPluginTapSync(enabledTap.id, 60_000);
    expect(lease).not.toBeNull();
    const summary2 = await runTapSyncJob(ctx, { shouldStop: () => false });
    expect(summary2.skippedBusy).toBeGreaterThanOrEqual(1);
    await ctx.repo.releasePluginTapSync(enabledTap.id, lease);
  });
});
