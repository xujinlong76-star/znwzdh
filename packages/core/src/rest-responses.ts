/**
 * REST 响应契约（文档与契约测试的单一事实源）。
 *
 * 请求契约早就收敛到了 mcp-schemas 的 zod 定义，但响应体在 OpenAPI 里
 * 一直写成「通用 object」——文档不描述真实形状，前端与第三方只能读源码，
 * 而源码改了也没人知道契约破了。这里把高频只读端点的响应形状定义一次：
 *   - OpenAPI 的 components.schemas 与 200 响应的 $ref 由它生成
 *   - 端到端契约测试用同一份 schema 校验真实注入响应（漂移即红）
 *
 * 与核心 TS 类型的关系：只承诺「集成方可以依赖的稳定核心」，用
 * looseObject 允许仓储继续附带扩展字段——**新增**字段不算破坏性变更，
 * 但核心字段改名、类型降级、可空性变化会立刻被契约测试抓住。
 *
 * 刻意不做的：不为全部 100+ 端点批量补响应。契约的价值在于「被校验」，
 * 写一份没人验、又跟不上实现的 schema，比不写更容易误导调用方。
 */


// 响应契约按领域拆分到 rest-responses/（本文件只做桶导出）。
// 拆分原因：单文件 3,310 行触发行数棘轮（基线 3,014）；拆分后各文件均 < 1,000 行，
// 导出名与 RESPONSE_SCHEMA_BINDINGS 保持不变，调用方与生成器（generate-rest-contract-types.mjs /
// check-rest-contract-coverage.mjs）不受影响。
export * from "./rest-responses/site.ts";
export * from "./rest-responses/search.ts";
export * from "./rest-responses/taxonomy.ts";
export * from "./rest-responses/rank-brief.ts";
export * from "./rest-responses/scene.ts";
export * from "./rest-responses/search-history.ts";
export * from "./rest-responses/plugin-market.ts";
export * from "./rest-responses/me.ts";
export * from "./rest-responses/favorites.ts";
export * from "./rest-responses/collections.ts";
export * from "./rest-responses/plugin-lifecycle.ts";
export * from "./rest-responses/notifications.ts";
export * from "./rest-responses/videos.ts";
export * from "./rest-responses/write-receipts.ts";
export * from "./rest-responses/ops.ts";
export * from "./rest-responses/public-read.ts";
export * from "./rest-responses/taxonomy-admin.ts";
export * from "./rest-responses/submissions.ts";
export * from "./rest-responses/bindings.ts";
export * from "./rest-responses/misc.ts";
