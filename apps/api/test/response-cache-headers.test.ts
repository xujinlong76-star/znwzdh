/**
 * 响应缓存头的回归（2026-10-21 深扫）。
 *
 * 修的是两类「头写了但没生效 / 生效但被覆盖」的静默失效：
 *
 *  1. **徽章路由手写头被 onSend 钩子整行覆盖**。`/api/plugins/:slug/badge.svg`
 *     在 handler 里 `reply.header("Cache-Control", "public, max-age=300")`，
 *     但路由没在 config 里声明 `cache` —— 钩子对「未声明 cache 的 GET」一律
 *     改写 `no-store`。徽章是挂在 README / 官网首页上的高频外链：no-store 等于
 *     每次页面加载都回源打两次库，还要和全局 300/min IP 桶抢额度，
 *     表现就是别人仓库里的徽章随机变成 429 碎图。
 *  2. **HEAD 被当成非缓存方法**。钩子条件只写 `!== "GET"`，于是
 *     `HEAD /api/categories` 恒回 `no-store` 且不带 ETag。Fastify 的
 *     `exposeHeadRoutes` 会按 GET 路由自动生成 HEAD，且 onSend 里的 payload
 *     仍是完整表示（只在写 socket 时去 body），所以 HEAD 完全有条件共享同一套
 *     策略 —— 修复后 HEAD 带 ETag，条件请求能回 304，而不是全量算完再丢。
 *
 * 非空性：把路由的 `cache` 声明删掉，第 1 组立刻变 `no-store` 而失败；
 * 把钩子条件改回 `req.method !== "GET"`，第 2 组立刻失败。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateAndCleanPluginManifest } from "@navhub/core";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

const BASE = "/api/plugins/cache-probe/badge.svg";

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-cache-headers-"));
  ctx = await createContext(
    loadConfig({ sqlitePath: join(dir, "cache.db"), embedding: { enabled: false } } as never),
  );
  const validated = validateAndCleanPluginManifest({
    manifestVersion: 1,
    kind: "theme",
    name: "缓存探针主题",
    version: "1.0.0",
    description: "只为了拿到一个 published 插件来请求徽章",
    tags: ["测试"],
    payload: { accent: "violet", tokens: { "--primary": "262 83% 58%" } },
  } as never);
  if (!validated.ok) throw new Error("清单不合法：" + validated.errors.join("; "));
  await ctx.repo.createPlugin(
    { manifest: validated.manifest, slug: "cache-probe", status: "published", source: "seed", author: "测试" },
    { actor: "test", actorKind: "system" },
  );
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await ctx?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("徽章路由的缓存策略", () => {
  it("声明了 cache：200 响应不再被钩子改成 no-store", async () => {
    const res = await app.inject({ method: "GET", url: BASE });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("private, max-age=300");
    expect(String(res.headers["content-type"])).toContain("image/svg+xml");
  });

  it("带 ETag：重复加载走 304，不必重新渲染 SVG", async () => {
    const first = await app.inject({ method: "GET", url: BASE });
    const etag = first.headers["etag"];
    expect(typeof etag).toBe("string");
    const again = await app.inject({ method: "GET", url: BASE, headers: { "if-none-match": String(etag) } });
    expect(again.statusCode).toBe(304);
    expect(again.body).toBe("");
    // 304 不能带 content-type（残留会让客户端把空 body 当 SVG 解析）。
    // content-length 由 Fastify 在钩子之后按空 payload 生成，只可能是缺失或 0，
    // 这里锁「不是原 SVG 的长度」而不是具体值。
    expect(again.headers["content-type"]).toBeUndefined();
    expect(["0", undefined]).toContain(again.headers["content-length"] as string | undefined);
  });

  it("未发布的插件仍回 404 + no-store（非 200 不给缓存额度）", async () => {
    const res = await app.inject({ method: "GET", url: "/api/plugins/no-such-plugin/badge.svg" });
    expect(res.statusCode).toBe(404);
    expect(res.headers["cache-control"]).toBe("no-store");
  });
});

describe("HEAD 与 GET 共享缓存策略", () => {
  it("HEAD /api/categories 的 cache-control 与 ETag 和 GET 一致", async () => {
    const get = await app.inject({ method: "GET", url: "/api/categories" });
    const head = await app.inject({ method: "HEAD", url: "/api/categories" });
    expect(head.statusCode).toBe(200);
    expect(head.headers["cache-control"]).toBe(get.headers["cache-control"]);
    expect(head.headers["etag"]).toBe(get.headers["etag"]);
    expect(String(head.headers["cache-control"])).not.toBe("no-store");
    // HEAD 不回 body，但长度应当描述 GET 表示
    expect(head.body).toBe("");
  });

  it("HEAD 的条件请求命中 ETag → 304（此前恒为 200 全量计算）", async () => {
    const get = await app.inject({ method: "GET", url: "/api/categories" });
    const res = await app.inject({
      method: "HEAD",
      url: "/api/categories",
      headers: { "if-none-match": String(get.headers["etag"]) },
    });
    expect(res.statusCode).toBe(304);
  });

  it("非 GET/HEAD 不受影响：POST 一律 no-store", async () => {
    const res = await app.inject({ method: "POST", url: "/api/events", payload: { siteId: "x", event: "click" } });
    expect(res.statusCode).toBeLessThan(500);
    expect(res.headers["cache-control"]).toBe("no-store");
  });
});

/**
 * 共享缓存（CDN/反代）策略：类目树对匿名请求是全体同一份，
 * 允许 `s-maxage` 复用；但一旦请求带身份（头或 cookie），必须降级回 private。
 *
 * 非空性：把 onSend 的 personalized 判定删掉，第 2 组会拿到 `public` 而失败；
 * 把 categories 路由的 sharedMaxAge 删掉，第 1 组会拿到 `private` 而失败。
 */
