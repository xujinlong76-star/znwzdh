/**
 * 整包（navigation.json）分类定位（纯函数）。
 *
 * 分类页的整包回落（loadCategoryPageFromDoc）与 proxy 存在性闸共用：
 * 中枢缺类目/太薄时，整包达标即放行（short-drama 22 站实测案例）。
 * 原实现在 navigation-catalog-read.ts；A-03 v2 抽到这里单源维护，
 * navigation-catalog-read 改为转出，保持既有 import 路径不变。
 */
import type {
  NavigationCategory,
  NavigationData,
  NavigationItem,
  NavigationSubItem,
} from "@/types/navigation";
import { CATEGORY_SLUG_ALIASES, resolveCategoryAliasRef } from "./category-match";

/**
 * 在整包里按 id 或 slug 找一级分类。
 * ref 可能是 id（reg-short-drama）或 slug（short-drama）；duanju 是短剧的
 * 旧别名（与 category-match 的 resolveCategoryAliasRef 同口径）。
 */
export function findDocCategoryByRef(doc: NavigationData, ref: string): NavigationItem | null {
  const byId = (id: string): NavigationItem | null =>
    doc.navigationItems.find((c) => c.id === id) ?? null;
  for (const variant of refVariants(ref)) {
    const hit = byId(variant);
    if (hit) return hit;
  }
  return null;
}

/** ref 的全部等价形态（现行 slug / 历史 slug / reg- 前缀 id），整包定位逐一尝试 */
function refVariants(ref: string): string[] {
  const resolved = resolveCategoryAliasRef(ref);
  const legacy = Object.entries(CATEGORY_SLUG_ALIASES)
    .filter(([, canonical]) => canonical === resolved)
    .map(([old]) => old);
  const bases = [ref, resolved, ...legacy];
  return [...new Set([...bases, ...bases.map((b) => `reg-${b}`)])];
}

/** 整包里一次定位的结果：根或叶 + 其父级根（叶时）。 */
export interface DocCategoryHit {
  /** 匹配到的分类节点（根为 NavigationItem，叶为 NavigationCategory） */
  category: NavigationItem | NavigationCategory;
  /** 父级根：叶时为其所属一级分类；根时为 null */
  parent: NavigationItem | null;
  /** 该分类直属的站点条目（根不含子叶的，叶即本叶的） */
  items: NavigationSubItem[];
  /** 该分类所属的一级根（含其全部子叶；叶页用来拼 siblings 与面包屑） */
  root: NavigationItem;
}

/**
 * 在整包里按 id 或 slug 找分类：先找一级，找不到再找子叶。
 * 叶页也可能走整包回落（中枢里该叶只有 2 站、未达 5 站门槛，整包里有 8 站）：
 * 根页链过来的子分类不能是个 404，否则根页的「包含子分类目录」就是死链。
 */
export function findDocCategoryHitByRef(doc: NavigationData, ref: string): DocCategoryHit | null {
  const root = findDocCategoryByRef(doc, ref);
  if (root) {
    // 停用根整族剔除：根 enabled=false 时整包回落不得复活该分类页。
    // proxy 存在性闸（detail-gate）与 category-board 均直接用 hit 判定/
    // 渲染、都不再查根 enabled；叶循环查了子叶 enabled 却漏根，与
    // 视频停用分类整族剔除（#1799/#1800）同口径在此补齐。
    if (root.enabled === false) return null;
    const items: NavigationSubItem[] = [
      ...(root.items ?? []),
      // 停用子叶的条目不进根页清单，与 docHitSiteTotal 计数口径一致
      // （此前 items 混入停用子叶条目、计数却排除，两处自相矛盾）。
      ...(root.subCategories ?? [])
        .filter((s) => s.enabled !== false)
        .flatMap((s) => s.items ?? []),
    ];
    return { category: root, parent: null, items, root };
  }
  const ids = refVariants(ref);
  for (const top of doc.navigationItems) {
    // 停用根下的子叶同样整族剔除，不因叶本身 enabled 而放行。
    if (top.enabled === false) continue;
    for (const sub of top.subCategories ?? []) {
      if (sub.enabled === false) continue;
      if (ids.includes(sub.id)) {
        return { category: sub, parent: top, items: [...(sub.items ?? [])], root: top };
      }
    }
  }
  return null;
}

/**
 * 整包回落口径下该分类页可列出的存活站点总数。
 * 与 loadCategoryPageFromDoc 的 allSites 计数逐字一致：根页列子树全部
 * （根直属 + 未停用子叶的条目，均只算 enabled 条目），叶页只列本叶。
 * proxy 存在性闸用它判整包是否达标，不必重演整包渲染。
 */
export function docHitSiteTotal(hit: DocCategoryHit): number {
  const enabledCount = (items: NavigationSubItem[] | undefined): number =>
    (items ?? []).filter((i) => i.enabled !== false).length;
  if (hit.parent !== null) return enabledCount(hit.items);
  let total = enabledCount(hit.root.items);
  for (const sub of hit.root.subCategories ?? []) {
    if (sub.enabled === false) continue;
    total += enabledCount(sub.items);
  }
  return total;
}
