import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

describe("AI 自然语言插件生成与修饰端点 (POST /api/user/ai/plugin/generate)", () => {
  let dir: string;
  let ctx: AppContext;
  let app: Awaited<ReturnType<typeof buildServer>>;

  const URL_ENDPOINT = "/api/user/ai/plugin/generate";
  const H_USER = { "x-navhub-user-id": "developer-test-01" };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-test-plugin-gen-"));
    const config = loadConfig({
      mode: "lite",
      sqlitePath: join(dir, "api.db"),
      llm: {
        name: "测试模型",
        baseUrl: "http://93.184.216.34/v1",
        apiKey: "sk-test-key-12345",
        model: "test-model",
        timeoutMs: 3000,
        allowPrivateNetwork: true,
      },
      corsOrigins: ["*"],
    });

    ctx = await createContext(config);
    app = await buildServer(ctx);
    await app.ready();

    // 预置一些分类与站点，验证知识库注入
    const cat = await ctx.repo.createCategory({
      title: "Web3 开发",
      slug: "web3-dev",
      description: "区块链与智能合约工具",
    });

    await ctx.repo.createSite({
      title: "Ethereum",
      url: "https://ethereum.org",
      description: "以太坊官方门户",
      categoryId: cat.id,
      tags: ["web3", "crypto"],
    });
  });

  afterAll(async () => {
    if (app) await app.close();
    if (ctx) await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("参数不合法（缺少 prompt）时返回 400", async () => {
    const res = await app.inject({
      method: "POST",
      url: URL_ENDPOINT,
      headers: H_USER,
      payload: {},
    });

    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body.message).toBe("参数无效");
  });

  it("根据自然语言成功生成 site-pack 网址包清单并完成格式自愈", async () => {
    const originalFetch = ctx.config.llm.fetchImpl;
    ctx.config.llm.fetchImpl = (async () => {
      return new Response(
        JSON.stringify({
          model: "test-model",
          choices: [
            {
              message: {
                role: "assistant",
                content: JSON.stringify({
                  rationale: "为 Web3 开发者精选主流链上浏览器与开发框架",
                  manifest: {
                    manifestVersion: 1,
                    kind: "site-pack",
                    name: "Web3 极客工具箱",
                    description: "覆盖智能合约开发、测试网水龙头与链上分析的核心导航包",
                    icon: "⛓️",
                    version: "1.0.0",
                    author: "CryptoDev",
                    license: "MIT",
                    tags: ["web3", "solidity", "defi"],
                    payload: {
                      categories: [{ title: "链上浏览器" }, { title: "开发框架" }],
                      sites: [
                        {
                          title: "Etherscan",
                          url: "etherscan.io", // 故意无 https，测试自愈补全协议
                          description: "以太坊主流区块链浏览器",
                          category: "链上浏览器",
                          tags: ["explorer", "eth"],
                        },
                        {
                          title: "Foundry",
                          url: "https://book.getfoundry.sh",
                          description: "极速 Solidity 单元测试与部署框架",
                          category: "开发框架",
                          tags: ["smart-contracts", "rust"],
                        },
                      ],
                    },
                  },
                }),
              },
            },
          ],
          usage: { prompt_tokens: 120, completion_tokens: 280, total_tokens: 400 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    try {
      const res = await app.inject({
        method: "POST",
        url: URL_ENDPOINT,
        headers: H_USER,
        payload: {
          prompt: "帮我生成一个 Web3 智能合约极客工具包，包含区块链浏览器和开发框架",
          kind: "site-pack",
          thinking: true,
        },
      });

      expect(res.statusCode).toBe(200);
      const data = res.json();
      expect(data.ok).toBe(true);
      expect(data.manifest).toBeDefined();
      expect(data.manifest.name).toBe("Web3 极客工具箱");
      expect(data.manifest.kind).toBe("site-pack");
      expect(data.manifest.payload.sites).toHaveLength(2);
      expect(data.manifest.payload.sites[0].url).toBe("https://etherscan.io"); // 自愈为 https
      expect(data.summary).toBeDefined();
      expect(data.summary.siteCount).toBe(2);
      expect(data.rationale).toContain("Web3");
    } finally {
      ctx.config.llm.fetchImpl = originalFetch;
    }
  });

  it("支持 search-pack 并自动修补搜索引擎前缀 ! 与 {q} 占位符", async () => {
    const originalFetch = ctx.config.llm.fetchImpl;
    ctx.config.llm.fetchImpl = (async () => {
      return new Response(
        JSON.stringify({
          model: "test-model",
          choices: [
            {
              message: {
                role: "assistant",
                content: JSON.stringify({
                  rationale: "聚合学术论文与预印本搜索",
                  manifest: {
                    manifestVersion: 1,
                    kind: "search-pack",
                    name: "学术极速检索包",
                    description: "一键检索 arXiv 与 Google Scholar",
                    icon: "📚",
                    version: "1.0.0",
                    tags: ["学术", "论文"],
                    payload: {
                      engines: [
                        {
                          name: "arXiv",
                          prefix: "arxiv", // 故意无 !，测试自愈修补
                          searchUrl: "https://arxiv.org/search/?query={q}",
                          description: "物理与计算机预印本",
                        },
                        {
                          name: "Google Scholar",
                          prefix: "scholar",
                          searchUrl: "https://scholar.google.com/scholar", // 故意无 {q}，测试自愈追加 ?q={q}
                          description: "谷歌学术搜索",
                        },
                      ],
                    },
                  },
                }),
              },
            },
          ],
          usage: { prompt_tokens: 90, completion_tokens: 180, total_tokens: 270 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    try {
      const res = await app.inject({
        method: "POST",
        url: URL_ENDPOINT,
        headers: H_USER,
        payload: {
          prompt: "生成一套包含 arXiv 和谷歌学术的搜索包",
          kind: "search-pack",
        },
      });

      expect(res.statusCode).toBe(200);
      const data = res.json();
      expect(data.ok).toBe(true);
      expect(data.manifest.kind).toBe("search-pack");
      const engines = data.manifest.payload.engines;
      expect(engines).toHaveLength(2);
      expect(engines[0].prefix).toBe("!arxiv");
      expect(engines[1].prefix).toBe("!scholar");
      expect(engines[1].searchUrl).toContain("{q}");
    } finally {
      ctx.config.llm.fetchImpl = originalFetch;
    }
  });

  it("支持多轮增量微调模式 (传入 existingManifest)", async () => {
    const originalFetch = ctx.config.llm.fetchImpl;
    const baseManifest = {
      manifestVersion: 1,
      kind: "site-pack",
      name: "前端基础包",
      description: "前端入门必备",
      icon: "🌐",
      version: "1.0.0",
      author: "FE-Master",
      license: "MIT",
      tags: ["frontend"],
      payload: {
        sites: [
          {
            title: "MDN Web Docs",
            url: "https://developer.mozilla.org",
            description: "Web 开发者参考手册",
          },
        ],
      },
    };

    ctx.config.llm.fetchImpl = (async () => {
      return new Response(
        JSON.stringify({
          model: "test-model",
          choices: [
            {
              message: {
                role: "assistant",
                content: JSON.stringify({
                  rationale: "已在原有前端包基础上追加 GitHub 并升级版本号至 1.1.0",
                  manifest: {
                    ...baseManifest,
                    version: "1.1.0",
                    tags: ["frontend", "github"],
                    payload: {
                      sites: [
                        ...baseManifest.payload.sites,
                        {
                          title: "GitHub",
                          url: "https://github.com",
                          description: "代码托管与开源协作平台",
                          tags: ["git", "code"],
                        },
                      ],
                    },
                  },
                }),
              },
            },
          ],
          usage: { prompt_tokens: 150, completion_tokens: 220, total_tokens: 370 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    try {
      const res = await app.inject({
        method: "POST",
        url: URL_ENDPOINT,
        headers: H_USER,
        payload: {
          prompt: "帮我加上 GitHub，并且把版本号升到 1.1.0",
          existingManifest: baseManifest,
        },
      });

      expect(res.statusCode).toBe(200);
      const data = res.json();
      expect(data.ok).toBe(true);
      expect(data.manifest.version).toBe("1.1.0");
      expect(data.manifest.payload.sites).toHaveLength(2);
      expect(data.manifest.payload.sites[1].title).toBe("GitHub");
    } finally {
      ctx.config.llm.fetchImpl = originalFetch;
    }
  });

  it("模型首返思考混入+尾随逗号的坏 JSON 时容错解析成功（2026-12-14 线上故障）", async () => {
    const originalFetch = ctx.config.llm.fetchImpl;
    ctx.config.llm.fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          model: "agnes-test",
          choices: [
            {
              message: {
                role: "assistant",
                content:
                  '<think>先规划 {manifest:{}} 结构</think>好的：\n```json\n{"rationale":"精选","manifest":{"manifestVersion":1,"kind":"site-pack","name":"容错包","description":"d","version":"1.0.0","payload":{"sites":[{"title":"GitHub","url":"https://github.com","description":"代码托管",},]},},}\n```',
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch;
    try {
      const res = await app.inject({
        method: "POST",
        url: URL_ENDPOINT,
        headers: H_USER,
        payload: { prompt: "生成一个容错测试网址包", kind: "site-pack" },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().manifest.name).toBe("容错包");
    } finally {
      ctx.config.llm.fetchImpl = originalFetch;
    }
  });

  it("模型首返完全非法 JSON 时自动修复重试一次并成功", async () => {
    const originalFetch = ctx.config.llm.fetchImpl;
    let calls = 0;
    ctx.config.llm.fetchImpl = (async () => {
      calls++;
      const content =
        calls === 1
          ? "抱歉，我先想想……（没有输出 JSON）"
          : JSON.stringify({
              rationale: "重试成功",
              manifest: {
                manifestVersion: 1,
                kind: "site-pack",
                name: "重试包",
                description: "d",
                version: "1.0.0",
                payload: { sites: [{ title: "GitHub", url: "https://github.com", description: "代码托管" }] },
              },
            });
      return new Response(
        JSON.stringify({
          model: "agnes-test",
          choices: [{ message: { role: "assistant", content } }],
          usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;
    try {
      const res = await app.inject({
        method: "POST",
        url: URL_ENDPOINT,
        headers: H_USER,
        payload: { prompt: "生成一个重试测试网址包", kind: "site-pack" },
      });
      expect(calls).toBe(2);
      expect(res.statusCode).toBe(200);
      expect(res.json().manifest.name).toBe("重试包");
    } finally {
      ctx.config.llm.fetchImpl = originalFetch;
    }
  });

  it("上游模型调用失败时返回 502 及结构化错误细节", async () => {
    const originalFetch = ctx.config.llm.fetchImpl;
    ctx.config.llm.fetchImpl = (async () => {
      throw new Error("connect ECONNREFUSED 93.184.216.34:443");
    }) as typeof fetch;

    try {
      const res = await app.inject({
        method: "POST",
        url: URL_ENDPOINT,
        headers: H_USER,
        payload: {
          prompt: "测试网络故障生成",
        },
      });

      expect(res.statusCode).toBe(502);
      const data = res.json();
      expect(data.message.startsWith("AI 生成插件失败")).toBe(true);
      expect(data.message).toContain("AI 生成插件失败：");
      expect(data.code).toBe("network");
      expect(data.details).toContain("ECONNREFUSED");
    } finally {
      ctx.config.llm.fetchImpl = originalFetch;
    }
  });

  it("缺失默认字段会自愈；无效 payload 返回完整校验失败回执", async () => {
    const originalFetch = ctx.config.llm.fetchImpl;
    ctx.config.llm.fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          model: "test-model",
          choices: [
            {
              message: {
                role: "assistant",
                content: JSON.stringify({
                  rationale: "验证默认字段修补与清单校验失败分支",
                  manifest: {
                    manifestVersion: 1,
                    kind: "site-pack",
                    payload: { sites: [] },
                  },
                }),
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch;

    try {
      const res = await app.inject({
        method: "POST",
        url: URL_ENDPOINT,
        headers: H_USER,
        payload: { prompt: "生成一个缺少字段且站点为空的测试包", kind: "site-pack" },
      });
      expect(res.statusCode).toBe(400);
      const data = res.json();
      expect(data.success).toBe(false);
      expect(data.manifest).toMatchObject({
        manifestVersion: 1,
        kind: "site-pack",
        name: "AI 创意插件",
        description: "由 AI 规划生成的58q8声明式插件",
        version: "1.0.0",
        author: "developer-test-01",
        license: "MIT",
        payload: { sites: [] },
      });
      expect(data.details).toBeDefined();
    } finally {
      ctx.config.llm.fetchImpl = originalFetch;
    }
  });
});
