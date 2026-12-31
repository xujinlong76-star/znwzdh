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

/**
 * 个人令牌（ownerIdentity 非空）可用的 MCP 工具白名单，默认拒绝。
 *
 * 与 REST 侧同一条规则（packages/core/src/authz.ts）：个人令牌的 write
 * 只在用户域有效，不得借 write 等级触达实例域（站点/插件/任务治理）；
 * read 只覆盖公开目录读面与自己的用户域数据，实例运维读面
 * （list_jobs / export_sites / get_stats / 插件清单）一律拒绝。
 * 此前 MCP 分发只按 scope 过滤，个人 write 令牌可达 delete_site /
 * install_plugin 等实例写工具——REST 的边界没有复制到 MCP。
 *
 * 白名单而非黑名单：新增工具未登记即对个人令牌不可见、不可调，
 * 不会因漏登记而越权。sync_crdt_operations 是唯一放行的写工具，
 * 其 handler 内有 requireOwnerIdentity 且落库键只认令牌归属人。
 * star_plugin 不放行：它写共享 starCount 且 actor 按令牌名记账，
 * 不是用户域数据。
 */
export const PERSONAL_TOKEN_ALLOWED_TOOLS: readonly string[] = [
  // 用户域（handler 内 requireOwnerIdentity，数据只认令牌归属人）
  "list_favorites", "search_favorites", "list_favorite_folders",
  "list_search_history", "get_profile_summary", "sync_crdt_operations",
  // 公开目录读面（无副作用、不含实例运维数据）
  "search_sites", "get_site", "list_categories", "list_tags", "list_facets",
  "get_trending", "get_hotlist", "get_today_brief",
  "list_collections", "get_collection", "get_alternatives", "compare_sites",
  "evaluate_developer_intent", "find_tech_path", "compare_technologies",
  "analyze_stack_compatibility", "cluster_sites", "get_architecture_recipe",
  "resolve_wayback",
];

/**
 * 个人令牌是否可用该工具。实例级令牌（ownerIdentity 为空）不受此闸限制，
 * 仍只受 scope 约束。
 * @param toolName 工具名
 * @param ownerIdentity 令牌归属用户，个人令牌非空
 * @returns 允许返回 true
 */
export function personalTokenMayUseTool(toolName: string, ownerIdentity?: string | null): boolean {
  if (!ownerIdentity) return true;
  return PERSONAL_TOKEN_ALLOWED_TOOLS.includes(toolName);
}
