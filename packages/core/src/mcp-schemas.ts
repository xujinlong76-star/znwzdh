/**
 * MCP / REST 共用的输入契约（zod 单一事实源）
 *
 * 为什么放在 core：
 *   apps/api 不能 import @navhub/mcp —— @navhub/mcp 反过来依赖 @navhub/api
 *   （它要复用 api 的仓储与业务函数），反向引用会成环。
 *   把 zod 定义下沉到 core 之后，MCP 工具与 REST 端点都从这一份定义取，
 *   OpenAPI 文档与 MCP inputSchema 再用 zod 4 原生的 z.toJSONSchema
 *   （core/src/json-schema.ts）从同一份定义生成 —— 不存在第二份手写清单。
 */

import { z } from "zod";
import {
  FACET_MAX_JSON_LENGTH,
  FACET_MAX_KEY_LENGTH,
  FACET_MAX_KEYS,
  FACET_MAX_VALUE_LENGTH,
  FACET_MAX_VALUES_PER_KEY,
} from "./facets.ts";
import { MAX_SEARCH_QUERY_LENGTH } from "./search-limits.ts";
import { TelemetryEventBody, TelemetryVitalsBody } from "./contracts/telemetry.ts";
import { JOB_PAYLOAD_KINDS, type JobPayloadKind } from "./job-payloads.ts";

/** 批量写入的硬上限，防止单次调用造成不可控影响 */
export const MAX_BATCH_ITEMS = 100;

/**
 * 只接受 http(s) 绝对地址的 URL 字段。
 *
 * `z.string().url()` 太宽：`javascript:`、`data:`、`file:`、`blob:` 都能通过（本机
 * zod 4.6.7 实测）。而 MCP 的 `create_site` / `batch_import` 是 **parse 完直接入库**
 * （packages/mcp/src/handlers/sites.ts 里没有任何二次校验），伪协议一旦进库，
 * 前端 `<a href>`、书签/JSON 导出、`canonicalizeUrl`（非 http 原样返回）都会把它
 * 当成正常站点处理。协议白名单放在契约层，是为了让 REST、MCP、OpenAPI 文档
 * 三条入口共用同一个口径——`plugin-manifest.ts` 头部那句「与入库 httpUrl schema
 * 同口径」此前并没有对应的 schema，现在就是这里。
 */
export function httpUrl(label = "必须是 http(s) 绝对地址") {
  return z
    .string()
    .url(label)
    .refine((value) => {
      // 控制字符这一行正常情况下够不到：`.url()` 已按 WHATWG 口径剥掉 Tab/LF/CR，
      // 传进来的就是浏览器会用的那个串。留着是为了 zod 一改规范化行为时，
      // `java\nscript:` 这类变体不会悄悄变成放行。
      // userinfo：`https://显示名@真实域` 的权威域是后面那个，是钓鱼的常用显示手法。
      if (/[\u0000-\u001f\u007f]/.test(value)) return false;
      try {
        const u = new URL(value);
        if (u.protocol !== "http:" && u.protocol !== "https:") return false;
        if (u.username || u.password) return false;
        return true;
      } catch {
        return false;
      }
    }, label);
}

/** 短链目标的最大长度：与 POST /api/shortlinks 的入库上限保持一致 */
export const MAX_SHORTLINK_TARGET_LENGTH = 500;

/**
 * 短链 `/s/<code>` 允许跳转的唯一目标：站内 `/marketplace/` 路径。
 *
 * 光看字面前缀不够，有三个真实逃逸口：
 *   - 控制字符：浏览器解析前会删掉 Tab/LF/CR，`/\t/marketplace/x` 到我们手里是
 *     站内路径、到浏览器手里是协议相对地址 `//evil.com`。
 *   - 反斜杠：Windows/IE 兼容口径把 `\` 当 `/`，`/\marketplace` 同样变成站外。
 *   - 点段：`/marketplace/../../admin` 前缀过关，但规范化后落在 `/admin`；
 *     放在 `new URL()` 之后判断，才能和浏览器真正打开的路径对齐。
 * 入库（POST /api/shortlinks）、读回（resolveShortLink）与跳转（Next /s/[code]）
 * 三处共用这一个口径；apps/web 不依赖 @navhub/core，那一份只能在
 * `src/app/s/[code]/route.ts` 里保持同构，由 test/shortlink-target.test.ts 锁住。
 */
export function isInternalShortLinkTarget(target: string): boolean {
  if (!target || target.length > MAX_SHORTLINK_TARGET_LENGTH) return false;
  if (/[\u0000-\u001f\u007f]/.test(target)) return false;
  if (!target.startsWith("/marketplace/") || target.startsWith("//")) return false;
  if (target.includes("\\")) return false;
  try {
    const resolved = new URL(target, "http://navhub.internal");
    return resolved.origin === "http://navhub.internal" && resolved.pathname.startsWith("/marketplace/");
  } catch {
    return false;
  }
}

export type McpScope = "read" | "write" | "admin";

/** 站点分面内容（写入）预算：与查询过滤共用 core 的同一份常量 */
export const SiteFacetsInput = z
  .record(
    z.string().min(1).max(FACET_MAX_KEY_LENGTH),
    z.array(z.string().min(1).max(FACET_MAX_VALUE_LENGTH)).max(FACET_MAX_VALUES_PER_KEY),
  )
  .refine((obj) => Object.keys(obj).length <= FACET_MAX_KEYS, {
    message: `facets 最多 ${FACET_MAX_KEYS} 个键`,
  });

/** 查询过滤额外接受整段 JSON 字符串（与 REST GET 的可移植写法同口径，预算由 clampFacetFilter 统一） */
export const FacetFilterInput = z.union([SiteFacetsInput, z.string().max(FACET_MAX_JSON_LENGTH)]);

export const SearchSitesInput = z.object({
  query: z.string().max(MAX_SEARCH_QUERY_LENGTH).describe("检索关键词，支持中文、拼音、首字母与语义检索"),
  limit: z.number().int().min(1).max(50).default(10).describe("返回条数上限"),
  categoryId: z.string().optional().describe("限定类目（含其子类目）"),
  tag: z.string().optional().describe("限定标签"),
  facets: FacetFilterInput.optional().describe("限定分面属性（如 { pricing: ['free'], platform: ['web'] }）；最多 20 个键、每键 200 个值"),
});

export const GetSiteInput = z.object({
  idOrUrl: z.string().describe("站点 id 或完整网址"),
});

export const ListFacetsInput = z.object({
  categoryId: z.string().optional().describe("限定类目（可选，限定统计该分类下的分面分布）"),
  tag: z.string().optional().describe("限定标签（可选，限定统计该标签下的分面分布）"),
});

export const ListCategoriesInput = z.object({
  includeCounts: z.boolean().default(true).describe("是否返回每个类目下的站点数"),
});

export const ListPluginsInput = z.object({
  kind: z.enum(["site-pack", "workspace-preset", "theme", "search-pack", "bundle"]).optional().describe("按插件类型过滤：网址包 / 工作台预设 / 主题 / 搜索引擎包 / 组合包"),
  query: z.string().optional().describe("按名称、描述、作者关键词过滤"),
  sort: z.enum(["new", "popular", "stars", "rating", "updated"]).default("new").describe("排序：new 最新 / popular 安装最多 / stars 星标最多 / rating 评分最高 / updated 最近更新"),
  featured: z.boolean().optional().describe("只看编辑精选"),
  limit: z.number().int().min(1).max(50).default(20).describe("返回条数上限"),
  offset: z.number().int().min(0).default(0).describe("分页偏移"),
});

