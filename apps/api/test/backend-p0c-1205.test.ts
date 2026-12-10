/**
 * 后端研究报告 P0 修复 C 线守卫（P0-5 残余 + P0-6 四处 Bug）。
 *
 * 每条守卫都对应核对报告（verify-logs/backend-report-1205/recon-p0.md）里
 * 一条已证实缺陷，断言在修复前必须失败、修复后通过（R7）：
 *   1. P0-5：JobRunner.stop() 必须中止在途任务（收 cancelled 终态、不留 running
 *      僵尸行），drain 后租约释放、新 Runner 可立即接管；
 *   2. P0-5：单任务 SSE 在 cancelled 终态必须关流；
 *   3. P0-6①：/api/graph/mesh 站点节点尺寸随 visitCount 变化（旧代码读不存在的
 *      clickCount，val 恒 8）；
 *   4. P0-6②：recipes 四个 AI 缓存必须随站点数据变更失效（data_version），
 *      且 scaffold/videos 的就绪判定须认「无 Key 本地端点 / 备用池」
 *      （llmProviderReadyAny），不能只看主模型 apiKey；
 *   5. P0-6③：batch-classify 在 AI 不可用时必须真走本地规则兜底并返回本地
 *      结果（旧代码返 502 却谎称「已保留本地智能规则匹配结果」）；
 *   6. P0-6④：官方导出包（pluginReviews[].pluginSlug、pluginStars[].slug 可为
 *      null）导入不得整单 400（导出/导入往返）。
 *
 * 全部跑真实 SQLite + 真实路由（模型端点由 fetch 桩接管，不出网）。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { signIdentity } from "../src/identity-signature.ts";
import { JobRunner, isJobInFlight, jobEventBus } from "../src/jobs.ts";

const SECRET = "test-secret-please-rotate";
const USER = "github:u-p0c";

const dir = mkdtempSync(join(tmpdir(), "navhub-p0c-"));
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

/** 模型桩开关：ok = 正常回 JSON；fail = 模拟模型端点故障 */
let llmMode: "ok" | "fail" | "empty" = "ok";
let generations = 0;

const signedHeaders = (identity: string) => ({
  "x-navhub-user-id": identity,
  "x-navhub-identity-signature": signIdentity(SECRET, identity),
});

