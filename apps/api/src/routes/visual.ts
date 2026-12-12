/**
 * Next-Gen 7.0 视觉设计与 WebMCP 智能体桥
 *
 * 由 server.ts 单体按域拆分而来（升级改造方案 P1-3，行为与原实现逐字节一致）。
 */
import type { FastifyPluginAsync } from "fastify";
import { identityAllowed, requestIdentityOf } from "./shared.ts";
import {
  WebMcpBridge,
  type CandidateItem,
  type JsonRpcRequest,
  type RestEndpointSpec,
  type SiteActionSpec,
  type SpeculationCandidate,
} from "@navhub/core";
import {
  analyzeStackCompatibility,
  findMatchingArchitectureRecipe,
  findShortestTechPath,
  parseSpeculativeIntent,
  parseTechComparisonQuery,
  PRESET_TECH_GRAPH,
} from "@navhub/core";
import type { AppContext } from "../context.ts";
import { sendError } from "../error-envelope.ts";

/**
 * WebMCP 智能体桥：注册内置工具定义——原 server.ts 单体闭包内的局部实例，
 * 拆分后提升为模块级导出。
 */
export const webMcp = new WebMcpBridge();

/** WebMCP 工具入参是外部 JSON：逐字段收窄成领域类型，不用 as any 绕过校验。 */
function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function toCandidateItems(v: unknown): CandidateItem[] {
  if (!Array.isArray(v)) return [];
  const out: CandidateItem[] = [];
  for (const item of v) {
    const rec = asRecord(item);
    if (!rec) continue;
    out.push({
      id: typeof rec.id === "string" ? rec.id : String(rec.id ?? ""),
      name: typeof rec.name === "string" ? rec.name : String(rec.name ?? ""),
      featureVector: Array.isArray(rec.featureVector) ? rec.featureVector.map(Number) : [],
    });
  }
  return out;
}

function toSpeculationCandidates(v: unknown): SpeculationCandidate[] {
  if (!Array.isArray(v)) return [];
  const out: SpeculationCandidate[] = [];
  for (const item of v) {
    const rec = asRecord(item);
    if (!rec || typeof rec.url !== "string") continue;
    out.push({
      url: rec.url,
      confidence: typeof rec.confidence === "number" ? rec.confidence : 0,
      predictedArrivalMs: typeof rec.predictedArrivalMs === "number" ? rec.predictedArrivalMs : 0,
    });
  }
  return out;
}

function toRestEndpointSpec(v: unknown): RestEndpointSpec | null {
  const rec = asRecord(v);
  if (!rec || typeof rec.name !== "string" || typeof rec.url !== "string") return null;
  const method = typeof rec.method === "string" ? rec.method.toUpperCase() : "GET";
  return {
    name: rec.name,
    description: typeof rec.description === "string" ? rec.description : "",
    url: rec.url,
    method: (["GET", "POST", "PUT", "DELETE", "PATCH"].includes(method)
      ? method
      : "GET") as RestEndpointSpec["method"],
    ...(Array.isArray(rec.parameters)
      ? { parameters: rec.parameters as RestEndpointSpec["parameters"] }
      : {}),
    ...(asRecord(rec.headers) ? { headers: rec.headers as Record<string, string> } : {}),
    ...(rec.bodyType === "json" || rec.bodyType === "form" ? { bodyType: rec.bodyType } : {}),
  };
}

function toSiteActionSpec(v: unknown): SiteActionSpec | null {
  const rec = asRecord(v);
  if (!rec || typeof rec.siteId !== "string" || typeof rec.siteName !== "string") return null;
  return {
    siteId: rec.siteId,
    siteName: rec.siteName,
    ...(typeof rec.searchUrlTemplate === "string"
      ? { searchUrlTemplate: rec.searchUrlTemplate }
      : {}),
    ...(typeof rec.apiEndpoint === "string" ? { apiEndpoint: rec.apiEndpoint } : {}),
    ...(typeof rec.category === "string" ? { category: rec.category } : {}),
  };
}