export const SearchPluginsInput = z.object({
  query: z.string().min(1).describe("需求描述或关键词，如「深色极简主题」「设计工具合集」「数据看板布局」"),
  kind: z.enum(["site-pack", "workspace-preset", "theme", "search-pack", "bundle"]).optional().describe("按插件类型过滤：网址包 / 工作台预设 / 主题 / 搜索引擎包 / 组合包"),
  limit: z.number().int().min(1).max(50).default(10).describe("返回条数上限"),
});

export const InstallPluginInput = z.object({
  slug: z.string().describe("插件 slug（可从 list_plugins 结果中获取）"),
  identity: z.string().optional().describe("安装归属的 identity；缺省为 mcp:<调用者标识>"),
  idempotencyKey: z.string().optional().describe("幂等键；Agent 重试不会重复安装"),
});

export const StarPluginInput = z.object({
  slug: z.string().describe("插件 slug"),
  starred: z.boolean().default(true).describe("true 点亮星标 / false 取消星标（幂等）"),
});

export const UpdatePluginInput = z.object({
  slug: z.string().describe("插件 slug"),
  manifest: z.record(z.string(), z.unknown()).describe("完整插件清单（版本号必须大于当前版本，类型不可变）"),
  changelog: z.string().max(2000).optional().describe("变更说明；审核通过后写入版本历史"),
  idempotencyKey: z.string().optional().describe("幂等键；重试不会重复提交同一版本"),
});

export const CreateSiteInput = z.object({
  url: httpUrl().describe("站点网址"),
  title: z.string().min(1).optional().describe("标题；留空则自动抓取"),
  description: z.string().optional().describe("描述；留空则自动抓取"),
  categoryId: z.string().optional().describe("子类目（叶子）id，不能传一级根；留空则按 AI 建议自动归类"),
  tags: z.array(z.string()).max(8).optional().describe("标签"),
  facets: SiteFacetsInput.optional().describe("分面属性（如 { pricing: ['free'], platform: ['web'] }）；最多 20 个键、每键 200 个值"),
  enrich: z.boolean().default(true).describe("是否自动抓取元数据并用 AI 富化"),
  idempotencyKey: z.string().optional().describe("幂等键；重复调用不会重复创建"),
});

export const UpdateSiteInput = z.object({
  id: z.string().describe("站点 id"),
  title: z.string().min(1).optional(),
  description: z.string().optional(),
  categoryId: z.string().optional().describe("目标子类目（叶子）id，不能传一级根"),
  tags: z.array(z.string()).max(8).optional(),
  facets: SiteFacetsInput.optional().describe("分面属性（如 { pricing: ['free'], platform: ['web'] }）；最多 20 个键、每键 200 个值"),
  featured: z.boolean().optional(),
});

export const SetStatusInput = z.object({
  id: z.string().describe("站点 id"),
  status: z.enum(["active", "pending", "broken", "archived"]).describe("目标状态"),
});

export const BatchImportInput = z.object({
  sites: z.array(z.object({
    url: httpUrl(),
    title: z.string().optional(),
    description: z.string().optional(),
    categoryId: z.string().optional().describe("子类目（叶子）id；传一级根会被降级到未分类"),
    tags: z.array(z.string()).max(8).optional(),
  })).min(1).max(MAX_BATCH_ITEMS).describe("待导入站点"),
  defaultCategoryId: z.string().optional().describe("未指定类目时的兜底类目，必须是子类目（叶子）"),
  dryRun: z.boolean().default(true).describe("默认 true，只返回将要做出的改动而不落库"),
  idempotencyKey: z.string().optional(),
});

export const HealthCheckInput = z.object({
  limit: z.number().int().min(1).max(200).default(50).describe("本次检查的站点数上限"),
  onlyUnchecked: z.boolean().default(false).describe("只检查从未检查过的站点"),
});

/* ---- Phase 4 新增工具 ---- */

export const GetTrendingInput = z.object({
  limit: z.number().int().min(1).max(50).default(10).describe("返回条数上限"),
});

/** MCP 全网热榜流（对齐 GET /api/hotlist）：按 source 分组，可选按来源筛选 */
export const GetHotlistInput = z.object({
  source: z.string().max(80).optional().describe("只取指定来源（如 36kr / producthunt），省略返回全部"),
  limit: z.number().int().min(1).max(50).default(10).describe("每个来源返回条数上限"),
});

/** MCP 当日/指定日简报（对齐 GET /api/brief/today，纯读不生成） */
export const GetTodayBriefInput = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("YYYY-MM-DD，省略取今天"),
});

export const ListTagsInput = z.object({
  minCount: z.number().int().min(1).default(1).describe("最少关联站点数"),
  limit: z.number().int().min(1).max(200).default(50).describe("返回条数上限"),
});

/** 标签别名归一化解析（GET /api/tags/resolve?q=...）的 query 契约 */
export const ResolveTagInput = z.object({
  q: z.string().min(1).describe("要解析的标签名 / 别名 / 拼音，必填"),
});

export const RefreshSiteInput = z.object({
  idOrUrl: z.string().describe("站点 id 或完整网址"),
  llm: z.boolean().default(false).describe("是否用 LLM 富化（默认 false，只走启发式，不消耗额度）"),
});