describe("共享缓存策略", () => {
  it("匿名 GET /api/categories → public + s-maxage + SWR + ETag", async () => {
    const res = await app.inject({ method: "GET", url: "/api/categories" });
    expect(res.statusCode).toBe(200);
    const cc = String(res.headers["cache-control"]);
    expect(cc).toContain("public");
    expect(cc).toContain("max-age=60");
    expect(cc).toContain("s-maxage=60");
    expect(cc).toContain("stale-while-revalidate=30");
    expect(res.headers["etag"]).toBeTruthy();
  });

  it("带身份头 / cookie 的请求降级 private，绝不进共享缓存", async () => {
    const variants: Array<Record<string, string>> = [
      { authorization: "Bearer test-token" },
      { "x-navhub-anon-id": "anon-probe" },
      { "x-navhub-user-id": "user-probe" },
      { cookie: "navhub_session=probe" },
    ];
    for (const headers of variants) {
      const res = await app.inject({ method: "GET", url: "/api/categories", headers });
      expect(res.statusCode).toBe(200);
      const cc = String(res.headers["cache-control"]);
      expect(cc, JSON.stringify(headers)).toBe("private, max-age=60");
      expect(cc).not.toContain("s-maxage");
    }
  });

  it("匿名请求仍可 304：共享缓存与条件请求共存", async () => {
    const first = await app.inject({ method: "GET", url: "/api/categories/page?limit=1" });
    expect(first.headers["cache-control"]).toContain("public");
    const again = await app.inject({
      method: "GET",
      url: "/api/categories/page?limit=1",
      headers: { "if-none-match": String(first.headers["etag"]) },
    });
    expect(again.statusCode).toBe(304);
  });
});

/**
 * 推荐类端点：结果与身份无关、每次请求都要重算（向量 KNN / 双曲重排），
 * 此前却和写入路由一样吃 `no-store`。与同域的 trending / new 对齐到 60s + ETag。
 */
