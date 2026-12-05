/**
 * 算法域工具：架构配方 / 技术对比 / 自治修复 / 技术路径 / 栈兼容 / 站点聚类。
 * 这些是 @navhub/core 里预设知识库（配方、技术图）的只读投影，除了 heal 会审计。
 */
import {
  analyzeStackCompatibility,
  autoClusterSites,
  findMatchingArchitectureRecipe,
  findShortestTechPath,
  parseTechComparisonQuery,
  PRESET_RECIPES,
  PRESET_TECH_GRAPH,
  runAutonomousHealing,
} from "@navhub/core";
import {
  AnalyzeStackCompatibilityInput,
  ClusterSitesInput,
  CompareTechnologiesInput,
  FindTechPathInput,
  GetArchitectureRecipeInput,
  HealBrokenSiteInput,
  requireScope,
  type ToolContext,
} from "../tools.ts";
import { fail, ok, type Handler, type HandlerDeps } from "./shared.ts";

export const algorithmHandlers = {
// 按查询匹配预设架构配方；无匹配时返回可用配方清单。
  async get_architecture_recipe(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    requireScope(tc, "read");
    const input = GetArchitectureRecipeInput.parse(args ?? {});
    const matched = findMatchingArchitectureRecipe(input.query);
    if (!matched) {
      return ok({ matched: false, query: input.query, availableRecipes: PRESET_RECIPES.map((r) => ({ id: r.id, title: r.title, targetGoal: r.targetGoal })) });
    }
    return ok({ matched: true, recipe: matched });
  },

// 解析技术对比查询并返回预设对比矩阵；无矩阵时返回提示。
  async compare_technologies(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    requireScope(tc, "read");
    const input = CompareTechnologiesInput.parse(args ?? {});
    const matrix = parseTechComparisonQuery(input.query);
    if (!matrix) {
      return ok({ matched: false, query: input.query, note: "未找到预设对比矩阵，请尝试 'react vs vue', 'cursor vs vscode', 'pnpm vs bun', 'ollama vs vllm'" });
    }
    return ok({ matched: true, matrix });
  },

// 诊断故障站点：只给根因、归档快照与替代推荐，不改数据，并审计。
  async heal_broken_site(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    const { ctx } = deps;
    requireScope(tc, "write");
    const input = HealBrokenSiteInput.parse(args ?? {});
    const site = await ctx.repo.getSite(input.idOrUrl);
    if (!site) return fail("未找到站点：" + input.idOrUrl);

    const peers = await ctx.repo.listSites({ categoryId: site.categoryId, status: "active", limit: 20 });
    const report = runAutonomousHealing({
      siteId: site.id,
      url: site.url,
      title: site.title,
      categoryId: site.categoryId,
      tags: site.tags,
      availablePeers: peers,
    });

    await ctx.repo.audit({
      actor: tc.actor,
      actorKind: "mcp",
      action: "site.heal",
      target: site.id,
      diff: {
        recommendedAction: report.recommendedAction,
        waybackFallbackUrl: report.waybackFallbackUrl,
        suggestedCount: report.suggestedReplacements.length,
      },
    });

    // 返回体必须说清"只诊断、没改数据"：healed:true 会让 Agent 认为站点已修复，
    // 于是不再调 set_status / 不再排队重抓，故障站点带着"已自愈"的记录一直留在库里。
    return ok({
      healed: false,
      diagnosed: true,
      applied: false,
      siteId: site.id,
      recommendedAction: report.recommendedAction,
      note: "本工具只做诊断（根因 + 归档快照 + 替代品推荐），不改动站点数据。需要落库请显式调用 set_status 或 update_site。",
      report,
    });
  },

// 在预设技术图上找两项技术间的最短路径。
  async find_tech_path(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    requireScope(tc, "read");
    const input = FindTechPathInput.parse(args ?? {});
    const pathResult = findShortestTechPath(input.from, input.to, PRESET_TECH_GRAPH);
    return ok({ success: true, ...pathResult });
  },

// 分析一组技术的栈兼容性并返回报告。
  async analyze_stack_compatibility(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    requireScope(tc, "read");
    const input = AnalyzeStackCompatibilityInput.parse(args ?? {});
    const report = analyzeStackCompatibility(input.techs, PRESET_TECH_GRAPH);
    return ok({ success: true, ...report });
  },

// 对同类目活跃站点聚类：最多取 100 条，按目标簇数分组。
  async cluster_sites(deps: HandlerDeps, args: unknown, tc: ToolContext) {
    const { ctx } = deps;
    requireScope(tc, "read");
    const input = ClusterSitesInput.parse(args ?? {});
    const list = await ctx.repo.listSites({
      categoryId: input.categoryId,
      limit: 100,
      status: "active",
    });
    const items = list.map((s) => ({
      id: s.id,
      title: s.title,
      url: s.url,
      tags: s.tags || [],
    }));
    const result = autoClusterSites(items, input.targetK);
    return ok({ success: true, ...result });
  },
} satisfies Record<string, Handler>;