export const RunJobInput = z.object({
  // kind 清单单源自 job-payloads 的 JobPayloadSchemas（与 jobs.ts JobKind 的奇偶由 job-payload-schema.test.ts 钉住），不在此手写第二份。
  kind: z.enum(JOB_PAYLOAD_KINDS as [JobPayloadKind, ...JobPayloadKind[]]).describe("任务类型：health_check (健康巡检), refetch_metadata (重抓元数据), recompute_rank (重排热度), reindex (重建检索索引), site_self_healing (死链自愈诊断), token_audit (API 凭据过期与闲置巡检), purge_trash (过期回收站物理清理), taxonomy_audit (分类标签体系审计), data_retention (events/audit_logs 数据保留与明细聚合；cleanup 只 dry-run，rollup 可选 apply), plugin_governance (插件治理巡检), user_data_audit (用户数据质量巡检), backup_restore (按 staging 计划恢复站点), scheduled_backup (整库物理快照备份：VACUUM INTO/pg_dump + sha256 校验登记 + 日备7周备4轮换，手动触发需 admin), hotlist_refresh (全网热榜逐源刷新缓存), daily_brief (生成当天每日简报), drama_update_check (短剧新集检查), drama_calendar_refresh (短剧开播日历刷新), drama_rankings_refresh (短剧真榜单刷新), drama_unified_refresh (短剧统一快照刷新：由日历+榜单快照重生成 dramas.unified.json), plugin_url_health (搜索包 URL 健康探活：每天对 search-pack 种子 URL 探活一次，只记事件与审计，不自动下架), mcp_audit_reconciliation (MCP 审计/配额双写对账 ADR-0010：核对 SUM(mcp:quota:*) 与 COUNT(mcp.tool.call) 是否严格相等，超阈值告警、连续 2 天升 P0，并清理 8 天前配额键), plugin_seed_sync (官方种子同步：把代码库最新内置插件同步至数据库，手动触发), plugin_tap_sync (订阅源同步：拉一次远端清单逐条导入，手动触发), screenshot_capture (站点截图采集：按到期口径截首屏图回填详情槽，失败只登记退避重试), favorite_ask_backfill (收藏问答向量回填：补齐某用户缺失/过期的收藏 embedding 并落库，通常由问答检索自动入队), crawl_moderate (采集候选 AI 审核 shadow 标注：只写决策与证据、不自动放行候选), crawl_sources (来源注册表定时发现：按来源抓 sitemap/RSS/页面并写入待审候选), plugin_audit (插件包 URL 体检：按包抽样探活，正常入队走 POST /api/plugins/url-health/jobs 带去重), tap_sync (插件订阅源每日增量同步：遍历启用源抓取更新，版本递增走待审复检), search_ctr_aggregate (query→site CTR 先验聚合：click/impression/search 事件增量聚合为衰减计数与平滑分，只存聚合不存身份), crawl_fetch (采集执行器：扫到期 crawl_sources 发现 URL 入 crawl_tasks 队列，限速抓取产出站点候选；payload 可选 sourceId 单源触发、maxTasks/maxSources 钳制单轮规模)"),
  payload: z.record(z.string(), z.unknown()).optional().describe("任务参数（按 kind 校验：health_check 可选 siteId/limit；refetch_metadata/site_self_healing 必填 siteId；reindex 可选 siteIds/targets/vectors；token_audit 可选 expiringDays/dormantDays；purge_trash 可选 olderThanDays；taxonomy_audit 可选 dryRun/siteLimit；data_retention 支持 mode=cleanup|rollup、apply、maxDays、maxGroups、maxScan、telemetryDays；backup_restore 必填 stagingPath；scheduled_backup 可选 dir/keepDaily/keepWeekly/logical（logical=false 时只产物理快照）；plugin_tap_sync 必填 tapId；screenshot_capture 可选 siteId/limit（单站采集或每轮上限）；mcp_audit_reconciliation 可选 windowStart/windowEnd（毫秒时间戳，测试造数用，缺省取前一日 UTC 整天）；favorite_ask_backfill 必填 userId；plugin_audit 必填 slug/urls；tap_sync 无参数；search_ctr_aggregate 无参数；crawl_fetch 可选 sourceId/maxTasks/maxSources"),  /**   * 破坏性任务（backup_restore / purge_trash / scheduled_backup / data_retention apply）的确认位。
   * REST 的 POST /api/jobs 会强制它；MCP 的 run_job 本身已是 admin-only，不额外要求。
   */
  confirm: z.boolean().optional().describe("破坏性任务（backup_restore / purge_trash / scheduled_backup / data_retention apply）必须显式传 true，否则拒绝入队"),
});

export const ListJobsInput = z.object({
  status: z
    .enum(["pending", "running", "cancelling", "retrying", "done", "failed", "cancelled"])
    .optional()
    .describe("按状态过滤；缺省返回最近的全部任务。cancelling = 已要求停手、执行体在分片边界停手前的过渡态"),
  limit: z.number().int().min(1).max(100).default(20).describe("返回条数上限"),
});

export const ListFavoritesInput = z.object({
  /** 只看某个收藏夹（folderId）；缺省 = 全部收藏 */
  folder: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(200).default(50),
  offset: z.number().int().min(0).default(0),
});

/**
 * 在本人收藏内检索（MCP `search_favorites`）。
 *
 * 只读用户域工具：调用方必须是带 owner_identity 的个人令牌。
 * 检索口径与 POST /api/ask 的问答检索（apps/api/src/ask-retrieval.ts）同款：
 * 收藏子集内词法 + 语义两路召回、词法优先、阈值 0.4/0.55、词法 0 命中时纠错一次；
 * 实现在 packages/mcp 内薄写一份（见 handlers/favorites-retrieval.ts），
 * 不反向依赖 apps/api、不带任何 LLM 问答。
 */
export const SearchFavoritesInput = z.object({
  query: z.string().max(MAX_SEARCH_QUERY_LENGTH).describe("检索关键词（必填，可命中标题/描述/收藏备注/标签/网址）；空白查询返回空结果，不报错"),
  folder: z.string().min(1).optional().describe("只搜某个收藏夹（folderId，可从 list_favorite_folders 取）"),
  tag: z.string().min(1).optional().describe("只搜带某个标签的收藏"),
  limit: z.number().int().min(1).max(50).default(10).describe("返回条数上限"),
  offset: z.number().int().min(0).default(0).describe("分页偏移"),
});

/** 列出本人收藏夹（MCP `list_favorite_folders`）：无入参，范围恒为令牌归属人。 */
export const ListFavoriteFoldersInput = z.object({});

export const ListSearchHistoryInput = z.object({
  limit: z.number().int().min(1).max(200).default(20),
  offset: z.number().int().min(0).default(0),
});

export const GetProfileSummaryInput = z.object({});

export const ListCollectionsInput = z.object({
  all: z.boolean().default(false).describe("true 时包含已停用专题（默认只看启用中的）"),
});

export const GetCollectionInput = z.object({
  slug: z.string().describe("专题 slug 标识符（如 agentic-ai / frontend-starter）"),
});

export const DeleteSiteInput = z.object({
  idOrUrl: z.string().describe("站点 id 或完整网址"),
  idempotencyKey: z.string().optional().describe("幂等键；重复调用不会重复处理"),
});

export const ExportSitesInput = z.object({
  categoryId: z.string().optional().describe("限定类目"),
  status: z.enum(["active", "pending", "broken", "archived"]).optional().describe("限定状态"),
  format: z.enum(["json", "csv"]).default("json").describe("导出格式"),
  limit: z.number().int().min(1).max(1000).default(200).describe("导出条数上限"),
});

export const GetArchitectureRecipeInput = z.object({
  query: z.string().describe("架构目标或技术栈关键词（如 '协同编辑', '本地大模型', '全栈Web', '微前端'）"),
});

export const CompareTechnologiesInput = z.object({
  query: z.string().describe("技术选型对比查询（如 'react vs vue', 'cursor vs vscode', 'pnpm vs bun', 'ollama vs vllm'）"),
});

/**
 * 跨站对照输入（Batch 4 Phase 1）：只收数组，不做 transform。
 * 查询串形态（`?siteIds=a,b,c`）由 REST 路由侧先逗号切分再喂 schema；
 * MCP 侧直接传数组。数量 2–4 个，重复先去重再校验。
 */
export const CompareSitesInput = z.object({
  siteIds: z.array(z.string().min(1)).min(2).max(4),
});

export const HealBrokenSiteInput = z.object({
  idOrUrl: z.string().describe("故障/失效站点的 ID 或完整网址"),
});

export const GetAlternativesInput = z.object({
  idOrUrl: z.string().describe("目标站点 ID 或完整网址"),
  limit: z.number().int().min(1).max(20).default(6).describe("返回条数上限"),
});

export const ResolveWaybackInput = z.object({
  url: z.string().describe("待查询或自愈的目标网址或站点 ID"),
  timestamp: z.string().optional().describe("期望的历史快照时间戳（如 20240101，可选，默认取最近一次可用快照）"),
});

export const FindTechPathInput = z.object({
  from: z.string().describe("起始技术名称或 ID (如 'react', 'vue', 'fastify')"),
  to: z.string().describe("目标技术名称或 ID (如 'postgres', 'docker', 'ollama')"),
});

export const AnalyzeStackCompatibilityInput = z.object({
  techs: z.array(z.string()).min(1).describe("已选技术栈名称或 ID 列表 (如 ['react', 'nextjs', 'drizzle'])"),
});