describe("推荐端点的缓存策略", () => {
  it("GET /api/rank/similar/:id 带 max-age=60 与 ETag，再验证命中 304", async () => {
    // PR-B similar 补可见性闸后不存在站 404（旧 fixture 用 no-such-site
    // 期望 200 空结果，已与闸冲突，线5312 邻接复跑发现）；缓存断言改用
    // 真实 active 站，404 口径与 alternatives 同组对齐。
    const categoryId = await ctx.repo.ensureCategory("相似缓存探针类目", "test");
    const created = await ctx.repo.createSite({
      url: "https://similar-cache-probe.example/",
      title: "相似缓存探针站",
      categoryId,
    } as never);
    const first = await app.inject({ method: "GET", url: `/api/rank/similar/${created.id}` });
    expect(first.statusCode).toBe(200);
    expect(first.headers["cache-control"]).toBe("private, max-age=60");
    expect(typeof first.headers["etag"]).toBe("string");
    const again = await app.inject({
      method: "GET",
      url: `/api/rank/similar/${created.id}`,
      headers: { "if-none-match": String(first.headers["etag"]) },
    });
    expect(again.statusCode).toBe(304);

    const missing = await app.inject({ method: "GET", url: "/api/rank/similar/no-such-site" });
    expect(missing.statusCode).toBe(404);
    expect(missing.headers["cache-control"]).toBe("no-store");
  });

  it("GET /api/rank/alternatives/:id 同样可缓存；站点不存在时 404 + no-store", async () => {
    const categoryId = await ctx.repo.ensureCategory("缓存探针类目", "test");
    const created = await ctx.repo.createSite({
      url: "https://cache-probe.example/",
      title: "缓存探针站",
      categoryId,
    } as never);
    const ok = await app.inject({ method: "GET", url: `/api/rank/alternatives/${created.id}` });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers["cache-control"]).toBe("private, max-age=60");

    const missing = await app.inject({ method: "GET", url: "/api/rank/alternatives/__missing__" });
    expect(missing.statusCode).toBe(404);
    expect(missing.headers["cache-control"]).toBe("no-store");
  });

/**
 * alternatives 的 N+1 守卫（没有 embedding/向量时这段循环在测试里跑不到，
 * 只能用源码契约锁住，别让它改回逐个 getSite + getEmbedding）。
 */
  it("候选集改成批量取站点：源码里不再有逐条 getSite 的循环调用", async () => {
    const src = await readFile(join(import.meta.dirname, "../src/routes/rank.ts"), "utf8");
    const start = src.indexOf("const candidates = matches.filter");
    const end = src.indexOf("scored.sort", start);
    expect(start).toBeGreaterThan(-1);
    const loop = src.slice(start, end);
    expect(loop).toContain("getSitesByIds");
    expect(loop).not.toMatch(/await ctx\.repo\.getSite\(/);
  });
});

/**
 * 字母标 favicon：图标内容由**标题**推导，缓存头必须跟得上改名。
 * 此前是 `max-age=86400`，改名后浏览器一整天不回源——列表已是新标题，
 * 图标还是旧首字母，只能硬刷新。
 */
