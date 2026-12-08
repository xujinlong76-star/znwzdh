/**
 * 覆盖率门禁补课（轮次 71）：#520 CI run 47953106887 覆盖率门禁剩余 3 项中的 p5 函数项。
 *
 * 未覆盖函数定位（实测，非猜测）：
 *  - 门禁 job 147099539150：p5-shortlinks-and-taps.ts functions 94.44%（17/18），
 *    floor 100%（coverage-thresholds.json）；同 run 的 coverage-summary 构件确认
 *    lines 149/157、statements 156/168，未覆盖行尾段 …85、451、454、461。
 *  - 文件共 18 个函数：plugin 本体 + 10 个路由处理函数 + 7 个内联回调
 *    （公开列表 map、创建去重 some、删除 filter、同步 find、同步审计 catch、
 *    审计两分支 map×2）。逐一核对调用证据：
 *      · 去重 some（246 行）——1207d 的 409 用例跑过；
 *      · 审计两分支 map（528/554 行）——两条 return 分支都执行（否则未覆盖
 *        行数对不上实测的 8 行）；
 *      · 其余路由处理函数与 map/filter/find 回调均有 1207e / plugins-api.test.ts
 *        的正向用例。
 *  - 唯一无调用者：POST /api/plugins/taps/:id/sync 入队分支里
 *    `void ctx.repo.audit({...}).catch(() => { // 审计写库失败即丢弃。 })`
 *    的容错回调（356-358 行）。全仓唯一的审计失败用例（1207d）针对的是
 *    p1 seed-sync，不是 tap-sync；正常入队时 audit 成功，catch 恒不跑。
 *  - 未覆盖行 451/454/461（审计循环里危险伪协议 / http / 内网三条赋值）是
 *    语句级缺口，不计函数分，不在本单范围内；85 行是 V8 闭合括号行，
 *    同样不影响函数分。本单只补这 1 个函数。
 *
 * 命中方式：沿用 1207d 的 p1 审计失败模式——先正常建一个订阅源（IP 字面量
 * URL，见 1207d 口径），再把 ctx.repo.audit 桩成 reject，随后 POST 同步入队；
 * 202 不变，void … .catch 容错回调在微任务里跑过。只桩 repo.audit，不 mock
 * 路由本身；不依赖外部网络与真实 LLM 调用。
 *
 * 本轮未本地跑测试：本地克隆路径被系统安全检查拦截（与 1207e 同款），按任务
 * 体口径改走纯 API（Git Data）推送，本地不执行仓库代码；以 CI 为唯一裁判。
 * floor 未动（functions 100%），零业务语义改动（只新增一个测试文件）。
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

function liteConfig(dir: string, db: string, extra: Parameters<typeof loadConfig>[0] = {}) {
  return loadConfig({
    mode: "lite",
    sqlitePath: join(dir, db),
    auth: { enabled: false },
    embedding: { enabled: false, cacheDir: join(dir, "models") },
    llm: { apiKey: null, baseUrl: "http://127.0.0.1:9/v1" },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
    corsOrigins: ["*"],
    ...extra,
  });
}

async function boot(dir: string, db: string, extra: Parameters<typeof loadConfig>[0] = {}) {
  const ctx = await createContext(liteConfig(dir, db, extra));
  const app = await buildServer(ctx);
  await app.ready();
  return { ctx, app };
}

/* ------------------------------------------------------------------ *
 * p5-shortlinks-and-taps.ts：tap-sync 审计失败容错回调（356-358 行）
 * 审计写库失败时 .catch 回调必须跑，主流程仍返回 202。
 * ------------------------------------------------------------------ */
describe("coverage-gate p5-shortlinks-and-taps.ts tap-sync audit catch", () => {
  let dir: string;
  let ctx: AppContext;
  let app: Awaited<ReturnType<typeof buildServer>>;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-cov-p5g-"));
    ({ ctx, app } = await boot(dir, "p5g.db"));
  });

  afterAll(async () => {
    await app.close();
    await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("POST /api/plugins/taps/:id/sync：审计写库失败仍 202，容错回调跑过", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/plugins/taps",
      payload: { name: "覆盖率补课源 g", url: "http://93.184.216.34/taps-g.json", description: "轮次 71 靶点" },
    });
    expect(created.statusCode).toBe(200);
    expect(created.json().ok).toBe(true);
    const tapId = String(created.json().tap.id);

    const auditSpy = vi.spyOn(ctx.repo, "audit").mockRejectedValue(new Error("audit down"));
    const res = await app.inject({ method: "POST", url: `/api/plugins/taps/${tapId}/sync` });
    expect(res.statusCode).toBe(202);
    expect(res.json().ok).toBe(true);
    expect(typeof res.json().jobId).toBe("string");
    expect(res.json().deduplicated).toBe(false);
    expect(auditSpy).toHaveBeenCalled();
    expect(auditSpy.mock.calls[0]?.[0]).toMatchObject({ action: "plugin.tap_sync_queued", target: tapId });
    // void … .catch 回调是微任务：等一拍再断言覆盖落点已跑过
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(auditSpy.mock.results[0]?.type).toBe("return");
  });
});
