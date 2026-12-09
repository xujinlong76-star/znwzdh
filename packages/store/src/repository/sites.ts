import type { Repository } from "../repository.ts";
import type { DbRow } from "../driver.ts";
import { randomUUID } from "node:crypto";
import { containsLike } from "../sql-like.ts";
import {
  canonicalizeUrl,
  siteDedupeKey,
  type Site,
  type SiteRelation,
  type SiteStatus,
  CONTROLLED_FACETS,
  CONTROLLED_RELATION_TYPES,
  normalizeSiteRelation,
  type FacetGroupSummary,
  type FacetOptionCount,
  type SiteOfflineArchive,
} from "@navhub/core";
import type {
  SiteKnowledgeGraph,
  MatchedSiteRelation,
  SiteInput,
  SitePatch,
  SiteRadarRecord,
} from "./records.ts";
import {
  buildIndexFields,
  packMetadata,
  rowToSite,
  rowToSiteRelation,
  slugify,
} from "./dialect.ts";
import { chunkList, inPredicate, SQL_IN_CHUNK } from "../sql-in.ts";
import {
  buildKeysetPredicate,
  parseKeysetCursor,
  type KeysetKey,
} from "../keyset.ts";

/**
 * 写入边界的 created_at 归一。
 *
 * 背景（2026-11-08 实测）：`sites.created_at` 声明为 `INTEGER NOT NULL`，
 * 但 SQLite 的动态类型允许把 TEXT 日期串塞进去——批量写入用的是
 * `input.createdAt ?? now`，**调用方给什么存什么**。库里因此出现过 3 行
 * `"2026-11-07 06:47:11"`，进而把 recompute_rank 打挂（NaN → NULL → 撞
 * `sites.weight NOT NULL`，每小时整任务失败）。
 *
 * 归一规则：能当数字用的就用，其次按日期串解析，都不行才回落 fallback。
 * 迁移只修存量，这里负责**不再产生新的脏值**——两道一起才算根治。
 */
