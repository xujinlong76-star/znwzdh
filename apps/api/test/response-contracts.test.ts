/**
 * 响应契约的端到端防线。
 *
 * OpenAPI 里的响应体曾经一律写成「通用 object」：文档不说形状，实现改了
 * 也没人知道契约破了。现在形状定义在 @navhub/core 的 rest-responses.ts，
 * 本文件用同一份 zod schema 校验**真实注入响应**——文档、实现、测试三方
 * 只能靠同一份契约说话。
 *
 * 覆盖方式刻意是「跑起来验」而不是「读文档比对」：路由补了必填字段、
 * 改了可空性、把数字降级成字符串，只有真实响应能暴露。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BriefHistoryResponse,
  CATEGORY_CORE_FIELDS,
  CategoryCountsResponse,
  CategoryListResponse,
  CategoryPageResponse,
  CollectionDeleteResponse,
  CollectionDetailResponse,
  CollectionItemMutationResponse,
  CollectionListResponse,
  CollectionPayload,
  CompareResponse,
  ErrorResponse,
  FavoriteCreateResponse,
  FavoriteFolderPayload,
  FavoriteFolderUpdateResponse,
  FavoriteRemovalResponse,
  FavoriteSiteRemovalResponse,
  FavoritesListResponse,
  FavoriteUpdateResponse,
  HealthResponse,
  ImportHealthProbeResponse,
  ImportVaultSyncGetResponse,
  ImportVaultSyncResponse,
  InstalledPluginsResponse,
  LinkHealthOverviewResponse,
  LinkHealthVisibilityResponse,
  MeFavoriteTrashClearResponse,
  MeFavoriteTrashListResponse,
  MeFavoriteTrashPurgeResponse,
  MeFavoriteTrashRestoreBatchResponse,
  MeFavoriteTrashRestoreResponse,
  MeOverviewResponse,
  MeWantedSearchDeleteResponse,
  MeWantedSearchItemResponse,
  MeWantedSearchesListResponse,
  OkResponse,
  PluginInstallResponse,
  PluginListResponse,
  PluginStarResponse,
  PluginTapsResponse,
  PluginUninstallResponse,
  PublicPluginTapsResponse,
  RESPONSE_SCHEMA_BINDINGS,
  RankNewResponse,
  RankTrendingResponse,
  SceneDetailResponse,
  SceneGenerateResponse,
  SceneListResponse,
  SceneSubmissionCreateResponse,
  SEARCH_HIT_CORE_FIELDS,
  SITE_CORE_FIELDS,
  SearchHistoryPageResponse,
  SearchHistoryRecordResponse,
  SearchHotwordsResponse,
  SearchResponse,
  SiteAuditScanResponse,
  SiteListResponse,
  SiteDecisionBatchResponse,
  SitePayload,
  SiteReportCreateResponse,
  SiteReportReviewResponse,
  SiteReportsListResponse,
  TAG_CORE_FIELDS,
  TagListResponse,
} from "@navhub/core";
import type { PluginManifest } from "@navhub/core";
import type { TagWithCount } from "@navhub/store";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { setImportHealthProbeOverride } from "../src/routes/import-health.ts";
import { analyzeCoverage, parseAllowlist } from "../../../scripts/lib/rest-contract-coverage.mjs";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

const CAT_ROOTS = [
  { id: "root-ai", title: "AI 专区" },
  { id: "root-dev", title: "开发专区" },
  { id: "root-life", title: "生活专区" },
];

const CATS = [
  { id: "cat-ai", title: "AI 工具", parentId: "root-ai" },
  { id: "cat-dev", title: "开发运维", parentId: "root-dev" },
  { id: "cat-life", title: "生活服务", parentId: "root-life" },
];

const SITES = [
  { url: "https://github.com/features/copilot", title: "GitHub Copilot", description: "AI 代码补全与编程助手", categoryId: "cat-ai", tags: ["ai", "coding"] },
  { url: "https://cursor.com", title: "Cursor", description: "AI 驱动的代码编辑器", categoryId: "cat-ai", tags: ["ai", "coding"] },
  { url: "https://weather.com.cn", title: "中国天气网", description: "全国天气预报查询", categoryId: "cat-life", tags: ["天气"] },
  { url: "https://npmjs.com", title: "npm", description: "JavaScript 包管理器", categoryId: "cat-dev", tags: ["包管理"] },
  { url: "https://example.com/startup", title: "启动脚本", description: "服务启动脚本编写与运行管理", categoryId: "cat-dev", tags: ["devops"] },
];

// 列表瘦身只针对 site-pack（单条清单约 34KB，24 条曾达 1.16MB），
// 所以契约测试必须用 site-pack 才验得到「默认摘掉 manifest」。
const SITE_PACK_MANIFEST: PluginManifest = {
  manifestVersion: 1,
  kind: "site-pack",
  name: "契约测试网址包",
  description: "响应契约测试用的最小网址包",
  version: "1.0.0",
  tags: ["test"],
  payload: { sites: [{ url: "https://example.org", title: "示例站" }] },
};

// 安装目标刻意用 theme 而不是 site-pack：装 site-pack 会把包内站点导入
// 「未分类」，本文件的站点/类目计数断言全部随之漂移。theme 安装不导入任何数据，
// /api/plugins/installed 的契约照样验得到（version/installedVersion 都在）。
const THEME_MANIFEST: PluginManifest = {
  manifestVersion: 1,
  kind: "theme",
  name: "契约测试主题",
  description: "响应契约测试用的最小主题",
  version: "2.1.0",
  tags: ["test"],
  payload: { accent: "violet" },
};

// /api/me 是身份域路由：开放模式（authRequired=false）下自报头即可信，
// 这里用固定身份，避免用户中心概览随内置演示数据变化而抖动。
const ME_IDENTITY = "contract-user";
const ME_HEADERS = { "x-navhub-user-id": ME_IDENTITY };

// 已装插件用独立身份：装/卸会改变 /api/me 的 counts，混用会让概览断言随用例顺序抖动
const PLUGIN_IDENTITY = "contract-plugin-user";
const ADMIN_TOKEN = "contract-admin-token";
const TAP_URL = "https://example.com/tap.json";
const TAP_STATE = [
  {
    id: "tap-contract",
    name: "契约测试源",
    url: TAP_URL,
    description: "响应契约测试用订阅源",
    enabled: true,
    pluginCount: 0,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
  },
];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-response-contracts-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "contracts.db"),
    // 本文件是开放模式；adminToken 仍配上，保证测试请求的 Bearer 在
    // 两种鉴权模式下都被视作管理端凭据（开放模式忽略，鉴权模式放行）
    adminToken: ADMIN_TOKEN,
    embedding: { model: "Xenova/bge-small-zh-v1.5", endpoint: "https://hf-mirror.com", dtype: "q8", cacheDir: join(dir, "models"), dim: 512, enabled: false },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
    corsOrigins: ["*"],
  });
  ctx = await createContext(config);
  app = await buildServer(ctx);
  await app.ready();

  // 内置迁移会预置 3 个 reg-* 叶；本文件用受控夹具验契约，先清空。
  ctx.db.sqlite!.prepare("DELETE FROM categories").run();
  for (const c of CAT_ROOTS) await ctx.repo.createCategory({ id: c.id, title: c.title });
  for (const c of CATS) await ctx.repo.createCategory({ id: c.id, title: c.title, parentId: c.parentId });
  for (const s of SITES) await ctx.repo.createSite(s);
  // 插件列表要有真实条目才验得到卡片形状（空数组会让契约形同虚设）；
  // 两种 kind 共存还能验到「列表混合 kind 时 summary 依然按各自形状出现」
  const seeded = await ctx.repo.createPlugin({ manifest: SITE_PACK_MANIFEST, source: "seed", status: "published" });
  const themed = await ctx.repo.createPlugin({ manifest: THEME_MANIFEST, source: "seed", status: "published" });
  // 已装清单同理：必须真装一次，「installedVersion 与 version 可能不同」才有被验的机会
  await ctx.repo.installPlugin(themed.slug, PLUGIN_IDENTITY);
  // 搜索历史：一条有结果、一条零结果——零结果是历史管理页「一键清理」的判断依据
  await ctx.repo.recordSearch(ME_IDENTITY, "Cursor", 1);
  await ctx.repo.recordSearch(ME_IDENTITY, "零结果的词", 0);
  // 订阅源：公开面（脱敏）与 admin 面（完整）必须来自同一份数据才算验到差异
  await ctx.repo.setSystemState("plugins:taps", TAP_STATE);
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

/** safeParse 失败时把 issue 打出来，否则只剩一句 true !== false */
function expectContract(schema: { safeParse: (v: unknown) => any }, payload: unknown, label: string): void {
  const parsed = schema.safeParse(payload);
  expect(parsed.success, label + " 不满足响应契约：" + (parsed.success ? "" : JSON.stringify(parsed.error.issues))).toBe(true);
}

/**
 * 写路由的运行时覆盖记账：写绑定的响应形状各不相同（回执/实体/安装结果），
 * 无法像读路由那样用一份基线快照兜住。这里在真实响应校验时登记命中，
 * 文件末尾再核对「每个非读绑定都被跑过」，新增写绑定没补用例会直接红。
 */
const RUNTIME_COVERED = new Set<string>();

function expectRoutedContract(
  key: string,
  schema: { safeParse: (v: unknown) => any },
  payload: unknown,
  label = key,
): void {
  RUNTIME_COVERED.add(key);
  expectContract(schema, payload, label);
}

