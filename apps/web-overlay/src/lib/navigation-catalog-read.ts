/**
 * 导航目录读路径（U-36，主方案 A + 配套 C 的 web 侧）。
 *
 * navigation.json 的 public 快照已达 2,087,826 字符（2026-11-18 电脑实库
 * 实测），离 Next Data Cache 单条目 2MB 上限只剩 9,326 字符；首页（ISR，
 * revalidate=60）每次 getFileContent 读整包，再增 14–15 站即写缓存失败、
 * 旧快照冻结（2026-11-05 真实事故）。中枢在每次写导航后同步派生「索引 +
 * 按一级分类分片」（见中枢侧 apps/api/src/navigation-shards.ts），本模块
 * 就是分片的读侧：
 *
 *   - loadNavigationCatalog()     拼装出与整包读在渲染字段上逐字等值的
 *                                 NavigationData（首页、考试页用）；
 *   - loadNavigationCategoryById() 单个分类按需读（只读该分类的片）。
 *
 * 瘦身投影 C：分片里的站点只带渲染字段（id/title/href/description/icon/
 * enabled/status/tags/health + videoConfig/useDefaultIcon 透传），重字段
 * （weight/trendScore/actions/relations/liveMetrics/workspaces）不在分片里。
 * 这是安全的：data-loader.ts 的 processNavigationSubItem 本就把重字段裁掉，
 * 拼装树经 getProcessedData 后的输出与整包读逐字等值；速览弹窗里读的重字段
 * 今天就是死的（同上原因），弹窗改走 /api/hub/sites/:id 按站懒取
 * （见 site-peek-dialog.tsx 的 useEffect 懒取）。
 *
 * 一致性纪律（任何一条不过 → 回落整包读并打点，永不比现状差）：
 *   - index 是派生的提交标记：各分片的 sourceVersion 必须与 index
 *     的 sourceVersion 逐一相等（防撕裂派生/缓存新旧混杂）；
 *   - 每片的 categoryId 与条数必须与 index 登记的对得上；
 *   - 分片缺失（中枢从未派生过、或被人为删除）→ 回落。
 *
 * 与视频分片读路径不同的一点：navigation.json 不在 Data Cache 豁免名单里，
 * 整包读是 revalidate=60 的缓存读，构建期发它不触发 Dynamic server usage，
 * 故回落不需要「构建期改内联基线」的特殊分支——getFileContentWithStatus
 * 本身在中枢不可达时就会用本地基线文件替代（与改造前首页行为一致）。
 *
 * 降级信号 degraded：分片校验不过回落时为 true；调用方只拿它记日志/打点，
 * 首页不据此做 404 定性（首页没有「条目不存在」的判定）。
 *
 * 灰度/回滚开关 NAVHUB_NAVIGATION_READ_MODE：
 *   - 未设置或 shard → 分片读（默认）；
 *   - doc → 整包读（= 本模块上线前的行为，秒级回滚位）；
 *   - 其它脏值 → 回 doc 并 warn（取数链路不因配置打错字而抛错，与
 *     revalidateFromEnv 的纪律一致）。
 */

import {
  getFileContent,
  getFileContentFresh,
  getFileContentFreshWithStatus,
  getFileContentWithStatus,
} from "@/lib/github";
import {
  NAVIGATION_DOC_PATH,
  NAVIGATION_INDEX_PATH,
} from "@/lib/navigation-catalog-paths";
import type { NavigationCategory, NavigationData, NavigationItem, NavigationSubItem } from "@/types/navigation";
import { CATEGORY_REGISTRY_ROOT_SLUGS, registryId } from "@/lib/category-registry-snapshot";
import baselineNavigation from "@/navsphere/content/navigation.json";

export type NavigationReadMode = "shard" | "doc";

