/**
 * 备份恢复纯助手（条目上限/错误归类/书签导出可见性）：自 routes/backup.ts 提取，
 * 行为逐字不变；原文件 re-export 保调用面（file-line-ratchet 存量拆分 2026-12-26）。
 */
import { isPubliclyVisibleSite } from "../storage.ts";

/**
 * 单次恢复的条目上限。
 *
 * 4MB bodyLimit 只能限制字节数，拦不住“十万条超短记录”这种形状；恢复是
 * admin 触发的全量写事务，一旦在中途被 OOM/超时打断，回滚成本同样高。
 * 上限按实际导航库量级给足余量（导出端 EXPORT_MAX_SITES 是 2 万）。
 */
const RESTORE_MAX_CATEGORIES = 2_000;
const RESTORE_MAX_SITES = 50_000;
const RESTORE_MAX_RELATIONS = 200_000;
const RESTORE_MAX_TAGS = 50_000;
const RESTORE_MAX_COLLECTIONS = 10_000;
const RESTORE_MAX_PLUGINS = 10_000;

/**
 * 条目上限检查（同步/异步共用）：超限返回说明，未超限返回 null。
 * 入参只认条目面：信封校验产物（OpenBackupResult.backup）与整包
 * NavHubColdBackup 都满足此形状。
 */
export function restoreTooLarge(backup: {
  categories: readonly unknown[];
  sites: readonly unknown[];
  relations?: readonly unknown[];
  tags?: readonly unknown[];
  collections?: readonly unknown[];
  plugins?: readonly unknown[];
}): string | null {
  const checks: Array<[string, number, number]> = [
    ["分类", backup.categories.length, RESTORE_MAX_CATEGORIES],
    ["站点", backup.sites.length, RESTORE_MAX_SITES],
    ["关系", backup.relations?.length ?? 0, RESTORE_MAX_RELATIONS],
    ["标签", backup.tags?.length ?? 0, RESTORE_MAX_TAGS],
    ["合集", backup.collections?.length ?? 0, RESTORE_MAX_COLLECTIONS],
    ["插件", backup.plugins?.length ?? 0, RESTORE_MAX_PLUGINS],
  ];
  for (const [name, count, max] of checks) {
    if (count > max) return `备份条目过多：${name} ${count}/${max}`;
  }
  return null;
}

/**
 * 恢复端点专用的 body 上限（16MB）。
 *
 * 全局 bodyLimit 是 4MB，而备份包实测约 **187 字节/站点**：4MB 只够约 2.1 万条，
 * 于是「最多 5 万条」这条声明在真实数据上根本达不到（用户会收到传输层的 413，
 * 而不是我们那条「备份条目过多」的说明）。16MB 覆盖 5 万条（约 9.27MB）并留余量。
 * 只对这两个恢复端点放宽，其余接口仍走全局 4MB。
 */
export const RESTORE_BODY_LIMIT_BYTES = 16 * 1024 * 1024;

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