export const ClusterSitesInput = z.object({
  categoryId: z.string().optional().describe("限定要聚类的类目 ID（不传则聚类全库站点）"),
  targetK: z.number().int().min(1).max(10).default(3).describe("目标聚类簇数 K"),
});

export const SyncCrdtOperationsInput = z.object({
  userId: z.string().optional().describe(
    "已废弃：服务端只按令牌归属人（api_tokens.owner_identity）落库，不接受调用方自称的身份；" +
    "传了且不匹配会被明确拒绝，不再静默写入他人命名空间",
  ),
  expectedVersion: z.number().int().min(0).optional().describe(
    "可选：客户端最后看到的云端版本号。带上时只做一次带前置条件的写入，冲突即返回 current 版本；" +
    "省略时服务端按刚读到的版本合流并在并发冲突时重试"
  ),
  operations: z.array(z.object({
    id: z.string(),
    type: z.enum([
      "SET_CATEGORY_PIN",
      "REORDER_CATEGORIES",
      "PIN_SITE_IN_CATEGORY",
      "UNPIN_SITE_IN_CATEGORY",
      "UPSERT_CUSTOM_CATEGORY",
      "DELETE_CUSTOM_CATEGORY",
      "UPSERT_CUSTOM_SITE",
      "DELETE_CUSTOM_SITE",
      "UPSERT_VIDEO_PROGRESS",
      "DELETE_VIDEO_PROGRESS",
    ]),
    entityId: z.string(),
    payload: z.unknown(),
    timestamp: z.number(),
    clientId: z.string(),
  })).min(1).max(200).describe("待合流的 CRDT 操作日志列表"),
});

export const EvaluateDeveloperIntentInput = z.object({
  input: z.string().describe("开发者输入的原始技术文本（如 Cron 表达式、JWT Token、Curl 命令、十六进制颜色、时间戳、JSON 字符串、Base64 或数学算式）"),
});

export const AnalyzeColorHarmonyInput = z.object({
  palette: z.array(z.string()).min(1).describe("调色板 HEX 颜色数组，例如 ['#0f172a', '#3b82f6', '#10b981']"),
  foreground: z.string().default("#ffffff").describe("文本/前景 HEX 颜色，默认 #ffffff"),
  background: z.string().default("#0f172a").describe("页面/背景 HEX 颜色，默认 #0f172a"),
});

export const GetFederatedRecommendationsInput = z.object({
  localVector: z.array(z.number()).describe("本地私有偏好向量"),
  globalVector: z.array(z.number()).optional().describe("脱敏全局偏好趋势向量（可选）"),
  candidates: z.array(z.object({
    id: z.string(),
    name: z.string(),
    featureVector: z.array(z.number()),
  })).min(1).describe("候选推荐项列表"),
  personalWeight: z.number().min(0).max(1).default(0.6).describe("私有偏好权重占比 (0.0 ~ 1.0)"),
  privatize: z.boolean().default(false).describe("是否对偏好向量进行 Laplace 差分隐私加噪"),
  epsilon: z.number().positive().default(1.0).describe("差分隐私预算 epsilon"),
});

export const CompileSpeculationRulesInput = z.object({
  candidates: z.array(z.object({
    url: z.string().describe("推测目标 URL"),
    confidence: z.number().min(0).max(1).describe("意图置信度 (0.0 ~ 1.0)"),
    predictedArrivalMs: z.number().nonnegative().describe("预计抵达耗时 (ms)"),
  })).min(1).describe("推测预加载候选列表"),
  prerenderConfidenceThreshold: z.number().min(0).max(1).default(0.82).describe("触发 Prerender 最小置信度阈值"),
  prefetchConfidenceThreshold: z.number().min(0).max(1).default(0.45).describe("触发 Prefetch 最小置信度阈值"),
  maxPrerenderCount: z.number().int().min(1).max(5).default(2).describe("允许最大预渲染数"),
  maxPrefetchCount: z.number().int().min(1).max(10).default(5).describe("允许最大预取数"),
});

export const SynthesizeAgentToolInput = z.object({
  kind: z.enum(["rest", "site_search", "openapi"]).default("rest").describe("合成源类型：rest (单端点), site_search (站点站内检索), openapi (OpenAPI 3.0 规范)"),
  restSpec: z.object({
    name: z.string(),
    description: z.string(),
    url: z.string(),
    method: z.enum(["GET", "POST", "PUT", "DELETE", "PATCH"]).default("GET"),
    headers: z.record(z.string(), z.string()).optional(),
    parameters: z.array(z.object({
      name: z.string(),
      type: z.enum(["string", "number", "boolean"]),
      description: z.string().optional(),
      required: z.boolean().optional(),
      in: z.enum(["query", "path", "body", "header"]),
      default: z.union([z.string(), z.number(), z.boolean()]).optional(),
    })).optional(),
    bodyType: z.enum(["json", "form"]).optional(),
  }).optional().describe("REST 单端点参数规格（kind=rest 时生效）"),
  siteSearchSpec: z.object({
    siteId: z.string(),
    siteName: z.string(),
    searchUrlTemplate: z.string().optional(),
    apiEndpoint: z.string().optional(),
    category: z.string().optional(),
  }).optional().describe("站点站内检索动作规格（kind=site_search 时生效）"),
  openApiSpec: z.record(z.string(), z.unknown()).optional().describe("OpenAPI 规范 JSON（kind=openapi 时生效）"),
});

export const ExchangeP2pMeshInput = z.object({
  nodeId: z.string().describe("当前节点的唯一身份 ID (如 peer_xxx)"),
  message: z.object({
    type: z.enum(["HELLO", "SYNC_REQUEST", "DELTA_BATCH", "ACK", "HEARTBEAT"]),
    senderId: z.string(),
    targetId: z.string().optional(),
    seq: z.number().int().nonnegative(),
    timestamp: z.number().int().positive(),
    payload: z.unknown(),
  }).describe("传入的 P2P 网格报文"),
});


/* ------------------------------------------------------------------ *
 * 契约注册表：OpenAPI 文档与 MCP 工具清单都从这里取，杜绝第二份手写清单
 * ------------------------------------------------------------------ */

export type ZodSchemaLike = z.ZodTypeAny;

/** 工具名 -> 输入 schema（顺序与 TOOL_DEFS 对齐；缺失的工具视为无入参） */
export const MCP_INPUT_SCHEMAS: Record<string, ZodSchemaLike> = {
  search_sites: SearchSitesInput,
  get_site: GetSiteInput,
  list_categories: ListCategoriesInput,
  create_site: CreateSiteInput,
  update_site: UpdateSiteInput,
  set_status: SetStatusInput,
  batch_import: BatchImportInput,
  health_check: HealthCheckInput,
  delete_site: DeleteSiteInput,
  export_sites: ExportSitesInput,
  get_trending: GetTrendingInput,
  list_tags: ListTagsInput,
  refresh_site: RefreshSiteInput,
  run_job: RunJobInput,
  list_jobs: ListJobsInput,
  list_collections: ListCollectionsInput,
  get_collection: GetCollectionInput,
  list_favorites: ListFavoritesInput,
  search_favorites: SearchFavoritesInput,
  list_favorite_folders: ListFavoriteFoldersInput,
  list_facets: ListFacetsInput,
  list_search_history: ListSearchHistoryInput,
  get_profile_summary: GetProfileSummaryInput,
  get_architecture_recipe: GetArchitectureRecipeInput,
  compare_technologies: CompareTechnologiesInput,
  compare_sites: CompareSitesInput,
  heal_broken_site: HealBrokenSiteInput,
  find_tech_path: FindTechPathInput,
  analyze_stack_compatibility: AnalyzeStackCompatibilityInput,
  cluster_sites: ClusterSitesInput,
  sync_crdt_operations: SyncCrdtOperationsInput,
  evaluate_developer_intent: EvaluateDeveloperIntentInput,
  analyze_color_harmony: AnalyzeColorHarmonyInput,
  get_federated_recommendations: GetFederatedRecommendationsInput,
  compile_speculation_rules: CompileSpeculationRulesInput,
  synthesize_agent_tool: SynthesizeAgentToolInput,
  exchange_p2p_mesh: ExchangeP2pMeshInput,
  get_alternatives: GetAlternativesInput,
  resolve_wayback: ResolveWaybackInput,
};