/**
 * 解析导航读取模式：环境变量 NAVHUB_NAVIGATION_READ_MODE 未设或为 shard 时按分片读，为 doc 时整包读，非法值告警后回落整包读。
 * @param env 环境变量表，默认 process.env
 * @returns 导航读取模式
 */
export function navigationReadMode(env: Record<string, string | undefined> = process.env): NavigationReadMode {
  const raw = (env.NAVHUB_NAVIGATION_READ_MODE ?? "").trim().toLowerCase();
  if (raw === "" || raw === "shard") return "shard";
  if (raw === "doc") return "doc";
  console.warn("[navigation-read] NAVHUB_NAVIGATION_READ_MODE 取值无法识别（" + raw + "），回退整包读（doc）");
  return "doc";
}

/** 分片体积预警线（字符数）：与 video 同款，2MB 硬上限的 75% */
const NAVIGATION_SHARD_WARN_CHARS = 1_500_000;

/**
 * 分片读的体积护栏：某分类条数失控、分片逼近 Data Cache 上限时先在日志里
 * 报警——在撞限之前按子分类再拆一层，而不是撞限之后查「旧快照冻结」事故。
 * 只警告、不改行为。
 */
function warnIfShardNearCacheLimit(path: string, data: unknown): void {
  let size = 0;
  try {
    size = JSON.stringify(data)?.length ?? 0;
  } catch {
    return;
  }
  if (size >= NAVIGATION_SHARD_WARN_CHARS) {
    console.warn(
      "[navigation-read] 导航分片体积已达 " +
        size +
        " 字符，接近 Next Data Cache 单条目 2MB 上限（" +
        path +
        "）。请按子分类再拆一层分片，避免重演旧快照冻结事故。",
    );
  }
}

interface NavigationIndexCategory {
  id: string;
  title: string;
  shardPaths: string[];
  itemCount: number;
}

interface NavigationIndex {
  sourceVersion: number;
  totalItems: number;
  replacementHistory: unknown[];
  categories: NavigationIndexCategory[];
}

// 解析导航索引：kind 与必填字段不符、分类为空或分片路径非法时返回 null
function parseIndex(raw: unknown): NavigationIndex | null {
  const idx = raw as {
    kind?: unknown;
    sourceVersion?: unknown;
    totalItems?: unknown;
    replacementHistory?: unknown;
    categories?: unknown;
  } | null;
  if (!idx || idx.kind !== "navhub-navigation-index") return null;
  if (typeof idx.sourceVersion !== "number" || typeof idx.totalItems !== "number") return null;
  if (!Array.isArray(idx.categories) || idx.categories.length === 0) return null;
  const categories: NavigationIndexCategory[] = [];
  for (const c of idx.categories as Array<Record<string, unknown>>) {
    if (typeof c?.id !== "string" || !Array.isArray(c?.shardPaths) || c.shardPaths.length === 0) {
      return null;
    }
    if (c.shardPaths.some((p) => typeof p !== "string" || !p)) return null;
    if (typeof c?.itemCount !== "number") return null;
    categories.push({
      id: c.id,
      title: typeof c.title === "string" ? c.title : "",
      shardPaths: [...(c.shardPaths as string[])],
      itemCount: c.itemCount,
    });
  }
  return {
    sourceVersion: idx.sourceVersion,
    totalItems: idx.totalItems,
    replacementHistory: Array.isArray(idx.replacementHistory) ? idx.replacementHistory : [],
    categories,
  };
}

// 数分类下的站点总数：直属条目加全部子分类条目
function countCategoryItems(cat: NavigationItem): number {
  let n = Array.isArray(cat?.items) ? cat.items.length : 0;
  if (Array.isArray(cat?.subCategories)) {
    for (const sub of cat.subCategories) n += Array.isArray(sub?.items) ? sub.items.length : 0;
  }
  return n;
}

