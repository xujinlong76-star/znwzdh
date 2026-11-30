/**
 * navigation/restore 的缩水守卫（CS-P0-01，2026-11-30）。
 *
 * 事故形态：`navigation-default.json` 是年久失修的出厂默认（13 分类 / 55 站），
 * 而 `navigation.json` 是当前站表（14 分类 / 392 站）。restore 路由此前不比对
 * 条数就把默认写回导航文件，一键即可把 392 站写回 55 站；`check-default`
 * 也只验数组不验条数，拦不住。
 *
 * 判据：默认站数 < 当前站数 × 90% 即拒绝（409），与中枢写路径
 * `writeNavigationData` 的 80% 保留率（`NAVIGATION_SHRINK_KEEP_RATIO`）同族、
 * 更严一档——restore 是“一键回到出厂默认”的破坏性操作，没有二阶段确认，
 * 因此不给 80% 的松口，只给 10% 的正常删站余量。
 *
 * 纯函数：不读盘、不调接口，路由层只负责取数与返回，判据本身可单测。
 * 计数口径与 `apps/api/src/baseline.ts` 的 `countNavigationDoc` 一致：
 * 顶级 items + 二级 subCategories[].items 里的 href 条数。
 */

export const NAVIGATION_RESTORE_KEEP_RATIO = 0.9;

/** 一份导航文档里的 href 站数（顶级 items + 二级 items）。 */
export function countNavigationHrefs(data: unknown): number {
  const items = (data as { navigationItems?: unknown } | null)?.navigationItems;
  if (!Array.isArray(items)) return 0;
  let count = 0;
  for (const top of items as Array<{ items?: unknown[]; subCategories?: Array<{ items?: unknown[] }> }>) {
    for (const item of top.items ?? []) {
      if (typeof (item as { href?: unknown } | null)?.href === 'string') count++;
    }
    for (const sub of top.subCategories ?? []) {
      for (const item of sub.items ?? []) {
        if (typeof (item as { href?: unknown } | null)?.href === 'string') count++;
      }
    }
  }
  return count;
}

/** 一份导航文档里的类目数（顶级 + 二级），仅供 check-default 上报。 */
export function countNavigationCategories(data: unknown): number {
  const items = (data as { navigationItems?: unknown } | null)?.navigationItems;
  if (!Array.isArray(items)) return 0;
  let count = 0;
  for (const top of items as Array<{ subCategories?: unknown[] }>) {
    count++;
    count += Array.isArray(top.subCategories) ? top.subCategories.length : 0;
  }
  return count;
}

export interface NavigationRestoreVerdict {
  currentCount: number;
  defaultCount: number;
  minimumAllowed: number;
}

/**
 * 恢复前比对：默认站数低于当前站数 90% 即返回 verdict（调用方拒绝并告警），
 * 否则返回 null（放行）。当前站数为 0 时无法比对——返回 null，让调用方按
 * “当前文件不可读 = 待恢复”处理（见 restore 路由注释）。
 */
export function evaluateNavigationRestore(
  currentCount: number,
  defaultCount: number,
): NavigationRestoreVerdict | null {
  if (currentCount <= 0) return null;
  const minimumAllowed = Math.ceil(currentCount * NAVIGATION_RESTORE_KEEP_RATIO);
  if (defaultCount >= minimumAllowed) return null;
  return { currentCount, defaultCount, minimumAllowed };
}
