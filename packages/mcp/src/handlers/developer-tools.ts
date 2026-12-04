/**
 * 开发者工具域：意图解析 / 配色和谐 / 联邦推荐 / 推测规则 / 动态工具合成。
 * 都是纯计算（不落库），输入来自 @navhub/core 的算法矩阵。
 */
import {
  analyzeColorPalette,
  compileSpeculationRules,
  generateFallbackLinkTags,
  parseOpenApiToSpecs,
  parseSpeculativeIntent,
  privatizeVector,
  rankItemsWithPrivacy,
  renderSpeculationRulesScript,
  synthesizeRestTool,
  synthesizeSiteSearchTool,
  type MinimalOpenApiSpec,
} from "@navhub/core";
import {
  AnalyzeColorHarmonyInput,
  CompileSpeculationRulesInput,
  EvaluateDeveloperIntentInput,
  GetFederatedRecommendationsInput,
  SynthesizeAgentToolInput,
  requireScope,
  type ToolContext,
} from "../tools.ts";
import { ok, type Handler, type HandlerDeps } from "./shared.ts";

export const developerToolHandlers = {
// 解析开发者意图输入（JWT/Cron/Curl/颜色/时间戳/Base64 等）；无匹配返回提示。
  async evaluate_developer_intent(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    requireScope(tc, "read");
    const input = EvaluateDeveloperIntentInput.parse(args ?? {});
    const result = parseSpeculativeIntent(input.input);
    if (!result) {
      return ok({
        matched: false,
        query: input.input,
        message: "未匹配到特定开发者意图语法模式（可尝试输入 JWT、Cron、Curl、颜色、时间戳或 Base64）",
      });
    }
    return ok({ matched: true, ...result });
  },

// 分析配色方案的和谐度并返回报告。
  async analyze_color_harmony(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    requireScope(tc, "read");
    const input = AnalyzeColorHarmonyInput.parse(args ?? {});
    const report = analyzeColorPalette(input.palette, input.foreground, input.background);
    return ok({ success: true, ...report });
  },

// 联邦推荐：本地向量与全局向量加权排序，开启隐私时先加噪。
  async get_federated_recommendations(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    requireScope(tc, "read");
    const input = GetFederatedRecommendationsInput.parse(args ?? {});
    const globalVec = input.globalVector ?? input.localVector.map(() => 0);
    const results = rankItemsWithPrivacy(
      input.localVector,
      globalVec,
      input.candidates,
      input.personalWeight
    );
    const privatized = input.privatize ? privatizeVector(input.localVector, input.epsilon) : undefined;
    return ok({
      count: results.length,
      recommendations: results,
      privacy: input.privatize ? { epsilon: input.epsilon, privatizedVector: privatized } : undefined,
    });
  },

// 编译推测预加载规则：无符合阈值或安全过滤的规则时返回空规则与提示。
  async compile_speculation_rules(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    requireScope(tc, "read");
    const input = CompileSpeculationRulesInput.parse(args ?? {});
    const payload = compileSpeculationRules(input.candidates, {
      prerenderConfidenceThreshold: input.prerenderConfidenceThreshold,
      prefetchConfidenceThreshold: input.prefetchConfidenceThreshold,
      maxPrerenderCount: input.maxPrerenderCount,
      maxPrefetchCount: input.maxPrefetchCount,
    });
    if (!payload) {
      return ok({
        hasRules: false,
        rules: null,
        script: "",
        fallbackTags: [],
        message: "无符合阈值或安全过滤条件的推测预加载规则",
      });
    }
    return ok({
      hasRules: true,
      rules: payload,
      script: renderSpeculationRulesScript(payload),
      fallbackTags: generateFallbackLinkTags(payload),
    });
  },

// 按 kind 合成 Agent 工具定义：站内搜索、OpenAPI 或 REST 三种来源。
  async synthesize_agent_tool(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    requireScope(tc, "read");
    const input = SynthesizeAgentToolInput.parse(args ?? {});

    if (input.kind === "site_search" && input.siteSearchSpec) {
      const synthesized = synthesizeSiteSearchTool(input.siteSearchSpec);
      return ok({
        kind: "site_search",
        tool: synthesized.definition,
        exampleInvocation: synthesized.handler({ query: "example" }),
      });
    }

    if (input.kind === "openapi" && input.openApiSpec) {
      const specs = parseOpenApiToSpecs(input.openApiSpec as MinimalOpenApiSpec);
      const tools = specs.map((s) => synthesizeRestTool(s).definition);
      return ok({
        kind: "openapi",
        count: tools.length,
        tools,
      });
    }

    if (input.restSpec) {
      const synthesized = synthesizeRestTool(input.restSpec);
      return ok({
        kind: "rest",
        tool: synthesized.definition,
      });
    }

    return ok({
      kind: "unknown",
      message: "缺少 restSpec、siteSearchSpec 或 openApiSpec 有效配置",
    });
  },
} satisfies Record<string, Handler>;