/** 读并校验单页：版本与 index 对齐、分类 id 与页号对得上才认 */
async function readShardPage(
  shardPath: string,
  categoryId: string,
  sourceVersion: number,
  fresh = false,
): Promise<NavigationItem | null> {
  const raw = (await (fresh ? getFileContentFresh(shardPath) : getFileContent(shardPath))) as {
    kind?: unknown;
    sourceVersion?: unknown;
    categoryId?: unknown;
    page?: unknown;
    pageCount?: unknown;
    category?: NavigationItem;
  } | null;
  warnIfShardNearCacheLimit(shardPath, raw);
  if (!raw || raw.kind !== "navhub-navigation-cat") return null;
  if (raw.sourceVersion !== sourceVersion) return null;
  if (raw.categoryId !== categoryId || !raw.category) return null;
  if (typeof raw.page !== "number" || typeof raw.pageCount !== "number") return null;
  return raw.category;
}

/** 按 index 登记的 shardPaths 顺序拼回一个分类（多页时按页合并子分类） */
async function readCategory(
  entry: NavigationIndexCategory,
  sourceVersion: number,
  fresh = false,
): Promise<NavigationItem | null> {
  const pages: NavigationItem[] = [];
  for (const shardPath of entry.shardPaths) {
    const page = await readShardPage(shardPath, entry.id, sourceVersion, fresh);
    if (!page) return null;
    pages.push(page);
  }
  // 单页直接返回；多页按页顺序合并：顶级条目拼接，子分类按 id 归并
  if (pages.length === 1) {
    if (countCategoryItems(pages[0]) !== entry.itemCount) return null;
    return pages[0];
  }
  const merged: NavigationItem = { ...(pages[0] as NavigationItem) };
  const items: NavigationItem["items"] = [];
  const subById = new Map<string, NavigationCategory>();
  for (const page of pages) {
    for (const item of page.items ?? []) items.push(item);
    for (const sub of page.subCategories ?? []) {
      const existing = subById.get(sub.id);
      if (!existing) {
        subById.set(sub.id, { ...sub, items: [...(sub.items ?? [])] });
      } else {
        existing.items = [...(existing.items ?? []), ...(sub.items ?? [])];
      }
    }
  }
  merged.items = items;
  merged.subCategories = [...subById.values()];
  if (countCategoryItems(merged) !== entry.itemCount) return null;
  return merged;
}

export interface NavigationCatalogLoad {
  data: NavigationData;
  mode: NavigationReadMode;
  sourceVersion: number | null;
  /**
   * 数据是否处于降级态：分片不可用回落、或整包读拿到的是基线替代。
   * 首页只拿它记日志，不据此做 404 定性。
   */
  degraded: boolean;
}

// 整包读导航文档：返回整包模式与是否降级
async function loadWholeDoc(fresh = false): Promise<NavigationCatalogLoad> {
  const { data, degraded } = fresh
    ? await getFileContentFreshWithStatus<NavigationData>(NAVIGATION_DOC_PATH)
    : await getFileContentWithStatus<NavigationData>(NAVIGATION_DOC_PATH);
  const usable = !!data && Array.isArray((data as NavigationData).navigationItems);
  return { data, mode: "doc", sourceVersion: null, degraded: degraded || !usable };
}

// 回落整包读：记一条原因日志后整包读并标记降级
function fallback(reason: string, fresh = false): Promise<NavigationCatalogLoad> {
  console.info("[navigation-read] 回落整包读：" + reason);
  return loadWholeDoc(fresh).then((load) => ({ ...load, degraded: true }));
}

/**
 * 读整份导航目录。shard 模式下拼装结果与整包读在渲染字段上逐字等值
 * （分片里存的是瘦身后的分类对象本体，replacementHistory 随 index 走）；
 * 任何校验不过回落整包并标记 degraded。
 */