describe("绑定表与真实路由同源", () => {
  it("每个绑定键都能在注册期路由清单里找到", () => {
    const inventory = new Set(
      app.routeInventory.map((r) => r.method + " " + r.url.replace(/:([A-Za-z0-9_]+)/g, "{$1}")),
    );
    for (const key of Object.keys(RESPONSE_SCHEMA_BINDINGS)) {
      expect(inventory.has(key), "绑定表里的路由不存在：" + key).toBe(true);
    }
  });

  it("每个绑定都进了 openapi.json，且声明的成功状态码都指向组件而不是通用 object", async () => {
    const doc = (await app.inject({ method: "GET", url: "/api/openapi.json" })).json() as {
      paths: Record<string, Record<string, any>>;
      components: { schemas: Record<string, any> };
    };
    for (const [key, binding] of Object.entries(RESPONSE_SCHEMA_BINDINGS)) {
      const [method, path] = key.split(" ");
      const op = doc.paths[path!]?.[method!.toLowerCase()];
      expect(op, "文档缺少端点：" + key).toBeTruthy();
      // 写路由的成功码不都是 200（201 新建、收藏建/改两态并存），
      // 文档必须按绑定声明的每个成功码都挂同一组件，否则生成的客户端只认一半。
      const statuses = Array.isArray(binding.status) ? binding.status : [binding.status ?? "200"];
      if (binding.noContent) {
        // 204 是「成功但无响应体」：文档必须真的没有 content，也不该为它
        // 生成一个空壳组件（gen:rest-contracts 会把它映射成 undefined）。
        for (const status of statuses) {
          expect(op.responses[status], key + " 缺少 " + status + " 响应").toBeTruthy();
          expect(op.responses[status].content, key + " 的 " + status + " 不应有响应体").toBeUndefined();
        }
        expect(doc.components.schemas[binding.name], "无响应体绑定不应生成组件：" + binding.name).toBeUndefined();
        continue;
      }
      for (const status of statuses) {
        const ref = op.responses[status]?.content?.["application/json"]?.schema?.$ref;
        expect(ref, key + " 的 " + status + " 未引用响应契约").toBe("#/components/schemas/" + binding.name);
      }

      const component = doc.components.schemas[binding.name];
      expect(component, "组件缺失：" + binding.name).toBeTruthy();
      // 组件必须是真字段，不是空壳 object
      const shape = component.type === "array" ? component.items : component;
      expect(Object.keys(shape?.properties ?? {}).length, "组件是空壳：" + binding.name).toBeGreaterThan(0);
    }
  });

  it("GET 与 POST /api/search 共用同一个组件（同一处理器的响应不许分叉）", async () => {
    const doc = (await app.inject({ method: "GET", url: "/api/openapi.json" })).json() as {
      paths: Record<string, Record<string, any>>;
    };
    const getRef = doc.paths["/api/search"]!.get.responses["200"].content["application/json"].schema.$ref;
    const postRef = doc.paths["/api/search"]!.post.responses["200"].content["application/json"].schema.$ref;
    expect(postRef).toBe(getRef);
  });

  it("核心字段清单与 schema 同步（清单漏字段时编译期已红，这里再钉运行时）", () => {
    for (const field of SITE_CORE_FIELDS) {
      expect((SitePayload.shape as Record<string, unknown>)[field], "SitePayload 缺少核心字段：" + field).toBeTruthy();
    }
    // 搜索命中的核心字段由 satisfies 在编译期对齐 SearchHit，这里只确认清单非空
    expect(SEARCH_HIT_CORE_FIELDS.length).toBeGreaterThan(0);
  });

  it("类目/标签核心字段清单与 schema 同步", () => {
    const categoryShape = CategoryListResponse.element.shape as Record<string, unknown>;
    for (const field of CATEGORY_CORE_FIELDS) {
      expect(categoryShape[field], "CategoryPayload 缺少核心字段：" + field).toBeTruthy();
    }
    const tagShape = TagListResponse.element.shape as Record<string, unknown>;
    for (const field of TAG_CORE_FIELDS) {
      expect(tagShape[field], "TagPayload 缺少核心字段：" + field).toBeTruthy();
    }
  });

  it("失败分支也能生成：所有 JSON 端点声明统一 ErrorResponse，鉴权端点带 401/403", async () => {
    const doc = (await app.inject({ method: "GET", url: "/api/openapi.json" })).json() as {
      paths: Record<string, Record<string, any>>;
      components: { schemas: Record<string, any> };
    };
    expect(doc.components.schemas.ErrorResponse, "错误信封组件缺失").toBeTruthy();
    const errorRef = "#/components/schemas/ErrorResponse";
    for (const [path, methods] of Object.entries(doc.paths)) {
      for (const [method, op] of Object.entries(methods)) {
        if (method === "head" || method === "options") continue;
        expect(
          op.responses?.["500"]?.content?.["application/json"]?.schema?.$ref,
          method.toUpperCase() + " " + path + " 缺少统一 500 错误契约",
        ).toBe(errorRef);
        if (Array.isArray(op.security) && op.security.length > 0) {
          for (const status of ["401", "403"]) {
            expect(
              op.responses?.[status]?.content?.["application/json"]?.schema?.$ref,
              method.toUpperCase() + " " + path + " 缺少 " + status + " 错误契约",
            ).toBe(errorRef);
          }
        }
      }
    }
  });

  it("真实失败响应满足错误信封（Fastify 兜底 404）", async () => {
    const res = await app.inject({ method: "GET", url: "/api/definitely-not-a-route" });
    expect(res.statusCode).toBe(404);
    const body = res.json();
    expect(typeof body.error).toBe("string");
    expectContract(ErrorResponse, body, "未知路由 404");
  });

  it("标签契约字段与仓储类型 TagWithCount 编译期对齐", () => {
    // TagWithCount 在 @navhub/store（依赖方向 store → core），core 里没法反向 import，
    // 只能在这里钉：清单里写错字段名，这行 satisfies 就会在编译期红。
    const aligned = TAG_CORE_FIELDS satisfies readonly (keyof TagWithCount)[];
    expect(aligned.length).toBeGreaterThan(0);
  });
});

/**
 * 覆盖率棘轮：绑定表只保证「登记了的不漂」，不保证「新路由会登记」。
 * 反向（绑定的路由必须真实存在）已在上一组；这里补另一头——每条读路由都要有契约。
 *
 * 基线为什么落文件而不是写在测试里：未绑定的读路由有 231 条（历史面），
 * 塞进正文等于把 231 行噪音焊死在测试文件里。落 fixtures 后语义不变：
 * **精确快照**（多一条红、少一条也红），任何变化都必须显式改文件——补了绑定
 * 要删行，新增路由要决定「登记契约」还是「进基线并说明理由」。基线只许缩小。
 *
 * 为什么读路由优先：读路由的响应是前端类型生成的输入（HubSite、榜单都从这里来），
 * 漏一条就等于给前端留一个手写类型的口子；写路由的响应形状目前多是一句话回执，
 * 暂不纳入，避免为「{ok:true}」制造无意义的 schema 负担。
 */
const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const bindingKeyOf = (route: { method: string; url: string }): string =>
  route.method.toUpperCase() + " " + route.url.replace(/:([A-Za-z0-9_]+)/g, "{$1}");

const UNBOUND_FIXTURE = "test/fixtures/unbound-read-routes.txt";