/**
 * REST 站点写入体：与 MCP 的 CreateSiteInput / UpdateSiteInput 同源派生，
 * 只在 REST 侧收紧/补齐（categoryId 必填、允许 nullable 的字段、REST 特有的
 * subCategoryId / iconKey / source / status / featured）。
 *
 * 这样两边不会再各自长出一版字段清单：MCP 加字段，REST 自动跟着有。
 */
export const SiteStatusSchema = z.enum(["active", "pending", "broken", "archived"]);

export const SiteActionSchema = z.object({
  id: z.string(),
  label: z.string(),
  // 深链模板：站点详情按 <a href> 直接消费、无 sink 兜底，协议白名单必须钉在契约层；{q} 占位符实测合法
  urlTemplate: httpUrl(),
  placeholder: z.string().optional(),
  icon: z.string().optional(),
});

export const SiteRelationSchema = z.object({
  id: z.string().optional(),
  sourceSiteId: z.string().optional(),
  targetSiteId: z.string().nullable().optional(),
  targetTitle: z.string(),
  // 前端把关联站直接渲染成 <a href>（站点详情无 sink 兜底）：伪协议入库即存储型 XSS
  targetUrl: httpUrl(),
  relationType: z.enum([
    "alternative",
    "ecosystem",
    "complementary",
    "part_of",
    "upstream",
    "mirror",
    "related",
  ]),
  isFreeOrOpenSource: z.boolean().optional(),
  note: z.string().optional(),
  confidence: z.number().min(0).max(1).optional(),
});

export const SiteLiveMetricsSchema = z.object({
  githubStars: z.number().optional(),
  latestVersion: z.string().optional(),
  openSource: z.boolean().optional(),
  license: z.string().optional(),
  latencyMs: z.number().optional(),
});

export const SiteCreateBody = CreateSiteInput.omit({ enrich: true, idempotencyKey: true }).extend({
  description: z.string().nullable().optional().describe("描述；null 表示清空"),
  categoryId: z.string().min(1).describe("类目 id（REST 侧必填）"),
  subCategoryId: z.string().nullable().optional(),
  iconKey: z.string().nullable().optional(),
  source: z.string().nullable().optional(),
  status: SiteStatusSchema.optional(),
  featured: z.boolean().optional(),
  actions: z.array(SiteActionSchema).optional().describe("快捷动作列表"),
  relations: z.array(SiteRelationSchema).optional().describe("技术关联图谱"),
  liveMetrics: SiteLiveMetricsSchema.optional().describe("实时指标/星数"),
  workspaces: z.array(z.string()).optional().describe("关联工作区 ID 列表"),
  metadata: z.record(z.string(), z.unknown()).optional().describe("动态扩展元数据"),
});

export const SiteUpdateBody = UpdateSiteInput.omit({ id: true }).extend({
  description: z.string().nullable().optional().describe("描述；null 表示清空"),
  categoryId: z.string().min(1).optional(),
  status: SiteStatusSchema.optional(),
  actions: z.array(SiteActionSchema).optional().describe("快捷动作列表"),
  relations: z.array(SiteRelationSchema).optional().describe("技术关联图谱"),
  liveMetrics: SiteLiveMetricsSchema.optional().describe("实时指标/星数"),
  workspaces: z.array(z.string()).optional().describe("关联工作区 ID 列表"),
  metadata: z.record(z.string(), z.unknown()).optional().describe("动态扩展元数据"),
});

export const CreateApiTokenInput = z.object({
  name: z.string().min(1).max(64).describe("凭据名称标识"),
  scopes: z.string().default("read").describe("权限范围，英文逗号分隔（如 'read,write' 或 'admin'）"),
  expiresAt: z.number().int().positive().nullable().optional().describe("过期时间戳（毫秒）；省略落策略上限，显式 null 请求永久"),
});

export const UpdateApiTokenInput = z.object({
  name: z.string().min(1).max(64).optional().describe("凭据名称"),
  scopes: z.string().optional().describe("权限范围"),
  expiresAt: z.number().int().positive().nullable().optional().describe("过期时间戳（毫秒）"),
});

/* ------------------------------------------------------------------ *
 * 管理面写路由的请求体契约（P1-8）
 *
 * 这些 schema 与处理器共享同一份定义：字段上限只在这里写一次，
 * OpenAPI、请求校验、契约测试不会各说一套。此前处理器内联 z.object，
 * 文档只能写「通用 object」。
 * ------------------------------------------------------------------ */

/** POST /api/sites/bulk：dryRun 默认 true，确认后才落库 */
export const SiteBulkInput = z.object({
  op: z.enum(["delete", "setCategory", "setStatus"]),
  ids: z.array(z.string().min(1)).min(1).max(200),
  categoryId: z.string().optional(),
  status: SiteStatusSchema.optional(),
  dryRun: z.boolean().default(true),
});

/** POST /api/sites/batch：批量导入（201） */
export const SiteBatchInput = z.object({
  sites: z
    .array(
      z.object({
        url: httpUrl(),
        title: z.string().min(1).optional(),
        description: z.string().nullable().optional(),
        categoryId: z.string().optional(),
        tags: z.array(z.string()).max(50).optional(),
        source: z.string().optional(),
      }),
    )
    .min(1)
    .max(200),
  defaultCategoryId: z.string().optional(),
});

export const CategoryCreateInput = z.object({
  title: z.string().min(1),
  titleEn: z.string().nullable().optional(),
  parentId: z.string().nullable().optional(),
  icon: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  sort: z.number().optional(),
  altLabels: z.array(z.string()).max(50).optional(),
  relatedCategories: z.array(z.string()).max(50).optional(),
});

export const CategoryUpdateInput = z.object({
  title: z.string().min(1).optional(),
  titleEn: z.string().nullable().optional(),
  icon: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  enabled: z.boolean().optional(),
  sort: z.number().optional(),
  altLabels: z.array(z.string()).max(50).optional(),
  relatedCategories: z.array(z.string()).max(50).optional(),
});

export const CategoryMoveInput = z.object({
  parentId: z.string().nullable(),
});

export const CategoryMergeInput = z.object({
  sourceId: z.string().min(1),
  targetId: z.string().min(1),
});

export const TagUpdateInput = z.object({
  name: z.string().min(1).max(24).optional(),
  group: z.string().min(1).max(32).optional(),
  color: z.string().max(32).nullable().optional(),
  description: z.string().max(200).nullable().optional(),
});

export const TagMergeInput = z.object({
  sourceId: z.string().min(1),
  targetId: z.string().min(1),
});

export const TagAliasInput = z.object({
  alias: z.string().min(1).max(40),
});