export async function loadNavigationCatalog(
  opts: { fresh?: boolean } = {},
): Promise<NavigationCatalogLoad> {
  const fresh = opts.fresh === true;
  if (navigationReadMode() === "doc") return loadWholeDoc(fresh);

  const index = parseIndex(
    await (fresh ? getFileContentFresh(NAVIGATION_INDEX_PATH) : getFileContent(NAVIGATION_INDEX_PATH)),
  );
  if (!index) return fallback("分片索引缺失或形状不对（中枢尚未派生/已删除）", fresh);

  const categories = await Promise.all(
    index.categories.map((entry) => readCategory(entry, index.sourceVersion, fresh)),
  );
  const badAt = categories.findIndex((c) => c === null);
  if (badAt >= 0) {
    return fallback("分片校验未过（分类 " + index.categories[badAt].id + "：缺失/版本或条数不一致）", fresh);
  }
  const assembled = categories as NavigationItem[];
  const total = assembled.reduce((acc, c) => acc + countCategoryItems(c), 0);
  if (total !== index.totalItems) {
    return fallback("分片总条数 " + total + " 与索引登记 " + index.totalItems + " 不一致", fresh);
  }
  return {
    data: {
      navigationItems: assembled,
      replacementHistory: index.replacementHistory as NavigationData["replacementHistory"],
    },
    mode: "shard",
    sourceVersion: index.sourceVersion,
    degraded: false,
  };
}

interface NavigationCategoryHit {
  category: NavigationItem;
  sourceVersion: number;
}

/**
 * 按需定位单个分类：id → 该分类的完整条目（只读该分类的片，不碰整包）。
 *
 * 返回 null 的情形都由调用方回落全量读兜底：doc 模式、索引缺失、版本撕裂、
 * 分类不在索引里（可能是源数据刚更新而分片未跟上，或本来就是不存在的 id）。
 */
export async function loadNavigationCategoryById(
  categoryId: string,
): Promise<NavigationCategoryHit | null> {
  if (navigationReadMode() === "doc") return null;
  if (!categoryId) return null;

  const index = parseIndex(await getFileContent(NAVIGATION_INDEX_PATH));
  if (!index) return null;
  const entry = index.categories.find((c) => c.id === categoryId);
  if (!entry) return null;

  const category = await readCategory(entry, index.sourceVersion);
  if (!category) return null;
  return { category, sourceVersion: index.sourceVersion };
}

/**
 * 整包（navigation.json）直读：读本地策展事实源，不走中枢存储。
 *
 * navigation.json 是策展事实源（392 站）；分片是中枢库的派生投影。中枢库
 * 由种子生成，种子只在建库时跑，权威树后加的根（如 2026-11-11 补进的
 * short-drama）不会自动进库，分片索引也就没有它——侧边栏与首页目录会
 * 一直缺这一根，直到有人重跑种子。本函数是那类「分片滞后」缺口的补读口，
 * 不是常规读路径：常规仍走分片（见 repairCatalogWithDoc 的门控）。
 *
 * 为什么不走 getFileContent（中枢存储）：中枢存储里的 navigation.json
 * 是中枢库的派生快照（实测 3.47MB，含全量 4,823 站重字段），与本地策展
 * 文件（2.27MB，392 站）不是同一份——库里没有的分类，快照里也没有，
 * 用它补缺口等于拿滞后的数据补滞后。本地文件是仓库里的策展源头，短剧
 * 22 站全在里面；读它才是补缺口。
 */
export async function loadNavigationDoc(): Promise<NavigationData | null> {
  const data = baselineNavigation as unknown as NavigationData;
  if (!data || !Array.isArray(data.navigationItems)) return null;
  return data;
}

/**
 * 在整包里按 id 或 slug 找一级分类。
 * ref 可能是 id（reg-short-drama）或 slug（short-drama）；duanju 是短剧的
 * 旧别名（与 category-board 的 resolveCategoryAliasRef 同口径）。
 */
