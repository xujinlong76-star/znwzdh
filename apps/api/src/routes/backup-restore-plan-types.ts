/**
 * 恢复错误分类、书签导出可见性与恢复计划类型（从 backup.ts 拆出，文件行数棘轮真实拆分）。
 * 逻辑原样移动，backup.ts 转出保持既有导入口径。
 */
import type { NavHubColdBackup } from "@navhub/core";
import { isPubliclyVisibleSite } from "../storage.ts";

/**
 * 把恢复失败的原始错误归成可上报的类别。
 *
 * 只回类别、不回 message：数据库报错里常带着具体值（重复的 URL、约束名），
 * 那是用户数据，不该出现在 HTTP 响应里；但「是重复键还是外键」对修正备份
 * 是决定性信息，所以必须有，且要跨方言识别（SQLite 与 PG 的措辞完全不同）。
 */
export function classifyRestoreError(err: unknown): "duplicate_key" | "foreign_key" | "not_null" | "schema" | "unknown" {
  const message = String((err as Error)?.message ?? err ?? "");
  if (/UNIQUE constraint|duplicate key|PRIMARY KEY|主键/i.test(message)) return "duplicate_key";
  if (/FOREIGN KEY|foreign key|外键/i.test(message)) return "foreign_key";
  if (/NOT NULL|not-null|非空/i.test(message)) return "not_null";
  if (/no such (table|column)|does not exist|不存在/i.test(message)) return "schema";
  return "unknown";
}

/**
 * 匿名书签导出 (`GET /api/export/bookmarks.html`) 的站点可见性判据（批次 H）。
 *
 * 与 `/api/sites` / `/api/storage` 的公开投影同源（`isPubliclyVisibleSite`）：
 *  - `pending` / `archived` 是编辑工作面的中间态，匿名导出不得枚举；
 *  - `enabled=false` 是管理员手动停用，任何公开投影都不应包含；
 *  - `active` / `broken` 保留（`broken` 只是暂时探活失败，链接本身仍公开）。
 *
 * 抽成具名函数（而不是散落在 filter 里）是为了让「可见性口径」有唯一出处，
 * 回归测试可以直接钉住它，避免以后某次重构又只写回 enabled !== false。
 */
export function isBookmarkExportVisibleSite(s: { enabled: boolean; status: string }): boolean {
  return isPubliclyVisibleSite(s);
}
export type RestoreMode = "merge" | "replace";

export interface RestorePlan {
  mode: RestoreMode;
  /** 需要新建的分类（merge 已按标题去重；targetParentId 为解析后的父类目） */
  plannedCategories: Array<NavHubColdBackup["categories"][number] & { targetParentId: string | null }>;
  /** 需要新建的站点及其落库分类；newId 为落库 id（replace 保包内 id） */
  plannedSites: Array<{
    site: NavHubColdBackup["sites"][number];
    targetCatId: string;
    targetSubCatId: string | null;
    newId: string;
  }>;
  /** 包内站点 id → 本库站点 id（已存在站与新建站都在内，供关系/合集改指） */
  siteIdMap: Map<string, string>;
  skipped: { duplicateCategories: number; invalidUrls: number; duplicateUrls: number };
  /** replace 模式将清空的平台域现量（dryRun 申报用） */
  wouldDelete?: Record<string, number>;
}

const KNOWN_SITE_STATUSES = new Set(["active", "pending", "broken", "archived"]);

/** 恢复站点状态：包内 status 合法则原样用，旧包无 status 时按 enabled 反推 */
export function restoredSiteStatus(site: NavHubColdBackup["sites"][number]): "active" | "pending" | "broken" | "archived" {
  if (site.status && KNOWN_SITE_STATUSES.has(site.status)) {
    return site.status as "active" | "pending" | "broken" | "archived";
  }
  return site.enabled === false ? "archived" : "active";
}
