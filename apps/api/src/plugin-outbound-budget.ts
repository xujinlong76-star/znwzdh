/**
 * 插件域共享出站预算（P0-5，2026-12-08 扫描）。
 *
 * 原来这份预算只定义在 plugin-audit.ts 里，`POST /api/plugins/check-urls`
 * 既不受它约束、自身 `FETCH_CONCURRENCY = 5` 的分批也形同虚设（tasks 数组在
 * map 时就把 30 个请求全发出去了）。把预算提到独立模块，体检与巡检共用一份
 * 窗口额度，避免匿名端点在 30 次/分钟的限流下仍能扇出约 900 个连接。
 *
 * 口径与体检保持一致：并发 2、窗口 600 次/分钟、窗口 60s。
 */
import { OutboundBudget } from "./outbound-budget.ts";

export const AUDIT_OUTBOUND_BUDGET = new OutboundBudget({
  maxConcurrent: 2,
  maxPerWindow: 600,
  windowMs: 60_000,
});