function readUnboundBaseline(): string[] {
  const text = readFileSync(new URL("./fixtures/unbound-read-routes.txt", import.meta.url), "utf8");
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

describe("契约覆盖率棘轮", () => {
  it("每条读路由都必须登记响应契约（未登记的与基线精确一致，只许缩小）", () => {
    const unbound = app.routeInventory
      .filter((route) => READ_METHODS.has(route.method.toUpperCase()))
      .map(bindingKeyOf)
      .filter((key) => !(key in RESPONSE_SCHEMA_BINDINGS))
      .sort();
    expect(
      unbound,
      "读路由与契约基线不一致。" +
        "新增读路由 → 在 packages/core/src/rest-responses.ts 加 schema 与绑定，" +
        "再跑 node scripts/generate-rest-contract-types.mjs；" +
        "确属无需契约（如 openapi.json 自身）→ 把键加进 " + UNBOUND_FIXTURE + " 并在提交说明理由。" +
        "补了绑定的路由 → 必须从基线删除（基线只许缩小）",
    ).toEqual(readUnboundBaseline().sort());
  });

  it("契约基线不陈旧：每条都仍是真实存在、仍未登记的读路由", () => {
    const reads = new Map(app.routeInventory.filter((r) => READ_METHODS.has(r.method.toUpperCase())).map((r) => [bindingKeyOf(r), r]));
    for (const key of readUnboundBaseline()) {
      expect(reads.has(key), "基线里的读路由不存在了（改名/删除）：" + key).toBe(true);
      expect(key in RESPONSE_SCHEMA_BINDINGS, "该读路由已登记契约，请从 " + UNBOUND_FIXTURE + " 删除：" + key).toBe(false);
    }
  });
});

describe("真实响应满足契约", () => {
  it("GET /api/health", async () => {
    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expectContract(HealthResponse, body, "GET /api/health");
    expect(body.stats.sites).toBe(5);
    expect(body.capabilities.semantic).toBe(false);
  });

  it("GET /api/sites", async () => {
    const res = await app.inject({ method: "GET", url: "/api/sites" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Array.isArray(body)).toBe(true);
    expect(body.length).toBe(5);
    expectContract(SiteListResponse, body, "GET /api/sites");
  });

  it("GET /api/search", async () => {
    const res = await app.inject({ method: "GET", url: "/api/search?q=Cursor" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expectContract(SearchResponse, body, "GET /api/search");
    expect(body.hits.length).toBeGreaterThan(0);
    // 命中上必须挂站点详情（前端直接渲染 hit.site 的标题/图标）
    expect(body.hits[0].site?.id).toBeTruthy();
    expect("items" in body).toBe(false); // items 重复别名已删，只下发 hits
  });

  it("POST /api/search", async () => {
    const res = await app.inject({ method: "POST", url: "/api/search", payload: { q: "Cursor" } });
    expect(res.statusCode).toBe(200);
    expectRoutedContract("POST /api/search", SearchResponse, res.json());
  });

  it("GET /api/search/hotwords：热词 chips 数据源满足契约", async () => {
    // suggestableTopQueries 的形状闸要求 ≥2 身份 / ≥2 行：三个身份各记一次
    //（与 apps/api/test/search-hotwords.test.ts 同口径）。
    for (const identity of ["contract-hotwords-a", "contract-hotwords-b", "contract-hotwords-c"]) {
      await ctx.repo.recordEvent("search", { query: "契约热词", identity });
    }
    const res = await app.inject({ method: "GET", url: "/api/search/hotwords" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expectContract(SearchHotwordsResponse, body, "GET /api/search/hotwords");
    expect(body.hotwords).toContain("契约热词");
    expect(body.hotwords.length).toBeLessThanOrEqual(8);
    // 正常返回不带降级标记（读失败时才出现 suggestionsDegraded: true）
    expect(body.suggestionsDegraded).toBeUndefined();
  });

  it("站点纠错上报→复核列表→流转：三条路由的真实响应都满足契约（升级第 10 条）", async () => {
    const sites = (await app.inject({ method: "GET", url: "/api/sites" })).json() as Array<{ id: string; title: string }>;
    const site = sites.find((s) => s.title === "Cursor");
    if (!site) throw new Error("seed site Cursor missing");
    const created = await app.inject({
      method: "POST",
      url: `/api/sites/${site.id}/reports`,
      payload: { kinds: ["dead-link"], detail: "点开首页是 404，换了浏览器也一样。", source: "site-detail" },
    });
    expect(created.statusCode).toBe(201);
    expectRoutedContract("POST /api/sites/{id}/reports", SiteReportCreateResponse, created.json());
    const reportId = (created.json() as { id: string }).id;

    const list = await app.inject({
      method: "GET",
      url: "/api/admin/site-reports",
      headers: { authorization: "Bearer " + ADMIN_TOKEN },
    });
    expect(list.statusCode).toBe(200);
    const listBody = list.json() as { items: Array<{ id: string; siteId: string; status: string }>; total: number };
    expect(listBody.total).toBe(1);
    const item = listBody.items[0];
    if (!item) throw new Error("created report missing from admin list");
    expect(item.id).toBe(reportId);
    expect(item.siteId).toBe(site.id);
    expect(item.status).toBe("open");
    expectRoutedContract("GET /api/admin/site-reports", SiteReportsListResponse, list.json());

    const reviewed = await app.inject({
      method: "PATCH",
      url: `/api/admin/site-reports/${reportId}`,
      headers: { authorization: "Bearer " + ADMIN_TOKEN },
      payload: { status: "in_progress" },
    });
    expect(reviewed.statusCode).toBe(200);
    expectRoutedContract("PATCH /api/admin/site-reports/{id}", SiteReportReviewResponse, reviewed.json());
    expect((reviewed.json() as { status: string }).status).toBe("in_progress");
  });

  it("GET /api/categories", async () => {
    const res = await app.inject({ method: "GET", url: "/api/categories" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expectContract(CategoryListResponse, body, "GET /api/categories");
    expect(body.length).toBe(CAT_ROOTS.length + CATS.length);
    const root = body.find((c: { id: string }) => c.id === "root-ai");
    // 根节点父级必须是 null 而不是缺字段：前端拿 parentId 判层级
    expect(root.parentId).toBeNull();
    expect(root.anchor).toBe("root-ai");
  });

  it("GET /api/categories/page", async () => {
    const res = await app.inject({ method: "GET", url: "/api/categories/page?limit=2&offset=0" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expectContract(CategoryPageResponse, body, "GET /api/categories/page");
    expect(body.items.length).toBe(2);
    expect(body.total).toBe(CAT_ROOTS.length + CATS.length);
    expect(body.limit).toBe(2);
    expect(body.offset).toBe(0);
  });

  it("GET /api/categories/page?parentId=null 只回根", async () => {
    const res = await app.inject({ method: "GET", url: "/api/categories/page?parentId=null" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expectContract(CategoryPageResponse, body, "GET /api/categories/page?parentId=null");
    expect(body.items.map((c: { id: string }) => c.id).sort()).toEqual(CAT_ROOTS.map((c) => c.id).sort());
  });

  it("GET /api/categories/counts", async () => {
    const res = await app.inject({ method: "GET", url: "/api/categories/counts" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expectContract(CategoryCountsResponse, body, "GET /api/categories/counts");
    const byId = new Map(body.counts.map((c: { categoryId: string; sites: number }) => [c.categoryId, c.sites]));
    expect(byId.get("cat-ai")).toBe(2);
    // 只有存活站点计入；空类目不出现（而不是出现一条 0）
    expect(byId.has("root-ai")).toBe(false);
  });

  it("GET /api/tags", async () => {
    const res = await app.inject({ method: "GET", url: "/api/tags" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expectContract(TagListResponse, body, "GET /api/tags");
    const ai = body.find((t: { name: string }) => t.name === "ai");
    expect(ai.count).toBe(2);
    expect(Array.isArray(ai.aliases)).toBe(true);
  });

  it("GET /api/rank/trending", async () => {
    const res = await app.inject({ method: "GET", url: "/api/rank/trending?limit=5" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expectContract(RankTrendingResponse, body, "GET /api/rank/trending");
    expect(body.hits.length).toBe(SITES.length);
    // 热度分量是 tooltip 的「为什么排在这儿」，必须齐全
    expect(Object.keys(body.hits[0].trend).sort()).toEqual(["lastVisitedAt", "trendScore", "visits"]);
    expect(body.hits[0].site.id).toBeTruthy();
  });

  it("GET /api/rank/trending：无重算事件时 recomputedAt 为 null（不编造时间）", async () => {
    ctx.db.sqlite!.prepare("DELETE FROM events WHERE kind = 'recompute_rank'").run();
    const res = await app.inject({ method: "GET", url: "/api/rank/trending?limit=5" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expectContract(RankTrendingResponse, body, "GET /api/rank/trending");
    expect(body.recomputedAt).toBeNull();
  });

  it("GET /api/rank/trending：有重算事件时 recomputedAt 为事件时刻", async () => {
    const before = Date.now();
    await ctx.repo.recordEvent("recompute_rank", { meta: { sites: SITES.length } });
    const res = await app.inject({ method: "GET", url: "/api/rank/trending?limit=5" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expectContract(RankTrendingResponse, body, "GET /api/rank/trending");
    expect(typeof body.recomputedAt).toBe("number");
    expect(body.recomputedAt).toBeGreaterThanOrEqual(before);
    expect(body.recomputedAt).toBeLessThanOrEqual(Date.now());
  });

  it("GET /api/rank/new", async () => {
    const res = await app.inject({ method: "GET", url: "/api/rank/new?limit=5" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expectContract(RankNewResponse, body, "GET /api/rank/new");
    expect(body.hits.length).toBe(SITES.length);
  });

  it("GET /api/scenes：索引计数按真实召回，total 与清单等长", async () => {
    const res = await app.inject({ method: "GET", url: "/api/scenes" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expectContract(SceneListResponse, body, "GET /api/scenes");
    expect(body.total).toBe(body.scenes.length);
    expect(body.total).toBeGreaterThan(0);
    // stepLabels 是定义顺序的流程预览：与 stepCount 必须等长，不能靠召回结果凑
    for (const scene of body.scenes) {
      expect(scene.stepLabels.length).toBe(scene.stepCount);
    }
  });

  it("GET /api/scenes/{id}：详情步骤与未知 id 的 404 包络", async () => {
    const res = await app.inject({ method: "GET", url: "/api/scenes/make-ppt" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expectContract(SceneDetailResponse, body, "GET /api/scenes/{id}");
    expect(body.scene.id).toBe("make-ppt");
    // siteCount 是全部步骤去重后的真实站点数：不得大于各步站点数之和
    const stepSites = (body.scene.steps as Array<{ sites: unknown[] }>).reduce((n, s) => n + s.sites.length, 0);
    expect(body.scene.siteCount).toBeLessThanOrEqual(stepSites);

    const missing = await app.inject({ method: "GET", url: "/api/scenes/definitely-not-a-scene" });
    expect(missing.statusCode).toBe(404);
    expectContract(ErrorResponse, missing.json(), "GET /api/scenes/{id} 404");
  });

  it("GET /api/brief/history：历史时间线真实响应满足契约（W315 漏登记补绑）", async () => {
    // 种子一份带完整 payload 的历史简报，校验快照摘要段原样下发且形状合契约
    await ctx.repo.upsertDailyBrief({
      date: "2026-11-30",
      generatedAt: Date.parse("2026-11-30T00:00:00Z"),
      opening: "契约种子开场白",
      openingMode: "template",
      payload: JSON.stringify({
        date: "2026-11-30",
        hotPicks: [{
          source: "weibo", sourceName: "微博", fetchedAt: 1,
          title: "契约热点", url: "https://h.test", rank: 1,
          hotValue: null, hotLabel: null,
        }],
        newSitesScope: "today",
        newSites: [{
          id: "seed-1", title: "契约新站", url: "https://n.test",
          description: null, createdAt: 1, addedOn: "2026-11-30",
        }],
      }),
    });
    const res = await app.inject({ method: "GET", url: "/api/brief/history" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expectContract(BriefHistoryResponse, body, "GET /api/brief/history");
    const seeded = (body.days as Array<{ date: string }>).find((d) => d.date === "2026-11-30");
    expect(seeded).toBeDefined();
    // 变异证伪：days 项丢 openingMode / hasMore 降级成字符串都必须被契约拒绝
    const day0 = body.days[0];
    const { openingMode: _dropped, ...withoutMode } = day0;
    expect(BriefHistoryResponse.safeParse({ ...body, days: [withoutMode] }).success).toBe(false);
    expect(BriefHistoryResponse.safeParse({ ...body, hasMore: "false" }).success).toBe(false);
  });

  it("GET /api/plugins：列表带 summary、默认不带 manifest", async () => {
    const res = await app.inject({ method: "GET", url: "/api/plugins" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expectContract(PluginListResponse, body, "GET /api/plugins");
    expect(body.total).toBe(2);
    expect(body.items.length).toBe(2);
    // 列表里混着两种 kind：按 kind 取 site-pack，而不是依赖排序
    const item = body.items.find((p: { kind: string }) => p.kind === "site-pack");
    expect(item).toBeTruthy();
    expect(item.slug).toBeTruthy();
    expect(item.summary.kind).toBe("site-pack");
    expect(item.summary.siteCount).toBe(1);
    // 列表瘦身是刻意设计：site-pack 的 manifest 只在 ?manifest=1 时回来
    expect(item.manifest).toBeUndefined();
    // 内部归属串不能出现在公共响应里
    expect(item.ownerIdentity).toBeUndefined();
  });

  it("GET /api/plugins?manifest=1 才带完整清单", async () => {
    const res = await app.inject({ method: "GET", url: "/api/plugins?manifest=1" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expectContract(PluginListResponse, body, "GET /api/plugins?manifest=1");
    const item = body.items.find((p: { kind: string }) => p.kind === "site-pack");
    expect(item.manifest).toBeTruthy();
  });

  it("GET /api/plugins/installed：已装清单带 installedVersion", async () => {
    const res = await app.inject({ method: "GET", url: "/api/plugins/installed", headers: { "x-navhub-user-id": PLUGIN_IDENTITY } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expectContract(InstalledPluginsResponse, body, "GET /api/plugins/installed");
    expect(body.total).toBe(1);
    // 装了 1.0、市场已达 2.0 时前端靠这两个字段提示升级——必须都在
    expect(body.items[0].installedVersion).toBeTruthy();
    expect(body.items[0].version).toBeTruthy();
    expect(body.items[0].kind).toBe("theme");
  });

  it("GET /api/plugins/taps/public：公开面不带订阅源 url（凭据不外发）", async () => {
    const res = await app.inject({ method: "GET", url: "/api/plugins/taps/public" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expectContract(PublicPluginTapsResponse, body, "GET /api/plugins/taps/public");
    expect(body.items.length).toBe(1);
    expect(body.items[0].url, "公开面泄露了订阅源地址").toBeUndefined();
    // 精选源口径（2026-11-10 审计）：原写死外链实测全 404 已摘除，featuredTaps
    // 允许为空数组；只锁契约（数组 + 条目字段），不再要求必须有精选源。
    expect(Array.isArray(body.featuredTaps)).toBe(true);
    for (const tap of body.featuredTaps) {
      expect(typeof tap.id).toBe("string");
      expect(typeof tap.name).toBe("string");
    }
  });

  it("GET /api/plugins/taps：管理面带完整源（含 url）", async () => {
    // 本文件跑在开放模式（authRequired=false），admin 面的 401/403 语义由
    // auth.test.ts 在鉴权模式下覆盖；这里只验形状与「完整源」的数据口径。
    const res = await app.inject({ method: "GET", url: "/api/plugins/taps", headers: { authorization: "Bearer " + ADMIN_TOKEN } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expectContract(PluginTapsResponse, body, "GET /api/plugins/taps");
    expect(body.items[0].url).toBe(TAP_URL);
    expect(body.items[0].enabled).toBe(true);
    // 精选源口径（2026-11-10 审计）：原写死外链实测全 404 已摘除，featuredTaps
    // 允许为空数组；只锁契约（数组 + 条目字段），不再要求必须有精选源。
    expect(Array.isArray(body.featuredTaps)).toBe(true);
    for (const tap of body.featuredTaps) {
      expect(typeof tap.id).toBe("string");
      expect(typeof tap.name).toBe("string");
    }
  });

  it("GET /api/sites/{id}：单站详情与列表同形", async () => {
    const id = (await app.inject({ method: "GET", url: "/api/sites" })).json()[0].id as string;
    const res = await app.inject({ method: "GET", url: "/api/sites/" + encodeURIComponent(id) });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expectContract(SitePayload, body, "GET /api/sites/{id}");
    expect(body.id).toBe(id);
    expect(Array.isArray(body.tags)).toBe(true);
  });

  it("GET /api/search-history：键集分页壳 + 零结果记录可辨识", async () => {
    const res = await app.inject({ method: "GET", url: "/api/search-history?limit=10", headers: ME_HEADERS });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expectContract(SearchHistoryPageResponse, body, "GET /api/search-history");
    expect(body.items.length).toBe(2);
    expect(body.items.some((i: { resultCount: number }) => i.resultCount === 0)).toBe(true);
    expect(body.hasMore).toBe(false);
    // nextOffset 由服务端算好：前端拿它翻页，不该自己拿 limit 推
    expect(body.nextOffset).toBe(body.items.length);
  });

  it("GET /api/search-history 未带身份：空壳而不是 500", async () => {
    const res = await app.inject({ method: "GET", url: "/api/search-history" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expectContract(SearchHistoryPageResponse, body, "GET /api/search-history（匿名）");
    expect(body.items).toEqual([]);
    expect(body.nextOffset).toBe(0);
  });

  it("GET /api/me：概览与设置一次取回", async () => {
    const res = await app.inject({ method: "GET", url: "/api/me", headers: ME_HEADERS });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expectContract(MeOverviewResponse, body, "GET /api/me");
    expect(body.identity).toBe(ME_IDENTITY);
    // 未绑定登录账号的匿名身份是合法身份：概览照常返回，user 为 null
    expect(body.user).toBeNull();
    expect(body.counts.favorites).toBe(0);
    // 设置缺省即「开启 + 默认体验」：每个字段恒有值，不是可选
    expect(body.settings.defaultSearchEngine).toBe("internal");
    expect(body.settings.historyRetentionDays).toBe(180);
  });

  it("GET /api/compare：两站对照行满足 CompareResponse 契约", async () => {
    // 独立身份：收藏两站只为验对照形状，不碰 ME_IDENTITY 的 counts.favorites 断言
    const compareHeaders = { "x-navhub-user-id": "contract-compare-user" };
    const sites = (await app.inject({ method: "GET", url: "/api/sites" })).json();
    expect(sites.length).toBeGreaterThanOrEqual(2);
    const [a, b] = sites;
    for (const site of [a, b]) {
      const fav = await app.inject({ method: "POST", url: "/api/favorites", headers: compareHeaders, payload: { siteId: site.id } });
      expect(fav.statusCode).toBe(201);
    }
    const res = await app.inject({ method: "GET", url: `/api/compare?siteIds=${a.id},${b.id}`, headers: compareHeaders });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expectContract(CompareResponse, body, "GET /api/compare");
    // 顺序与请求一致，六维齐全：每格都有 value/source/verified/verifiedAt
    expect(body.items.map((i: { siteId: string }) => i.siteId)).toEqual([a.id, b.id]);
    for (const item of body.items) {
      for (const key of ["pricing", "platform", "form", "maintenance", "note", "migration"] as const) {
        expect(item[key].source).toBeTruthy();
        expect(typeof item[key].verified).toBe("boolean");
        expect("verifiedAt" in item[key]).toBe(true);
      }
    }
  });
});

describe("契约不是空转（负控：手工漂移必须被拒）", () => {
  it("health：ok 降级 / 统计字段类型漂移都会被拒", async () => {
    const body = (await app.inject({ method: "GET", url: "/api/health" })).json();
    expect(HealthResponse.safeParse({ ...body, ok: false }).success).toBe(false);
    expect(HealthResponse.safeParse({ ...body, stats: { ...body.stats, sites: "5" } }).success).toBe(false);
  });

  it("sites：状态枚举外的新值 / tags 变成字符串都会被拒", async () => {
    const one = (await app.inject({ method: "GET", url: "/api/sites" })).json()[0];
    expect(SiteListResponse.safeParse([{ ...one, status: "retired" }]).success).toBe(false);
    expect(SiteListResponse.safeParse([{ ...one, tags: "ai" }]).success).toBe(false);
  });

  it("search：命中分数从数字降级成字符串会被拒", async () => {
    const body = (await app.inject({ method: "GET", url: "/api/search?q=Cursor" })).json();
    const drifted = body.hits.map((h: Record<string, unknown>) => ({ ...h, score: String(h.score) }));
    expect(SearchResponse.safeParse({ ...body, hits: drifted }).success).toBe(false);
  });

  it("categories：parentId 从 null 漂成缺字段、sort 降级成字符串都会被拒", async () => {
    const body = (await app.inject({ method: "GET", url: "/api/categories" })).json();
    const [first] = body;
    const { parentId: _drop, ...withoutParent } = first;
    expect(CategoryListResponse.safeParse([withoutParent]).success).toBe(false);
    expect(CategoryListResponse.safeParse([{ ...first, sort: String(first.sort) }]).success).toBe(false);
  });

  it("categories/page：分页壳缺 total 或 items 漂成单对象都会被拒", async () => {
    const body = (await app.inject({ method: "GET", url: "/api/categories/page?limit=1" })).json();
    const { total: _drop, ...noTotal } = body;
    expect(CategoryPageResponse.safeParse(noTotal).success).toBe(false);
    expect(CategoryPageResponse.safeParse({ ...body, items: body.items[0] }).success).toBe(false);
  });

  it("tags：count 降级成字符串、aliases 变成字符串都会被拒", async () => {
    const body = (await app.inject({ method: "GET", url: "/api/tags" })).json();
    const first = body[0];
    expect(TagListResponse.safeParse([{ ...first, count: String(first.count) }]).success).toBe(false);
    expect(TagListResponse.safeParse([{ ...first, aliases: "ai" }]).success).toBe(false);
  });

  it("rank/trending：trend 少一个分量、visits 降级都会被拒", async () => {
    const body = (await app.inject({ method: "GET", url: "/api/rank/trending?limit=1" })).json();
    const hit = body.hits[0];
    const { trendScore: _drop, ...partialTrend } = hit.trend;
    expect(RankTrendingResponse.safeParse({ hits: [{ ...hit, trend: partialTrend }] }).success).toBe(false);
    expect(
      RankTrendingResponse.safeParse({ hits: [{ ...hit, trend: { ...hit.trend, visits: "0" } }] }).success,
    ).toBe(false);
  });

  it("plugins：summary 缺失或 total 降级成字符串都会被拒", async () => {
    const body = (await app.inject({ method: "GET", url: "/api/plugins" })).json();
    const { summary: _drop, ...noSummary } = body.items[0];
    expect(PluginListResponse.safeParse({ ...body, items: [noSummary] }).success).toBe(false);
    expect(PluginListResponse.safeParse({ ...body, total: String(body.total) }).success).toBe(false);
  });

  it("me：计数降级、设置枚举漂移、settings 整块缺失都会被拒", async () => {
    const body = (await app.inject({ method: "GET", url: "/api/me", headers: ME_HEADERS })).json();
    expect(MeOverviewResponse.safeParse({ ...body, counts: { ...body.counts, favorites: "0" } }).success).toBe(false);
    expect(
      MeOverviewResponse.safeParse({ ...body, settings: { ...body.settings, defaultSearchEngine: "yahoo" } }).success,
    ).toBe(false);
    expect(
      MeOverviewResponse.safeParse({ ...body, settings: { ...body.settings, defaultSearchEngine: "baidu" } }).success,
    ).toBe(true);
    expect(
      MeOverviewResponse.safeParse({ ...body, settings: { ...body.settings, defaultSearchEngine: "sogou" } }).success,
    ).toBe(true);
    const { settings: _drop, ...noSettings } = body;
    expect(MeOverviewResponse.safeParse(noSettings).success).toBe(false);
  });

  it("search-history：resultCount 降级成字符串会被拒", async () => {
    const body = (await app.inject({ method: "GET", url: "/api/search-history", headers: ME_HEADERS })).json();
    const drifted = body.items.map((i: Record<string, unknown>) => ({ ...i, resultCount: String(i.resultCount) }));
    expect(SearchHistoryPageResponse.safeParse({ ...body, items: drifted }).success).toBe(false);
  });

  it("taps：公开面缺 lastSyncedAt、admin 面缺 enabled 都会被拒", async () => {
    const pub = (await app.inject({ method: "GET", url: "/api/plugins/taps/public" })).json();
    const noSync = pub.items.map(({ lastSyncedAt: _drop, ...rest }: Record<string, unknown>) => rest);
    expect(PublicPluginTapsResponse.safeParse({ ...pub, items: noSync }).success).toBe(false);
    const admin = (await app.inject({ method: "GET", url: "/api/plugins/taps", headers: { authorization: "Bearer " + ADMIN_TOKEN } })).json();
    const noEnabled = admin.items.map(({ enabled: _drop, ...rest }: Record<string, unknown>) => rest);
    expect(PluginTapsResponse.safeParse({ ...admin, items: noEnabled }).success).toBe(false);
  });

  it("installed：kind 越界会被拒", async () => {
    const body = (await app.inject({ method: "GET", url: "/api/plugins/installed", headers: { "x-navhub-user-id": PLUGIN_IDENTITY } })).json();
    expect(InstalledPluginsResponse.safeParse({ ...body, items: [{ ...body.items[0], kind: "mystery" }] }).success).toBe(false);
  });
});

/**
 * 写路由真实响应。
 *
 * 必须放在读路由与负控之后：本组会建站点、装插件、写收藏与专题，
 * health / sites / me 那些「初始数据量」断言若在其后就会随写入漂移。
 */
describe("写路由真实响应满足契约（状态码 + 形状）", () => {
  const WRITE_IDENTITY = "contract-write-user";
  const WRITE_HEADERS = { "x-navhub-user-id": WRITE_IDENTITY };
  const ADMIN_HEADERS = { authorization: "Bearer " + ADMIN_TOKEN };
  let writeSiteId = "";

  it("POST /api/import/health-probe：注入假探活跑真实响应，死链/反爬/私密跳过都满足契约", async () => {
    // 假探活只覆盖三档：200 正常、404 死链；私密 URL 由端点隐私门拦截，假探活收不到它。
    setImportHealthProbeOverride(async (url) => {
      if (url.includes("gone")) {
        return { grade: "dead", ok: false, status: 404, latencyMs: 90, reason: "HTTP 404：页面不存在或已下线", checkedAt: 1_792_581_464_978 };
      }
      return { grade: "verified", ok: true, status: 200, latencyMs: 120, reason: "内容检测通过", checkedAt: 1_792_581_464_978 };
    });
    try {
      const res = await app.inject({
        method: "POST",
        url: "/api/import/health-probe",
        payload: {
          items: [
            { id: "bm-ok", url: "https://ok.example/" },
            { id: "bm-gone", url: "https://gone.example/" },
            { id: "bm-private", url: "http://192.168.1.10:8080/admin?token=xxx" },
          ],
        },
      });
      expect(res.statusCode).toBe(200);
      expectRoutedContract("POST /api/import/health-probe", ImportHealthProbeResponse, res.json());
      const body = res.json() as {
        results: Array<{ id: string; state: string; checkedAt: number | null }>;
        summary: { accessible: number; dead: number; unchecked: number; privateSkipped: number };
      };
      expect(body.results.map((r) => r.state)).toEqual(["accessible", "dead", "unchecked"]);
      expect(body.summary).toMatchObject({ accessible: 1, dead: 1, unchecked: 1, privateSkipped: 1 });
      expect(body.results[2]!.checkedAt).toBeNull();
    } finally {
      setImportHealthProbeOverride(null);
    }
  });

  it("POST /api/sites（201）与 PATCH /api/sites/{id}（200）共用 SitePayload", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/sites",
      headers: ADMIN_HEADERS,
      payload: { url: "https://write-contract.example.com", title: "写契约站点", categoryId: "cat-ai", tags: ["契约"] },
    });
    expect(created.statusCode).toBe(201);
    const site = created.json();
    expectRoutedContract("POST /api/sites", SitePayload, site);
    expect(site.id).toBeTruthy();
    writeSiteId = site.id;

    const patched = await app.inject({
      method: "PATCH",
      url: "/api/sites/" + encodeURIComponent(writeSiteId),
      headers: ADMIN_HEADERS,
      payload: { title: "写契约站点（改）", description: "写路由响应契约用例" },
    });
    expect(patched.statusCode).toBe(200);
    const updated = patched.json();
    expectRoutedContract("PATCH /api/sites/{id}", SitePayload, updated);
    expect(updated.title).toBe("写契约站点（改）");

    const batch = await app.inject({
      method: "POST",
      url: "/api/sites/decision-batch",
      payload: { ids: [writeSiteId, "不存在的站点-id"] },
    });
    expect(batch.statusCode).toBe(200);
    expectRoutedContract("POST /api/sites/decision-batch", SiteDecisionBatchResponse, batch.json());
    // 不可见/不存在的 id 不出现在 signals 里，不泄露存在性
    expect(Object.keys(batch.json().signals)).toEqual([writeSiteId]);
  });

  it("POST /api/search-history：只记历史、不跑检索", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/search-history",
      headers: WRITE_HEADERS,
      payload: { q: "契约探针", resultCount: 3 },
    });
    expect(res.statusCode).toBe(200);
    expectRoutedContract("POST /api/search-history", SearchHistoryRecordResponse, res.json());
    // 同一查询 5 分钟内去重：再记一次只刷新，不新增行。
    const again = await app.inject({
      method: "POST",
      url: "/api/search-history",
      headers: WRITE_HEADERS,
      payload: { q: "契约探针", resultCount: 7 },
    });
    expect(again.json()).toEqual({ ok: true, recorded: true });
    const list = (await app.inject({ method: "GET", url: "/api/search-history", headers: WRITE_HEADERS })).json();
    const rows = list.items.filter((i: { query: string }) => i.query === "契约探针");
    expect(rows.length).toBe(1);
    expect(rows[0].resultCount).toBe(7);
  });

  it("POST /api/scenes/generate：临时 detail 标 generated，mode/degraded 如实", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/scenes/generate",
      payload: { query: "给宠物照片做成海报" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expectRoutedContract("POST /api/scenes/generate", SceneGenerateResponse, body);
    expect(body.scene.generated).toBe(true);
  });

  it("POST /api/scenes/submissions（201）：投稿落库回执 + xp", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/scenes/submissions",
      headers: WRITE_HEADERS,
      payload: { title: "契约投稿场景", description: "响应契约用例", steps: ["找素材", "做海报"] },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expectRoutedContract("POST /api/scenes/submissions", SceneSubmissionCreateResponse, body);
    expect(body.submission.status).toBe("pending");
    expect(body.xp.awarded).toBe(200);
  });

  it("POST /api/vault/import-sync：导入 E2EE 信封同步成功回执满足契约", async () => {
    // 与追剧/收藏同步不同：本文件直接跑真实响应，所以不进豁免清单。
    // 完整行为（409 快照/墓碑/上限）由 vault-import-sync.test.ts 覆盖，
    // 这里只锁成功回执与 ImportVaultSyncResponse 契约一致。
    const res = await app.inject({
      method: "POST",
      url: "/api/vault/import-sync",
      headers: { "x-navhub-anon-id": "contract-import-vault-user" },
      payload: {
        envelope: {
          version: 2,
          cipherTextBase64: "QUJD",
          ivHex: "00112233445566778899aabb",
          itemCount: 3,
          updatedAt: 1700000000000,
          dekAlg: "AES-256-GCM",
          kdf: { name: "PBKDF2", hash: "SHA-256", iterations: 600000 },
          wrappedDek: {
            password: { saltHex: "00112233445566778899aabbccddeeff", ivHex: "00112233445566778899aabb", cipherTextBase64: "QUJD" },
            recovery: { saltHex: "ffeeddccbbaa99887766554433221100", ivHex: "00112233445566778899aabb", cipherTextBase64: "REVG" },
          },
        },
        expectedRevision: 0,
      },
    });
    expect(res.statusCode).toBe(200);
    expectRoutedContract("POST /api/vault/import-sync", ImportVaultSyncResponse, res.json());
    expect(res.json()).toMatchObject({ ok: true, revision: 1, envelopeVersion: 2 });
  });

  it("GET /api/vault/import-sync：拉取当前导入信封成功回执满足契约", async () => {
    // 先 POST 一份真实信封，再 GET 拉取：只锁成功回执与
    // ImportVaultSyncGetResponse 契约一致；无信封/墓碑 404 由
    // vault-import-sync.test.ts 的三态测试覆盖。
    const headers = { "x-navhub-anon-id": "contract-import-vault-get-user" };
    const saved = await app.inject({
      method: "POST",
      url: "/api/vault/import-sync",
      headers,
      payload: {
        envelope: {
          version: 2,
          cipherTextBase64: "QUJD",
          ivHex: "00112233445566778899aabb",
          itemCount: 3,
          updatedAt: 1700000000000,
          dekAlg: "AES-256-GCM",
          kdf: { name: "PBKDF2", hash: "SHA-256", iterations: 600000 },
          wrappedDek: {
            password: { saltHex: "00112233445566778899aabbccddeeff", ivHex: "00112233445566778899aabb", cipherTextBase64: "QUJD" },
            recovery: { saltHex: "ffeeddccbbaa99887766554433221100", ivHex: "00112233445566778899aabb", cipherTextBase64: "REVG" },
          },
        },
        expectedRevision: 0,
      },
    });
    expect(saved.statusCode).toBe(200);
    const res = await app.inject({ method: "GET", url: "/api/vault/import-sync", headers });
    expect(res.statusCode).toBe(200);
    expectRoutedContract("GET /api/vault/import-sync", ImportVaultSyncGetResponse, res.json());
    expect(res.json()).toMatchObject({ ok: true, revision: 1, envelopeVersion: 2 });
    expect(res.json().envelope).toMatchObject({ version: 2, itemCount: 3 });

  });

  it("插件安装（POST）与卸载（DELETE 别名 / POST）以及星标", async () => {
    const list = (await app.inject({ method: "GET", url: "/api/plugins" })).json();
    const theme = list.items.find((p: { kind: string }) => p.kind === "theme");
    expect(theme, "种子主题插件丢失，写路由用例无法定位 slug").toBeTruthy();
    const slug = encodeURIComponent(theme.slug as string);

    const installed = await app.inject({ method: "POST", url: "/api/plugins/" + slug + "/install", headers: WRITE_HEADERS, payload: {} });
    expect(installed.statusCode).toBe(200);
    const installBody = installed.json();
    expectRoutedContract("POST /api/plugins/{slug}/install", PluginInstallResponse, installBody);
    expect(installBody.ok).toBe(true);
    expect(installBody.alreadyInstalled).toBe(false);
    // theme 不导入站点：这条断言同时钉住「安装结果里 applied 恒为完整对象」
    expect(installBody.applied.sitesAdded).toBe(0);

    const uninstalled = await app.inject({ method: "DELETE", url: "/api/plugins/" + slug + "/install", headers: WRITE_HEADERS });
    expect(uninstalled.statusCode).toBe(200);
    const uninstallBody = uninstalled.json();
    expectRoutedContract("DELETE /api/plugins/{slug}/install", PluginUninstallResponse, uninstallBody);
    expect(uninstallBody.removed).toBe(true);
    expect(uninstallBody.sitesRemoved).toBe(0);
    expect(uninstallBody.categoriesRemoved).toBe(0);

    // 再装一次，覆盖 POST /uninstall 这个兼容别名
    const reinstalled = await app.inject({ method: "POST", url: "/api/plugins/" + slug + "/install", headers: WRITE_HEADERS, payload: {} });
    expect(reinstalled.statusCode).toBe(200);
    const viaAlias = await app.inject({ method: "POST", url: "/api/plugins/" + slug + "/uninstall", headers: WRITE_HEADERS, payload: {} });
    expect(viaAlias.statusCode).toBe(200);
    expectRoutedContract("POST /api/plugins/{slug}/uninstall", PluginUninstallResponse, viaAlias.json());

    const starred = await app.inject({ method: "POST", url: "/api/plugins/" + slug + "/star", headers: WRITE_HEADERS });
    expect(starred.statusCode).toBe(200);
    const starBody = starred.json();
    expectRoutedContract("POST /api/plugins/{slug}/star", PluginStarResponse, starBody);
    expect(starBody.starred).toBe(true);
    expect(starBody.starCount).toBeGreaterThanOrEqual(1);
  });

  it("公开导航页：发布、下线、删除的真实响应与绑定的状态码和 schema 一致", async () => {
    const headers = { "x-navhub-user-id": "contract-public-page" };
    const [site] = await ctx.repo.listSites({ status: "active", limit: 1 });
    const favorite = await app.inject({ method: "POST", url: "/api/favorites", headers, payload: { siteId: site!.id } });
    expect(favorite.statusCode).toBe(201);

    const created = await app.inject({ method: "POST", url: "/api/public-pages", headers, payload: { title: "导航契约" } });
    expect(created.statusCode).toBe(201);
    const { page, url } = created.json();
    expect(url).toBe(`/pub/${page.slug}`);
    expect(page).toMatchObject({ status: "published", description: null, folderId: null });
    const endpoint = `/api/public-pages/${page.slug}`;
    const updated = await app.inject({ method: "PATCH", url: endpoint, headers, payload: { status: "unpublished" } });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().page.status).toBe("unpublished");
    const deleted = await app.inject({ method: "DELETE", url: endpoint, headers });
    expect(deleted.statusCode).toBe(200);
    expect(deleted.json()).toEqual({ ok: true });

    for (const [key, response] of [
      ["POST /api/public-pages", created],
      ["PATCH /api/public-pages/{slug}", updated],
      ["DELETE /api/public-pages/{slug}", deleted],
    ] as const) {
      const binding = RESPONSE_SCHEMA_BINDINGS[key]!;
      expect(binding.status ?? "200", key).toBe(String(response.statusCode));
      expectRoutedContract(key, binding.schema!, response.json());
    }
  });

  it("收藏与收藏夹全链路（含两种状态码并存与清空）", async () => {
    expect(writeSiteId, "前一条用例没建出站点").toBeTruthy();

    const created = await app.inject({ method: "POST", url: "/api/favorites", headers: WRITE_HEADERS, payload: { siteId: writeSiteId } });
    expect(created.statusCode).toBe(201);
    const createdBody = created.json();
    expectRoutedContract("POST /api/favorites", FavoriteCreateResponse, createdBody);
    expect(createdBody.existed).toBe(false);

    const again = await app.inject({ method: "POST", url: "/api/favorites", headers: WRITE_HEADERS, payload: { siteId: writeSiteId } });
    expect(again.statusCode).toBe(200);
    expectRoutedContract("POST /api/favorites", FavoriteCreateResponse, again.json());
    expect(again.json().existed).toBe(true);

    const full = await app.inject({ method: "GET", url: "/api/favorites", headers: WRITE_HEADERS });
    expect(full.statusCode).toBe(200);
    const fullBody = full.json();
    expectRoutedContract("GET /api/favorites", FavoritesListResponse, fullBody, "GET /api/favorites（全量）");
    expect(fullBody.items.length).toBe(1);
    // 全量模式要把站点详情挂上，前端直接渲染 item.site
    expect(fullBody.items[0].site?.id).toBe(writeSiteId);

    const paged = await app.inject({ method: "GET", url: "/api/favorites?limit=10", headers: WRITE_HEADERS });
    expect(paged.statusCode).toBe(200);
    const pagedBody = paged.json();
    expectRoutedContract("GET /api/favorites?limit", FavoritesListResponse, pagedBody, "GET /api/favorites（分页）");
    expect(pagedBody.total).toBe(1);
    expect(pagedBody.hasMore).toBe(false);

    const folderCreated = await app.inject({ method: "POST", url: "/api/favorites/folders", headers: WRITE_HEADERS, payload: { name: "契约夹" } });
    expect(folderCreated.statusCode).toBe(201);
    const folder = folderCreated.json();
    expectRoutedContract("POST /api/favorites/folders", FavoriteFolderPayload, folder);
    expect(folder.existed).toBeUndefined();

    const folderDup = await app.inject({ method: "POST", url: "/api/favorites/folders", headers: WRITE_HEADERS, payload: { name: "契约夹" } });
    expect(folderDup.statusCode).toBe(200);
    const folderDupBody = folderDup.json();
    expectRoutedContract("POST /api/favorites/folders", FavoriteFolderPayload, folderDupBody, "POST /api/favorites/folders（同名）");
    expect(folderDupBody.existed).toBe(true);
    expect(folderDupBody.id).toBe(folder.id);

    const updated = await app.inject({
      method: "PATCH",
      url: "/api/favorites/" + encodeURIComponent(writeSiteId),
      headers: WRITE_HEADERS,
      payload: { folderId: folder.id, note: "写契约备注" },
    });
    expect(updated.statusCode).toBe(200);
    const updatedBody = updated.json();
    expectRoutedContract("PATCH /api/favorites/{siteId}", FavoriteUpdateResponse, updatedBody);
    expect(updatedBody.favorite.note).toBe("写契约备注");

    const folderPatched = await app.inject({
      method: "PATCH",
      url: "/api/favorites/folders/" + encodeURIComponent(folder.id),
      headers: WRITE_HEADERS,
      payload: { name: "契约夹改名" },
    });
    expect(folderPatched.statusCode).toBe(200);
    const folderPatchedBody = folderPatched.json();
    expectRoutedContract("PATCH /api/favorites/folders/{id}", FavoriteFolderUpdateResponse, folderPatchedBody);
    expect(folderPatchedBody.folder.name).toBe("契约夹改名");

    const folderDeleted = await app.inject({ method: "DELETE", url: "/api/favorites/folders/" + encodeURIComponent(folder.id), headers: WRITE_HEADERS });
    expect(folderDeleted.statusCode).toBe(200);
    expectRoutedContract("DELETE /api/favorites/folders/{id}", OkResponse, folderDeleted.json());

    const removed = await app.inject({ method: "DELETE", url: "/api/favorites/" + encodeURIComponent(writeSiteId), headers: WRITE_HEADERS });
    expect(removed.statusCode).toBe(200);
    const removedBody = removed.json();
    expectRoutedContract("DELETE /api/favorites/{siteId}", FavoriteSiteRemovalResponse, removedBody);
    expect(removedBody.removed).toBe(true);

    await app.inject({ method: "POST", url: "/api/favorites", headers: WRITE_HEADERS, payload: { siteId: writeSiteId } });
    const cleared = await app.inject({ method: "DELETE", url: "/api/favorites", headers: WRITE_HEADERS });
    expect(cleared.statusCode).toBe(200);
    const clearedBody = cleared.json();
    expectRoutedContract("DELETE /api/favorites", FavoriteRemovalResponse, clearedBody);
    expect(clearedBody.removed).toBe(1);
  });

  it("收藏回收站全链路：读墓碑 → 单条恢复 → 批量恢复 → 彻底删除 → 清空（第 1 批第 4 项）", async () => {
    expect(writeSiteId, "前序用例没建出站点").toBeTruthy();
    // 上一条用例结尾的 DELETE /api/favorites 已把 writeSiteId 写进墓碑

    const list = await app.inject({ method: "GET", url: "/api/me/favorites/trash", headers: WRITE_HEADERS });
    expect(list.statusCode).toBe(200);
    const listBody = list.json();
    expectRoutedContract("GET /api/me/favorites/trash", MeFavoriteTrashListResponse, listBody);
    expect(listBody.total).toBeGreaterThanOrEqual(1);
    expect(listBody.items.some((i: { siteId: string }) => i.siteId === writeSiteId)).toBe(true);

    const restored = await app.inject({
      method: "POST",
      url: "/api/me/favorites/trash/" + encodeURIComponent(writeSiteId) + "/restore",
      headers: WRITE_HEADERS,
      payload: {},
    });
    expect(restored.statusCode).toBe(200);
    const restoredBody = restored.json();
    expectRoutedContract("POST /api/me/favorites/trash/{siteId}/restore", MeFavoriteTrashRestoreResponse, restoredBody);
    expect(restoredBody.folderLost).toBe(false);

    // 再删一次 → 批量恢复
    const removedAgain = await app.inject({ method: "DELETE", url: "/api/favorites/" + encodeURIComponent(writeSiteId), headers: WRITE_HEADERS });
    expect(removedAgain.statusCode).toBe(200);
    const batch = await app.inject({
      method: "POST",
      url: "/api/me/favorites/trash/restore-batch",
      headers: WRITE_HEADERS,
      payload: { siteIds: [writeSiteId, "never-trashed"] },
    });
    expect(batch.statusCode).toBe(200);
    const batchBody = batch.json();
    expectRoutedContract("POST /api/me/favorites/trash/restore-batch", MeFavoriteTrashRestoreBatchResponse, batchBody);
    expect(batchBody.restored).toEqual([writeSiteId]);
    expect(batchBody.failed).toHaveLength(1);
    expect(batchBody.failed[0].siteId).toBe("never-trashed");

    // 再删一次 → 单条彻底删除
    const removedThird = await app.inject({ method: "DELETE", url: "/api/favorites/" + encodeURIComponent(writeSiteId), headers: WRITE_HEADERS });
    expect(removedThird.statusCode).toBe(200);
    const purged = await app.inject({ method: "DELETE", url: "/api/me/favorites/trash/" + encodeURIComponent(writeSiteId), headers: WRITE_HEADERS });
    expect(purged.statusCode).toBe(200);
    const purgedBody = purged.json();
    expectRoutedContract("DELETE /api/me/favorites/trash/{siteId}", MeFavoriteTrashPurgeResponse, purgedBody);
    expect(purgedBody.purged).toBe(true);

    // 再造一条墓碑 → 清空回收站（confirm 位是强制的）
    await app.inject({ method: "POST", url: "/api/favorites", headers: WRITE_HEADERS, payload: { siteId: writeSiteId } });
    await app.inject({ method: "DELETE", url: "/api/favorites", headers: WRITE_HEADERS });
    const cleared = await app.inject({ method: "DELETE", url: "/api/me/favorites/trash", headers: WRITE_HEADERS, payload: { confirm: true } });
    expect(cleared.statusCode).toBe(200);
    const clearedBody = cleared.json();
    expectRoutedContract("DELETE /api/me/favorites/trash", MeFavoriteTrashClearResponse, clearedBody);
    expect(clearedBody.purged).toBeGreaterThanOrEqual(1);
  });

  it("待找全链路：新建（201）/ 去重（200 + duplicate）/ 列表 / 删除（第 1 批）", async () => {
    // 开放模式：自报头即受信身份，与本组其它写路由同一口径（WRITE_HEADERS）。
    const created = await app.inject({
      method: "POST",
      url: "/api/me/wanted",
      headers: WRITE_HEADERS,
      payload: { query: "契约待找词" },
    });
    expect(created.statusCode).toBe(201);
    const createdBody = created.json();
    expectRoutedContract("POST /api/me/wanted", MeWantedSearchItemResponse, createdBody);
    expect(createdBody.item.query).toBe("契约待找词");
    expect(createdBody.item.id).toBeTruthy();

    const dup = await app.inject({
      method: "POST",
      url: "/api/me/wanted",
      headers: WRITE_HEADERS,
      payload: { query: "契约待找词" },
    });
    expect(dup.statusCode).toBe(200);
    const dupBody = dup.json();
    expectRoutedContract("POST /api/me/wanted", MeWantedSearchItemResponse, dupBody);
    expect(dupBody.duplicate).toBe(true);
    expect(dupBody.item.id).toBe(createdBody.item.id);

    const list = await app.inject({ method: "GET", url: "/api/me/wanted", headers: WRITE_HEADERS });
    expect(list.statusCode).toBe(200);
    const listBody = list.json();
    expectRoutedContract("GET /api/me/wanted", MeWantedSearchesListResponse, listBody);
    expect(listBody.items.some((i: { id: string }) => i.id === createdBody.item.id)).toBe(true);

    const deleted = await app.inject({
      method: "DELETE",
      url: "/api/me/wanted/" + encodeURIComponent(createdBody.item.id),
      headers: WRITE_HEADERS,
    });
    expect(deleted.statusCode).toBe(200);
    const deletedBody = deleted.json();
    expectRoutedContract("DELETE /api/me/wanted/{id}", MeWantedSearchDeleteResponse, deletedBody);
    expect(deletedBody.removed).toBe(true);
  });

  
  it("精选专题全链路：建改删 + 条目增改删 + 公开详情", async () => {
    expect(writeSiteId, "前序用例没建出站点").toBeTruthy();

    const initial = await app.inject({ method: "GET", url: "/api/collections" });
    expect(initial.statusCode).toBe(200);
    expectRoutedContract("GET /api/collections", CollectionListResponse, initial.json());

    const created = await app.inject({
      method: "POST",
      url: "/api/collections",
      headers: ADMIN_HEADERS,
      payload: { slug: "contract-topic", title: "契约专题", kind: "topic", description: "写路由响应契约用例" },
    });
    expect(created.statusCode).toBe(201);
    const col = created.json();
    expectRoutedContract("POST /api/collections", CollectionPayload, col);
    expect(col.slug).toBe("contract-topic");
    expect(col.enabled).toBe(true);

    const patched = await app.inject({
      method: "PATCH",
      url: "/api/collections/" + encodeURIComponent(col.id),
      headers: ADMIN_HEADERS,
      payload: { title: "契约专题（改）" },
    });
    expect(patched.statusCode).toBe(200);
    const patchedCol = patched.json();
    expectRoutedContract("PATCH /api/collections/{id}", CollectionPayload, patchedCol);
    expect(patchedCol.title).toBe("契约专题（改）");

    const added = await app.inject({
      method: "POST",
      url: "/api/collections/" + encodeURIComponent(col.id) + "/items",
      headers: ADMIN_HEADERS,
      payload: { siteId: writeSiteId },
    });
    expect(added.statusCode).toBe(200);
    expectRoutedContract("POST /api/collections/{id}/items", CollectionItemMutationResponse, added.json());

    const itemPatched = await app.inject({
      method: "PATCH",
      url: "/api/collections/" + encodeURIComponent(col.id) + "/items/" + encodeURIComponent(writeSiteId),
      headers: ADMIN_HEADERS,
      payload: { note: "专题备注" },
    });
    expect(itemPatched.statusCode).toBe(200);
    expectRoutedContract("PATCH /api/collections/{id}/items/{siteId}", CollectionItemMutationResponse, itemPatched.json());

    const detail = await app.inject({ method: "GET", url: "/api/collections/contract-topic" });
    expect(detail.statusCode).toBe(200);
    const detailBody = detail.json();
    expectRoutedContract("GET /api/collections/{slug}", CollectionDetailResponse, detailBody);
    expect(detailBody.collection.id).toBe(col.id);
    expect(detailBody.sites.length).toBe(1);
    expect(detailBody.sites[0].id).toBe(writeSiteId);
    expect(detailBody.sites[0].collectionNote).toBe("专题备注");

    const itemRemoved = await app.inject({
      method: "DELETE",
      url: "/api/collections/" + encodeURIComponent(col.id) + "/items/" + encodeURIComponent(writeSiteId),
      headers: ADMIN_HEADERS,
    });
    expect(itemRemoved.statusCode).toBe(200);
    expectRoutedContract("DELETE /api/collections/{id}/items/{siteId}", CollectionItemMutationResponse, itemRemoved.json());

    const emptied = await app.inject({ method: "GET", url: "/api/collections/contract-topic" });
    expect(emptied.statusCode).toBe(200);
    expect(emptied.json().sites).toEqual([]);

    const deleted = await app.inject({ method: "DELETE", url: "/api/collections/" + encodeURIComponent(col.id), headers: ADMIN_HEADERS });
    expect(deleted.statusCode).toBe(200);
    const deletedBody = deleted.json();
    expectRoutedContract("DELETE /api/collections/{id}", CollectionDeleteResponse, deletedBody);
    expect(deletedBody.id).toBe(col.id);
  });
});

describe("链接巡检真实响应满足契约（A10）", () => {
  it("GET 清单与 POST 处置的响应形状与契约一致", async () => {
    const headers = { authorization: "Bearer " + ADMIN_TOKEN };
    // 独立样本：不复用计数敏感的夹具站点，造一个站并直接打成 broken
    const site = await ctx.repo.createSite({
      url: "https://link-health-contract.example.com",
      title: "契约巡检样本",
      description: "响应契约测试专用",
      categoryId: "cat-life",
      tags: [],
    });
    await ctx.repo.updateSiteHealth(site.id, {
      httpStatus: 503,
      ok: false,
      latencyMs: 10,
      redirectTo: null,
      error: "HTTP 503",
      markBroken: true,
      currentStatus: "active",
    });

    const list = await app.inject({ method: "GET", url: "/api/admin/link-health", headers });
    expect(list.statusCode).toBe(200);
    expectRoutedContract("GET /api/admin/link-health", LinkHealthOverviewResponse, list.json());

    const post = await app.inject({
      method: "POST",
      url: "/api/admin/link-health/visibility",
      headers,
      payload: { siteIds: [site.id], visible: false },
    });
    expect(post.statusCode).toBe(200);
    expectRoutedContract("POST /api/admin/link-health/visibility", LinkHealthVisibilityResponse, post.json());
  });

  it("空集 null 覆盖率/健康度满足契约（F2：生产方空库回 null，schema 不得拒绝）", () => {
    const emptyOverview = LinkHealthOverviewResponse.safeParse({
      ok: true,
      summary: {
        totalSites: 0,
        checkedSites: 0,
        uncheckedSites: 0,
        coveragePct: null,
        brokenCount: 0,
        failingCount: 0,
        failThreshold: 3,
        lastPatrolAt: null,
      },
      items: [],
      total: 0,
      limit: 50,
    });
    expect(emptyOverview.success).toBe(true);
    const emptyScan = SiteAuditScanResponse.safeParse({
      ok: true,
      scanned: 0,
      summary: {
        scannedAt: 0,
        totalSites: 0,
        activeCount: 0,
        brokenCount: 0,
        healthScore: null,
        issues: [],
      },
    });
    expect(emptyScan.success).toBe(true);
  });
});

/**
 * 写绑定的运行时验证棘轮。
 *
 * 绑定表能保证「登记了的形状不漂」，但绑定了却没跑过真实响应，等于只验了
 * 文档生成。写绑定从 20 条涨到 90+ 后，把所有写路由都塞进本文件会让契约
 * 测试变成集成测试（要造作业、密钥、双身份、备份、外部探活），风险与耗时
 * 都不成比例。折中：已跑过的必须继续跑；没跑过的必须进 fixtures 并写明
 * 「为什么、在哪里验」——新增写绑定既不补用例也不登记会直接红。该清单只许
 * 缩小：某条补了运行时用例后必须删行，否则门禁同样判红。
 */
const UNVERIFIED_WRITE_FIXTURE = "test/fixtures/unverified-write-bindings.txt";

function readUnverifiedWriteBindings(): string[] {
  const text = readFileSync(new URL("./fixtures/unverified-write-bindings.txt", import.meta.url), "utf8");
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => line.split("|")[0]!.trim())
    .filter((key) => key !== "");
}

describe("写侧绑定没有漏测", () => {
  it("写绑定要么本轮跑过真实响应，要么在豁免清单里写明验证位置", () => {
    const writeBindings = Object.keys(RESPONSE_SCHEMA_BINDINGS).filter((key) => !READ_METHODS.has(key.split(" ")[0]!.toUpperCase()));
    const unverified = writeBindings.filter((key) => !RUNTIME_COVERED.has(key)).sort();
    const fixture = readUnverifiedWriteBindings().sort();
    expect(
      unverified,
      "写绑定既没有运行时用例、也不在 " + UNVERIFIED_WRITE_FIXTURE + "。" +
        "请在写路由 describe 里补 expectRoutedContract，或登记键 + 「为什么、在哪里验」；" +
        "补了运行时用例的绑定必须从清单删除（清单只许缩小）",
    ).toEqual(fixture);
  });

  it("写绑定豁免清单不陈旧：每条都是真实绑定，且没有被运行时用例覆盖", () => {
    const writeBindings = new Set(
      Object.keys(RESPONSE_SCHEMA_BINDINGS).filter((key) => !READ_METHODS.has(key.split(" ")[0]!.toUpperCase())),
    );
    for (const key of readUnverifiedWriteBindings()) {
      expect(writeBindings.has(key), "豁免清单里的键已不是写绑定（改名/删除/补绑定）：" + key).toBe(true);
      expect(RUNTIME_COVERED.has(key), "该写绑定已有运行时用例，请从豁免清单删除：" + key).toBe(false);
    }
  });
});

/**
 * 写路由覆盖率门禁：CI 用的是 `pnpm test`，所以真正的「新增写路由必须绑定」
 * 判定必须活在这里，而不是只在 `pnpm check:rest-contracts` 里。
 * 判定逻辑与本地 CLI 共用 scripts/lib/rest-contract-coverage.mjs：
 * 写路由 100% 绑定或 allowlist 写明理由、Top 20 公开读全绑定、allowlist 只许缩小。
 */
const UNBOUND_WRITE_FIXTURE = "test/fixtures/unbound-write-routes.txt";

describe("写路由契约覆盖率（与 check:rest-contracts 同口径）", () => {
  it("新增未绑定写路由 / 漏绑高频读 / 陈旧 allowlist 都会让测试转红", () => {
    const allowlistText = readFileSync(new URL("./fixtures/unbound-write-routes.txt", import.meta.url), "utf8");
    const result = analyzeCoverage({
      routes: app.routeInventory,
      bindings: RESPONSE_SCHEMA_BINDINGS,
      allowlist: parseAllowlist(allowlistText),
    });
    expect(
      result.problems,
      "契约覆盖率不达标：写路由必须绑定响应契约或进 " +
        UNBOUND_WRITE_FIXTURE + " 并写明理由；公开高频读 Top 20 必须全部绑定；" +
        "allowlist 只许缩小（补了绑定/删了路由要同步删行）",
    ).toEqual([]);
    expect(result.stats.priorityPublicRead.bound).toBe(result.stats.priorityPublicRead.total);
  });
});
