/**
 * 覆盖率补测 batch 3（enrich 类目解析）：/api/sites/auto 的类目建议解析三路。
 *
 * 背景：W5 criticalFiles 中 enrich.ts lines 89.80%（floor 90.00），未覆盖
 * 156–163 行正是「富化建议类目 → 唯一命中 / 无命中产缺口提案 / 歧义交人工」
 * 的解析块。本文件用公网 IP 字面量 + 桩原生 HTTP 请求（同
 * enrich-selective-api.test.ts 口径）让启发式给出确定类目建议，走真实
 * HTTP 入库路径断言落点。
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let devopsId = "";
let uncategorizedId = "";

const HOST = "http://93.184.216.34";

function htmlPage(title: string, description: string, body: string): string {
  return `<!doctype html><html lang="zh-CN"><head><title>${title}</title><meta name="description" content="${description}" /></head><body>${body}</body></html>`;
}

function stubFetch(html: string) {
  return vi.spyOn(http, "request").mockImplementation(((options: Record<string, unknown>, callback: (res: unknown) => void) => {
    expect(options.hostname).toBe("93.184.216.34");
    const req = new EventEmitter() as EventEmitter & {
      write: ReturnType<typeof vi.fn>;
      end: ReturnType<typeof vi.fn>;
      destroy: ReturnType<typeof vi.fn>;
    };
    req.write = vi.fn();
    req.destroy = vi.fn();
    req.end = vi.fn(() => {
      const res = PassThrough() as PassThrough & { statusCode: number; headers: Record<string, string> };
      res.statusCode = 200;
      res.headers = { "content-type": "text/html; charset=utf-8" };
      callback(res);
      res.end(html);
    });
    return req;
  }) as unknown as typeof http.request);
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-cov3-enrich-cat-"));
  ctx = await createContext(loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "api.db"),
    embedding: { model: "none", endpoint: "", dtype: "q8", dim: 512, enabled: false },
    llm: { baseUrl: "http://127.0.0.1:9/v1", apiKey: null, model: "stub-model", timeoutMs: 5000, allowPrivateNetwork: false },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
    corsOrigins: ["*"],
  }));
  app = await buildServer(ctx);
  await app.ready();
  uncategorizedId = await ctx.repo.ensureUncategorized();
  devopsId = (await ctx.repo.createCategory({ title: "开发运维" })).id;
  // 两个类目共享别名「学习教育」：建议命中两处 → 歧义
  await ctx.repo.createCategory({ title: "在线课程", altLabels: ["学习教育"] });
  await ctx.repo.createCategory({ title: "教程中心", altLabels: ["学习教育"] });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("POST /api/sites/auto 类目建议解析", () => {
  it("唯一命中：开发运维建议落到同名类目，无缺口提案", async () => {
    stubFetch(htmlPage(
      "GitHub Docker 部署指南",
      "github docker kubernetes 服务器 数据库 部署 运维 开发",
      "编程 代码 开发 服务器 部署 运维 数据库",
    ));
    const res = await app.inject({ method: "POST", url: "/api/sites/auto", payload: { url: `${HOST}/devops-guide` } });
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json();
    expect(body.site.categoryId).toBe(devopsId);
    expect(body.categoryGap).toBeNull();
  });

  it("无命中：影音娱乐建议产类目缺口提案，站点落未分类", async () => {
    stubFetch(htmlPage(
      "电影音乐视频直播",
      "视频 音乐 电影 直播 游戏 动漫",
      "影视 视频 音乐 电影",
    ));
    const res = await app.inject({ method: "POST", url: "/api/sites/auto", payload: { url: `${HOST}/media-hub` } });
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json();
    expect(body.site.categoryId).toBe(uncategorizedId);
    expect(body.categoryGap).not.toBeNull();
    expect(body.categoryGap.proposalId).toBe(`category_gap_${encodeURIComponent("影音娱乐")}`);
    expect(body.categoryGap.seenCount).toBe(1);
  });

  it("歧义命中：学习教育别名撞两个类目 → 缺口提案带歧义清单，站点落未分类", async () => {
    stubFetch(htmlPage(
      "教程课程学习平台",
      "教程 课程 学习 百科 书籍 论文",
      "教程 课程 学习 文档 算法",
    ));
    const res = await app.inject({ method: "POST", url: "/api/sites/auto", payload: { url: `${HOST}/learn-hub` } });
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json();
    expect(body.site.categoryId).toBe(uncategorizedId);
    expect(body.categoryGap).not.toBeNull();
    expect(body.categoryGap.proposalId).toBe(`category_gap_${encodeURIComponent("学习教育")}`);
    // 歧义清单落提案 meta：两处别名命中都登记，供人工合并裁决
    const gap = await ctx.repo.getTaxonomyProposal(body.categoryGap.proposalId);
    expect(gap?.meta?.ambiguousCategoryIds).toHaveLength(2);
  });
});
