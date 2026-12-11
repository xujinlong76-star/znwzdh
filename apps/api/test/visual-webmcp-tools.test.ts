import { describe, expect, it } from "vitest";
import { webMcp } from "../src/routes/visual.ts";

// 深扫轮二把 visual.ts 里 WebMCP 工具的 `as any` 入参改成逐字段收窄
// （toCandidateItems / toSpeculationCandidates / toRestEndpointSpec /
// toSiteActionSpec）。这些辅助函数只经工具 handler 可达，本测试走真实
// JSON-RPC tools/call 入口，钉住「外部 JSON 形状不对时如实收窄/拒绝、
// 不把脏数据喂给领域函数」的行为，同时补齐该文件的关键行覆盖。

interface ToolResult {
  count?: number;
  recommendations?: Array<{ itemId?: string; name?: string; score?: number }>;
  privacy?: { epsilon: number; privatizedVector: number[] };
  hasRules?: boolean;
  rules?: { prerender?: Array<{ urls: string[] }>; prefetch?: Array<{ urls: string[] }> } | null;
  script?: string;
  fallbackTags?: unknown[];
  kind?: string;
  message?: string;
  tool?: {
    name: string;
    description: string;
    inputSchema: { properties: Record<string, unknown>; required?: string[] };
  };
}

async function callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const res = await webMcp.handleRpc({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  });
  expect(res.error).toBeUndefined();
  const result = res.result as { content: Array<{ type: string; text: string }> };
  return JSON.parse(result.content[0].text) as ToolResult;
}

describe("get_federated_recommendations 入参收窄", () => {
  it("正常候选：按收窄后的候选排序返回，count 与候选数一致", async () => {
    const out = await callTool("get_federated_recommendations", {
      localVector: [1, 0],
      globalVector: [0, 1],
      candidates: [
        { id: "a", name: "甲", featureVector: [1, 0] },
        { id: "b", name: "乙", featureVector: [0, 1] },
      ],
    });
    expect(out.count).toBe(2);
    expect(out.recommendations?.map((r) => r.itemId).sort()).toEqual(["a", "b"]);
  });

  it("candidates 非数组时按空候选处理，不崩", async () => {
    const out = await callTool("get_federated_recommendations", {
      localVector: [1, 0],
      candidates: "not-an-array",
    });
    expect(out.count).toBe(0);
    expect(out.recommendations).toEqual([]);
  });

  it("脏候选逐条收窄：非对象条目跳过，数字 id/name 转字符串，缺失向量按空向量", async () => {
    const out = await callTool("get_federated_recommendations", {
      localVector: [1, 0],
      candidates: [
        null,
        "junk",
        ["array-item"],
        { id: 42, name: 7, featureVector: ["1", "0"] },
        { featureVector: "not-a-vector" },
      ],
    });
    expect(out.count).toBe(2);
    const ids = out.recommendations?.map((r) => r.itemId).sort();
    expect(ids).toEqual(["", "42"]);
  });

  it("privatize 时回传 epsilon 与加噪向量", async () => {
    const out = await callTool("get_federated_recommendations", {
      localVector: [0.5, 0.5],
      candidates: [{ id: "x", name: "丙", featureVector: [0.5, 0.5] }],
      privatize: true,
      epsilon: 2,
    });
    expect(out.privacy?.epsilon).toBe(2);
    expect(out.privacy?.privatizedVector).toHaveLength(2);
  });
});

describe("compile_speculation_rules 入参收窄", () => {
  it("高置信候选进 prerender，缺 url 的条目被跳过", async () => {
    const out = await callTool("compile_speculation_rules", {
      candidates: [
        { url: "/sites/a", confidence: 0.95, predictedArrivalMs: 100 },
        { confidence: 0.99, predictedArrivalMs: 50 },
        { url: "/sites/b", confidence: "high", predictedArrivalMs: "soon" },
      ],
    });
    expect(out.hasRules).toBe(true);
    expect(out.rules?.prerender?.[0].urls).toEqual(["/sites/a"]);
    expect(out.script).toContain("/sites/a");
  });

  it("candidates 非数组或全被过滤时如实返回无规则", async () => {
    const notArray = await callTool("compile_speculation_rules", { candidates: 123 });
    expect(notArray.hasRules).toBe(false);
    expect(notArray.rules).toBeNull();
    expect(notArray.script).toBe("");
    expect(notArray.fallbackTags).toEqual([]);

    const lowConfidence = await callTool("compile_speculation_rules", {
      candidates: [{ url: "/sites/c", confidence: 0.1, predictedArrivalMs: 5000 }],
    });
    expect(lowConfidence.hasRules).toBe(false);
  });
});

describe("synthesize_agent_tool 入参收窄", () => {
  it("rest 完整规格：合成工具定义，参数与必填项如实映射", async () => {
    const out = await callTool("synthesize_agent_tool", {
      kind: "rest",
      restSpec: {
        name: "lookup site",
        description: "查站点",
        url: "https://example.com/api/sites",
        method: "post",
        parameters: [{ name: "q", in: "query", type: "string", required: true }],
        headers: { "x-client": "navhub" },
        bodyType: "json",
      },
    });
    expect(out.kind).toBe("rest");
    expect(out.tool?.name).toBe("lookup_site");
    expect(out.tool?.inputSchema.required).toEqual(["q"]);
    expect(out.tool?.inputSchema.properties.q).toBeDefined();
  });

  it("rest 非法 method 收窄为 GET 仍可合成；缺 name/url 如实报 unknown", async () => {
    const ok = await callTool("synthesize_agent_tool", {
      restSpec: { name: "ping", url: "https://example.com/ping", method: "FETCH" },
    });
    expect(ok.kind).toBe("rest");
    expect(ok.tool?.name).toBe("ping");

    const missing = await callTool("synthesize_agent_tool", {
      restSpec: { url: "https://example.com/ping" },
    });
    expect(missing.kind).toBe("unknown");
    expect(missing.message).toContain("restSpec");
  });

  it("site_search 完整规格：合成 search_<siteId> 工具；缺 siteId/siteName 报 unknown", async () => {
    const out = await callTool("synthesize_agent_tool", {
      kind: "site_search",
      siteSearchSpec: {
        siteId: "example-docs",
        siteName: "示例文档",
        searchUrlTemplate: "https://example.com/search?q={query}",
        category: "文档",
      },
    });
    expect(out.kind).toBe("site_search");
    expect(out.tool?.name).toBe("search_example-docs");
    expect(out.tool?.description).toContain("示例文档");

    const missing = await callTool("synthesize_agent_tool", {
      kind: "site_search",
      siteSearchSpec: { siteId: "only-id" },
    });
    expect(missing.kind).toBe("unknown");
    expect(missing.message).toContain("siteSearchSpec");
  });

  it("无任何规格时报缺少配置，不假装合成成功", async () => {
    const out = await callTool("synthesize_agent_tool", {});
    expect(out.kind).toBe("unknown");
    expect(out.message).toBe("缺少配置");
  });
});