webMcp.registerTool({
  name: "get_architecture_recipe",
  description: "端到端技术栈架构链路配方查询",
  inputSchema: {
    type: "object",
    properties: { query: { type: "string", description: "架构目标或技术栈关键词" } },
    required: ["query"],
  },
}, (args) => findMatchingArchitectureRecipe(String(args.query ?? "")));

webMcp.registerTool({
  name: "compare_technologies",
  description: "结构化技术选型对比与裁决矩阵",
  inputSchema: {
    type: "object",
    properties: { query: { type: "string", description: "对比查询，如 react vs vue" } },
    required: ["query"],
  },
}, (args) => parseTechComparisonQuery(String(args.query ?? "")));

webMcp.registerTool({
  name: "evaluate_developer_intent",
  description: "开发者输入技术意图原地推测计算",
  inputSchema: {
    type: "object",
    properties: { input: { type: "string", description: "技术文本（JWT/Cron/Curl/颜色/时间戳）" } },
    required: ["input"],
  },
}, (args) => parseSpeculativeIntent(String(args.input ?? "")) ?? { matched: false });

webMcp.registerTool({
  name: "find_tech_path",
  description: "技术栈知识图谱寻路演进链路",
  inputSchema: {
    type: "object",
    properties: {
      from: { type: "string", description: "起始技术" },
      to: { type: "string", description: "目标技术" },
    },
    required: ["from", "to"],
  },
}, (args) => findShortestTechPath(String(args.from ?? ""), String(args.to ?? ""), PRESET_TECH_GRAPH));

webMcp.registerTool({
  name: "analyze_stack_compatibility",
  description: "技术选型协同契合度诊断与组件补齐建议",
  inputSchema: {
    type: "object",
    properties: {
      techs: { type: "array", items: { type: "string" }, description: "已选技术列表" },
    },
    required: ["techs"],
  },
}, (args) => analyzeStackCompatibility(
  Array.isArray(args.techs) ? args.techs.map(String) : [],
  PRESET_TECH_GRAPH
));

/**
 * Next-Gen 7.0 浏览器端 Model Context Protocol (WebMCP) 标准 HTTP JSON-RPC 2.0 端点
 */

export const visualRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  /* --------------------- Next-Gen 7.0 视觉设计与 WebMCP --------------------- */

  app.post(
    "/api/mcp",
    {
      config: {
        scope: "public",
        rateLimit: { max: process.env.NODE_ENV === "test" ? 10_000 : 60, timeWindow: "1 minute" },
      },
    },
    async (req, reply) => {
    /**
     * 鉴权模式下必须是持票调用方：这个端点会执行**进程级共享**的工具表，
     * 包括用户注册的私有工具。匿名可达时，任何人都能枚举/调用别人的工具。
     * 开放模式（个人/NAS）保持原行为。
     */
    if (!identityAllowed(ctx, req as never)) {
      return sendError(reply, 401, undefined, "需要 Bearer token 才能调用 MCP 端点");
    }
    // JSON-RPC 批量请求会逐项执行工具；不设上限时一个 4MB body 就能让单请求
    // 放大成数万次仓储调用。这里只做体积闸门，协议校验仍交给 handleRpc。
    if (!req.body || typeof req.body !== "object") {
      return sendError(reply, 400, "INVALID_REQUEST", "请求体必须是 JSON-RPC 对象");
    }
    if (JSON.stringify(req.body).length > 256 * 1024) {
      return sendError(reply, 413, "PAYLOAD_TOO_LARGE", "MCP 请求体超过 256KB 上限");
    }
    // caller 决定可见工具集：公共工具 + 自己注册的私有工具
    const rpcRes = await webMcp.handleRpc(req.body as JsonRpcRequest, requestIdentityOf(req as never));
    return rpcRes;
  });

  // WebMCP 内置工具：需访问仓储，随插件注册时挂到模块级共享实例上
  // （原 server.ts 闭包内注册，拆分后移入插件体——register 时机仍在 listen 前，行为等价）
  webMcp.registerTool({
    name: "list_categories",
    description: "获取全部导航类目清单",
    inputSchema: { type: "object", properties: {} },
  }, async () => ctx.repo.listCategories());

};