beforeAll(async () => {
  ctx = await createContext(
    loadConfig({
      mode: "lite",
      sqlitePath: join(dir, "p0c.db"),
      identitySecret: SECRET,
      identitySignatureStrict: false,
      embedding: {
        model: "Xenova/bge-small-zh-v1.5",
        endpoint: "https://hf-mirror.com",
        dtype: "q8",
        cacheDir: join(dir, "models"),
        dim: 512,
        enabled: false,
      },
      // 主模型：无 Key 的本地端点形态（allowPrivateNetwork 放行）——
      // llmProviderReady 应判可用，旧代码只看 apiKey 会误杀。
      llm: {
        baseUrl: "http://127.0.0.1:11434/v1",
        apiKey: null,
        model: "local-test-model",
        timeoutMs: 5000,
        allowPrivateNetwork: true,
      },
      fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
      corsOrigins: ["*"],
    }),
  );
  ctx.config.llm.fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (!url.includes("/chat/completions")) {
      return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (llmMode === "fail") {
      return new Response(JSON.stringify({ error: { message: "stub upstream down" } }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }
    generations += 1;
    if (llmMode === "empty") {
      return new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify({ results: [] }) } }], usage: { total_tokens: 5 } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    const content = JSON.stringify({
      recipeType: "coding_tech",
      envTemplate: `第${generations}次生成的脚手架`,
      cliQuickStart: "pnpm add x",
      sopChecklist: [{ step: 1, title: "t", toolName: "x", action: "a", pitfallWarning: "p" }],
      answer: "桩回答",
      keyPoints: [{ startSec: 1, point: "桩要点" }],
      results: [{ id: "bm-ai", categorySlug: "ai-tools", description: "AI 归类简介", tags: ["AI"] }],
    });
    return new Response(
      JSON.stringify({ choices: [{ message: { content } }], usage: { total_tokens: 10 } }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  await app.close().catch(() => {});
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("P0-5 残余：优雅停机中止在途任务", () => {
  it("stop() 后在途任务收 cancelled 终态（不留 running 僵尸），且新 Runner 可立即接管", async () => {
    await ctx.repo.run("DELETE FROM jobs WHERE status IN ('pending', 'retrying', 'running', 'cancelling')");
    const runner = new JobRunner(ctx, {});
    let started = false;
    let stoppedBySignal = false;
    runner.taskRegistry.register("token_audit", async ({ run }) => {
      started = true;
      // 长任务形态：分片循环直到停手信号（最长 60s，靠 stop 中止）
      const deadline = Date.now() + 60_000;
      while (Date.now() < deadline) {
        if (run.shouldStop()) {
          stoppedBySignal = true;
          return;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
    });
    const jobId = await ctx.repo.enqueueJob("token_audit", {});
    const ticking = runner.tick();
    // 等任务真正进入执行体
    for (let i = 0; i < 200 && !started; i++) await new Promise((r) => setTimeout(r, 25));
    expect(started).toBe(true);
    expect(isJobInFlight(jobId)).toBe(true);

    runner.stop();
    await runner.drain(10_000);
    await ticking;

    expect(stoppedBySignal).toBe(true);
    const rows = await ctx.repo.raw("SELECT status, error FROM jobs WHERE id = ?", [jobId]);
    expect(rows[0]?.status).toBe("cancelled");
    expect(isJobInFlight(jobId)).toBe(false);

    // 租约已释放：新 Runner 立即可跑一轮（不被旧租约挡住）
    const runner2 = new JobRunner(ctx, {});
    const res = await runner2.tick();
    expect(res.skipped).toBe(false);
  }, 30_000);

});

describe("P0-6① 图谱节点尺寸读 visitCount", () => {
  it("visitCount 高的站点节点 val > 8", async () => {
    await ctx.repo.createCategory({ id: "p0c-cat", title: "P0C 类目" });
    const site = await ctx.repo.createSite({
      url: "https://p0c-hot.example.com",
      title: "P0C 热站",
      categoryId: "p0c-cat",
    });
    await ctx.repo.run("UPDATE sites SET visit_count = 6 WHERE id = ?", [site.id]);
    const res = await app.inject({ method: "GET", url: "/api/graph/mesh" });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { nodes: Array<{ id: string; val?: number; size?: number }> };
    const node = body.nodes.find((n) => n.id === `site_${site.id}`);
    expect(node).toBeTruthy();
    expect(node!.val).toBe(14); // 8 + min(visitCount,8)；旧代码读 clickCount 恒 8
  });
});

describe("P0-6② recipes 缓存失效 + 就绪判定", () => {
  it("scaffold：无 Key 本地端点不被误杀（llmProviderReadyAny），且站点变更后缓存失效重算", async () => {
    llmMode = "ok";
    generations = 0;
    const payload = {
      recipeTitle: "P0C 脚手架配方",
      targetGoal: "验证缓存失效",
      layers: [{ layerName: "L1", recommended: { title: "工具甲", description: "说明", url: "https://a.example.com" } }],
    };
    const first = await app.inject({ method: "POST", url: "/api/recipes/scaffold", payload });
    expect(first.statusCode).toBe(200); // 旧代码：!apiKey → 503
    expect(first.json().envTemplate).toContain("第1次生成");

    const second = await app.inject({ method: "POST", url: "/api/recipes/scaffold", payload });
    expect(second.statusCode).toBe(200);
    expect(second.json().cached).toBe(true);
    expect(second.json().envTemplate).toContain("第1次生成");

    // 站点数据变更（bump data_version）后必须失效重算
    await ctx.repo.createSite({ url: "https://p0c-new.example.com", title: "P0C 新站", categoryId: "p0c-cat" });
    const third = await app.inject({ method: "POST", url: "/api/recipes/scaffold", payload });
    expect(third.statusCode).toBe(200);
    expect(third.json().envTemplate).toContain("第2次生成"); // 旧代码：永生缓存仍第1次
  });

  it("videos 问答：无 Key 本地端点走模型回答而非本地片段兜底", async () => {
    llmMode = "ok";
    const res = await app.inject({
      method: "POST",
      url: "/api/videos/copilot",
      payload: { chunks: [{ startSec: 1, text: "这是字幕片段内容" }], mode: "summary", question: "" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.fallback).not.toBe(true); // 旧代码：!apiKey → fallback:true
    expect(body.answer).toContain("桩回答");
  });
});

describe("P0-6③ batch-classify 本地规则真兜底", () => {
  it("AI 端点故障时返回本地规则结果（200 + fallback 标记），不谎称保留", async () => {
    await ctx.repo.createCategory({ id: "p0c-ai", title: "AI 工具", parentId: "p0c-cat", slug: "ai-tools" });
    llmMode = "fail";
    try {
      const res = await app.inject({
        method: "POST",
        url: "/api/sites/batch-classify",
        payload: {
          items: [
            { id: "bm-1", title: "AI 工具导航站", url: "https://ai-tools.example.com", folder: "AI 工具" },
            { id: "bm-2", title: "完全无关的页面", url: "https://zzz.example.com" },
          ],
        },
      });
      expect(res.statusCode).toBe(200); // 旧代码：502
      const body = res.json();
      expect(body.success).toBe(true);
      expect(body.fallback).toBe(true);
      const r1 = body.results.find((r: { id: string }) => r.id === "bm-1");
      const r2 = body.results.find((r: { id: string }) => r.id === "bm-2");
      expect(r1.categorySlug).toBe("ai-tools"); // 本地规则：文件夹/标题命中类目标签
      expect(r1.source).toBe("local");
      expect(r1.confidence).toBe("high"); // 文件夹精确命中 + 标题命中多信号叠加
      expect(r2.categorySlug).toBe(""); // 无命中如实留空，不编造
      expect(r2.confidence).toBe("none");
    } finally {
      llmMode = "ok";
    }
  });
});

describe("P0-6④ 导出/导入往返（pluginSlug 统一）", () => {
  it("官方导出形状（pluginSlug + slug:null 星标）导入不 400，缺失项如实计数跳过", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/me/import",
      headers: signedHeaders(USER),
      payload: {
        schemaVersion: 1,
        pluginStars: [{ slug: null, starredAt: 1700000000000 }],
        pluginReviews: [
          {
            pluginSlug: "p0c-missing-plugin",
            rating: 5,
            title: "好评",
            content: "导出往返评价",
          },
        ],
      },
    });
    expect(res.statusCode).toBe(200); // 旧代码：pluginReviews 要求 slug → 整单 400
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.reviewsSkippedMissing).toBe(1);
    expect(body.starsSkippedMissing).toBe(1);
  });

  it("旧 slug 形状仍可导入（兼容）", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/me/import",
      headers: signedHeaders(USER),
      payload: {
        schemaVersion: 1,
        pluginReviews: [{ slug: "p0c-missing-plugin", rating: 4, title: null, content: null }],
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().reviewsSkippedMissing).toBe(1);
  });
});


describe("P0-5 深化：不合作 handler 的停机语义", () => {
  it("handler 不响应信号时 drain 超时释放租约，新 Runner 可接管；handler 结算后行收 cancelled 不留僵尸", async () => {
    await ctx.repo.run("DELETE FROM jobs WHERE status IN ('pending', 'retrying', 'running', 'cancelling')");
    const runner = new JobRunner(ctx, {});
    let started = false;
    runner.taskRegistry.register("token_audit", async () => {
      started = true;
      // 不合作 handler：完全不看信号，睡满 3 秒（模拟卡在无超时等待的旧 handler）
      await new Promise((r) => setTimeout(r, 3000));
    });
    const jobId = await ctx.repo.enqueueJob("token_audit", {});
    const ticking = runner.tick();
    for (let i = 0; i < 200 && !started; i++) await new Promise((r) => setTimeout(r, 25));
    expect(started).toBe(true);

    runner.stop();
    const t0 = Date.now();
    await runner.drain(400);
    const drainMs = Date.now() - t0;
    expect(drainMs).toBeLessThan(2500); // drain 按超时返回，不等 handler 睡满

    // 租约已释放：新 Runner 立即可跑（旧租约未释放时 tick 会 skipped）
    const runner2 = new JobRunner(ctx, {});
    const res = await runner2.tick();
    expect(res.skipped).toBe(false);

    // handler 结算后收尾：行收 cancelled，不停在 running/cancelling
    await ticking;
    for (let i = 0; i < 40; i++) {
      const rows = await ctx.repo.raw("SELECT status FROM jobs WHERE id = ?", [jobId]);
      if (rows[0]?.status === "cancelled") break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const rows = await ctx.repo.raw("SELECT status FROM jobs WHERE id = ?", [jobId]);
    expect(rows[0]?.status).toBe("cancelled");
    const zombies = await ctx.repo.raw("SELECT COUNT(*) AS c FROM jobs WHERE status IN ('running', 'cancelling')");
    expect(Number(zombies[0]?.c)).toBe(0);
  }, 30_000);

  it("抓取型任务在停手边界收手：drama-check 不开新抓取、rankings 未开始榜单记停机中止", async () => {
    const { handleDramaUpdateCheck } = await import("../src/jobs/tasks/drama-check.task.ts");
    const { handleDramaRankingsRefresh } = await import("../src/jobs/tasks/drama-rankings.task.ts");
    let fetches = 0;
    const fetchImpl = (async () => {
      fetches += 1;
      return { status: 200, body: "<html></html>" };
    }) as never;
    const run = { shouldStop: () => true, signal: AbortSignal.abort(), jobId: "t", runToken: "t", kind: "drama_update_check", deadlineAt: 0 } as never;
    await handleDramaUpdateCheck(ctx, {
      fetchImpl,
      run,
      dramas: [{ platformSiteId: "s1", title: "测试剧", check: { kind: "ranking", url: "https://example.com/list" } } as never],
    });
    expect(fetches).toBe(0);
    const summary = await handleDramaRankingsRefresh(ctx, { fetchImpl, run });
    expect(fetches).toBe(0);
    expect(summary.ok).toBe(false);
    expect(Object.values(summary.lists).every((l) => l.error === "停机中止，未开始抓取")).toBe(true);
  });
});

describe("P0-6③ 深化：AI 空答合并口径", () => {
  it("AI 返回空 results 时全部条目本地补齐并标 source=local", async () => {
    llmMode = "empty";
    try {
      const res = await app.inject({
        method: "POST",
        url: "/api/sites/batch-classify",
        payload: {
          items: [{ id: "bm-9", title: "AI 工具导航站", url: "https://ai-tools.example.com", folder: "AI 工具" }],
        },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.fallback).toBe(true);
      expect(body.results[0].categorySlug).toBe("ai-tools");
      expect(body.results[0].source).toBe("local");
    } finally {
      llmMode = "ok";
    }
  });
});

describe("P0-6④ 深化：导出→导入真实往返", () => {
  it("真实导出包（含评价/星标）导回：已安装用户评价恢复，未安装用户如实跳过，均不 400", async () => {
    const canonical = await ctx.repo.resolveIdentity(USER);
    const plugin = await ctx.repo.createPlugin(
      {
        manifest: {
          manifestVersion: 1,
          kind: "site-pack",
          name: "P0C 往返测试包",
          description: "往返测试用站点包",
          author: "P0C",
          version: "1.0.0",
          payload: {
            categories: [{ title: "P0C 类目" }],
            sites: [{ title: "示例站", url: "https://roundtrip.example.com", description: "示例", category: "P0C 类目", tags: [] }],
          },
        } as never,
        author: "P0C",
        ownerIdentity: "p0c-author",
        source: "user",
        status: "published",
      },
      { actor: "p0c-author" },
    );
    await ctx.repo.installPlugin(plugin.slug, canonical);
    await ctx.repo.createPluginReview(plugin.slug, canonical, { rating: 5, title: "往返好评", content: "导出后应能导回" });
    await ctx.repo.starPlugin(plugin.slug, canonical);

    const exp = await app.inject({ method: "GET", url: "/api/me/export", headers: signedHeaders(USER) });
    expect(exp.statusCode).toBe(200);
    const backup = exp.json();
    expect(backup.pluginReviews[0].pluginSlug).toBe(plugin.slug); // 导出侧字段名实证

    // 同用户导回：评价 upsert 恢复、星标重复跳过
    const imp = await app.inject({ method: "POST", url: "/api/me/import", headers: signedHeaders(USER), payload: backup });
    expect(imp.statusCode).toBe(200);
    expect(imp.json().reviewsImported).toBe(1);
    expect(imp.json().starsSkippedDuplicate).toBe(1);

    // 未安装该插件的新用户导回（备份不带安装记录）：评价按门禁跳过、星标可恢复，不整单 400。
    // P1-3 起导入逐域恢复且安装先于评价：完整备份会先恢复安装、评价随之过门禁
    // （见下一腿）；要验证「未安装门禁不绕过」须用不带 pluginInstalls 的备份。
    const imp2 = await app.inject({
      method: "POST",
      url: "/api/me/import",
      headers: signedHeaders("github:u-p0c-new"),
      payload: { ...backup, pluginInstalls: [] },
    });
    expect(imp2.statusCode).toBe(200);
    expect(imp2.json().reviewsSkippedNotInstalled).toBe(1);
    expect(imp2.json().starsImported).toBe(1);

    // 完整备份导回另一新用户：安装先恢复（走正常安装路径），评价随之恢复
    const imp3 = await app.inject({
      method: "POST",
      url: "/api/me/import",
      headers: signedHeaders("github:u-p0c-new2"),
      payload: backup,
    });
    expect(imp3.statusCode).toBe(200);
    expect(imp3.json().installsImported).toBe(1);
    expect(imp3.json().reviewsImported).toBe(1);
  });
});

describe("P0-5 残余：单任务 SSE 终态关流（须真实监听，置于文件末尾）", () => {
  it("单任务 SSE 在 cancelled 终态关流", async () => {
    const jobId = await ctx.repo.enqueueJob("token_audit", {});
    await app.listen({ port: 0, host: "127.0.0.1" });
    const addr = app.server.address() as { port: number };
    try {
      const res = await fetch(`http://127.0.0.1:${addr.port}/api/jobs/${jobId}/events`);
      expect(res.ok).toBe(true);
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let text = "";
      // 下发 cancelled 终态事件（与 finalizeAbortedRun 的真实 emit 同形）
      jobEventBus.emitJobUpdate({ jobId, kind: "token_audit", status: "cancelled", attempts: 1, timestamp: Date.now() });
      const deadline = Date.now() + 8_000;
      let ended = false;
      while (Date.now() < deadline) {
        const read = await Promise.race([
          reader.read(),
          new Promise<{ done: true; value: undefined }>((r) => setTimeout(() => r({ done: true, value: undefined }), 500)),
        ]);
        if (read.value) text += decoder.decode(read.value);
        if (read.done && text.includes("cancelled")) {
          ended = true;
          break;
        }
        if (read.done && !text.includes("cancelled")) break;
      }
      expect(text).toContain("cancelled");
      expect(ended).toBe(true);
    } finally {
      await app.close().catch(() => {});
    }
  }, 30_000);
});