/** PUT /api/sites/{id}/facets 与 GET 的查询过滤共用同一份预算 */
export const FacetsUpdateInput = z.object({
  facets: SiteFacetsInput,
});

export const RelationsUpdateInput = z.object({
  relations: z.array(SiteRelationSchema).max(200),
});

export const JobPruneInput = z.object({
  olderThanDays: z.number().int().min(0).max(365).default(7),
  statuses: z.array(z.string()).default(["done", "failed", "cancelled"]),
});

export const SubmissionReviewInput = z.object({
  action: z.enum(["approve", "reject"]),
  reason: z.string().max(500).optional(),
});

/**
 * R61：存储 path 的 schema 层准入校验（与 apps/api/src/storage.ts 的
 * assertSafeStoragePath 同款，服务端再验一次）。拒绝 `..` / `.` 段、
 * 反斜杠与空段；`path` 永不直接用于文件系统路径，只作 KV 键与分发判据。
 */
export const storagePathSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine((p) => !p.includes("\\"), "存储路径不得含反斜杠")
  .refine(
    (p) => !p.trim().replace(/^\/+/, "").split("/").some((s) => s === ".." || s === "." || s === ""),
    "存储路径不得含 .. 或 . 段、不得含空段",
  );

export const StorageWriteInput = z.object({
  path: storagePathSchema,
  content: z.string(),
  message: z.string().optional(),
  ifVersion: z.number().int().nonnegative().optional(),
  /**
   * 整包文档（videos.json / navigation.json）缩水保护的二阶段确认（第一段）。
   *
   * 只带它不会放行：必须同时声明 expectedCount。否则「确认」退化成一个
   * 可以无脑加上的布尔值，保护等于没有。
   */
  confirmLargeDeletion: z.boolean().optional(),
  /** 第二段：调用方声明本次真实写入的条目数，必须与解析结果逐字相等 */
  expectedCount: z.number().int().nonnegative().optional(),
});

export const StorageDeleteInput = z.object({
  path: storagePathSchema,
});

export const MaintenanceCheckpointInput = z.object({
  mode: z.enum(["passive", "full", "restart", "truncate"]).default("passive"),
});

export const SiteAuditApplyInput = z.object({
  siteId: z.string().min(1),
  // dismiss = 驳回提案（站点保持 broken）；archive = 采纳归档提案（站点归档）
  action: z.enum(["wayback", "replacement", "dismiss", "archive"]),
  targetUrl: httpUrl().optional(),
  targetTitle: z.string().min(1).optional(),
  /** P1-2 线C：被裁决的落库提案 id；缺省时按 siteId 定位活跃提案 */
  proposalId: z.string().min(1).optional(),
});

export const TaxonomyAuditInput = z.object({
  dryRun: z.boolean().optional().default(false),
  siteLimit: z.number().int().positive().optional().default(500),
});

export const TaxonomyApplyInput = z.object({
  parentId: z.string().nullable().optional(),
  titleEn: z.string().max(60).nullable().optional(),
  icon: z.string().max(40).nullable().optional(),
});

export const TaxonomyBatchInput = z.object({
  ids: z.array(z.string()).min(1).max(100),
  action: z.enum(["apply", "dismiss"]),
});

/**
 * REST 端点 -> 契约 schema 的绑定表。
 * key 必须是 OpenAPI 路径模板（`:id` 已转成 `{id}`）+ 大写方法。
 * 未绑定的端点退回"通用 object"，不会谎报字段。
 */
export const REST_SCHEMA_BINDINGS: Record<string, { schema: ZodSchemaLike; in: "body" | "query" }> = {
  "POST /api/sites": { schema: SiteCreateBody, in: "body" },
  "PATCH /api/sites/{id}": { schema: SiteUpdateBody, in: "body" },
  "POST /api/tokens": { schema: CreateApiTokenInput, in: "body" },
  "PATCH /api/tokens/{id}": { schema: UpdateApiTokenInput, in: "body" },
  "POST /api/search": { schema: SearchSitesInput, in: "body" },
  "GET /api/search": { schema: SearchSitesInput, in: "query" },
  "POST /api/crdt/sync": { schema: SyncCrdtOperationsInput, in: "body" },
  "POST /api/design/harmony": { schema: AnalyzeColorHarmonyInput, in: "body" },
  "POST /api/speculation/rules": { schema: CompileSpeculationRulesInput, in: "body" },
  "POST /api/rank/federated": { schema: GetFederatedRecommendationsInput, in: "body" },
  "POST /api/graph/path": { schema: FindTechPathInput, in: "body" },
  "POST /api/graph/compatibility": { schema: AnalyzeStackCompatibilityInput, in: "body" },
  "POST /api/sites/cluster": { schema: ClusterSitesInput, in: "body" },
  "POST /api/comparisons": { schema: CompareTechnologiesInput, in: "body" },
  "GET /api/compare": { schema: CompareSitesInput, in: "query" },
  "POST /api/recipes": { schema: GetArchitectureRecipeInput, in: "body" },
  "POST /api/tools/synthesize": { schema: SynthesizeAgentToolInput, in: "body" },
  "POST /api/p2p/signal": { schema: ExchangeP2pMeshInput, in: "body" },
  "POST /api/jobs": { schema: RunJobInput, in: "body" },
  "POST /api/sites/heal": { schema: HealBrokenSiteInput, in: "body" },
  "POST /api/sites/alternatives": { schema: GetAlternativesInput, in: "body" },
  "POST /api/wayback": { schema: ResolveWaybackInput, in: "body" },
  "GET /api/tags": { schema: ListTagsInput, in: "query" },
  "GET /api/tags/resolve": { schema: ResolveTagInput, in: "query" },
  "GET /api/plugins/search": { schema: SearchPluginsInput, in: "query" },
  "GET /api/rank/trending": { schema: GetTrendingInput, in: "query" },
  "POST /api/sites/bulk": { schema: SiteBulkInput, in: "body" },
  "POST /api/sites/batch": { schema: SiteBatchInput, in: "body" },
  "PUT /api/sites/{id}/facets": { schema: FacetsUpdateInput, in: "body" },
  "PUT /api/sites/{id}/relations": { schema: RelationsUpdateInput, in: "body" },
  "POST /api/categories": { schema: CategoryCreateInput, in: "body" },
  "PATCH /api/categories/{id}": { schema: CategoryUpdateInput, in: "body" },
  "POST /api/categories/{id}/move": { schema: CategoryMoveInput, in: "body" },
  "POST /api/categories/merge": { schema: CategoryMergeInput, in: "body" },
  "PATCH /api/tags/{id}": { schema: TagUpdateInput, in: "body" },
  "POST /api/tags/merge": { schema: TagMergeInput, in: "body" },
  "POST /api/tags/{id}/aliases": { schema: TagAliasInput, in: "body" },
  "POST /api/jobs/prune": { schema: JobPruneInput, in: "body" },
  "PATCH /api/submissions/{number}": { schema: SubmissionReviewInput, in: "body" },
  "PUT /api/storage": { schema: StorageWriteInput, in: "body" },
  "DELETE /api/storage": { schema: StorageDeleteInput, in: "body" },
  "POST /api/admin/maintenance/checkpoint": { schema: MaintenanceCheckpointInput, in: "body" },
  "POST /api/admin/audit/apply": { schema: SiteAuditApplyInput, in: "body" },
  "POST /api/taxonomy/audit": { schema: TaxonomyAuditInput, in: "body" },
  "POST /api/taxonomy/proposals/{id}/apply": { schema: TaxonomyApplyInput, in: "body" },
  "POST /api/taxonomy/proposals/batch": { schema: TaxonomyBatchInput, in: "body" },
  // ADR-0010 阶段 A 样板：telemetry 请求体契约进 core 后，OpenAPI requestBody
  // 与服务端校验、前端类型共用同一份 schema（此前未绑定，退回通用 object）
  "POST /api/events": { schema: TelemetryEventBody, in: "body" },
  "POST /api/vitals": { schema: TelemetryVitalsBody, in: "body" },
};

