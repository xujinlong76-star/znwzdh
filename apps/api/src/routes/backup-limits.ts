/**
 * 书签导出与冷备恢复的条目上限校验（自 routes/backup.ts 拆分，行数棘轮治理）。
 */
export const EXPORT_MAX_SITES = Math.max(100, Number(process.env.NAVHUB_EXPORT_MAX_SITES || 20_000));

export const RESTORE_MAX_CATEGORIES = 2_000;
export const RESTORE_MAX_SITES = 50_000;
export const RESTORE_MAX_RELATIONS = 200_000;
export const RESTORE_MAX_TAGS = 50_000;
export const RESTORE_MAX_COLLECTIONS = 10_000;
export const RESTORE_MAX_PLUGINS = 10_000;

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
