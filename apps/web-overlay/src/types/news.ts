/**
 * 快讯栏目前端类型（SPEC-NEWS-PILOT-2026-12-04 §2 / §4）。
 *
 * 契约唯一来源是后端已提交的 `packages/core/src/rest-responses.ts`（34461bcb5），
 * 由 `node scripts/generate-rest-contract-types.mjs` 生成到
 * `@/lib/rest-contracts.generated.ts`。本文件**禁止再手抄一份字段清单**：
 * 只从生成物做类型派生，保证前端类型与后端契约逐字段对齐；契约改字段时
 * tsc 会直接报错，而不是静默漂移。
 *
 * 运行时口径（GET /api/news）：
 *   - 200 响应：{ ok: true, degraded: string | null, total: number, items: NewsItem[] }；
 *   - 中枢不可达不是 HTTP 200 的一种：`hubGet` 直接返回 null，由页面翻译成
 *     `{ rawItems: null, degraded: true }`（AC-C4：不拿空清单/旧条目冒充成功）。
 */
import type { NewsListResponse } from '@/lib/rest-contracts.generated'

/** GET /api/news 的单条快讯（字段从生成契约派生，勿在此手写）。 */
export type NewsItem = NewsListResponse['items'][number]

/** 组件 props 语义别名：强调这是 API 原始 DTO；视图模型见 components/news/news-feed.ts。 */
export type NewsItemDto = NewsItem

/** 快讯三态（与 scene_submissions 同口径）。公开列表只返回 approved。 */
export type NewsItemStatus = NewsItem['status']

export type { NewsListResponse }
