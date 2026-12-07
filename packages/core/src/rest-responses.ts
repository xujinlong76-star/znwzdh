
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
export * from "./rest-responses/local-contracts.ts";