/* ------------------------------------------------------------------ *
 * 工具元数据清单：与上面的 schema 同源，OpenAPI 的 x-mcp-tools 也用它
 * ------------------------------------------------------------------ */

export interface ToolDefinition {
  name: string;
  description: string;
  /** 需要的最小权限；读工具为 read */
  scope: McpScope;
  inputSchema: z.ZodTypeAny;
  /** 是否会产生持久化副作用（用于让宿主决定是否需要人工确认） */
  mutating: boolean;
}

export const MCP_TOOL_DEFS: ToolDefinition[] = [
  {
    name: "search_sites",
    description: "在网址导航库中检索站点。支持中文语义、拼音、首字母与关键词混合检索，返回带相关度解释的结果。适合回答「帮我找一个做 X 的网站」这类问题。",
    scope: "read", inputSchema: SearchSitesInput, mutating: false,
  },
  {
    name: "get_site",
    description: "按 id 或网址获取单个站点的完整信息（描述、标签、健康状态）。",
    scope: "read", inputSchema: GetSiteInput, mutating: false,
  },
  {
    name: "list_categories",
    description: "列出所有导航类目，可选返回每类站点数量。用于了解导航库结构。",
    scope: "read", inputSchema: ListCategoriesInput, mutating: false,
  },
  {
    name: "get_stats",
    description: "获取导航库总体统计（站点数、类目数、失效与待审核数量）。",
    scope: "read", inputSchema: z.object({}), mutating: false,
  },
  {
    name: "create_site",
    description: "新增一个站点。可选自动抓取元数据并用 AI 富化（分类、标签、描述）。支持幂等键；若网址已存在会返回已存在站点而不是报错。",
    scope: "write", inputSchema: CreateSiteInput, mutating: true,
  },
  {
    name: "update_site",
    description: "更新已有站点的标题、描述、类目或标签。",
    scope: "write", inputSchema: UpdateSiteInput, mutating: true,
  },
  {
    name: "set_status",
    description: "修改站点状态（active / pending / broken / archived），常用于审核投稿或标记失效链接。",
    scope: "write", inputSchema: SetStatusInput, mutating: true,
  },
  {
    name: "batch_import",
    description: "批量导入站点。默认 dryRun=true，只预览将要创建的内容；确认无误后再以 dryRun=false 真正执行。",
    scope: "write", inputSchema: BatchImportInput, mutating: true,
  },
  {
    name: "health_check",
    description: "对站点执行可用性巡检（HTTP 状态、响应耗时、重定向），并写回健康状态。lite(SQLite) 与 full(PostgreSQL) 模式均可用。",
    scope: "write", inputSchema: HealthCheckInput, mutating: true,
  },
  {
    name: "delete_site",
    description: "删除一个站点（软删除，进回收站，可恢复）。站点不存在时默认返回成功（幂等），便于 Agent 重试。",
    scope: "write", inputSchema: DeleteSiteInput, mutating: true,
  },
  {
    name: "export_sites",
    description: "导出站点清单（JSON 或 CSV），可按类目/状态过滤。适合备份、迁移到别处或交给用户下载。",
    scope: "read", inputSchema: ExportSitesInput, mutating: false,
  },
  {
    name: "get_trending",
    description: "获取热度榜（近 7 天点击 + 收藏 − 年龄惩罚，由 recompute_rank 任务重算）。适合回答「最近什么网站最热门」。",
    scope: "read", inputSchema: GetTrendingInput, mutating: false,
  },
  {
    name: "get_hotlist",
    description: "读取全网热榜流（对齐站内 /api/hotlist）：按来源分组返回实时热榜条目与抓取状态，可按来源筛选。空结果或抓取失败会带 degraded 标注，不返回编造数据。适合回答「现在各平台有什么热门 AI 项目/工具」。",
    scope: "read", inputSchema: GetHotlistInput, mutating: false,
  },
  {
    name: "get_today_brief",
    description: "读取当日（或指定日）简报：热点精选与新收录站点。纯只读：当天尚未生成时返回明确提示，不会触发生成。适合回答「今天有什么新站点/热点」。",
    scope: "read", inputSchema: GetTodayBriefInput, mutating: false,
  },
  {
    name: "list_tags",
    description: "列出全部标签及关联站点数（按热度降序）。适合了解导航库的话题分布。",
    scope: "read", inputSchema: ListTagsInput, mutating: false,
  },
  {
    name: "list_facets",
    description: "列出受控分面定义与取值分布（pricing / platform 等），可按类目或标签限定统计范围。适合在检索前了解有哪些可筛的分面维度。",
    scope: "read", inputSchema: ListFacetsInput, mutating: false,
  },
  {
    name: "refresh_site",
    description: "刷新单个站点的元数据（标题/描述/图标）：入队 refetch_metadata 任务，由 Runner 异步执行。可选 LLM 富化。",
    scope: "write", inputSchema: RefreshSiteInput, mutating: true,
  },
  {
    name: "run_job",
    description: "入队一个后台任务（health_check / refetch_metadata / recompute_rank / reindex）。任务由 Runner 异步执行，不会立即返回结果。",
    scope: "admin", inputSchema: RunJobInput, mutating: true,
  },
  {
    name: "list_jobs",
    description: "查询后台任务队列（可按状态过滤，按创建时间倒序）。run_job 只负责入队、执行是异步的：用本工具确认任务是否已执行、失败原因是什么。",
    scope: "read", inputSchema: ListJobsInput, mutating: false,
  },
  {
    name: "list_favorites",
    description: "列出**令牌归属用户自己的**收藏站点（支持按收藏夹过滤与分页）。用户域只读工具：只有带 owner_identity 的个人令牌可用，实例级令牌会被拒绝。",
    scope: "read", inputSchema: ListFavoritesInput, mutating: false,
  },
  {
    name: "search_favorites",
    description: "在**令牌归属用户自己的**收藏内检索（标题/描述/收藏备注/标签/网址），词法 + 语义两路召回，与 POST /api/ask 的问答检索同口径，但只返回候选、不做 LLM 问答。用户域只读工具：只有带 owner_identity 的个人令牌可用，实例级令牌会被拒绝。",
    scope: "read", inputSchema: SearchFavoritesInput, mutating: false,
  },
  {
    name: "list_favorite_folders",
    description: "列出**令牌归属用户自己的**收藏夹（id / 名称 / 条数）及未分夹条数；是 list_favorites / search_favorites 按夹过滤的前置。用户域只读工具：只有带 owner_identity 的个人令牌可用，实例级令牌会被拒绝。",
    scope: "read", inputSchema: ListFavoriteFoldersInput, mutating: false,
  },
  {
    name: "list_search_history",
    description: "列出**令牌归属用户自己的**最近搜索记录（按时间倒序分页）。用户域只读工具：只有带 owner_identity 的个人令牌可用。",
    scope: "read", inputSchema: ListSearchHistoryInput, mutating: false,
  },
  {
    name: "get_profile_summary",
    description: "读取**令牌归属用户自己的**个性化画像摘要（常逛类目 / 关注标签 / 收藏与搜索计数）。用户域只读工具：只有带 owner_identity 的个人令牌可用。",
    scope: "read", inputSchema: GetProfileSummaryInput, mutating: false,
  },
  {
    name: "list_collections",
    description: "列出精选专题（合集）及其条目数与排序，默认只返回启用中的专题。适合回答「有哪些专题推荐」。",
    scope: "read", inputSchema: ListCollectionsInput, mutating: false,
  },
  {
    name: "get_collection",
    description: "按 slug 获取精选专题详情及其收录的站点列表与推荐理由（note）。适合深入推荐或查看专题内容。",
    scope: "read", inputSchema: GetCollectionInput, mutating: false,
  },
  {
    name: "get_architecture_recipe",
    description: "基于 Graph-RAG 子图匹配端到端技术栈链路配方 (Architecture Recipe)，获取分层选型、替代方案与快速启动代码。",
    scope: "read", inputSchema: GetArchitectureRecipeInput, mutating: false,
  },
  {
    name: "compare_technologies",
    description: "结构化技术选型对比矩阵 (Side-by-Side Comparison Matrix)，原地对比两项技术的优缺点、权衡点、多维参数与选型裁决。",
    scope: "read", inputSchema: CompareTechnologiesInput, mutating: false,
  },
  {
    name: "compare_sites",
    description: "横向对照**令牌归属用户自己的**收藏里的 2–4 个站点：计费方式 / 价格（数值） / 支持平台 / 形态 / 是否还在维护 / 我的备注 / 迁移成本，逐维并排对照，每格带来源与核实时间，未验证标“未验证”，不排名、不打分。仅返回令牌归属人自己的收藏与备注；任一站点不在本人收藏里则整单失败。用户域只读工具：只有带 owner_identity 的个人令牌可用，实例级令牌会被拒绝。",
    scope: "read", inputSchema: CompareSitesInput, mutating: false,
  },
  {
    name: "heal_broken_site",
    description: "对故障/失效站点执行智能自愈诊断：分析失效根因，调用 Wayback 提取归档快照，并基于图谱推荐同生态健康替代品。",
    scope: "write", inputSchema: HealBrokenSiteInput, mutating: true,
  },
  {
    name: "find_tech_path",
    description: "在技术栈知识图谱中通过双向 Dijkstra 寻路，查找任意两项技术之间的协同演进链路与组合桥梁。",
    scope: "read", inputSchema: FindTechPathInput, mutating: false,
  },
  {
    name: "analyze_stack_compatibility",
    description: "分析技术选型方案的协同契合度、已覆盖与缺失的基础设施分层，并推断推荐补齐组件。",
    scope: "read", inputSchema: AnalyzeStackCompatibilityInput, mutating: false,
  },
  {
    name: "cluster_sites",
    description: "基于 K-Means++ 与语义词袋向量对站点进行自适应聚类，自动提取高频技术特征并合成可解释的类目名称与凝聚度打分。",
    scope: "read", inputSchema: ClusterSitesInput, mutating: false,
  },
  {
    name: "sync_crdt_operations",
    description: "合流多端本地优先原子操作日志 (Local-First CRDT)，具备交换律与因果收敛，无冲突同步自定义分类、站点置顶与拖拽排序。",
    scope: "write", inputSchema: SyncCrdtOperationsInput, mutating: true,
  },
  {
    name: "evaluate_developer_intent",
    description: "原地推测并计算开发者输入的技术意图（秒级解析 JWT、Cron 人类语言翻译、Curl 语法转 Fetch 代码、时间戳/颜色/Base64/JSON 实时转换），0 外部网络耗时。",
    scope: "read", inputSchema: EvaluateDeveloperIntentInput, mutating: false,
  },
  {
    name: "analyze_color_harmony",
    description: "分析 UI 调色板的美学和谐度、WCAG 2.1 对比度评级 (AAA/AA/Fail)、视觉情绪风格与改进建议。",
    scope: "read", inputSchema: AnalyzeColorHarmonyInput, mutating: false,
  },
  {
    name: "get_federated_recommendations",
    description: "基于客户端本地差分隐私 (LDP Laplace) 与群体脱敏趋势向量的协同排序推荐引擎。",
    scope: "read", inputSchema: GetFederatedRecommendationsInput, mutating: false,
  },
  {
    name: "compile_speculation_rules",
    description: "根据意图轨迹预测置信度与抵达耗时，编译原生 W3C Speculation Rules 预渲染与预取规则负载及 HTML 脚本标签。",
    scope: "read", inputSchema: CompileSpeculationRulesInput, mutating: false,
  },
  {
    name: "synthesize_agent_tool",
    description: "动态将外部 REST 端点、站点检索动作或 OpenAPI 规范合成为具备 SSRF 防护的 WebMCP 智能体工具。",
    scope: "read", inputSchema: SynthesizeAgentToolInput, mutating: false,
  },
  {
    name: "exchange_p2p_mesh",
    description: "通过无中心 WebRTC / DataChannel 网格消息协议交换多端书签 CRDT 增量并实现因果收敛。",
    scope: "read", inputSchema: ExchangeP2pMeshInput, mutating: false,
  },
  {
    name: "get_alternatives",
    description: "在洛伦兹/庞加莱双曲空间中推导目标站点的最佳平替与同生态技术，返回双曲测地线距离、同分类判定与多维替代得分。适合回答「有什么能替代 X 的工具」。",
    scope: "read", inputSchema: GetAlternativesInput, mutating: false,
  },
  {
    name: "resolve_wayback",
    description: "查询 Internet Archive Wayback 历史归档快照，为失效/下线/404 站点提供时间机器历史快照拯救链接，实现全网永久可用。",
    scope: "read", inputSchema: ResolveWaybackInput, mutating: false,
  },
  {
    name: "list_plugins",
    description: "浏览插件市场（社区共享的声明式插件：网址包 / 工作台预设 / 主题）。返回已上架插件的元数据与影响摘要（站点数 / 看板模块数 / 主题变量数）。适合回答「有什么现成的网址合集 / 工作台布局 / 主题可用」。",
    scope: "read", inputSchema: ListPluginsInput, mutating: false,
  },
  {
    name: "search_plugins",
    description: "按自然语言需求检索插件市场（网址包 / 工作台预设 / 主题）。语义模型可用时走向量检索，否则自动降级关键词并用 degraded 标注。适合回答「有没有做 X 的插件 / 更像某风格的插件」。",
    scope: "read", inputSchema: SearchPluginsInput, mutating: false,
  },
  {
    name: "install_plugin",
    description: "把一个已上架插件安装到本机（按 identity 归属）。网址包会以增量去重方式写入站点库（绝不覆盖既有数据）；工作台预设与主题由客户端消费生效。支持幂等键；未上架插件会被拒绝。",
    scope: "write", inputSchema: InstallPluginInput, mutating: true,
  },
  {
    name: "star_plugin",
    description: "点亮或取消插件星标（幂等）。星标数会进入插件市场排序与作者页统计。",
    scope: "write", inputSchema: StarPluginInput, mutating: true,
  },
  {
    name: "update_plugin",
    description: "提交插件新版本（写操作，需 write 权限）。校验完整清单、版本号严格递增且类型不可变；提交后回到 pending 待审并立即失效旧语义向量。",
    scope: "write", inputSchema: UpdatePluginInput, mutating: true,
  },
];
