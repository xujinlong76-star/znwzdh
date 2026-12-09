/**
 * MCP 工具定义（模型可调用的函数）。
 *
 * 安全模型（对齐 MCP 官方 Security Best Practices）：
 *
 *  1. **读 / 写分级**：只读工具（search_sites / get_site / list_categories / get_stats）
 *     不需要额外授权；写工具（create_site / update_site / set_status）需要 token 带 write scope。
 *  2. **危险操作默认 dryRun**：批量导入必须先以 dryRun=true 预览，
 *     让调用方（Agent）在真正落库前确认影响范围。
 *  3. **幂等键**：写工具接受 idempotencyKey，重复调用不会产生重复站点。
 *  4. **审计**：所有写操作落 audit_logs，actor 标记为 mcp:<tokenName>。
 *  5. **输入上限**：批量操作有条数上限，避免一次调用把库塞爆。
 *
 * 这些约束不是"文档里的建议"，而是写在代码里、有测试覆盖的硬边界。
 */
import { z } from "zod";

export type McpScope = "read" | "write" | "admin";

export interface ToolContext {
  /** 当前调用身份（token 名），用于审计 */
  actor: string;
  scopes: McpScope[];
  has(scope: McpScope): boolean;
  /**
   * 归属用户身份（B2 用户域工具）：个人令牌（api_tokens.owner_identity）非空，
   * 实例级令牌 / 静态引导 token 为 null。用户域工具据此限定数据可见范围。
   */
  ownerIdentity?: string | null;
}

export class McpAuthError extends Error {
  /** 显式字段（不用参数属性语法：Node 的 strip-only 模式不支持） */
  readonly requiredScope: McpScope;

// 构造权限错误：消息与缺失的 scope。
  constructor(message: string, requiredScope: McpScope) {
    super(message);
    this.name = "McpAuthError";
    this.requiredScope = requiredScope;
  }
}

/**
 * 校验调用身份是否有所需 scope，缺失时抛 McpAuthError。
 * @param ctx 调用身份上下文
 * @param scope 所需权限：read / write / admin
 */
export function requireScope(ctx: ToolContext, scope: McpScope): void {
  if (!ctx.has(scope)) {
    throw new McpAuthError("缺少 " + scope + " 权限（当前身份：" + ctx.actor + "）", scope);
  }
}

/**
 * 实例级写工具清单（P0-4，2026-12-08 扫描）。
 *
 * 个人令牌（`api_tokens.owner_identity` 非空）设计上只操作用户域数据，但此前
 * MCP 只校验 `write` scope，普通用户给自己签发 read,write 令牌就能创建/改/删
 * 全站目录。这份名单里的工具对个人令牌一律不可见、不可调用。
 */
export const INSTANCE_WRITE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "create_site",
  "update_site",
  "set_status",
  "batch_import",
  "health_check",
  "delete_site",
  "refresh_site",
  "install_plugin",
]);

/**
 * 实例级写权限：先要求 write scope，再拒绝任何个人令牌。
 * @param ctx 调用身份上下文
 * @param scope 所需权限
 */
export function requireInstanceScope(ctx: ToolContext, scope: McpScope): void {
  requireScope(ctx, scope);
  if (ctx.ownerIdentity) {
    throw new McpAuthError("个人令牌只能操作用户域数据，不能执行实例级写操作（工具：" + ctx.actor + "）", scope);
  }
}

/**
 * 输入 schema 的单一事实源在 @navhub/core（packages/core/src/mcp-schemas.ts）。
 * 放那里的原因：apps/api 要用同一份定义生成 OpenAPI，而 @navhub/mcp 依赖 @navhub/api，
 * 反向引用会成环；下沉到 core 后两边都能取到，且不会再长出第二份字段清单。
 */
import {
  MAX_BATCH_ITEMS,
  SearchSitesInput,
  GetSiteInput,
  ListCategoriesInput,
  ListFacetsInput,
  CreateSiteInput,
  UpdateSiteInput,
  SetStatusInput,
  BatchImportInput,
  HealthCheckInput,
  GetTrendingInput,
  GetHotlistInput,
  GetTodayBriefInput,
  ListTagsInput,
  RefreshSiteInput,
  RunJobInput,
  ListJobsInput,
  ListCollectionsInput,
  GetCollectionInput,
  ListPluginsInput,
  InstallPluginInput,
  StarPluginInput,
  UpdatePluginInput,
  SearchPluginsInput,
  DeleteSiteInput,
  ExportSitesInput,
  GetArchitectureRecipeInput,
  CompareTechnologiesInput,
  HealBrokenSiteInput,
  FindTechPathInput,
  AnalyzeStackCompatibilityInput,
  ClusterSitesInput,
  SyncCrdtOperationsInput,
  EvaluateDeveloperIntentInput,
  AnalyzeColorHarmonyInput,
  GetFederatedRecommendationsInput,
  CompileSpeculationRulesInput,
  SynthesizeAgentToolInput,
  ExchangeP2pMeshInput,
  GetAlternativesInput,
  ResolveWaybackInput,
  ListFavoritesInput,
  SearchFavoritesInput,
  ListFavoriteFoldersInput,
  ListSearchHistoryInput,
  GetProfileSummaryInput,
} from "@navhub/core";

export {
  MAX_BATCH_ITEMS,
  ListFavoritesInput,
  SearchFavoritesInput,
  ListFavoriteFoldersInput,
  ListSearchHistoryInput,
  GetProfileSummaryInput,
  SearchSitesInput,
  GetSiteInput,
  ListCategoriesInput,
  ListFacetsInput,
  CreateSiteInput,
  UpdateSiteInput,
  SetStatusInput,
  BatchImportInput,
  HealthCheckInput,
  GetTrendingInput,
  GetHotlistInput,
  GetTodayBriefInput,
  ListTagsInput,
  RefreshSiteInput,
  RunJobInput,
  ListJobsInput,
  ListCollectionsInput,
  GetCollectionInput,
  ListPluginsInput,
  InstallPluginInput,
  StarPluginInput,
  UpdatePluginInput,
  SearchPluginsInput,
  DeleteSiteInput,
  ExportSitesInput,
  GetArchitectureRecipeInput,
  CompareTechnologiesInput,
  HealBrokenSiteInput,
  FindTechPathInput,
  AnalyzeStackCompatibilityInput,
  ClusterSitesInput,
  SyncCrdtOperationsInput,
  EvaluateDeveloperIntentInput,
  AnalyzeColorHarmonyInput,
  GetFederatedRecommendationsInput,
  CompileSpeculationRulesInput,
  SynthesizeAgentToolInput,
  ExchangeP2pMeshInput,
  GetAlternativesInput,
  ResolveWaybackInput,
};

/** 工具元数据清单（同源：OpenAPI 的 x-mcp-tools 也取这一份） */
import { MCP_TOOL_DEFS, type ToolDefinition } from "@navhub/core";

export type { ToolDefinition };

/** 兼容旧导出名：历史代码与测试都以 TOOL_DEFS 取工具清单 */
export const TOOL_DEFS: ToolDefinition[] = MCP_TOOL_DEFS;


/**
 * 按名查工具定义。
 * @param name 工具名
 * @returns 工具定义，未找到返回 undefined
 */
export function toolByName(name: string): ToolDefinition | undefined {
  return TOOL_DEFS.find((t) => t.name === name);
}