export function normalizeCreatedAt(value: unknown, fallback: number): number {
  // 分支一：数值（含"看起来像数字的串"）。
  //
  // 关键点：只要 `Number()` 能给出有限值，就**不再往下走 Date.parse**。
  // 反例：`Date.parse("-1")` 返回 946656000000（被当成 1969 年的某天），
  // 一个明显的无效数字会因此伪装成合理时间戳。数值分支只接受 > 0。
  //
  // 空串/null 要排除：`Number("") === 0`、`Number(null) === 0`，
  // 它们是"没给"，不是"给了 0"。
  const isAbsent = value === null || value === undefined || value === "";
  const asNumber = isAbsent ? Number.NaN : Number(value);
  if (Number.isFinite(asNumber)) {
    return asNumber > 0 ? Math.trunc(asNumber) : fallback;
  }

  // 分支二：日期串。SQLite 的 datetime() 默认格式是 "YYYY-MM-DD HH:mm:ss"，
  // 标准 Date.parse 不认（要 ISO 的 T 分隔），所以先替换分隔符。
  const parsed = Date.parse(String(value).replace(" ", "T"));
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * 列表排序键（M12 keyset）：必须与 listSites 的 ORDER BY 逐项一致
 * （popularity_score DESC, sort ASC, trend_score DESC, id ASC），含 id 决胜键。
 * 游标必须复现 ORDER BY 的全序，否则跨页会丢行；分片回退路径的 JS 归并
 * 同样按这四键排序（见下方 ranked.sort 与游标定位）。
 *
 * 2026-12-01 方案 A：知名度压过手工序成为第一键（sort 只做决胜/兜底）。
 * weight 退出键表：它与 trend_score 同源（health.ts setTrendScores 双写），
 * 两键同排等于热度双计（01 机制报告 §1.3）。
 */
export const SITE_KEYSET_KEYS: KeysetKey[] = [
  { column: "s.popularity_score", direction: "DESC" },
  { column: "s.sort", direction: "ASC" },
  { column: "s.trend_score", direction: "DESC" },
  { column: "s.id", direction: "ASC" },
];

/** 取一行的 keyset 键值：路由层据此给末行编 nextCursor（见 encodeKeysetCursor）。 */
export function siteKeysetValues(site: Site): [number, number, number, string] {
  return [site.popularityScore ?? 0, site.sort, site.trendScore ?? 0, site.id];
}

/**
 * 按过滤条件列站点：支持类目 / 状态 / 来源 / 分面过滤；默认 limit 100、上限 1000。
 * 传 cursor 走 keyset 分页（offset 此时忽略），无效游标抛 InvalidKeysetCursorError。
 * @param repo 仓储
 * @param filter 过滤与分页条件
 * @returns 未删除的站点列表
 */
  // Keyset 游标（M12）：传了 cursor 就走 WHERE (popularity_score,sort,trend_score,id) 的全序谓词
export async function listSites(repo: Repository, filter: { categoryId?: string | undefined; status?: SiteStatus | undefined; excludeStatuses?: SiteStatus[] | undefined; limit?: number | undefined; offset?: number | undefined; source?: string | undefined; facets?: Record<string, string[]> | undefined; cursor?: string | undefined} = {}): Promise<Site[]> {
  // Keyset 游标（M12）：传了 cursor 就走 WHERE (sort,weight,trend_score,id) > (?,...)

  // 的谓词，不再用 OFFSET 扫过前面的页；offset 此时被忽略（两者混用语义不清）。
  // 无效游标抛 InvalidKeysetCursorError，由路由层映射成 400。
  const keysetValues = parseKeysetCursor(filter.cursor, SITE_KEYSET_KEYS.length);
  const where: string[] = ["s.deleted_at IS NULL"];
  const params: unknown[] = [];
  if (filter.categoryId) { where.push("s.category_id = ?"); params.push(filter.categoryId); }
  if (filter.status) { where.push("s.status = ?"); params.push(filter.status); }
  // 数据面最小化：把编辑工作面的中间态（pending/archived）排除在只读集成之外。
  // 用 <> 逐条排除而不是 NOT IN：要排除的状态最多两个，不必引入分片复杂度。
  for (const status of filter.excludeStatuses ?? []) {
    where.push("s.status <> ?");
    params.push(status);
  }
  if (filter.source) { where.push("s.source = ?"); params.push(filter.source); }
  // 默认 limit 100、上限 1000：无限制的全表扫是慢查询主因；调用方需显式传 limit 覆盖。
  const limit = Math.min(Math.max(filter.limit ?? 100, 1), 1000);
  const offset = Math.max(0, filter.offset ?? 0);

  let facetIds: string[] | null = null;
  let facetPred: { sql: string; params: unknown[] } | null = null;
  if (filter.facets && Object.keys(filter.facets).length > 0) {
    facetIds = await repo.filterSiteIdsByFacets(filter.facets);
    if (facetIds.length === 0) return [];
    // 首选：整个 id 列表绑成一个参数（sqlite 走 json_each、pg 走 ANY），
    // 任意规模都是一条语句，绕开语句级绑参上限，也就不需要下面的分片归并。
    // 老 SQLite 没有 JSON1 时探测失败返回 null，行为退回下面的老路径。
    facetPred = await repo.collectionIn("s.id", facetIds);
    if (facetPred) {
      where.push(facetPred.sql);
      params.push(...facetPred.params);
    }
  }
  const baseWhere = where.join(" AND ");
  const baseParams = [...params];

  // 排序键说明（方案 A）：popularity_score（外部知名度）> sort（手工序决胜/兜底）
  // > trend_score（站内热度）> id（决胜）。无分站（popularity=0）之间退化为
  // 旧行为 sort/trend/id，存量无分数据零影响。
  // weight 不进键：它与 trend_score 同源——setTrendScores 每小时把同一分数
  // 双写 trend_score 与 weight（repository/health.ts），两键同排等于热度双计；
  // 旧注释「weight 恒为 0、无 UPDATE 写它」与实现不符，已按实测订正（01 §1.3）。
  // weight 列保留（老库/导出行仍在写），只是退出所有 ORDER BY。
  //
  // 单语句路径的三个前提：没有分面过滤 / 集合谓词已吸收全部 id / id 少到装得下一片
  if (facetPred !== null || facetIds === null || facetIds.length <= SQL_IN_CHUNK) {
    const keyset = keysetValues ? buildKeysetPredicate(SITE_KEYSET_KEYS, keysetValues) : null;
    const sqlText = SELECT_SITES_BASE_SQL +
      " WHERE " + baseWhere + (keyset ? " AND " + keyset.sql : "") +
      " ORDER BY s.popularity_score DESC, s.sort ASC, s.trend_score DESC, s.id ASC" +
      (keyset ? " LIMIT ?" : " LIMIT ? OFFSET ?");
    const rows = await repo.raw(
      sqlText,
      keyset ? [...baseParams, ...keyset.params, limit] : [...baseParams, limit, offset],
    );
    return hydrateSites(repo, rows);
  }

  // 回退路径（仅当集合谓词探测失败：老 SQLite 没有 JSON1）：候选 id 装不进
  // 一条语句的绑参预算（语句级上限，见 sql-in.ts，超限是 500 而不是变慢）。
  // 分片各取「本页候选」（只取排序键与 id，成本远低于整行），在 JS 里按同一条
  // ORDER BY 归并分页，最后用内部已分片的 getSitesByIds 取整行。
  // 注意：这里不做 Promise.all——sqlite 是同步驱动，并发派发不产生并行；
  // 真正的提速来自上面的单语句路径（一次执行，无归并），本循环只是能力兜底。
  // 回退路径带游标时：游标在归并后的有序数组里的位置事先未知，分片不能再按
  // offset+limit 截断——上限放宽到候选总数（本路径只在老 SQLite 无 JSON1 时走，
  // 候选集本身就是分片上限），再在 JS 里按 keyset 三元组定位起始下标切片。
  const window = keysetValues ? facetIds.length : offset + limit;
  const ranked: Array<{ id: string; popularity: number; sort: number; trendScore: number }> = [];
  for (const part of chunkList(facetIds)) {
    const predicate = inPredicate("s.id", part);
    const rows = (await repo.raw(
      "SELECT s.id AS id, s.popularity_score AS popularity_score, s.sort AS sort, s.trend_score AS trend_score FROM sites s" +
        " WHERE " + predicate.sql + " AND " + baseWhere +
        " ORDER BY s.popularity_score DESC, s.sort ASC, s.trend_score DESC, s.id ASC LIMIT ?",
      [...predicate.params, ...baseParams, window],
    )) as Array<{ id: unknown; popularity_score: unknown; sort: unknown; trend_score: unknown }>;
    for (const r of rows) {
      ranked.push({
        id: String(r.id),
        popularity: Number(r.popularity_score) || 0,
        sort: Number(r.sort) || 0,
        trendScore: Number(r.trend_score) || 0,
      });
    }
  }
  // 与单语句路径同一套排序（含 id 决胜）：缺 id 决胜时跨片并列的页边界会抖动，
  // 同一份数据两次查询可能切出不同的页。
  ranked.sort(
    (a, b) =>
      b.popularity - a.popularity ||
      a.sort - b.sort ||
      b.trendScore - a.trendScore ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  // 游标定位：ranked 已按 (popularity DESC, sort ASC, trend DESC, id ASC) 排好序，
  // 找第一个在该全序下严格位于游标之后的下标。
  let start = offset;
  if (keysetValues) {
    const [cursorPopularity, cursorSort, cursorTrend, cursorId] = keysetValues as [number, number, number, string];
    start = ranked.findIndex(
      (r) =>
        r.popularity < cursorPopularity ||
        (r.popularity === cursorPopularity && r.sort > cursorSort) ||
        (r.popularity === cursorPopularity && r.sort === cursorSort && r.trendScore < cursorTrend) ||
        (r.popularity === cursorPopularity && r.sort === cursorSort && r.trendScore === cursorTrend && r.id > cursorId),
    );
    if (start === -1) return [];
  }
  const pageIds = ranked.slice(start, start + limit).map((r) => r.id);
  if (pageIds.length === 0) return [];
  const siteMap = await repo.getSitesByIds(pageIds);
  return pageIds
    .map((id) => siteMap.get(id))
    .filter((s): s is Site => Boolean(s));
}

/**
 * 全量站点：不分页、不受 1000 上限裁剪（**仅供快照层使用**）。
 *
 * 为什么必须单独给快照开一个函数：navigation.json 是「全量投影」——
 * 读侧少一条，写侧全量对齐时就会把它当成「用户删了」；反过来，读不到的
 * 存量站点在写回时匹配不到行，会走 createSiteWithId 对活行 INSERT，
 * 直接撞同 id 主键冲突（整个保存 500）。
 * 普通列表接口继续用 listSites（默认 100、上限 1000）防止慢查询。
 *
 * `facets: false` 是给快照的：快照投影里没有分面字段，而这一条聚合查询的代价
 * 与站点数成正比（见 hydrateSites 的说明）。
 */
export async function listAllSites(repo: Repository, limit?: number | undefined, options: { facets?: boolean | undefined} = {}): Promise<Site[]> {
  const rows = await repo.raw(
    SELECT_SITES_BASE_SQL +
      " WHERE s.deleted_at IS NULL ORDER BY s.popularity_score DESC, s.sort ASC, s.trend_score DESC, s.id ASC" +
      (limit ? " LIMIT ?" : ""),
    limit ? [limit] : [],
  );
  return hydrateSites(repo, rows, options);
}

/** 健康巡检队列的取数上限：与 listSites 的硬钳制一致，避免一条查询把整库拉回内存 */
const PATROL_QUEUE_CAP = 1000;

// 巡检队列取数上限钳制到 1..1000，与 listSites 的硬钳制一致
function clampPatrolLimit(limit: number): number {
  return Math.min(Math.max(Math.floor(limit) || 1, 1), PATROL_QUEUE_CAP);
}

/**
 * 首轮补探队列：从未探测过的活跃站点（`last_checked_at IS NULL`）。
 *
 * 为什么必须单独开一条取数（2026-11-07 九维评审 4-2）：
 * 巡检原先只从 `listSites({ limit: 400 })` 的候选池里挑，而 `listSites` 按
 * sort/trend_score 排序并硬钳到 1000 条 —— 池外的站点**永远不可能成为候选**。
 * 实测库 4839 条活跃站点里 4258 条 `last_checked_at IS NULL`，400 条池内只
 * 装得下 205 条未探测站点：覆盖率天花板 8.3%，池内那批探完之后队列就只剩
 * 同一批 400 条在轮转，其余 4053 条未知状态不会被任何一轮触达。
 *
 * 次一层问题是排序：`planPatrol` 拿 `createdAt` 顶替缺失的 `lastCheckedAt`
 * 算年龄，刚批量导入的批次被判成「年轻、存活概率高」排到更老的已探测站点
 * 之后 —— 未探测集合没有年龄可算，套寿命模型本身无意义，所以本函数直接
 * 按 SQL 排，不经过 `planPatrol`。
 *
 * 排序沿用 `scripts/self-healing-agent.mjs:157-158` 的既有口径：
 * 未探测优先，同为未探测时按创建时间升序（先补录老站点），id 决胜保证可复现。
 * 这里不需要 `CASE WHEN` —— 队列本身已经只含未探测站点。
 */
export async function listUncheckedSites(repo: Repository, limit = 100): Promise<Site[]> {
  const rows = await repo.raw(
    SELECT_SITES_BASE_SQL +
      " WHERE s.deleted_at IS NULL AND s.enabled = " + repo.enabledLiteral +
      " AND s.last_checked_at IS NULL" +
      " ORDER BY s.created_at ASC, s.id ASC LIMIT ?",
    [clampPatrolLimit(limit)],
  );
  // facets: false —— 巡检只读 id/url/status/health，分面聚合的代价与站点数成正比。
  return hydrateSites(repo, rows, { facets: false });
}

/**
 * 复核队列：已探测过的活跃站点，最久没查的排最前。
 *
 * 与 {@link listUncheckedSites} 分开取数的理由：两条队列的预算要分别计量。
 * 合成一条 `ORDER BY CASE WHEN last_checked_at IS NULL THEN 0 ELSE 1 END, last_checked_at`
 * 虽然排序正确，但取数时无法按「本次给补探多少名额、给复核多少名额」切分，
 * 会把 4-2 的新鲜度 SLO（已探测样本超 7 天比例 ≤5%）变成不可观测的副作用。
 */
export async function listStalestCheckedSites(repo: Repository, limit = 100): Promise<Site[]> {
  const rows = await repo.raw(
    SELECT_SITES_BASE_SQL +
      " WHERE s.deleted_at IS NULL AND s.enabled = " + repo.enabledLiteral +
      " AND s.last_checked_at IS NOT NULL" +
      " ORDER BY s.last_checked_at ASC, s.id ASC LIMIT ?",
    [clampPatrolLimit(limit)],
  );
  return hydrateSites(repo, rows, { facets: false });
}

/**
 * 巡检覆盖面的两个基数（单条聚合，不拉整行）。
 *
 * 用于把「本轮补探了多少 / 还剩多少未知」写进任务事件：只报 checked/ok
 * 无法回答「未知状态是在减少还是在原地打转」，而这正是 4-2 的核心指标。
 */
export async function countSitesByPatrolState(repo: Repository): Promise<{ unchecked: number; checked: number }> {
  const rows = await repo.raw(
    "SELECT" +
      " SUM(CASE WHEN s.last_checked_at IS NULL THEN 1 ELSE 0 END) AS unchecked," +
      " SUM(CASE WHEN s.last_checked_at IS NOT NULL THEN 1 ELSE 0 END) AS checked" +
      " FROM sites s WHERE s.deleted_at IS NULL AND s.enabled = " + repo.enabledLiteral,
  );
  const row = rows[0] ?? {};
  return { unchecked: Number(row.unchecked ?? 0), checked: Number(row.checked ?? 0) };
}

/**
 * 按 id 批量取站点（去重 + 分片 IN 查询）；只返回未删除的，缺失的 id 不在 Map 里。
 * @param repo 仓储
 * @param ids 站点 id 列表
 * @returns id → Site 映射
 */
export async function getSitesByIds(repo: Repository, ids: string[]): Promise<Map<string, Site>> {
  const out = new Map<string, Site>();
  const uniq = [...new Set(ids.filter(Boolean))];
  if (uniq.length === 0) return out;
  for (const part of chunkList(uniq)) {
    const placeholders = part.map(() => "?").join(", ");
    const rows = await repo.raw(
      SELECT_SITES_BASE_SQL + " WHERE s.id IN (" + placeholders + ") AND s.deleted_at IS NULL",
      part,
    );
    for (const r of await hydrateSites(repo, rows)) out.set(r.id, r);
  }
  return out;
}

/**
 * U-7 对比公开维度：若干站点在各自分类内的热度名次。
 *
 * 口径：分类内可见站（未软删、enabled、非 pending/archived，与目录可见
 * 口径一致）按 trendScore 降序、sort 升序、createdAt 降序、id 升序定序，
 * 名次从 1 起；total 为该分类可见站总数。每个涉及的分类一次取数、
 * 内存定序（分类规模百级），不逐站查库。目标站不在可见集合内
 * （如已禁用）时不在 Map 里，调用方按无名次处理，不编造。
 */
export async function categoryRanksForSites(
  repo: Repository,
  sites: readonly Pick<Site, "id" | "categoryId">[],
): Promise<Map<string, { rank: number; total: number }>> {
  const out = new Map<string, { rank: number; total: number }>();
  const categoryIds = [...new Set(sites.map((s) => s.categoryId).filter(Boolean))];
  for (const categoryId of categoryIds) {
    const rows = await repo.raw(
      "SELECT id, trend_score AS trendscore, sort, created_at AS createdat FROM sites" +
        " WHERE category_id = ? AND deleted_at IS NULL AND enabled = " + repo.enabledLiteral +
        " AND status <> 'pending' AND status <> 'archived'",
      [categoryId],
    );
    const ordered = rows
      .map((r) => ({
        id: String(r.id),
        trendScore: Number(r.trendscore ?? 0),
        sort: Number(r.sort ?? 0),
        createdAt: Number(r.createdat ?? 0),
      }))
      .sort(
        (a, b) =>
          b.trendScore - a.trendScore ||
          a.sort - b.sort ||
          b.createdAt - a.createdAt ||
          (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      );
    ordered.forEach((row, index) => {
      out.set(row.id, { rank: index + 1, total: ordered.length });
    });
  }
  // 只回目标站点的名次（分类内其余站的定序只是计算过程）
  const wanted = new Set(sites.map((s) => s.id));
  for (const id of [...out.keys()]) {
    if (!wanted.has(id)) out.delete(id);
  }
  return out;
}

/**
 * 站点行的聚合列（标签 / 分面）**相关子查询**版本。
 *
 * 只给「按主键/URL 取一到几行」的路径用（`getSite`、`getDeletedSite`、`findSiteByUrl`）：
 * 单行时它就是最优解——一次往返、每个子查询走 `site_tags_site_idx` / `site_facets_site_idx`。
 *
 * **不要把它接回列表路径**（P1-1）：8000 站点 = 16000 次相关子查询，
 * 而「缓存命中」的那次读也要付这个钱。列表走 `selectSitesBaseSql` + `hydrateSites`。
 *
 * 两个方言的聚合都带**显式排序**：`getSite` 与列表必须给出同一个标签顺序，
 * 否则同一个站点在不同接口里标签会「洗牌」。SQLite 用子查询 ORDER BY，
 * PG 用 `string_agg(... ORDER BY ...)`（SQLite 的 group_concat 没有 ORDER BY 语法）。
 */
export function selectSitesSql(repo: Repository): string {
  const isPg = repo.db.dialect === "pg";
  const tagExpr = isPg
    ? "(SELECT string_agg(t.slug, ',' ORDER BY t.slug) FROM site_tags st JOIN tags t ON t.id = st.tag_id WHERE st.site_id = s.id)"
    : "(SELECT group_concat(slug, ',') FROM (SELECT t.slug AS slug FROM site_tags st JOIN tags t ON t.id = st.tag_id WHERE st.site_id = s.id ORDER BY t.slug))";
  const facetExpr = isPg
    ? "(SELECT string_agg(sf.facet_key || ':' || sf.facet_value, ',' ORDER BY sf.facet_key, sf.facet_value) FROM site_facets sf WHERE sf.site_id = s.id)"
    : "(SELECT group_concat(pair, ',') FROM (SELECT sf.facet_key || ':' || sf.facet_value AS pair FROM site_facets sf WHERE sf.site_id = s.id ORDER BY sf.facet_key, sf.facet_value))";
  return "SELECT s.*, " + tagExpr + " AS tag_slugs, " + facetExpr + " AS facet_pairs FROM sites s";
}

/**
 * 站点列表的**基础**投影：只有 sites 表本身，没有逐行相关子查询（P1-1）。
 *
 * 聚合列由 `hydrateSites` 用两条 `GROUP BY site_id` 的批量查询补齐：
 * 一次列表读 = 1 条主查询 + 2 条聚合查询，与行数无关。
 */
export const SELECT_SITES_BASE_SQL = "SELECT s.* FROM sites s";

/** 单参数集合谓词优先（`collectionIn`：任意规模一条语句），探测失败退回分片 */
async function siteIdPredicates(repo: Repository, column: string, ids: string[]): Promise<Array<{ sql: string; params: unknown[] }>> {
  const one = await repo.collectionIn(column, ids);
  if (one) return [one];
  return chunkList(ids).map((part) => inPredicate(column, part));
}

/**
 * 一条按 site_id 分组的聚合查询：`site_id -> "a,b,c"`。
 *
 * 排序在两方言里走不同写法（PG 的 `string_agg` 自带 ORDER BY，SQLite 的 `group_concat`
 * 没有），但**排序键与 `selectSitesSql` 的相关子查询逐字一致**——两条路径必须给出
 * 同一个标签顺序，否则同一个站点在 `getSite` 和列表接口里会「洗牌」。
 *
 * 硬性约束（R20）：column / from / expr / orderBy 只允许下面白名单里的
 * 逐字常量（当前仅有的两条调用：标签聚合与分面聚合），非法值直接抛错。
 * 这些片段是拼进 SQL 的、不能走绑定参数；新增聚合形态时先登记白名单。
 */
const AGGREGATE_BY_SITE_ID_ALLOWLIST = {
  column: new Set(["st.site_id", "sf.site_id"]),
  from: new Set(["site_tags st JOIN tags t ON t.id = st.tag_id", "site_facets sf"]),
  expr: new Set(["t.slug", "sf.facet_key || ':' || sf.facet_value"]),
  orderBy: new Set(["t.slug", "sf.facet_key, sf.facet_value"]),
} as const;

function assertAggregateBySiteIdOpts(opts: {
  column: string;
  from: string;
  expr: string;
  orderBy: string;
}): void {
  const bad: string[] = [];
  if (!AGGREGATE_BY_SITE_ID_ALLOWLIST.column.has(opts.column)) bad.push(`column=${opts.column}`);
  if (!AGGREGATE_BY_SITE_ID_ALLOWLIST.from.has(opts.from)) bad.push(`from=${opts.from}`);
  if (!AGGREGATE_BY_SITE_ID_ALLOWLIST.expr.has(opts.expr)) bad.push(`expr=${opts.expr}`);
  if (!AGGREGATE_BY_SITE_ID_ALLOWLIST.orderBy.has(opts.orderBy)) bad.push(`orderBy=${opts.orderBy}`);
  if (bad.length > 0) {
    throw new Error(`非法的 aggregateBySiteId 片段（只允许白名单登记的常量）：${bad.join("；")}`);
  }
}

async function aggregateBySiteId(
  repo: Repository,
  opts: {
    /** 限定后的站点 id 列，如 `st.site_id` */
    column: string;
    /** FROM 片段（含 JOIN） */
    from: string;
    /** 被聚合的表达式 */
    expr: string;
    /** 排序键（表达式列表，可为多个） */
    orderBy: string;
    ids: string[];
  },
): Promise<Map<string, string>> {
  // R20：SQL 片段进查询前先过白名单——非法值直接抛错，不拼进 SQL。
  assertAggregateBySiteIdOpts(opts);
  const out = new Map<string, string>();
  if (opts.ids.length === 0) return out;
  for (const pred of await siteIdPredicates(repo, opts.column, opts.ids)) {
    const sql =
      repo.db.dialect === "pg"
        ? "SELECT " + opts.column + " AS site_id, string_agg(" + opts.expr + ", ',' ORDER BY " + opts.orderBy +
          ") AS v FROM " + opts.from + " WHERE " + pred.sql + " GROUP BY " + opts.column
        : "SELECT site_id, group_concat(v, ',') AS v FROM (SELECT " + opts.column + " AS site_id, " + opts.expr +
          " AS v FROM " + opts.from + " WHERE " + pred.sql + " ORDER BY " + opts.column + ", " + opts.orderBy +
          ") GROUP BY site_id";
    const rows = await repo.raw(sql, pred.params);
    for (const r of rows) {
      if (r.v !== null && r.v !== undefined) out.set(String(r.site_id), String(r.v));
    }
  }
  return out;
}

/**
 * 把「只有 sites 列」的查询结果补齐成 `rowToSite` 能吃的行（P1-1）。
 *
 * 标签与分面各一条 `GROUP BY site_id` 聚合，取代 `selectSitesSql` 的逐行相关子查询。
 * 没有标签/分面的站点在聚合结果里根本不出现 —— 与相关子查询给出 NULL 后
 * `rowToSite` 落到 `[]` 的行为一致，所以这里补 null 而不是空串。
 *
 * `facets: false` 给快照这类「不读分面」的消费者：省掉一条聚合查询。
 * 快照写回从不按快照里的分面删分面（见 apps/api/src/storage.ts 的写侧），
 * 所以少读一个字段在这里是安全的；需要分面的调用方保持默认。
 */
export async function hydrateSites(
  repo: Repository,
  rows: DbRow[],
  options: { facets?: boolean | undefined} = {},
): Promise<Site[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => String(r.id));
  // 不做 Promise.all：sqlite 是同步驱动，并发派发不产生并行（见 listSites 的同款注释）
  const tags = await aggregateBySiteId(repo, {
    column: "st.site_id",
    from: "site_tags st JOIN tags t ON t.id = st.tag_id",
    expr: "t.slug",
    orderBy: "t.slug",
    ids,
  });
  const facets =
    options.facets === false
      ? null
      : await aggregateBySiteId(repo, {
          column: "sf.site_id",
          from: "site_facets sf",
          expr: "sf.facet_key || ':' || sf.facet_value",
          orderBy: "sf.facet_key, sf.facet_value",
          ids,
        });
  const sites: Site[] = [];
  for (const row of rows) {
    const id = String(row.id);
    // 浅拷贝而不是原地写：同一个 rows 数组可能被连续 hydrate 两次（例如对照测试或
    // 两种投影都要跑），原地写会让第二次读到第一次的聚合列。
    sites.push(
      rowToSite({
        ...row,
        tag_slugs: tags.get(id) ?? null,
        // facets:false 是投影开关，不是「顺便保留调用方带来的值」：显式清空，
        // 否则同一个函数在有无分面之间取决于输入行里有没有残留字段。
        facet_pairs: facets ? facets.get(id) ?? null : null,
      }),
    );
  }
  return sites;
}

/**
 * 按 id 或 url 取一条站点。
 *
 * **不要写回 `WHERE (s.id = ? OR s.url = ?)`**：OR 跨两列会让 SQLite 放弃主键索引，
 * 退化成全表扫描。实测 1 万行时单次 5.8ms，而 `reindex` 要对每个站点调一次
 * （`updateSite` 内部也调它），于是「重建索引」变成 O(n²)：
 * 1 万站点的 reindex 要 47.7s，而其中 41.6s 花在这条查询上。
 *
 * 拆成两次查询：先按主键（绝大多数调用方传的就是 id），未命中再按 url
 * （url 上有 `sites_url_idx` 部分唯一索引，条件里带 `deleted_at IS NULL` 正好命中它）。
 * 实测 1 万次「按 id」从 58s 降到 0.4s，reindex 从 47.7s 降到 3s 量级。
 */
export async function getSite(repo: Repository, idOrUrl: string): Promise<Site | null> {
  if (!idOrUrl) return null;
  const byId = await repo.raw(
    repo.selectSitesSql() + " WHERE s.id = ? AND s.deleted_at IS NULL LIMIT 1",
    [idOrUrl],
  );
  if (byId[0]) return rowToSite(byId[0]);
  const byUrl = await repo.raw(
    repo.selectSitesSql() + " WHERE s.url = ? AND s.deleted_at IS NULL LIMIT 1",
    [idOrUrl],
  );
  if (byUrl[0]) return rowToSite(byUrl[0]);
  // 重复站点合并后的旧 siteId 别名兜底：避免老收藏/外链 /site/{oldId} 变成 404
  try {
    const aliasRows = await repo.raw(
      "SELECT canonical_site_id FROM site_id_aliases WHERE old_site_id = ? LIMIT 1",
      [idOrUrl],
    );
    const canonicalId = aliasRows[0] ? String((aliasRows[0] as Record<string, unknown>).canonical_site_id ?? "") : "";
    if (canonicalId && canonicalId !== idOrUrl) {
      const resolved = await repo.raw(
        repo.selectSitesSql() + " WHERE s.id = ? AND s.deleted_at IS NULL LIMIT 1",
        [canonicalId],
      );
      if (resolved[0]) return rowToSite(resolved[0]);
    }
  } catch {
    // 尚未执行去重脚本建表时静默跳过，零侵入
  }
  return null;
}

/**
 * P1-4A 批量站点摘要：一条 IN 查询取 id→{title,url}，消除列表逐行 getSite
 * 的 N+1（site-reports 200 行曾 201 查询）。语义与逐行 getSite 对齐：
 * 软删/不存在的 id 缺席（调用方 site=null）；未命中 id 再走别名兜底
 * （site_id_aliases → canonical）补一查。200 个 id 共 ≤3 查询。
 */
export async function getSiteSummariesByIds(
  repo: Repository,
  ids: string[],
): Promise<Map<string, { title: string; url: string }>> {
  const result = new Map<string, { title: string; url: string }>();
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return result;
  const fetchSummaries = async (wanted: string[]): Promise<Map<string, { title: string; url: string }>> => {
    const found = new Map<string, { title: string; url: string }>();
    for (const part of chunkList(wanted)) {
      const rows = await repo.raw(
        `SELECT id, title, url FROM sites WHERE ${inPredicate("id", part).sql} AND deleted_at IS NULL`,
        inPredicate("id", part).params,
      );
      for (const row of rows) {
        found.set(String(row.id), { title: String(row.title), url: String(row.url) });
      }
    }
    return found;
  };
  const direct = await fetchSummaries(unique);
  for (const [id, summary] of direct) result.set(id, summary);
  const missing = unique.filter((id) => !result.has(id));
  if (missing.length > 0) {
    try {
      const aliasRows: Array<Record<string, unknown>> = [];
      for (const part of chunkList(missing)) {
        const pred = inPredicate("old_site_id", part);
        aliasRows.push(...await repo.raw(
          `SELECT old_site_id, canonical_site_id FROM site_id_aliases WHERE ${pred.sql}`,
          pred.params,
        ));
      }
      const canonicalByOld = new Map<string, string>();
      for (const row of aliasRows) {
        const oldId = String(row.old_site_id ?? "");
        const canonicalId = String(row.canonical_site_id ?? "");
        if (oldId && canonicalId && canonicalId !== oldId) canonicalByOld.set(oldId, canonicalId);
      }
      if (canonicalByOld.size > 0) {
        const canonical = await fetchSummaries([...new Set(canonicalByOld.values())]);
        for (const [oldId, canonicalId] of canonicalByOld) {
          const summary = canonical.get(canonicalId);
          if (summary) result.set(oldId, summary);
        }
      }
    } catch {
      // 尚未执行去重脚本建表时静默跳过（与 getSite 别名兜底同口径）
    }
  }
  return result;
}

/**
 * P1-4A 批量启停站点（link-health 可见性批量写）：存在性 IN 一次查 +
 * 单条 UPDATE ... WHERE id IN，逐行结果由存在性集合推导。
 * 与逐行 updateSite({enabled}) 的等价面：enabled 翻转 + updated_at 刷新；
 * updateSite 附带重写的 title/description/FTS 列在仅改 enabled 时取值不变，
 * 故批量 UPDATE 不重写它们结果等价。别名 id 解析到 canonical 后更新
 * （逐行版对别名 id 实际更新 0 行却报成功，批量版真正更新 canonical）。
 * 返回成功解析（存在且未软删）的输入 id 集合。
 */
export async function batchSetSitesEnabled(
  repo: Repository,
  ids: string[],
  enabled: boolean,
): Promise<Set<string>> {
  const resolved = new Set<string>();
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return resolved;
  return repo.withTransaction(async () => {
    const existing = new Set<string>();
    for (const part of chunkList(unique)) {
      const pred = inPredicate("id", part);
      const rows = await repo.raw(
        `SELECT id FROM sites WHERE ${pred.sql} AND deleted_at IS NULL`,
        pred.params,
      );
      for (const row of rows) existing.add(String(row.id));
    }
    const canonicalByOld = new Map<string, string>();
    const missing = unique.filter((id) => !existing.has(id));
    if (missing.length > 0) {
      try {
        for (const part of chunkList(missing)) {
          const pred = inPredicate("old_site_id", part);
          const rows = await repo.raw(
            `SELECT old_site_id, canonical_site_id FROM site_id_aliases WHERE ${pred.sql}`,
            pred.params,
          );
          for (const row of rows) {
            const oldId = String(row.old_site_id ?? "");
            const canonicalId = String(row.canonical_site_id ?? "");
            if (oldId && canonicalId && canonicalId !== oldId) canonicalByOld.set(oldId, canonicalId);
          }
        }
      } catch {
        // 别名表不存在时按不存在处理（与 getSite 同口径）
      }
    }
    const targets = new Set<string>(existing);
    if (canonicalByOld.size > 0) {
      const canonicalIds = [...new Set(canonicalByOld.values())];
      const canonicalExisting = new Set<string>();
      for (const part of chunkList(canonicalIds)) {
        const pred = inPredicate("id", part);
        const rows = await repo.raw(
          `SELECT id FROM sites WHERE ${pred.sql} AND deleted_at IS NULL`,
          pred.params,
        );
        for (const row of rows) canonicalExisting.add(String(row.id));
      }
      for (const [oldId, canonicalId] of canonicalByOld) {
        if (canonicalExisting.has(canonicalId)) {
          targets.add(canonicalId);
          resolved.add(oldId);
        }
      }
    }
    for (const id of existing) resolved.add(id);
    if (targets.size > 0) {
      const now = Date.now();
      for (const part of chunkList([...targets])) {
        const pred = inPredicate("id", part);
        await repo.run(
          `UPDATE sites SET enabled = ?, updated_at = ? WHERE ${pred.sql} AND deleted_at IS NULL`,
          [enabled ? 1 : 0, now, ...pred.params],
        );
      }
    }
    return resolved;
  });
}

/** 取一条软删站点（回收站里）；未删除或不存在返回 null。 */
export async function getDeletedSite(repo: Repository, id: string): Promise<Site | null> {
  const rows = await repo.raw(
    repo.selectSitesSql() + " WHERE s.id = ? AND s.deleted_at IS NOT NULL LIMIT 1",
    [id],
  );
  const row = rows[0];
  return row ? rowToSite(row) : null;
}

/** 按 URL 找活跃站点：规范形、尾斜杠、www 有无 7 种变体都试，找不到返回 null。 */
export async function findSiteByUrl(repo: Repository, url: string): Promise<Site | null> {
  const canonical = canonicalizeUrl(url);
  const alt = canonical.endsWith("/") ? canonical.slice(0, -1) : canonical + "/";
  const withWww = canonical.replace(/^(https?:\/\/)(?!www\.)/i, "$1www.");
  const withWwwAlt = withWww.endsWith("/") ? withWww.slice(0, -1) : withWww + "/";
  const withoutWww = canonical.replace(/^(https?:\/\/)www\./i, "$1");
  const withoutWwwAlt = withoutWww.endsWith("/") ? withoutWww.slice(0, -1) : withoutWww + "/";
  const rows = await repo.raw(
    repo.selectSitesSql() + " WHERE (s.url = ? OR s.url = ? OR s.url = ? OR s.url = ? OR s.url = ? OR s.url = ? OR s.url = ?) AND s.deleted_at IS NULL LIMIT 1",
    [url, canonical, alt, withWww, withWwwAlt, withoutWww, withoutWwwAlt],
  );
  const row = rows[0];
  return row ? rowToSite(row) : null;
}

/**
 * 批量 URL 存在性检查（批量导入/恢复的去重前置）。
 *
 * 单条 `findSiteByUrl` 每次 1 次往返；`/api/sites/batch` 的上限是 200 条，
 * 逐条判定就是 200 次查询压在同一个事务里。这里把每条 URL 的三个变体
 * （原样 / canonical / canonical 的斜杠反例）合并成按片 IN 查询，
 * 语义与 `findSiteByUrl` 严格一致：只认未软删的行，三变体任一命中都算已存在。
 *
 * 返回集合同时包含**原始写法与 canonical 写法**：调用方既可能拿原文比对，
 * 也可能先 canonicalize 再比对，两种键都要能命中，否则会把重复站点当新站插入。
 */
export async function findExistingSiteUrls(repo: Repository, urls: string[]): Promise<Set<string>> {
  const probe = new Set<string>();
  const probeKeys = new Set<string>();
  for (const raw of urls) {
    if (!raw) continue;
    const key = siteDedupeKey(raw);
    if (key) probeKeys.add(key);
    const canonical = canonicalizeUrl(raw);
    probe.add(raw);
    probe.add(canonical);
    probe.add(canonical.endsWith("/") ? canonical.slice(0, -1) : canonical + "/");
    const withWww = canonical.replace(/^(https?:\/\/)(?!www\.)/i, "$1www.");
    const withoutWww = canonical.replace(/^(https?:\/\/)www\./i, "$1");
    probe.add(withWww);
    probe.add(withWww.endsWith("/") ? withWww.slice(0, -1) : withWww + "/");
    probe.add(withoutWww);
    probe.add(withoutWww.endsWith("/") ? withoutWww.slice(0, -1) : withoutWww + "/");
  }
  const found = new Set<string>();
  // 去重键探针（2026-12-02 去重 v4）：变体写法（www/http/尾斜杠/跟踪参数）
  // 与存量同键即算已存在，命中以 `dedupe:<key>` 形式返回，stagedUrlExists 同步识别。
  for (const chunk of chunkList([...probeKeys])) {
    if (chunk.length === 0) continue;
    const pred = inPredicate("url_key", chunk);
    const rows = await repo.raw(
      `SELECT url, url_key FROM sites WHERE ${pred.sql} AND deleted_at IS NULL`,
      pred.params,
    );
    for (const row of rows) {
      const value = String(row.url ?? "");
      if (value) {
        found.add(value);
        found.add(canonicalizeUrl(value));
      }
      const key = String(row.url_key ?? "");
      if (key) found.add(`dedupe:${key}`);
    }
  }
  if (probe.size === 0) return found;
  for (const chunk of chunkList([...probe])) {
    if (chunk.length === 0) continue;
    const pred = inPredicate("url", chunk);
    const rows = await repo.raw(
      `SELECT url FROM sites WHERE ${pred.sql} AND deleted_at IS NULL`,
      pred.params,
    );
    for (const row of rows) {
      const value = String(row.url ?? "");
      if (!value) continue;
      found.add(value);
      found.add(canonicalizeUrl(value));
    }
  }
  return found;
}

/**
 * 站点去重守卫（2026-12-02 去重 v4）。
 *
 * sites 只有精确 URL 部分唯一索引，www/裸域、http/https、尾斜杠、跟踪参数
 * 变体能绕过它重复入库（实况盘点键相等 22 组）。守卫在写入边界按
 * siteDedupeKey 归一化查冲突：与存量活跃站同键即拒绝，并带回已存在站点
 * 的 id/URL/标题，调用方据此提示「已收录」或转合并。DB 侧另有部分唯一
 * 索引 sites_url_key_uniq 兜底（v4 迁移创建）；本守卫负责给出可读错误，
 * 并在索引未建成的库上继续生效。合法同域多站（不同子域/路径/query、
 * github.io 不同租户）键不同，不受影响。
 */
export class SiteUrlConflictError extends Error {
  readonly existingSiteId: string;
  readonly existingUrl: string;
  readonly existingTitle: string;
  readonly urlKey: string;

  constructor(existing: { id: string; url: string; title: string }, urlKey: string) {
    super(`该站点已收录（与「${existing.title}」${existing.url} 为同一站点）`);
    this.name = "SiteUrlConflictError";
    this.existingSiteId = existing.id;
    this.existingUrl = existing.url;
    this.existingTitle = existing.title;
    this.urlKey = urlKey;
  }
}

/** 按去重键查存量冲突；selfId 用于 updateSite 排除自身。无冲突返回 null。 */
export async function findSiteUrlKeyConflict(
  repo: Repository,
  url: string,
  selfId?: string,
): Promise<{ id: string; url: string; title: string; urlKey: string } | null> {
  const urlKey = siteDedupeKey(url);
  if (!urlKey) return null;
  const rows = await repo.raw(
    "SELECT id, url, title FROM sites WHERE url_key = ? AND deleted_at IS NULL AND id <> ? LIMIT 1",
    [urlKey, selfId ?? ""],
  );
  const row = rows[0];
  if (!row) return null;
  return { id: String(row.id), url: String(row.url), title: String(row.title), urlKey };
}

// URL 去重守卫：与存量活跃站同键（selfId 自身除外）即抛 SiteUrlConflictError
export async function assertSiteUrlKeyFree(repo: Repository, url: string, selfId?: string): Promise<void> {
  const conflict = await findSiteUrlKeyConflict(repo, url, selfId);
  if (conflict) throw new SiteUrlConflictError(conflict, conflict.urlKey);
}

/** 新建站点：随机 id 后走 createSiteWithId（含去重守卫与索引字段生成）。 */
export async function createSite(repo: Repository, input: SiteInput): Promise<Site> {
  return repo.createSiteWithId({ ...input, id: randomUUID() });
}

/** 新建指定 id 的站点：事务内写入，URL 去重守卫先行，索引字段随行生成。 */
export async function createSiteWithId(repo: Repository, input: SiteInput & { id: string }): Promise<Site> {
  return repo.withTransaction(async () => {
  const id = input.id;
  const now = Date.now();
  const index = buildIndexFields({ title: input.title ?? input.url, description: input.description, url: input.url, tags: input.tags });
  const metaStr = packMetadata(input);
  // 去重守卫：变体 URL（www/http/尾斜杠/跟踪参数）与存量活跃站同键即拒。
  // 复活软删行同样受守卫——原 URL 的变体可能已被新站占用。
  await assertSiteUrlKeyFree(repo, input.url, id);
  const urlKey = siteDedupeKey(input.url);
  // 同 id 的软删行会让主键冲突（快照写回会用原 id 复活站点）——
  // 这里直接"复活"该行：清 deleted_at 并覆盖内容，语义等价于重建。
  const deleted = await repo.getDeletedSite(id);
  if (deleted) {
    await repo.run(
      `UPDATE sites SET url = ?, url_key = ?, title = ?, description = ?, category_id = ?, sub_category_id = ?,
         icon_key = ?, status = ?, enabled = ?, sort = ?, featured = ?, source = ?,
         fts_tokens = ?, pinyin_full = ?, pinyin_initials = ?, metadata = ?, deleted_at = NULL, updated_at = ?
       WHERE id = ?`,
      [
        input.url, urlKey, input.title ?? input.url, input.description ?? null, input.categoryId,
        input.subCategoryId ?? null, input.iconKey ?? null, input.status ?? "active",
        input.enabled === false ? 0 : 1, input.sort ?? 0, input.featured ? 1 : 0,
        input.source ?? "manual", index.ftsTokens, index.pinyinFull, index.pinyinInitials,
        metaStr, now, id,
      ],
    );
    // 复活语义等价于「用新数据重建」：旧行的 tags/facets/relations 必须清空后重写，
    // 否则调用方没传的字段会悄悄继承上一次删除前的关联数据。
    await repo.setSiteTags(id, input.tags ?? []);
    if (input.facets !== undefined) {
      await repo.setSiteFacets(id, input.facets);
    } else if (input.workspaces?.length) {
      await repo.setSiteFacets(id, { scene: input.workspaces });
    } else {
      await repo.setSiteFacets(id, {});
    }
    await repo.setSiteRelations(id, input.relations ?? []);
    const revived = await repo.getSite(id);
    if (!revived) throw new Error("复活站点后无法读回");
    return revived;
  }
  await repo.run(
    `INSERT INTO sites (
       id, url, url_key, title, description, category_id, sub_category_id, icon_key, status, enabled, sort,
       weight, featured, source, fts_tokens, pinyin_full, pinyin_initials, metadata, created_at, updated_at
     ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      id, input.url, urlKey, input.title ?? input.url, input.description ?? null, input.categoryId,
      input.subCategoryId ?? null, input.iconKey ?? null, input.status ?? "active",
      input.enabled === false ? 0 : 1, input.sort ?? 0, 0, input.featured ? 1 : 0,
      input.source ?? "manual", index.ftsTokens, index.pinyinFull, index.pinyinInitials,
      metaStr, now, now,
    ],
  );
  if (input.tags?.length) await repo.setSiteTags(id, input.tags);
  if (input.facets !== undefined) {
    await repo.setSiteFacets(id, input.facets);
  } else if (input.workspaces?.length) {
    await repo.setSiteFacets(id, { scene: input.workspaces });
  }
  if (input.relations !== undefined) {
    await repo.setSiteRelations(id, input.relations);
  }
  const created = await repo.getSite(id);
  if (!created) throw new Error("创建站点后无法读回");
  return created;
  });
}

/**
 * 批量插入站点（备份恢复 / 大批量导入专用）。
 *
 * 与 `createSite` 的差异是**刻意收窄**的，不是通用替代品：
 * - 只走「新建」路径，不处理软删 id 复活（调用方生成新 UUID，不会与软删行相撞）；
 * - 不处理 facets / relations（恢复场景只携带 tags）；
 * - 不做单条回读，改为最后一次 `getSitesByIds` 分片回读。
 *
 * 必须与 `createSite` 等价的部分：fts/pinyin 索引字段、metadata 打包、
 * status/enabled/sort/featured/source 默认值。任何一处漂移都会让「恢复出来的站点
 * 搜得到但索引字段不同」——这种缺陷很难在 UI 上察觉，只能靠测试钉住。
 *
 * 性能差异（为什么值得单独一条路径）：`/api/backup/restore` 的上限是 5 万站点，
 * 逐条 `createSite` 每条要经过 getDeletedSite + INSERT + setSiteTags(每 tag 2~3 查)
 * + getSite 回读，合计约 6~12 次往返；5 万条就是 30 万次以上。
 */
export async function insertSitesBulk(
  repo: Repository,
  inputs: Array<SiteInput & {
    id: string;
    /**
     * 原始创建时间（毫秒）。缺省写当前时刻。
     *
     * 备份包带 `createdAt`，恢复时若丢掉它，所有站点的 `created_at` 都会变成
     * 恢复时刻——「最新收录」「按创建时间排序」在恢复后整片失真，而页面上
     * 看不出任何异常（时间列全都一样，像是同一天批量导入的）。
     * 这里显式接住，由调用方决定是否沿用原值。
     */
    createdAt?: number | undefined;
  }>,
  options: {
    /**
     * 是否回读完整 Site 列表（默认 true）。
     *
     * 备份恢复只需条数：5 万条回读要 100 次分片查询，每条还要解 metadata/tags，
     * 而返回值最终只被取 `.length`。这类「为了计数而整表回读」是批量路径上
     * 最容易被忽略的浪费，所以给调用方一个显式开关，而不是让它自己 slice。
     */
    hydrate?: boolean;
  } = {},
): Promise<{
  count: number;
  sites: Site[];
  /** 因去重守卫跳过的行：url_key 与存量活跃站或本批先行行同键（2026-12-02 去重 v4） */
  skipped: Array<{ id: string; url: string; urlKey: string; existingSiteId?: string }>;
}> {
  if (inputs.length === 0) return { count: 0, sites: [], skipped: [] };
  const now = Date.now();

  /**
   * 去重守卫（批量版）：与单条 createSiteWithId 同口径按 siteDedupeKey 判重，
   * 但批量路径不抛错——冲突行跳过并在 skipped 里报告，调用方（备份恢复等）
   * 据此扣减 insertedIds。精确 URL 重复同样被键覆盖（同 URL 必同键），
   * 不再撞 sites_url_uniq_v2 抛错整批回滚。
   */
  const skipped: Array<{ id: string; url: string; urlKey: string; existingSiteId?: string }> = [];
  const keyByInputId = new Map<string, string>();
  const probeKeys = new Set<string>();
  for (const input of inputs) {
    const key = siteDedupeKey(input.url);
    keyByInputId.set(input.id, key);
    if (key) probeKeys.add(key);
  }
  const existingIdByKey = new Map<string, string>();
  for (const chunk of chunkList([...probeKeys])) {
    if (chunk.length === 0) continue;
    const pred = inPredicate("url_key", chunk);
    const rows = await repo.raw(
      `SELECT id, url_key FROM sites WHERE ${pred.sql} AND deleted_at IS NULL`,
      pred.params,
    );
    for (const row of rows) existingIdByKey.set(String(row.url_key), String(row.id));
  }
  const kept: typeof inputs = [];
  const keptIdByKey = new Map<string, string>();
  for (const input of inputs) {
    const key = keyByInputId.get(input.id) ?? "";
    if (key) {
      const existingSiteId = existingIdByKey.get(key) ?? keptIdByKey.get(key);
      if (existingSiteId !== undefined && existingSiteId !== input.id) {
        skipped.push({ id: input.id, url: input.url, urlKey: key, existingSiteId });
        continue;
      }
      keptIdByKey.set(key, input.id);
    }
    kept.push(input);
  }

  /**
   * 标签解析：先把所有唯一 name 映射到 tag id（upsert 幂等），
   * 避免「每条站点各自 upsert 同一批标签」造成的重复查询。
   */
  const uniqueTagNames = new Set<string>();
  for (const input of kept) {
    for (const raw of input.tags ?? []) {
      const name = raw.trim();
      if (name) uniqueTagNames.add(name);
    }
  }
  const tagIdByName = new Map<string, string>();
  for (const name of uniqueTagNames) {
    tagIdByName.set(name, await repo.upsertTag(name, slugify(name)));
  }

  /**
   * 站点行：多值 INSERT。sites 表 20 列 → 每行 20 个绑定参数，
   * 40 行 = 800 参数，对 SQLite 老构建的 999 上限留出余量。
   */
  const SITE_INSERT_CHUNK = 40;
  for (let i = 0; i < kept.length; i += SITE_INSERT_CHUNK) {
    const slice = kept.slice(i, i + SITE_INSERT_CHUNK);
    const values: string[] = [];
    const params: unknown[] = [];
    for (const input of slice) {
      const index = buildIndexFields({
        title: input.title ?? input.url,
        description: input.description,
        url: input.url,
        tags: input.tags,
      });
      values.push("(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
      params.push(
        input.id, input.url, keyByInputId.get(input.id) ?? "", input.title ?? input.url, input.description ?? null, input.categoryId,
        input.subCategoryId ?? null, input.iconKey ?? null, input.status ?? "active",
        input.enabled === false ? 0 : 1, input.sort ?? 0, 0, input.featured ? 1 : 0,
        input.source ?? "manual", index.ftsTokens, index.pinyinFull, index.pinyinInitials,
        packMetadata(input),
        // created_at 用调用方给的原值（恢复场景），缺省才取本批时间；
        // 但必须过归一函数——TEXT 日期串会让整条热度链路崩（见 normalizeCreatedAt 注释）
        normalizeCreatedAt(input.createdAt, now),
        now,
      );
    }
    await repo.run(
      `INSERT INTO sites (
         id, url, url_key, title, description, category_id, sub_category_id, icon_key, status, enabled, sort,
         weight, featured, source, fts_tokens, pinyin_full, pinyin_initials, metadata, created_at, updated_at
       ) VALUES ${values.join(",")}`,
      params,
    );
  }

  /**
   * 站点-标签关联：同样批量。这里**按 (site_id, tag_id) 去重**——恢复包里的
   * tags 来自用户导出，完全可能有重复（"AI" 与 "ai"），不去重会撞唯一约束。
   * `setSiteTags` 现在同样按解析后的 tag_id 去重，两者口径一致；
   * 去重是更宽容的行为，且与「标签是集合」的语义一致。
   */
  const links = new Map<string, [string, string]>();
  for (const input of kept) {
    for (const raw of input.tags ?? []) {
      const name = raw.trim();
      if (!name) continue;
      const tagId = tagIdByName.get(name);
      if (!tagId) continue;
      links.set(input.id + "\u0000" + tagId, [input.id, tagId]);
    }
  }
  const LINK_CHUNK = 400; // 每行 2 个参数 → 800，仍在 999 以内
  const linkRows = [...links.values()];
  for (let i = 0; i < linkRows.length; i += LINK_CHUNK) {
    const slice = linkRows.slice(i, i + LINK_CHUNK);
    await repo.run(
      `INSERT INTO site_tags (site_id, tag_id) VALUES ${slice.map(() => "(?,?)").join(",")}`,
      slice.flat(),
    );
  }

  if (options.hydrate === false) return { count: kept.length, sites: [], skipped };

  const byId = await getSitesByIds(repo, kept.map((input) => input.id));
  const sites = kept
    .map((input) => byId.get(input.id))
    .filter((site): site is Site => site !== undefined);
  return { count: sites.length, sites, skipped };
}

/** 更新站点：事务内先读后写（防丢失更新）；改 URL 时重跑去重守卫并同步 url_key，找不到返回 null。 */
export async function updateSite(repo: Repository, id: string, patch: SitePatch): Promise<Site | null> {

  return repo.withTransaction(async () => {
  // 读取放进事务内：事务外读 + 事务内写会让并发两次 PATCH 基于同一旧快照，
  // 后写者覆盖先写者（丢失更新）。
  const existing = await repo.getSite(id);
  if (!existing) return null;

  const title = patch.title ?? existing.title;
  const description = patch.description === undefined ? existing.description : patch.description;
  const tags = patch.tags ?? existing.tags;
  const index = buildIndexFields({ title, description, url: patch.url ?? existing.url, tags });

  const sets: string[] = [
    "title = ?", "description = ?", "fts_tokens = ?", "pinyin_full = ?", "pinyin_initials = ?", "updated_at = ?",
  ];
  const params: unknown[] = [title, description ?? null, index.ftsTokens, index.pinyinFull, index.pinyinInitials, Date.now()];

// 往 UPDATE 的 SET 列表追加一列
  const assign = (col: string, value: unknown) => { sets.push(col + " = ?"); params.push(value); };
  if (patch.url !== undefined) {
    // 去重守卫：改 URL 后与他人同键即拒；改成自身变体（同键）放行并同步 url_key。
    await assertSiteUrlKeyFree(repo, patch.url, id);
    assign("url", patch.url);
    assign("url_key", siteDedupeKey(patch.url));
  }
  if (patch.categoryId !== undefined) assign("category_id", patch.categoryId);
  if (patch.subCategoryId !== undefined) assign("sub_category_id", patch.subCategoryId);
  if (patch.iconKey !== undefined) assign("icon_key", patch.iconKey);
  if (patch.screenshotKey !== undefined) assign("screenshot_key", patch.screenshotKey);
  if (patch.status !== undefined) assign("status", patch.status);
  if (patch.enabled !== undefined) assign("enabled", patch.enabled ? 1 : 0);
  if (patch.sort !== undefined) assign("sort", patch.sort);
  if (patch.featured !== undefined) assign("featured", patch.featured ? 1 : 0);
  if (patch.source !== undefined) assign("source", patch.source);
  if (patch.metadata !== undefined || patch.actions !== undefined || patch.relations !== undefined || patch.liveMetrics !== undefined || patch.workspaces !== undefined) {
    const mergedMeta: DbRow = {
      actions: patch.actions !== undefined ? patch.actions : existing.actions,
      relations: patch.relations !== undefined ? patch.relations : existing.relations,
      liveMetrics: patch.liveMetrics !== undefined ? patch.liveMetrics : existing.liveMetrics,
      workspaces: patch.workspaces !== undefined ? patch.workspaces : existing.workspaces,
      ...(patch.metadata ?? {}),
    };
    assign("metadata", JSON.stringify(mergedMeta));
  }

  params.push(id);
  await repo.run(`UPDATE sites SET ${sets.join(", ")} WHERE id = ?`, params);
  if (patch.tags !== undefined) await repo.setSiteTags(id, patch.tags);
  if (patch.facets !== undefined) await repo.setSiteFacets(id, patch.facets);
  if (patch.relations !== undefined) await repo.setSiteRelations(id, patch.relations);
  return repo.getSite(id);
  });
}

/** `reindexSiteSearch` 的输入行：重建检索索引只需要这四列 + 标签。 */
export type SiteSearchIndexInput = { id: string; title: string; description: string | null; url: string };

/**
 * 按站点批量取标签 slug（`site_id -> [slug...]`，按 slug 升序）。
 *
 * 与 `selectSitesSql` / `aggregateBySiteId` 的两个方言聚合**逐字段等价**：
 * 只取 `t.slug` 并按 `(site_id, slug)` 排序后在 JS 归并，不引入 dialect 分支，
 * 也就不会出现「getSite 与列表标签顺序洗牌」那类漂移。
 */
async function loadSiteTagSlugs(repo: Repository, ids: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const uniq = [...new Set(ids.filter(Boolean))];
  if (uniq.length === 0) return out;
  for (const part of chunkList(uniq)) {
    const rows = await repo.raw(
      "SELECT st.site_id AS sid, t.slug AS slug FROM site_tags st JOIN tags t ON t.id = st.tag_id" +
        " WHERE st.site_id IN (" + part.map(() => "?").join(",") + ") ORDER BY st.site_id, t.slug",
      part,
    );
    for (const r of rows) {
      const sid = String(r.sid);
      const list = out.get(sid) ?? [];
      list.push(String(r.slug));
      out.set(sid, list);
    }
  }
  return out;
}

/** 单条语句最多承载多少行（3 个 CASE 列 × 2 参/行 + 1 个 updated_at + N 个 IN 参 ≤ 999）。 */
const SEARCH_INDEX_STMT_ROWS = 100;

/**
 * 批量重算站点检索索引列（`fts_tokens` / `pinyin_full` / `pinyin_initials`），**零回读**。
 *
 * 背景（评审 P2 · reindex 50k 库 148s）：重建索引原先逐行走 `updateSite`，而
 * `updateSite` 为了做「未传字段保持原值」的合并，必须
 *   1. 事务内 `getSite` 读一次快照（单行聚合版，带标签 + 分面两个相关子查询），
 *   2. 发一条 UPDATE，
 *   3. 再 `getSite` 回读整行作为返回值。
 * 重建索引要的只是「标题 / 描述 / URL / 标签 → 三个索引列」，第 1 步的合并语义与
 * 第 3 步的整行回读全是白付；50k 库约 15 万条语句，其中 10 万条还是带子查询的重读。
 *
 * 现在：一条标签读 + 一条 CASE 批量 UPDATE（每行 1 个 `WHEN` 分支），行数只影响
 * 绑定变量个数、不影响语句数。`CASE id WHEN ? THEN ?` 是标准 SQL，两个方言逐字同款，
 * 不需要 dialect 分支；也不走 `INSERT` 路径，所以并发删站最多让某行命中 0 行，
 * 不会凭索引重建造出不存在的站点。
 *
 * 调用方负责事务边界（一行分片要么整体可见、要么整体不可见）。
 */
export async function reindexSiteSearch(repo: Repository, rows: SiteSearchIndexInput[]): Promise<number> {
  if (rows.length === 0) return 0;
  const tagsBySite = await loadSiteTagSlugs(repo, rows.map((r) => r.id));
  const index = rows.map((r) =>
    buildIndexFields({ title: r.title, description: r.description, url: r.url, tags: tagsBySite.get(r.id) ?? [] }),
  );
  const now = Date.now();

  let written = 0;
  for (let i = 0; i < rows.length; i += SEARCH_INDEX_STMT_ROWS) {
    const slice = rows.slice(i, i + SEARCH_INDEX_STMT_ROWS);
    const sliceIndex = index.slice(i, i + SEARCH_INDEX_STMT_ROWS);
    const params: unknown[] = [];
    /**
     * 一列一个 CASE：`fts_tokens = CASE id WHEN ? THEN ? ... ELSE fts_tokens END`。
     * `ELSE <col>` 而不是 `ELSE NULL`：未命中的行（含并发删除）保持原值，
     * 批量重算不承担「清空别人索引」的副作用。
     */
    const caseColumn = (col: string, pick: (idx: number) => string): string => {
      const branches: string[] = [];
      for (let j = 0; j < slice.length; j++) {
        params.push(slice[j]!.id, pick(j));
        branches.push("WHEN ? THEN ?");
      }
      return col + " = CASE id " + branches.join(" ") + " ELSE " + col + " END";
    };
    const sets: string[] = [
      caseColumn("fts_tokens", (j) => sliceIndex[j]!.ftsTokens),
      caseColumn("pinyin_full", (j) => sliceIndex[j]!.pinyinFull),
      caseColumn("pinyin_initials", (j) => sliceIndex[j]!.pinyinInitials),
      "updated_at = ?",
    ];
    params.push(now);
    const inList = slice.map(() => "?").join(",");
    for (const row of slice) params.push(row.id);
    await repo.run("UPDATE sites SET " + sets.join(", ") + " WHERE id IN (" + inList + ")", params);
    written += slice.length;
  }
  return written;
}

/**
 * W285：防御式一键重算——只扫「活跃但检索索引列为空」的站点，按批量路径重算。
 *
 * 为什么需要：活跃站点的 fts_tokens / pinyin_* 三列可能因迁移遗漏、手工改库、
 * 跨进程异常等变成空值，搜索会静默漏召回（无报错、无空结果）。提供零参数防御入口，
 * 任何批量写收尾可调一次，天然幂等（第二遍筛不到空索引行，返回 0）。
 *
 * 更正：insertSitesBulk({hydrate:false}) 在 :716 的 INSERT 已写入索引列（:759 只跳过回读），
 * 不是空索引来源；W277 原假设已由源码与实测证伪。
 *
 * 复杂度：O(M) 行更新（M=索引为空的活跃站点数），分 REINDEX_SCAN_CHUNK 批；
 * 每批一条 SELECT + reindexSiteSearch 的一条 CASE UPDATE，不随库规模增加语句数。
 */
const REINDEX_SCAN_CHUNK = 500;

/** 重算搜索索引为空的活跃站点（fts_tokens / pinyin 缺失者），分批扫、上限 limit 行，返回修复行数。 */
export async function reindexAllSiteSearch(repo: Repository, limit = 50000): Promise<number> {
  const chunkSize = Number.isFinite(limit) && limit > 0 ? Math.min(Math.trunc(limit), REINDEX_SCAN_CHUNK) : REINDEX_SCAN_CHUNK;
  let total = 0;
  // 上界 limit：一次重算最多修 limit 行，防止异常数据（全库空索引）一次跑太久。
  while (total < limit) {
    const rows = await repo.raw(
      "SELECT id, title, description, url FROM sites " +
        "WHERE deleted_at IS NULL AND enabled = ? AND (fts_tokens IS NULL OR fts_tokens = '' OR pinyin_full IS NULL OR pinyin_full = '') " +
        "ORDER BY id ASC LIMIT ?",
      [repo.db.dialect === "pg" ? true : 1, Math.min(chunkSize, limit - total)],
    );
    if (rows.length === 0) break;
    const input: SiteSearchIndexInput[] = rows.map((r) => ({
      id: String(r.id),
      title: String(r.title ?? ""),
      description: r.description == null ? null : String(r.description),
      url: String(r.url ?? ""),
    }));
    total += await reindexSiteSearch(repo, input);
    if (rows.length < chunkSize) break;
  }
  return total;
}

// 软删站点：置 deleted_at，不删行；已删的再次调用仍返回 true
export async function deleteSite(repo: Repository, id: string): Promise<boolean> {
  await repo.run("UPDATE sites SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL", [Date.now(), Date.now(), id]);
  return true;
}

/**
 * 快照写回托管的主字段（navigation.json 只有这些）。
 *
 * 与 `SiteInput` 分开命名是为了让「批量路径不碰 tags/facets/relations/status」
 * 在类型层面就成立：拿错对象编译期就会报错。
 */
export interface SnapshotSiteWrite {
  id: string;
  url: string;
  title: string;
  description: string | null;
  categoryId: string;
  iconKey: string | null;
  enabled: boolean;
  sort: number;
}

/** 快照里「看似新增」的 id 里，哪些其实是回收站里的软删行（写回要复活而不是 INSERT） */
export async function listDeletedSiteIds(repo: Repository, ids: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  const uniq = [...new Set(ids.filter(Boolean))];
  for (const part of chunkList(uniq)) {
    const placeholders = part.map(() => "?").join(", ");
    const rows = await repo.raw(
      `SELECT id FROM sites WHERE deleted_at IS NOT NULL AND id IN (${placeholders})`,
      part,
    );
    for (const row of rows) out.add(String(row.id));
  }
  return out;
}

/**
 * 批量更新快照托管的字段（P1-2）。
 *
 * 与 `updateSite` 的差异：不回读旧行、不回读结果、不碰 tags/facets/relations。
 * 调用方（快照写回）在同一个事务里已经持有全量存量行并做过内存 diff，
 * 这里只负责把「确实变化」的行落库。fts_tokens 含标签线索，而标签不在快照里，
 * 所以只对变化行补一次标签聚合（分片），口径与 updateSite 的
 * `patch.tags ?? existing.tags` 一致。
 */
export async function updateSitesFromSnapshot(repo: Repository, rows: SnapshotSiteWrite[]): Promise<number> {
  if (rows.length === 0) return 0;
  const tagsById = new Map<string, string[]>();
  for (const part of chunkList(rows.map((row) => row.id))) {
    const placeholders = part.map(() => "?").join(", ");
    const tagRows = await repo.raw(
      `SELECT st.site_id AS site_id, t.slug AS slug
         FROM site_tags st JOIN tags t ON t.id = st.tag_id
        WHERE st.site_id IN (${placeholders}) ORDER BY t.slug`,
      part,
    );
    for (const row of tagRows) {
      const id = String(row.site_id);
      const list = tagsById.get(id) ?? [];
      list.push(String(row.slug));
      tagsById.set(id, list);
    }
  }
  const now = Date.now();
  for (const row of rows) {
    const index = buildIndexFields({
      title: row.title,
      description: row.description,
      url: row.url,
      tags: tagsById.get(row.id) ?? [],
    });
    await repo.run(
      `UPDATE sites SET url = ?, url_key = ?, title = ?, description = ?, category_id = ?, icon_key = ?,
         enabled = ?, sort = ?, fts_tokens = ?, pinyin_full = ?, pinyin_initials = ?, updated_at = ?
       WHERE id = ? AND deleted_at IS NULL`,
      [
        row.url, siteDedupeKey(row.url), row.title, row.description, row.categoryId, row.iconKey,
        row.enabled ? 1 : 0, row.sort,
        index.ftsTokens, index.pinyinFull, index.pinyinInitials, now, row.id,
      ],
    );
  }
  return rows.length;
}

/**
 * 复活软删行（快照写回带回了回收站里的 id）。
 *
 * 语义必须与 `createSiteWithId` 的复活分支一致：覆盖主字段、清空
 * tags/facets/relations、metadata 归零（快照不携带这些），状态回到 active。
 * 只更新 `deleted_at IS NOT NULL` 的行；调用方已用 `listDeletedSiteIds`
 * 在同一事务里判定过，不会误伤活行。
 */
export async function reviveSitesFromSnapshot(repo: Repository, rows: SnapshotSiteWrite[]): Promise<number> {
  if (rows.length === 0) return 0;
  const now = Date.now();
  for (const row of rows) {
    const index = buildIndexFields({ title: row.title, description: row.description, url: row.url, tags: [] });
    await repo.run(
      `UPDATE sites SET url = ?, url_key = ?, title = ?, description = ?, category_id = ?, sub_category_id = NULL,
         icon_key = ?, status = 'active', enabled = ?, sort = ?, featured = 0, source = 'navsphere',
         fts_tokens = ?, pinyin_full = ?, pinyin_initials = ?, metadata = NULL, deleted_at = NULL, updated_at = ?
       WHERE id = ? AND deleted_at IS NOT NULL`,
      [
        row.url, siteDedupeKey(row.url), row.title, row.description, row.categoryId, row.iconKey,
        row.enabled ? 1 : 0, row.sort,
        index.ftsTokens, index.pinyinFull, index.pinyinInitials, now, row.id,
      ],
    );
  }
  for (const part of chunkList(rows.map((row) => row.id))) {
    const placeholders = part.map(() => "?").join(", ");
    await repo.run(`DELETE FROM site_tags WHERE site_id IN (${placeholders})`, part);
    await repo.run(`DELETE FROM site_facets WHERE site_id IN (${placeholders})`, part);
    await repo.run(`DELETE FROM site_relations WHERE source_site_id IN (${placeholders})`, part);
  }
  return rows.length;
}

/** 批量软删（快照里缺席的托管站点），语义与逐条 deleteSite 相同 */
export async function softDeleteSites(repo: Repository, ids: string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const now = Date.now();
  for (const part of chunkList(ids)) {
    const placeholders = part.map(() => "?").join(", ");
    await repo.run(
      `UPDATE sites SET deleted_at = ?, updated_at = ? WHERE id IN (${placeholders}) AND deleted_at IS NULL`,
      [now, now, ...part],
    );
  }
  return ids.length;
}

// 从回收站恢复站点：先过 URL 去重守卫（同键可能已被新建），再清 deleted_at
export async function restoreSite(repo: Repository, id: string): Promise<Site | null> {
  // 去重守卫：回收站期间同键变体可能已被新建，恢复会撞唯一索引——先给可读错误。
  const deleted = await repo.getDeletedSite(id);
  if (deleted) await assertSiteUrlKeyFree(repo, deleted.url, id);
  await repo.run("UPDATE sites SET deleted_at = NULL, updated_at = ? WHERE id = ?", [Date.now(), id]);
  return repo.getSite(id);
}

// 物理删除站点及全部附属行（标签 / 刻面 / 关系 / 向量 / 收藏 / 事件等），不可逆
export async function purgeSite(repo: Repository, id: string): Promise<boolean> {
  await repo.withTransaction(async () => {
  await repo.run("DELETE FROM site_tags WHERE site_id = ?", [id]);
  await repo.run("DELETE FROM site_facets WHERE site_id = ?", [id]);
  await repo.run("DELETE FROM site_relations WHERE source_site_id = ? OR target_site_id = ?", [id, id]);
  await repo.run("DELETE FROM embeddings WHERE site_id = ?", [id]);
  await repo.run("DELETE FROM site_radar WHERE site_id = ?", [id]);
  // 以下五张表同样以 site_id 关联站点，但 schema 里没有外键（跨方言手写 DDL），
  // 不会自动级联。漏删的后果：site_archives 留着整页 HTML（体积最大、回收站
  // 清理后存储持续膨胀），favorites / collection_items 留下指向不存在站点的
  // 空引用，health_checks / events 无限增长。
  await repo.run("DELETE FROM site_archives WHERE site_id = ?", [id]);
  await repo.run("DELETE FROM health_checks WHERE site_id = ?", [id]);
  // 截图采集登记同理以 site_id 关联；资产文件在数据目录，由 API 层删除站点时
  // 另行清理（仓储层不碰文件系统）。
  await repo.run("DELETE FROM screenshot_captures WHERE site_id = ?", [id]);
  await repo.run("DELETE FROM favorites WHERE site_id = ?", [id]);
  await repo.run("DELETE FROM collection_items WHERE site_id = ?", [id]);
  await repo.run("DELETE FROM events WHERE site_id = ?", [id]);
  // 2026-12-02 悬空引用清理复核补齐的未覆盖列（同为无外键手写 DDL）：
  // category_remaps 是分类迁移回滚台账，站点硬删后其行永不参与回滚，残留即
  // 悬空（实测 16 行）；site_prices 是按站的价格行；watch_entries 是用户追剧
  // 记录（与 favorites 同属用户侧站点关联，一并清）；site_id_aliases 两向都清
  // （canonical 被删则别名指向死 id，old 被删则别名行本身无意义）。
  await repo.run("DELETE FROM category_remaps WHERE site_id = ?", [id]);
  await repo.run("DELETE FROM site_prices WHERE site_id = ?", [id]);
  await repo.run("DELETE FROM watch_entries WHERE platform_site_id = ?", [id]);
  await repo.run("DELETE FROM site_id_aliases WHERE canonical_site_id = ? OR old_site_id = ?", [id, id]);
  // 以下三表声明了 REFERENCES sites(id) ON DELETE CASCADE（SQLite 已开
  // foreign_keys、PG 恒强制），显式删一遍保证双库行为一致、不依赖 FK 开关。
  await repo.run("DELETE FROM site_reports WHERE site_id = ?", [id]);
  await repo.run("DELETE FROM submission_owners WHERE site_id = ?", [id]);
  await repo.run("DELETE FROM submission_reviews WHERE site_id = ?", [id]);
  // 指针型引用不删行、只断链：发现候选是独立的发现记录（删站不等于删发现，
  // 且不把已审核候选 resurrect 回待审队列）；寻站心愿在被通知站点消失后
  // 重新打开，等待下一次匹配通知。
  await repo.run("UPDATE site_discovery_candidates SET site_id = NULL WHERE site_id = ?", [id]);
  await repo.run(
    "UPDATE wanted_searches SET status = 'open', notified_site_id = NULL, notified_at = NULL WHERE notified_site_id = ?",
    [id],
  );
  // JSON 型引用复核结论（不改）：comparison_snapshots.site_ids 是历史快照内容，
  // 保留即历史；user_profiles 的 visited/favorite_site_ids 是可重建画像缓存
  // （profile-service 按现存 favorites/events 重建，读路径按现存站点过滤），
  // 硬删后残留 id 不产生悬空读错误，下次重建即收敛。
  await repo.run("DELETE FROM sites WHERE id = ?", [id]);
  });
  return true;
}

// 按删除时间倒序列出回收站站点
export async function listDeletedSites(repo: Repository, limit = 100): Promise<Site[]> {
  const rows = await repo.raw(
    // 同 analytics.ts 的说明：s.id 为主键、无 JOIN，GROUP BY 是空操作但触发 TEMP B-TREE 物化。
    repo.selectSitesSql() + " WHERE s.deleted_at IS NOT NULL ORDER BY s.deleted_at DESC, s.id ASC LIMIT ?",
    [limit],
  );
  return rows.map(rowToSite);
}

// 批量改站点排序值：事务内逐条 UPDATE sort
export async function reorderSites(repo: Repository, order: Array<{ id: string; sort: number }>): Promise<void> {
  await repo.withTransaction(async () => {
    const now = Date.now();
    for (const o of order) {
      await repo.run("UPDATE sites SET sort = ?, updated_at = ? WHERE id = ?", [o.sort, now, o.id]);
    }
  });
}

/**
 * 重写站点的标签关联。
 *
 * 这里**必须按解析后的 tag_id 去重**：一次请求里传两个等价标签名（"AI" 与 "ai"、
 * trim 后同值、或 slugify 同值）时，upsertTag 会把它们解析到同一个 tag_id，
 * 逐条 INSERT 就撞上 site_tags_unique_idx(site_id, tag_id)，整个事务回滚 ——
 * 表现为 PATCH /api/sites 直接 500。按 tag_id 去重同时也让「标签是集合」的
 * 语义成立（与 insertSitesBulk 的处理一致；那里曾专门注释过本函数不去重）。
 */
export async function setSiteTags(repo: Repository, siteId: string, tagNames: string[]): Promise<void> {
  return repo.withTransaction(async () => {
    await repo.run("DELETE FROM site_tags WHERE site_id = ?", [siteId]);
    const seen = new Set<string>();
    for (const raw of tagNames) {
      const name = raw.trim();
      if (!name) continue;
      const slug = slugify(name);
      const tagId = await repo.upsertTag(name, slug);
      if (seen.has(tagId)) continue;
      seen.add(tagId);
      await repo.run("INSERT INTO site_tags (site_id, tag_id) VALUES (?, ?)", [siteId, tagId]);
    }
  });
}

/** 取标签 id：先按名称 / 别名解析，已存在直接返回；不存在则新建并返回新 id。 */
export async function upsertTag(repo: Repository, name: string, slug: string, group = "topic"): Promise<string> {
  // 1. 尝试别名或已存在规范标签解析 (SKOS altLabel 归一化)
  const resolved = await repo.resolveTag(name);
  if (resolved) return resolved.id;
  const resolvedBySlug = await repo.resolveTag(slug);
  if (resolvedBySlug) return resolvedBySlug.id;

  const found = await repo.raw("SELECT id FROM tags WHERE slug = ? LIMIT 1", [slug]);
  if (found[0]) return String(found[0].id);
  const id = randomUUID();
  await repo.run(
    "INSERT INTO tags (id, name, slug, group_name, created_at) VALUES (?,?,?,?,?)",
    [id, name, slug, group, Date.now()],
  );
  return id;
}

/* ------------------------------------------------------------------ *
 * 分面属性维护与检索 (Faceted Taxonomy Operations)
 * ------------------------------------------------------------------ */

export async function setSiteFacets(
  repo: Repository,
  siteId: string,
  rawFacets: Record<string, string[] | string | null | undefined>,
): Promise<void> {
  return repo.withTransaction(async () => {
    await repo.run("DELETE FROM site_facets WHERE site_id = ?", [siteId]);
    for (const [rawKey, rawVals] of Object.entries(rawFacets)) {
      const key = rawKey.trim().toLowerCase();
      if (!key) continue;
      const values = Array.isArray(rawVals)
        ? rawVals.map((v) => String(v).trim().toLowerCase()).filter(Boolean)
        : typeof rawVals === "string" && rawVals.trim()
          ? [rawVals.trim().toLowerCase()]
          : [];
      const deduped = [...new Set(values)];
      for (const val of deduped) {
        await repo.run(
          "INSERT INTO site_facets (site_id, facet_key, facet_value) VALUES (?, ?, ?)",
          [siteId, key, val],
        );
      }
    }
  });
}

/**
 * A3 回填专用：仅当站点在该 facet_key 下**一行都没有**时才插入一个值。
 *
 * 与 setSiteFacets（全量替换）的分工：setSiteFacets 是管理员编辑语义；
 * 本函数是自动推导回填语义——推导结果可信度低于人工标注，绝不能覆盖
 * 已有值（包括管理员把 pricing 改成确定值、或种子数据自带的分面）。
 * 单条 INSERT ... WHERE NOT EXISTS 完成判断+写入，SQLite/PG 通用，
 * 并发下也不会重复插（site_facets 有唯一约束兜底时更稳）。
 */
export async function fillSiteFacetIfAbsent(
  repo: Repository,
  siteId: string,
  facetKey: string,
  facetValue: string,
): Promise<void> {
  const key = facetKey.trim().toLowerCase();
  const val = facetValue.trim().toLowerCase();
  if (!key || !val) return;
  await repo.run(
    `INSERT INTO site_facets (site_id, facet_key, facet_value)
     SELECT ?, ?, ? WHERE NOT EXISTS (
       SELECT 1 FROM site_facets WHERE site_id = ? AND facet_key = ?
     )`,
    [siteId, key, val, siteId, key],
  );
}

// 取某站点的全部分面（facet_key → 取值列表）
export async function getSiteFacets(repo: Repository, siteId: string): Promise<Record<string, string[]>> {
  const rows = await repo.raw(
    "SELECT facet_key, facet_value FROM site_facets WHERE site_id = ? ORDER BY facet_key ASC, facet_value ASC",
    [siteId],
  );
  const out: Record<string, string[]> = {};
  for (const r of rows as Array<{ facet_key: string; facet_value: string }>) {
    const k = String(r.facet_key);
    const v = String(r.facet_value);
    if (!out[k]) out[k] = [];
    out[k].push(v);
  }
  return out;
}

/**
 * 站点在本分类公开列表中的名次（详情页决策数据 U-4/U-8）。
 *
 * 口径与用户所见列表逐字一致：listSites 的 ORDER BY
 * （sort ASC, weight DESC, trend_score DESC, id ASC；weight 恒 0 仍入键，
 * 保证与列表全序同构），集合 = 同分类、未软删、status='active'。
 * pending/archived 是编辑中间态，不进公开列表，自然也不占名次。
 * 名次 = 严格排在它前面的行数 + 1；total = 同集合行数。
 * 站点不在集合内（非 active/已删/无分类）返回 null，调用方明说无名次。
 */
export async function categoryRankOf(
  repo: Repository,
  site: { id: string; categoryId: string; sort: number; trendScore?: number },
): Promise<{ rank: number; total: number } | null> {
  const categoryId = (site.categoryId ?? "").trim();
  if (!categoryId) return null;
  const trend = typeof site.trendScore === "number" && Number.isFinite(site.trendScore) ? site.trendScore : 0;
  const rows = await repo.raw(
    "SELECT COUNT(*) AS total," +
      " SUM(CASE WHEN (sort < ?)" +
      " OR (sort = ? AND trend_score > ?)" +
      " OR (sort = ? AND trend_score = ? AND id < ?) THEN 1 ELSE 0 END) AS before_count" +
      " FROM sites WHERE category_id = ? AND deleted_at IS NULL AND status = 'active'",
    [site.sort, site.sort, trend, site.sort, trend, site.id, categoryId],
  );
  const row = (rows as Array<{ total: unknown; before_count: unknown }>)[0];
  const total = Number(row?.total ?? 0);
  if (!Number.isFinite(total) || total <= 0) return null;
  const before = Number(row?.before_count ?? 0);
  return { rank: (Number.isFinite(before) ? before : 0) + 1, total };
}

/** 名次集合的公开列表全序（与 listSites 的 ORDER BY 逐项一致） */
const RANK_ORDER_SQL = "sort ASC, weight DESC, trend_score DESC, id ASC";

/**
 * 批量分类名次（卡片信号回填）：按分类分组、每分类一条有序 id 查询，
 * 名次 = 在公开列表全序中的位置（与 categoryRankOf 同口径：集合 =
 * 同分类、未软删、status='active'）。不在集合内的站点回 null。
 */
export async function categoryRanksOf(
  repo: Repository,
  sites: Array<{ id: string; categoryId: string }>,
): Promise<Map<string, { rank: number; total: number } | null>> {
  const out = new Map<string, { rank: number; total: number } | null>();
  const byCategory = new Map<string, string[]>();
  for (const s of sites) {
    const categoryId = (s.categoryId ?? "").trim();
    if (!categoryId) {
      out.set(s.id, null);
      continue;
    }
    const list = byCategory.get(categoryId) ?? [];
    list.push(s.id);
    byCategory.set(categoryId, list);
  }
  await Promise.all(
    [...byCategory.entries()].map(async ([categoryId, ids]) => {
      const rows = await repo.raw(
        "SELECT id FROM sites WHERE category_id = ? AND deleted_at IS NULL AND status = 'active' ORDER BY " +
          RANK_ORDER_SQL,
        [categoryId],
      );
      const ordered = (rows as Array<{ id: unknown }>).map((r) => String(r.id));
      const total = ordered.length;
      const rankOf = new Map(ordered.map((id, i) => [id, i + 1]));
      for (const id of ids) {
        const rank = rankOf.get(id);
        out.set(id, rank === undefined || total <= 0 ? null : { rank, total });
      }
    }),
  );
  return out;
}

/** 按分面过滤站点 id：各分面条件分别查后取交集；空条件返回空数组。 */
export async function filterSiteIdsByFacets(
  repo: Repository,
  facets: Record<string, string[] | string | null | undefined>,
): Promise<string[]> {
  const conditions = Object.entries(facets)
    .map(([rawKey, rawVal]) => {
      const vals = (Array.isArray(rawVal) ? rawVal : [rawVal])
        .filter((v) => v !== null && v !== undefined)
        .map((v) => String(v).trim().toLowerCase())
        .filter(Boolean);
      return vals.length > 0 ? { key: rawKey.trim().toLowerCase(), vals } : null;
    })
    .filter((c): c is { key: string; vals: string[] } => c !== null);
  if (conditions.length === 0) return [];

  // 条件之间并发查：条件数由客户端的 facets JSON 决定，串行 await 等于
  // 「一个查询串放大成 N 次网络往返」（PG 上实测每个 key 一跳）。
  // DbAccessGate 允许并发读，所以这里 Promise.all 不与写事务争锁。
  const perCondition = await Promise.all(
    conditions.map(async ({ key, vals }) => {
      const sites = new Set<string>();
      // 主路径：整片值绑成一个参数（json_each / ANY），一条语句查完。
      // facet_value 是「分面取值」，热门值能覆盖上千行——与 s.id 同一预算风险。
      const pred = await repo.collectionIn("facet_value", vals);
      if (pred) {
        const rows = (await repo.raw(
          `SELECT DISTINCT site_id FROM site_facets WHERE facet_key = ? AND ${pred.sql}`,
          [key, ...pred.params],
        )) as Array<{ site_id: unknown }>;
        for (const r of rows) sites.add(String(r.site_id));
        return sites;
      }
      // 回退路径：仅 JSON1 探测失败（老 SQLite 构建）时走，分片 + 并集归并。
      for (const part of chunkList(vals)) {
        const placeholders = part.map(() => "?").join(", ");
        const rows = (await repo.raw(
          `SELECT DISTINCT site_id FROM site_facets WHERE facet_key = ? AND facet_value IN (${placeholders})`,
          [key, ...part],
        )) as Array<{ site_id: unknown }>;
        for (const r of rows) sites.add(String(r.site_id));
      }
      return sites;
    }),
  );

  let candidateSet = perCondition[0]!;
  for (const set of perCondition.slice(1)) {
    if (candidateSet.size === 0) break;
    const next = new Set<string>();
    for (const id of candidateSet) {
      if (set.has(id)) next.add(id);
    }
    candidateSet = next;
  }

  return [...candidateSet];
}

/** 分面取值汇总（各分面下取值及其站点数），可按类目 / 标签过滤。 */
export async function listFacetsSummary(
  repo: Repository,
  filter: { categoryId?: string | undefined; tag?: string | undefined } = {},
): Promise<FacetGroupSummary[]> {
  const wheres = ["s.deleted_at IS NULL"];
  const params: unknown[] = [];
  if (repo.db.dialect === "sqlite") {
    wheres.push("s.enabled = 1");
  } else {
    wheres.push("s.enabled = TRUE");
  }

  if (filter.categoryId) {
    wheres.push("s.category_id = ?");
    params.push(filter.categoryId);
  }

  let tagJoin = "";
  if (filter.tag) {
    // 与 search.ts 的 tagSiteIdsSql 同口径：只在查询侧归一（lower + slugify），
    // 不动库里已存的 slug/name。否则 tag=AI 在这里匹配不到 slug 为 "ai" 的标签，
    // 分面计数全成 0，与检索结果的标签过滤对不上。
    tagJoin = "JOIN site_tags st ON st.site_id = s.id JOIN tags t ON t.id = st.tag_id LEFT JOIN tag_aliases ta ON ta.tag_id = t.id";
    const norm = filter.tag.trim();
    const lower = norm.toLowerCase();
    const slug = slugify(norm);
    const conds = ["lower(t.slug) = ?", "lower(t.name) = ?", "lower(ta.alias) = ?"];
    params.push(lower, lower, lower);
    if (slug !== lower) {
      conds.push("lower(t.slug) = ?");
      params.push(slug);
    }
    wheres.push(`(${conds.join(" OR ")})`);
  }

  const sqlText = `
    SELECT sf.facet_key, sf.facet_value, COUNT(DISTINCT s.id) AS cnt
      FROM site_facets sf
      JOIN sites s ON s.id = sf.site_id
      ${tagJoin}
     WHERE ${wheres.join(" AND ")}
     GROUP BY sf.facet_key, sf.facet_value
     ORDER BY sf.facet_key ASC, cnt DESC
  `;

  const rows = await repo.raw(sqlText, params) as Array<{ facet_key: string; facet_value: string; cnt: number | string }>;
  const countMap = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const k = String(r.facet_key).toLowerCase();
    const v = String(r.facet_value).toLowerCase();
    const c = Number(r.cnt ?? 0);
    if (!countMap.has(k)) countMap.set(k, new Map());
    countMap.get(k)!.set(v, c);
  }

  const result: FacetGroupSummary[] = [];

  // 1. 遍历标准受控分面
  for (const def of CONTROLLED_FACETS) {
    const counts = countMap.get(def.key) ?? new Map();
    const options: FacetOptionCount[] = def.options.map((opt) => ({
      value: opt.value,
      label: opt.label,
      labelEn: opt.labelEn,
      count: counts.get(opt.value) ?? 0,
    }));

    // 收集非受控自定候选值（如有）
    for (const [val, cnt] of counts.entries()) {
      if (!def.options.some((o) => o.value === val)) {
        options.push({ value: val, label: val, count: cnt });
      }
    }

    result.push({
      key: def.key,
      label: def.label,
      labelEn: def.labelEn,
      description: def.description,
      options,
    });
  }

  // 2. 遍历动态新增的扩展分面
  for (const [k, counts] of countMap.entries()) {
    if (CONTROLLED_FACETS.some((def) => def.key === k)) continue;
    const options: FacetOptionCount[] = [];
    for (const [val, cnt] of counts.entries()) {
      options.push({ value: val, label: val, count: cnt });
    }
    result.push({
      key: k,
      label: k,
      options,
    });
  }

  return result;
}

/**
 * 覆盖保存站点的实体关系边（Site Relations），自动解析 targetSiteId
 */
export async function setSiteRelations(
  repo: Repository,
  siteId: string,
  relations: SiteRelation[]
): Promise<void> {
  await repo.withTransaction(async () => {
    await repo.run("DELETE FROM site_relations WHERE source_site_id = ?", [siteId]);
    const now = Date.now();
    for (const raw of relations) {
      const norm = normalizeSiteRelation(raw);
      if (!norm) continue;
      const id = norm.id ?? randomUUID();
      let targetSiteId = norm.targetSiteId ?? null;
      if (!targetSiteId) {
        const targetRows = await repo.raw(
          "SELECT id FROM sites WHERE url = ? AND deleted_at IS NULL LIMIT 1",
          [norm.targetUrl]
        );
        if (targetRows[0]) targetSiteId = String(targetRows[0].id);
      }
      await repo.run(
        `INSERT INTO site_relations (
           id, source_site_id, target_site_id, target_title, target_url, relation_type,
           is_free_or_open_source, note, confidence, created_at, updated_at
         ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        [
          id,
          siteId,
          targetSiteId,
          norm.targetTitle,
          norm.targetUrl,
          norm.relationType,
          norm.isFreeOrOpenSource ? 1 : 0,
          norm.note ?? null,
          norm.confidence ?? 1.0,
          normalizeCreatedAt(norm.createdAt, now),
          now,
        ]
      );
    }
  });
}

/**
 * 获取站点的完整关联详情（含出边、入边及对称反向推导）
 */
export async function getDetailedSiteRelations(
  repo: Repository,
  siteId: string
): Promise<{ outgoing: SiteRelation[]; incoming: SiteRelation[]; all: SiteRelation[] }> {
  const outRows = await repo.raw(
    "SELECT * FROM site_relations WHERE source_site_id = ? ORDER BY relation_type ASC, confidence DESC",
    [siteId]
  );
  const inRows = await repo.raw(
    "SELECT * FROM site_relations WHERE target_site_id = ? ORDER BY relation_type ASC, confidence DESC",
    [siteId]
  );

  let outgoing = outRows.map(rowToSiteRelation);
  const incoming = inRows.map(rowToSiteRelation);

  // 如果关系表尚无数据，兜底从现有 site.relations 补齐
  if (outgoing.length === 0) {
    const site = await repo.getSite(siteId);
    if (site?.relations?.length) {
      outgoing = site.relations.map((r) => ({
        ...r,
        sourceSiteId: siteId,
      }));
    }
  }

  const seen = new Set<string>();
  const all: SiteRelation[] = [];

  for (const r of outgoing) {
    const key = `${r.relationType}:${r.targetUrl.toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      all.push(r);
    }
  }

  for (const r of incoming) {
    const meta = CONTROLLED_RELATION_TYPES[r.relationType];
    // 对称关系（alternative, complementary, mirror, related），自然可作为反向关联呈现
    if (meta?.symmetric && r.sourceSiteId) {
      const sourceSite = await repo.getSite(r.sourceSiteId);
      if (sourceSite) {
        const key = `${r.relationType}:${sourceSite.url.toLowerCase()}`;
        if (!seen.has(key)) {
          seen.add(key);
          all.push({
            id: r.id ? `inv-${r.id}` : undefined,
            sourceSiteId: siteId,
            targetSiteId: sourceSite.id,
            targetTitle: sourceSite.title,
            targetUrl: sourceSite.url,
            relationType: r.relationType,
            isFreeOrOpenSource: false,
            note: "互为同类平替",
            confidence: r.confidence,
            createdAt: r.createdAt,
            updatedAt: r.updatedAt,
          });
        }
      }
    }
  }

  return { outgoing, incoming, all };
}

/**
 * 获取站点的全部关联集合（平铺，兼容原有 Site.relations 消费者）
 */
export async function getSiteRelations(
  repo: Repository,
  siteId: string
): Promise<SiteRelation[]> {
  const detailed = await getDetailedSiteRelations(repo, siteId);
  return detailed.all;
}

/**
 * 获取以目标站点为中心的局部知识图谱（Ego-Graph，供 /graph 与可视化组件渲染）
 */
export async function getSiteKnowledgeGraph(
  repo: Repository,
  siteId: string,
  maxNeighbors = 15
): Promise<SiteKnowledgeGraph | null> {
  const center = await repo.getSite(siteId);
  if (!center) return null;

  const centerCat = center.categoryId ? await repo.getCategory(center.categoryId) : null;
  const detailed = await getDetailedSiteRelations(repo, siteId);

  const nodesMap = new Map<string, SiteKnowledgeGraph["nodes"][number]>();
  nodesMap.set(center.id, {
    id: center.id,
    title: center.title,
    url: center.url,
    iconKey: center.iconKey ?? null,
    categoryId: center.categoryId,
    categoryTitle: centerCat?.title,
    isCenter: true,
  });

  const edges: SiteKnowledgeGraph["edges"] = [];
  const seenEdges = new Set<string>();

  const slice = detailed.all.slice(0, maxNeighbors);
  // 批量取邻居与类目，避免「每个邻居 2 次串行查询」的 N+1（最多 15×2 = 30 次往返）。
  const targetIds = [...new Set(slice.map((r) => r.targetSiteId).filter((v): v is string => Boolean(v)))];
  const targetSites = await repo.getSitesByIds(targetIds);
  const categoryTitles = new Map((await repo.listCategories()).map((c) => [c.id, c.title] as const));
  for (const rel of slice) {
    const meta = CONTROLLED_RELATION_TYPES[rel.relationType] ?? CONTROLLED_RELATION_TYPES.related;
    const targetId = rel.targetSiteId ?? `ext-${Buffer.from(rel.targetUrl).toString("base64url").slice(0, 12)}`;
    if (!nodesMap.has(targetId)) {
      let catTitle: string | undefined;
      let iconKey: string | null = null;
      if (rel.targetSiteId) {
        const targetSite = targetSites.get(rel.targetSiteId);
        if (targetSite) {
          iconKey = targetSite.iconKey ?? null;
          if (targetSite.categoryId) catTitle = categoryTitles.get(targetSite.categoryId);
        }
      }
      nodesMap.set(targetId, {
        id: targetId,
        title: rel.targetTitle,
        url: rel.targetUrl,
        iconKey,
        categoryTitle: catTitle,
        isCenter: false,
      });
    }

    const edgeKey = `${center.id}->${targetId}:${rel.relationType}`;
    if (!seenEdges.has(edgeKey)) {
      seenEdges.add(edgeKey);
      edges.push({
        source: center.id,
        target: targetId,
        relationType: rel.relationType,
        labelZh: meta.labelZh,
        symmetric: meta.symmetric,
        note: rel.note,
      });
    }
  }

  return {
    centerSiteId: center.id,
    nodes: [...nodesMap.values()],
    edges,
  };
}

/**
 * 根据查询词智能匹配实体关系（如用户搜索 "figma"，召回作为其对标开源平替的站点 "Penpot"）
 */
export async function findRelationsByQuery(
  repo: Repository,
  query: string,
  limit = 5
): Promise<MatchedSiteRelation[]> {
  const norm = query.trim().toLowerCase();
  // U-85：长度 1 时仅限 CJK 单字走 relation，与 apps/api/src/routes/search.ts
  // 的调用侧护栏成对出现，两处必须同改，单改一处对单字查询无效。单拉丁字母 /
  // 数字 / 符号（如 'e'）对 target_url 做 LIKE '%e%' 会全表命中、返回无关
  // alternative，比无结果更伤信任。长度 ≥2 行为不变；'%' / '_' 仍经
  // containsLike 转义，不会命中全表。
  if (!norm || (norm.length < 2 && !/[\u4e00-\u9fff]/.test(norm))) return [];
  const pattern = containsLike(norm);

  // 形状：从 site_relations 出发扫（真库只有 33 行），再用 EXISTS 逐行判来源站点未删除。
  // 此前写成 `site_relations JOIN sites` + WHERE s.deleted_at IS NULL：优化器会拿
  // sites_patrol_idx(deleted_at) 当驱动表，把 4807 个存活站点逐个回查 site_relations，
  // 只为在一张 33 行的表里找 LIKE 命中——实测 18–22ms/次，全浪费在 4807 次索引探测上。
  // 改成「小表驱动 + EXISTS(PK 探测)」后 0.2–0.6ms/次（同一批查询词，全量命中集逐行比对一致）。
  // 末尾补 sr.id 兜底排序：confidence 大量并列（真库 33 行里 31 行命中 %o% 且 confidence 全等），
  // 原来的并列顺序由执行计划决定，换计划会换掉「取哪 3 条」；固定 tiebreak 让结果稳定、可缓存。
  const rows = await repo.raw(
    `SELECT sr.*
       FROM site_relations sr
      WHERE (lower(sr.target_title) LIKE ? ESCAPE '!' OR lower(sr.target_url) LIKE ? ESCAPE '!')
        AND EXISTS (SELECT 1 FROM sites s WHERE s.id = sr.source_site_id AND s.deleted_at IS NULL)
      ORDER BY (CASE WHEN sr.relation_type = 'alternative' THEN 1 ELSE 2 END) ASC,
               sr.confidence DESC,
               sr.id ASC
      LIMIT ?`,
    [pattern, pattern, limit]
  );

  const out: MatchedSiteRelation[] = [];
  const siteIds = [...new Set(rows.map((r) => String(r.source_site_id)))];
  const sitesMap = await repo.getSitesByIds(siteIds);

  for (const r of rows) {
    const rel = rowToSiteRelation(r);
    if (!rel.sourceSiteId) continue;
    const sourceSite = sitesMap.get(rel.sourceSiteId) ?? null;
    if (!sourceSite || !sourceSite.enabled) continue;
    out.push({
      ...rel,
      sourceSite,
    });
  }
  return out;
}

// 存一条站点离线归档（整页 HTML 快照）：新 id，字节数缺失时按内容实算
export async function saveSiteArchive(repo: Repository, archive: SiteOfflineArchive): Promise<void> {
  const id = randomUUID();
  const tagsJson = JSON.stringify(archive.tags || []);
  const nowTs = Date.now();
  await repo.run(
    `INSERT INTO site_archives (id, site_id, title, url, excerpt, read_time_minutes, html_content, byte_size, tags, captured_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      archive.siteId,
      archive.title,
      archive.url,
      archive.excerpt || "",
      archive.readTimeMinutes || 1,
      archive.htmlContent,
      archive.byteSize || Buffer.byteLength(archive.htmlContent, "utf8"),
      tagsJson,
      archive.capturedAt || nowTs,
      nowTs,
    ]
  );
}

// 取某站点最新一条离线归档；没有返回 null
export async function getLatestSiteArchive(repo: Repository, siteId: string): Promise<SiteOfflineArchive | null> {
  const rows = await repo.raw(
    `SELECT * FROM site_archives WHERE site_id = ? ORDER BY captured_at DESC LIMIT 1`,
    [siteId]
  );
  if (!rows || rows.length === 0) return null;
  const r = rows[0];
  if (!r) return null;
  let tags: string[] = [];
  try {
    tags = typeof r.tags === "string" ? JSON.parse(r.tags) : (r.tags || []);
  } catch {
    tags = [];
  }
  return {
    siteId: String(r.site_id),
    title: String(r.title),
    url: String(r.url),
    capturedAt: Number(r.captured_at),
    excerpt: String(r.excerpt || ""),
    readTimeMinutes: Number(r.read_time_minutes || 1),
    htmlContent: String(r.html_content),
    byteSize: Number(r.byte_size || 0),
    tags,
  };
}

/**
 * 读取站点 AI 透视结果。
 *
 * 命中条件有两个，任一不满足就返回 null 让调用方重算：
 *  - `expectedModel`：换了模型还继续供旧文案，界面里没有任何入口能纠正它；
 *  - `expectedSrc`：透视结论是整段提示词的函数（标题/网址/描述/标签/属性/同分类候选），
 *    站点被自动富化改写描述或挪了分类之后，旧结论描述的是已经不存在的那个站点。
 * 两者都写在 payload 的信封里，因此不需要给表加列（老库里已经是 IF NOT EXISTS 建表，加列要走迁移）。
 */
export async function getSiteRadar(
  repo: Repository,
  siteId: string,
  expectedModel: string,
  expectedSrc: string
): Promise<SiteRadarRecord | null> {
  const rows = await repo.raw(
    `SELECT payload, model, updated_at FROM site_radar WHERE site_id = ? LIMIT 1`,
    [siteId]
  );
  const r = rows?.[0];
  if (!r || String(r.model) !== expectedModel) return null;
  let env: unknown;
  try {
    env = JSON.parse(String(r.payload));
  } catch {
    // 存量 JSON 坏掉（历史上被截断/手工改库）：当成没有，让调用方重算并覆盖
    return null;
  }
  // 没有信封（早先落库的裸透视对象）同样按未命中处理：宁可重算一次，也不放行一个无法判据的结论
  const { radar, src } = (env ?? {}) as { radar?: unknown; src?: unknown };
  if (!radar || String(src) !== expectedSrc) return null;
  return {
    radar,
    model: String(r.model),
    updatedAt: Number(r.updated_at),
  };
}

/** 落库一次真实的大模型产出；降级兜底文案不允许走这里（见 SiteRadarRecord）。 */
export async function saveSiteRadar(
  repo: Repository,
  siteId: string,
  radar: unknown,
  model: string,
  src: string
): Promise<void> {
  await repo.run(
    `INSERT INTO site_radar (site_id, payload, model, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (site_id) DO UPDATE SET
       payload = excluded.payload, model = excluded.model, updated_at = excluded.updated_at`,
    [siteId, JSON.stringify({ radar, src }), model, Date.now()]
  );
}




/**
 * 基于共享标签发现相似站点（详情页推荐增强）。
 *
 * 为什么基于标签而不是单纯同分类：
 * 1. 同一分类（如「开发工具」）可能有几十上百站点，单纯按分类取排序无法体现主题紧密性；
 * 2. 共享标签（如「React」+「状态管理」）具有极强的语义指向，两个站点重合标签越多，相似度越高；
 * 3. 纯 SQL 基于 site_tags 聚合，只计算存活站点（deleted_at IS NULL AND enabled AND status = 'active'），
 *    性能高且不依赖外部服务。若无共现标签或站点无标签，返回空数组由调用方回退至分类树。
 */
export async function listSimilarSitesByTags(
  repo: Repository,
  siteId: string,
  limit = 6,
): Promise<Site[]> {
  const cap = Math.max(1, Math.min(24, Math.trunc(limit)));
  const rows = await repo.raw(
    `SELECT s.id, COUNT(DISTINCT st2.tag_id) AS shared_tags_count
       FROM site_tags st1
       JOIN site_tags st2 ON st2.tag_id = st1.tag_id AND st2.site_id <> st1.site_id
       JOIN sites s ON s.id = st2.site_id
         AND s.deleted_at IS NULL AND s.enabled = ? AND s.status = 'active'
      WHERE st1.site_id = ?
      GROUP BY s.id
     HAVING COUNT(DISTINCT st2.tag_id) >= 1
      ORDER BY shared_tags_count DESC, s.sort ASC, s.created_at DESC
      LIMIT ?`,
    [true, siteId, cap],
  );

  if (!rows || rows.length === 0) return [];
  const siteIds = rows.map((r) => String(r.id));
  const sitesMap = await repo.getSitesByIds(siteIds);
  const out: Site[] = [];
  for (const id of siteIds) {
    const s = sitesMap.get(id);
    if (s && s.status === 'active') out.push(s);
  }
  return out;
}