export function findDocCategoryByRef(doc: NavigationData, ref: string): NavigationItem | null {
  const resolved = ref === "duanju" ? "short-drama" : ref;
  const byId = (id: string): NavigationItem | null =>
    doc.navigationItems.find((c) => c.id === id) ?? null;
  return byId(ref) ?? byId(resolved) ?? byId(`reg-${resolved}`) ?? byId(`reg-${ref}`) ?? null;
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
    const items: NavigationSubItem[] = [
      ...(root.items ?? []),
      ...(root.subCategories ?? []).flatMap((s) => s.items ?? []),
    ];
    return { category: root, parent: null, items, root };
  }
  const resolved = ref === "duanju" ? "short-drama" : ref;
  const ids = [ref, resolved, `reg-${resolved}`, `reg-${ref}`];
  for (const top of doc.navigationItems) {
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
 * 分片缺根修复：把整包里有、分片里缺的一级分类补回拼装结果。
 *
 * 只在分片确实缺某个权威树根时才读整包——分片齐备时不碰整包（U-36 的
 * 「分片齐备不碰整包」测试仍成立）。门控用权威树根（静态表，无 I/O）：
 * 根表取自 lib/category-registry-snapshot（core 的快照）：web 运行时不得
 * import @navhub/core——生产镜像里没有 packages/core，直接 import 会让
 * docker build 报 Module not found（2026-11-30 C 线实测）。
 * 只要任一根的 reg-<slug> 不在拼装结果里，就认为分片滞后，读整包补齐。
 * 合入后中枢重跑种子、分片补上该根，门控自然关闭，不再读整包。
 * 只补一级分类（不改已拼好的分片内容、不动条数校验——校验在拼装时已过）。
 */
export async function repairCatalogWithDoc(
  load: NavigationCatalogLoad,
): Promise<NavigationCatalogLoad> {
  if (load.mode !== "shard" || load.degraded) return load;
  // E2E 播种是“有意单分类”：测试把首页播成只含短剧一根，缺根不是滞后；
  // 若照常整包补回，播种断言（首页只含短剧）永远过不了（2026-12-09
  // 实证：单分类种子下首页仍含全部 14 个基线根，皆由此补回）。
  // 与中枢侧同款 E2E 开关（NAVHUB_E2E_DISABLE_NAV_DERIVE，见
  // playwright.config.ts e2eServerEnv）：E2E 下跳过补根；生产从不设
  // 该变量，行为不变。修复本身仍由本文件的单测覆盖。
  if (process.env.NAVHUB_E2E_DISABLE_NAV_DERIVE === "1") return load;
  const present = new Set(load.data.navigationItems.map((c) => c.id));
  const missingRoots = CATEGORY_REGISTRY_ROOT_SLUGS.filter((slug) => !present.has(registryId(slug)));
  if (missingRoots.length === 0) return load;
  // 补回只针对「权威树新加了个把根、库种子还没跟上」的滞后（短剧分支
  // 实证缺 1 根）。缺根过半说明这份分片目录本身就是子集目录（如测试
  // 单分类播种、运营刻意下线的精简目录），整包补回会把已下线分类
  // 全部复活、与目录意图相悖（2026-12-09 CI 实证：单分类播种被补回
  // 全量基线，空态分支永不触发）。子集目录原样返回。
  if (missingRoots.length > 2) return load;
  const doc = await loadNavigationDoc();
  if (!doc) return load;
  const merged = [...load.data.navigationItems];
  let added = 0;
  for (const cat of doc.navigationItems) {
    if (!present.has(cat.id)) {
      merged.push(cat);
      present.add(cat.id);
      added++;
    }
  }
  if (added === 0) return load;
  console.info(
    `[navigation-read] 分片缺 ${missingRoots.length} 个权威树根，整包补回 ${added} 个一级分类：` +
      merged
        .slice(-added)
        .map((c) => c.id)
        .join("、"),
  );
  return {
    ...load,
    data: { ...load.data, navigationItems: merged },
  };
}