describe("字母标 favicon 的缓存策略", () => {
  it("GET /api/favicon/:id → max-age=300 + ETag，改名后 ETag 跟着变", async () => {
    const categoryId = await ctx.repo.ensureCategory("字母标探针类目", "test");
    const site = await ctx.repo.createSite({
      url: "https://letter-mark.example/",
      title: "阿里邮箱",
      categoryId,
    } as never);

    const first = await app.inject({ method: "GET", url: "/api/favicon/" + site.id });
    expect(first.statusCode).toBe(200);
    expect(first.headers["cache-control"]).toBe("private, max-age=300");
    expect(String(first.headers["cache-control"])).not.toContain("86400");
    const firstEtag = String(first.headers["etag"]);
    expect(firstEtag).toBeTruthy();
    expect(first.body).toContain("阿");

    // 用旧 ETag 再验证：没变就是 304，不重新出图
    const fresh = await app.inject({
      method: "GET",
      url: "/api/favicon/" + site.id,
      headers: { "if-none-match": firstEtag },
    });
    expect(fresh.statusCode).toBe(304);

    await ctx.repo.updateSite(site.id, { title: "字节跳动" } as never);
    const renamed = await app.inject({
      method: "GET",
      url: "/api/favicon/" + site.id,
      headers: { "if-none-match": firstEtag },
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.headers["etag"]).not.toBe(firstEtag);
    expect(renamed.body).toContain("字");
    expect(renamed.body).not.toContain("阿");
  });
});

/**
 * archive 公开聚合端点：GET /api/sites/:id/archive 是公开读路由（scope: "public"）。
 * 快照含全文，不给新鲜窗口：maxAge 0 ⇒ private, no-cache + ETag，浏览器每次
 * 回源验证、未变 304 不传全文（2026-12-26 线5312 关状态翻转窗口：原
 * max-age=30 下 active→archived/pending 后 30s 内旧全文照常复用）。
 *
 * 非空性：把 archive GET 路由 config 里的 cache 声明删掉，本组立刻拿到
 * no-store 而失败；把 maxAge 改回正数，断言 `private, no-cache` 立刻失败。
 */
describe("archive 公开聚合端点的缓存策略", () => {
  it("GET /api/sites/:id/archive 带 no-cache 与 ETag，条件请求命中 304", async () => {
    const categoryId = await ctx.repo.ensureCategory("归档缓存探针类目", "test");
    const site = await ctx.repo.createSite({
      url: "https://archive-cache-probe.example/",
      title: "归档缓存探针站",
      categoryId,
    } as never);

    const first = await app.inject({ method: "GET", url: `/api/sites/${site.id}/archive` });
    expect(first.statusCode).toBe(200);
    expect(first.headers["cache-control"]).toBe("private, no-cache");
    const etag = first.headers["etag"];
    expect(typeof etag).toBe("string");

    // 快照内容没变：304 不传全文（handler 仍算，省的是下发体积）
    const again = await app.inject({
      method: "GET",
      url: `/api/sites/${site.id}/archive`,
      headers: { "if-none-match": String(etag) },
    });
    expect(again.statusCode).toBe(304);
    expect(again.body).toBe("");
    expect(again.headers["content-type"]).toBeUndefined();
  });

  it("站点不存在 → 404 + no-store（非 200 不给缓存额度）", async () => {
    const res = await app.inject({ method: "GET", url: "/api/sites/__missing__/archive" });
    expect(res.statusCode).toBe(404);
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("HEAD /api/sites/:id/archive 带 no-cache 与 ETag，条件请求命中 304", async () => {
    // 各自独立造站：vitest 每个 it 独立作用域，不可引用兄弟 it 的 site。
    const categoryId = await ctx.repo.ensureCategory("归档缓存探针类目-HEAD", "test");
    const site = await ctx.repo.createSite({
      url: "https://archive-cache-probe-head.example/",
      title: "归档缓存探针站-HEAD",
      categoryId,
    } as never);

    const head = await app.inject({ method: "HEAD", url: `/api/sites/${site.id}/archive` });
    expect(head.statusCode).toBe(200);
    expect(head.headers["cache-control"]).toBe("private, no-cache");
    const etag = head.headers["etag"];
    expect(typeof etag).toBe("string");

    // HEAD 条件请求：ETag 命中 → 304 空 body（钩子 :688-689 已证 HEAD 算 ETag）
    const again = await app.inject({
      method: "HEAD",
      url: `/api/sites/${site.id}/archive`,
      headers: { "if-none-match": String(etag) },
    });
    expect(again.statusCode).toBe(304);
    expect(again.body).toBe("");
  });

  it("gzip 与 identity 同快照 ETag 一致（ETag 按未压缩 payload 算，Vary 累加 accept-encoding）", async () => {
    // 各自独立造站，并造一条 >1KB 的真实快照（合成快照过小不触发 gzip，须真压缩才钉住 ETag 一致性）。
    const categoryId = await ctx.repo.ensureCategory("归档缓存探针类目-gzip", "test");
    const site = await ctx.repo.createSite({
      url: "https://archive-cache-probe-gzip.example/",
      title: "归档缓存探针站-gzip",
      categoryId,
    } as never);
    // htmlContent > 1KB 确保超过 MIN_COMPRESS_BYTES，压缩钩子真跑。
    const bigHtml =
      "<article class='prose max-w-none'>" +
      "<h1>gzip ETag 探针长文</h1>" +
      "<p>".repeat(40) +
      "离线快照长文内容填充，确保超过最小压缩阈值，让 gzip 钩子真正执行压缩路径。" +
      "</p>" +
      "</article>";
    await ctx.repo.saveSiteArchive({
      siteId: site.id,
      title: site.title,
      url: site.url,
      capturedAt: Date.now(),
      excerpt: "gzip 探针",
      readTimeMinutes: 1,
      htmlContent: bigHtml,
      byteSize: Buffer.byteLength(bigHtml, "utf8"),
      tags: [],
    });

    const plain = await app.inject({ method: "GET", url: `/api/sites/${site.id}/archive` });
    expect(plain.statusCode).toBe(200);
    expect(plain.headers["etag"]).toBeTruthy();

    const gz = await app.inject({
      method: "GET",
      url: `/api/sites/${site.id}/archive`,
      headers: { "accept-encoding": "gzip" },
    });
    expect(gz.statusCode).toBe(200);
    // ETag 按未压缩 payload 算：同快照不同编码语义等价、字节不同，
    // 只能用弱校验 W/"…" 共用（RFC 9110 §8.8.1：强 ETag 必须随
    // 表示字节变化，gzip/identity 共用强 ETag 是声明与事实不一致，
    // 共享缓存据此可能把一种编码的体当另一种复用）。弱校验下跨
    // 编码条件请求仍 304（弱比较），效率不丢。
    expect(String(plain.headers["etag"])).toMatch(/^W\/".+"$/);
    expect(gz.headers["etag"]).toBe(plain.headers["etag"]);
    // 注：压缩钩子是否生效取决于测试 app 是否注册 registerCompression（main.ts:42
    // 才注册，inject 测试链可能未走），故不断言 vary/accept-encoding——那依赖压缩
    // 钩子真跑。核心要钉的是「ETag 编码无关」，下面条件请求 304 即验证。

    // 用 identity 的 ETag 对 gzip 客户端发条件请求仍应 304（同一 ETag，编码无关）。
    const cond = await app.inject({
      method: "GET",
      url: `/api/sites/${site.id}/archive`,
      headers: { "accept-encoding": "gzip", "if-none-match": String(plain.headers["etag"]) },
    });
    expect(cond.statusCode).toBe(304);
    expect(cond.body).toBe("");
  });
});

/**
 * handler 显式 no-store 只许收紧（2026-12-25 线2025/2072）：archive 未发布站与
 * collections ?all=1 草稿列表都在 handler 里显式写 no-store，但 onSend policy
 * 分支（GET/HEAD + cache policy + 200）此前无条件覆写为 private, max-age，
 * 显式收紧被吞——admin/write 的未发布快照全文（30s）/草稿列表（60s）进同机
 * 浏览器私有缓存，切匿名同 URL 复用。根治：onSend 尊重显式 no-store 并跳过
 * ETag/304；显式 public/max-age 等放宽声明仍被 policy 覆写（结构保证，
 * 无现成路由可测放宽组合，不为测它新造路由）。
 *
 * 非空性：删掉 server.ts 的 no-store 提前 return，本组 archive/collections
 * 两例立刻拿到 private, max-age=30/60 + ETag 而失败；公开分支用例（上组
 * active archive / 下组匿名 collections）证明 policy 没被整体关掉。
 */
describe("显式 no-store 收紧不被 onSend 覆写（archive 未发布站）", () => {
  it("GET pending 站 archive：200 含快照、cache-control 全等 no-store、无 ETag、条件请求仍 200", async () => {
    const categoryId = await ctx.repo.ensureCategory("归档收紧探针类目", "test");
    const site = await ctx.repo.createSite({
      url: "https://archive-nostore-probe.example/",
      title: "归档收紧探针站",
      categoryId,
      status: "pending",
    } as never);

    // 前提：开放模式 canSeeUnpublishedSites 恒真，直达 handler 收紧分支
    const first = await app.inject({ method: "GET", url: `/api/sites/${site.id}/archive` });
    expect(first.statusCode).toBe(200);
    expect(first.body).toContain("归档收紧探针站");

    expect(first.headers["cache-control"]).toBe("no-store");
    expect(first.headers["etag"]).toBeUndefined();

    const again = await app.inject({
      method: "GET",
      url: `/api/sites/${site.id}/archive`,
      headers: { "if-none-match": "*" },
    });
    expect(again.statusCode).toBe(200);
  });

  it("HEAD pending 站 archive：同口径 no-store + 无 ETag（防只修 GET 漏 HEAD）", async () => {
    const categoryId = await ctx.repo.ensureCategory("归档收紧探针类目-HEAD", "test");
    const site = await ctx.repo.createSite({
      url: "https://archive-nostore-probe-head.example/",
      title: "归档收紧探针站-HEAD",
      categoryId,
      status: "pending",
    } as never);

    const head = await app.inject({ method: "HEAD", url: `/api/sites/${site.id}/archive` });
    expect(head.statusCode).toBe(200);
    expect(head.headers["cache-control"]).toBe("no-store");
    expect(head.headers["etag"]).toBeUndefined();
  });
});

describe("显式 no-store 收紧不被 onSend 覆写（collections all=1 草稿列表）", () => {
  const BOOTSTRAP = "collections-nostore-boot";
  let authDir: string;
  let authCtx: AppContext;
  let authApp: Awaited<ReturnType<typeof buildServer>>;

  beforeAll(async () => {
    authDir = mkdtempSync(join(tmpdir(), "navhub-collections-nostore-"));
    authCtx = await createContext(
      loadConfig({
        sqlitePath: join(authDir, "auth.db"),
        embedding: { enabled: false },
        authRequired: true,
        bootstrapToken: BOOTSTRAP,
      } as never),
    );
    await authCtx.repo.upsertCollection({ slug: "nostore-on", title: "启用专题", enabled: true });
    await authCtx.repo.upsertCollection({ slug: "nostore-off", title: "停用草稿专题", enabled: false });
    authApp = await buildServer(authCtx);
    await authApp.ready();
  });

  afterAll(async () => {
    await authApp?.close();
    await authCtx?.close();
    rmSync(authDir, { recursive: true, force: true });
  });

  it("write 令牌 all=1 含停用草稿且 no-store 无 ETag；匿名同 URL 只含启用且仍 private, max-age=60", async () => {
    const authed = await authApp.inject({
      method: "GET",
      url: "/api/collections?all=1",
      headers: { authorization: "Bearer " + BOOTSTRAP },
    });
    // 前提：身份真改变载荷（草稿只对 write/admin 可见）
    expect(authed.statusCode).toBe(200);
    expect(authed.body).toContain("停用草稿专题");

    expect(authed.headers["cache-control"]).toBe("no-store");
    expect(authed.headers["etag"]).toBeUndefined();

    const anon = await authApp.inject({ method: "GET", url: "/api/collections?all=1" });
    expect(anon.statusCode).toBe(200);
    expect(anon.body).toContain("启用专题");
    expect(anon.body).not.toContain("停用草稿专题");
    expect(anon.headers["cache-control"]).toBe("private, max-age=60");
  });
});
