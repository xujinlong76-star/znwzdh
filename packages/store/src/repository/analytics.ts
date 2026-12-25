import type { Repository } from "../repository.ts";
import {
  type Site,
} from "@navhub/core";
import {
  rowToSite,
} from "./dialect.ts";

// 近 N 天搜索热词 Top：按次数倒序
export async function topQueries(repo: Repository, days = 30, limit = 20): Promise<Array<{ query: string; count: number }>> {
  const since = Date.now() - days * 86_400_000;
  const rows = await repo.raw(
    "SELECT query, COUNT(*) AS cnt FROM events " +
      "WHERE kind = 'search' AND query IS NOT NULL AND query != '' AND created_at >= ? " +
      "GROUP BY query ORDER BY cnt DESC LIMIT ?",
    [since, limit],
  );
  return rows.map((r) => ({ query: String(r.query), count: Number(r.cnt ?? 0) }));
}

/**
 * 「大家都在搜」门槛：同一个词至少被 **2 个身份**、留下 **2 行**事件，才允许出现在建议位。
 *
 * 为什么不是「按行数排」：本机库 13:21 实测（180 天窗口，前 30 合计 171 行）——
 * 榜首 `react vs vue` 26 行但 **只有 1 个身份**，`{"name":"navhub"}` 21 行同样 1 个身份；
 * 而 `代码` 24 行来自 **16 个身份**。行数榜把「一个人的面板把示例 chip 的同一个词
 * 反复写了 26 次」读成「26 个人在搜它」，再把这个词当作建议贴回面板 ⇒ 自我强化闭环。
 * 门槛用身份数，排序用身份数优先，这两条一起把「机器/单人重复」与「多人需求」分开。
 */
export const SUGGEST_MIN_IDENTITIES = 2;
export const SUGGEST_MIN_EVENTS = 2;

/**
 * 归一后被判为「不像人在搜东西」的形状：代码/JSON 片段、纯符号、URL、色值、
 * 同字符重复、算术串与 ≤3 位纯数字。
 *
 * 每条都有本机库里的真实命中做依据（`{"name":"navhub"}` 21 行、`_` 2 行、`%` 2 行、
 * `zzzzzz` 2 行、`semver: ^1.2.0 vs 1.4.0`、`#3b82f6`、`2^10 * 8`、`418`）。
 * 反过来**不能**误杀长数字站码（`12306`），所以纯数字只在 ≤3 位时淘汰。
 */
const SUGGEST_SHAPE_REJECTS: Array<{ re: RegExp; why: string }> = [
  // 只收「符号与空白」：`- 元数据` 这类以连接符开头的正常中文查询里含汉字，不该被误杀
  { re: /^[\p{P}\p{S}\s]+$/u, why: "纯符号，没有可检索的语义" },
  { re: /[<>{}[\]|\\`^]/, why: "标记/代码字符" },
  { re: /["']/, why: "引号：多为脚本回灌的 JSON 或字符串字面量" },
  { re: /:\/\/|(?:^|\s)www\./i, why: "这是 URL 不是搜索意图" },
  { re: /^[@#]/, why: "@ / # 开头：提及、标签或色值写法" },
  { re: /^(.)\1*$/u, why: "同一字符重复（zzzzzz / ___）" },
  // 探针词：同字符重复 ≥3 开头混排（zzzz不存在的站）或自带「不存在」——
  // 审计/测试探针多次搜索凑齐身份门槛后混进「大家在搜」（2026-12-12 实测）。
  { re: /^(.)\1{2,}/u, why: "同字符重复前缀（探针词）" },
  { re: /不存在|没有的站|测试词/, why: "探针词，不是真实搜索意图" },
  // U-464 残差摘自 cleanup-b6：zz 两连是探针填充前缀（zoom 单 z 放行）；
  // xxx 子串是占位符痕迹。误伤边界：只毙建议位、不拦搜索本身；zztop、
  // 含 xxx 的真实词为已知取舍（复核举真实合法反例则收窄占位形、不得丢弃）。
  { re: /^z{2,}/i, why: "zz 开头：探针填充前缀" },
  { re: /xxx/i, why: "xxx 占位符：探针/测试输入" },
  // 必须**同时**含数字和运算符才算算式：`12306`、`3.14` 是正常人搜的号码与版本号，
  // `2^10 * 8`、`1 + 1` 才是探针痕迹。纯数字另交给前面「≤3 位」那条（418 是 chip 痕迹）。
  { re: /^(?=[\d\s+\-*/%^().,]*\d)(?=[\d\s+\-*/%^().,]*[+\-*/%^])[\d\s+\-*/%^().,]+$/, why: "数字与算式" },
];

/** 过取倍数在 JS 侧筛完仍不够时不再二次查询——建议位是附加信息，缺了比多花一次 IO 好。 */
const SUGGEST_OVERFETCH_MIN = 200;
const SUGGEST_OVERFETCH_CAP = 500;
const SUGGEST_QUERY_MAX_LENGTH = 40;

/** 归一：去首尾空白、内部连续空白压成一格（`react  vs  vue` 与 `react vs vue` 是同一个词）。 */
function normalizeSuggestQuery(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

/** 形状闸的独立出口：纯函数，测试与消融都能直接问「这个词为什么被毙」。 */
export function suggestQueryRejection(query: string): string | null {
  const q = normalizeSuggestQuery(query);
  if (q.length < 2) return "少于 2 个字符（单字命中过宽，等于把首页塞进建议位）";
  if (q.length > SUGGEST_QUERY_MAX_LENGTH) return `超过 ${SUGGEST_QUERY_MAX_LENGTH} 个字符`;
  if (/^\d+$/.test(q) && q.length <= 3) return "≤3 位纯数字（示例 chip 与探针痕迹）";
  // U-464 残差摘自 cleanup-b6：整词 test/测试/探针是探针输入本身；
  // 只毙整词——心理测试/test工具 这类真实需求词放行。
  if (["test", "测试", "探针"].includes(q.toLowerCase())) return "整词探针词，不是真实搜索意图";
  for (const { re, why } of SUGGEST_SHAPE_REJECTS) if (re.test(q)) return why;
  return null;
}

export interface SuggestableTopQueriesOptions {
  /**
   * 读取上界（不含）：**一次请求自己刚写下的行不能进这一次的榜单**。
   *
   * 搜索面板每 200ms 防抖发一次 GET，`runSearch` 先 `recordEvent("search")` 再读热榜——
   * 于是「本次输入」当场就能把自己算进「大家都在搜」。传请求开头的时间戳即可切断这条
   * 同请求内回路（run56 已记录该时序，当时没有实施）。
   */
  before?: number;
}

/**
 * 可推荐热榜：给前端「示例/大家都在搜」用，与 `topQueries`（管理后台看真实次数分布）
 * **故意不同口径**。改这里不会影响 `stats.ts:68/:231` 的运维榜，反向亦然。
 */
type SuggestBoard = Array<{ query: string; count: number; identities: number }>;

/**
 * 热榜/零结果聚合的进程内缓存（2026-12-16 首页降级事故）。
 *
 * 事故链：零命中搜索每次都跑 180 天 suggestableTopQueries + zeroResultQueries
 * 两条全窗口 GROUP BY（同步驱动串行阻塞 API 事件循环），搜索流量一高队列
 * 无界增长，存储读排队超时，首页回退构建期基线（175/1018 兜底）。热榜是
 * 附加信息，60 秒陈旧完全可接受；缓存后每分钟至多各算一次。
 *
 * before 语义不破：只在「缓存上界不晚于本次 before、且相差 <60 秒」时命中
 * ——历史快照读（before 早于缓存上界）与远期上界读都绕过缓存真实计算；
 * 本次请求自己刚写的行在缓存窗口内至多 60 秒后才可能进榜，且路由层仍
 * 排除本次 q、门槛仍要求 ≥2 身份，不构成自我灌榜。
 * 按 repo 实例隔离（WeakMap）：测试多库同进程不串话。
 */
const ANALYTICS_CACHE_TTL_MS = 60_000;
interface AnalyticsCacheEntry<T> { value: T; upper: number; computedAt: number }
const analyticsCache = new WeakMap<object, Map<string, AnalyticsCacheEntry<unknown>>>();

function analyticsCacheGet<T>(repo: Repository, key: string, before: number | undefined): T | null {
  const entry = analyticsCache.get(repo)?.get(key) as AnalyticsCacheEntry<T> | undefined;
  if (!entry) return null;
  const now = Date.now();
  if (now - entry.computedAt >= ANALYTICS_CACHE_TTL_MS) return null;
  if (before !== undefined && (before < entry.upper || before - entry.upper >= ANALYTICS_CACHE_TTL_MS)) return null;
  return entry.value;
}

function analyticsCacheSet<T>(repo: Repository, key: string, value: T, upper: number): void {
  let perRepo = analyticsCache.get(repo);
  if (!perRepo) { perRepo = new Map(); analyticsCache.set(repo, perRepo); }
  perRepo.set(key, { value, upper, computedAt: Date.now() });
}

export async function suggestableTopQueries(
  repo: Repository,
  days = 30,
  limit = 20,
  opts: SuggestableTopQueriesOptions = {},
): Promise<SuggestBoard> {
  const key = `suggest:${days}:${limit}`;
  const cached = analyticsCacheGet<SuggestBoard>(repo, key, opts.before);
  if (cached) return cached;
  const board = await computeSuggestableTopQueries(repo, days, limit, opts);
  analyticsCacheSet(repo, key, board, opts.before ?? Date.now() + 1);
  return board;
}

async function computeSuggestableTopQueries(
  repo: Repository,
  days = 30,
  limit = 20,
  opts: SuggestableTopQueriesOptions = {},
): Promise<SuggestBoard> {
  const since = Date.now() - days * 86_400_000;
  const upper = opts.before ?? Date.now() + 1;
  const fetchSize = Math.min(SUGGEST_OVERFETCH_CAP, Math.max(SUGGEST_OVERFETCH_MIN, limit * 10));
  const rows = await repo.raw(
    "SELECT query, COUNT(*) AS cnt, COUNT(DISTINCT COALESCE(NULLIF(identity, ''), '~')) AS ids FROM events " +
      "WHERE kind = 'search' AND query IS NOT NULL AND query != '' AND created_at >= ? AND created_at < ? " +
      "GROUP BY query ORDER BY ids DESC, cnt DESC LIMIT ?",
    [since, upper, fetchSize],
  );
  /**
   * 分组在 SQL 里按**原始字符串**做，`github` 与 `GitHub` 因此是两行；这里按归一后的
   * 小写键合并。人数取各变体的**最大值**而不是相加——SQL 只给了去重计数，相加会把
   * 「同一个人搜了两种写法」当成两个人，门槛判定宁保守勿虚高。
   */
  const merged = new Map<string, { query: string; count: number; identities: number }>();
  const winnerRows = new Map<string, number>();
  for (const r of rows) {
    const raw = normalizeSuggestQuery(String(r.query ?? ""));
    if (!raw) continue;
    const key = raw.toLowerCase();
    const entry = { query: raw, count: Number(r.cnt ?? 0), identities: Number(r.ids ?? 0) };
    const prev = merged.get(key);
    if (!prev) {
      merged.set(key, entry);
      winnerRows.set(key, entry.count);
      continue;
    }
    prev.count += entry.count;
    prev.identities = Math.max(prev.identities, entry.identities);
    // 外显形式取行数最多的写法，其余变体只贡献计数
    if (entry.count > (winnerRows.get(key) ?? 0)) {
      prev.query = entry.query;
      winnerRows.set(key, entry.count);
    }
  }
  // 先过形状+身份/行数门槛筛候选，候选为空直接返回、不白跑 zero 查询。
  const candidates = [...merged.entries()].filter(
    ([, item]) =>
      !suggestQueryRejection(item.query) &&
      item.identities >= SUGGEST_MIN_IDENTITIES &&
      item.count >= SUGGEST_MIN_EVENTS,
  );
  if (candidates.length === 0) return [];
  /**
   * U-464 残差摘自 cleanup-b6：zeroByKey 零结果率 100% 双向闸——同窗口
   * [since, upper) 内 zero_result 行数 ≥ 搜索行数的词，搜了也找不到，
   * 不进建议位。闸在 compute 内部（缓存包装 suggestableTopQueries 不动、
   * 缓存键不变，60s 陈旧语义同前）；路由层 zero top-30 排除保留为第二道，
   * 本闸在源头关闭「31 个高频零结果词挤出 top-30」的截断洞。按归一小写键
   * 汇总，与 merged 同口径，大小写变体不漏。已知残余：全窗口 GROUP BY，
   * IN(候选键) 限界本单不做、登记后续（性能门超判据再改限界重测）。
   */
  const zeroRows = await repo.raw(
    "SELECT query, COUNT(*) AS cnt FROM events " +
      "WHERE kind = 'zero_result' AND query IS NOT NULL AND query != '' AND created_at >= ? AND created_at < ? " +
      "GROUP BY query",
    [since, upper],
  );
  const zeroByKey = new Map<string, number>();
  for (const r of zeroRows) {
    const key = normalizeSuggestQuery(String(r.query ?? "")).toLowerCase();
    if (!key) continue;
    zeroByKey.set(key, (zeroByKey.get(key) ?? 0) + Number(r.cnt ?? 0));
  }
  const kept: Array<{ query: string; count: number; identities: number }> = [];
  for (const [key, item] of candidates) {
    if ((zeroByKey.get(key) ?? 0) >= item.count) continue;
    kept.push({ query: item.query, count: item.count, identities: item.identities });
  }
  kept.sort((a, b) => b.identities - a.identities || b.count - a.count || a.query.localeCompare(b.query));
  return kept.slice(0, limit);
}

// 近 N 天零结果查询 Top：按次数倒序，附最后出现时间
export async function zeroResultQueries(repo: Repository, days = 30, limit = 20): Promise<Array<{ query: string; count: number; lastAt: number }>> {
  const key = `zero:${days}:${limit}`;
  const cached = analyticsCacheGet<Array<{ query: string; count: number; lastAt: number }>>(repo, key, undefined);
  if (cached) return cached;
  const since = Date.now() - days * 86_400_000;
  const rows = await repo.raw(
    "SELECT query, COUNT(*) AS cnt, MAX(created_at) AS lastat FROM events " +
      "WHERE kind = 'zero_result' AND created_at >= ? " +
      "GROUP BY query ORDER BY cnt DESC LIMIT ?",
    [since, limit],
  );
  const board = rows.map((r) => ({ query: String(r.query), count: Number(r.cnt ?? 0), lastAt: Number(r.lastat ?? 0) }));
  analyticsCacheSet(repo, key, board, Date.now() + 1);
  return board;
}

/**
 * 上次热度重算时刻（epoch 毫秒）：读 `recompute_rank` 事件流的 MAX(created_at)。
 *
 * 重算任务每小时写一行（rank-recompute.task.ts），无事件行时返回 null——
 * 不编造时间。注意别混用另一时钟 `hotlist_refresh`（外部平台热榜拉取）。
 * 数据保留只聚合 180 天前的整天明细（rollup.ts DEFAULT_ROLLUP_TARGETS，
 * 默认 dry-run），最新一行永远在 1 小时内，不受清理影响。
 */
export async function lastRecomputeRankAt(repo: Repository): Promise<number | null> {
  const rows = await repo.raw(
    "SELECT MAX(created_at) AS t FROM events WHERE kind = 'recompute_rank'",
  );
  const t = rows[0]?.t;
  return t == null ? null : Number(t);
}

/** 热榜站点：只收 active + 启用 + 未删除；按 trend_score 第一、visit_count 与 popularity 决胜。 */
export async function hotSites(repo: Repository, limit = 20): Promise<Site[]> {
  const rows = await repo.raw(
    repo.selectSitesSql() +
      // 榜单口径（A10）：热榜/新品榜是公开推荐位，只收 active——巡检确认失效
      // （broken）与待审（pending）都不上榜，与 rank/copilot 只推 active 一致；
      // 后台仪表盘复用同一查询，看到的就该是用户看到的同一张榜。
      " WHERE s.enabled = " + repo.enabledLiteral + " AND s.status = 'active' AND s.deleted_at IS NULL" +
      // 不写 GROUP BY s.id：s.id 是主键、本查询无 JOIN，分组是空操作，却会逼
      // SQLite 先把全部过滤行物化进 TEMP B-TREE 再排序（实测 ~70ms → ~15ms，
      // 5096 站库）。真正需要「每站一行」的去重在 sites.ts:1720 / collections.ts:215
      // 那类带 JOIN 的查询里，那里才有 JOIN 行数膨胀。
      // 热榜口径不变：trend 第一（站内热度）。popularity 只作 trend/visit 全等时
      // 的决胜——冷启动（trend 全 0）时热榜退化为知名度序，不编造热度（01 §4.1 S7）。
      " ORDER BY s.trend_score DESC, s.visit_count DESC, s.popularity_score DESC, s.sort ASC, s.id ASC LIMIT ?",
    [limit],
  );
  return rows.map(rowToSite);
}

// 最新站点：只收 active + 启用 + 未删除，按创建时间倒序
export async function newestSites(repo: Repository, limit = 20): Promise<Site[]> {
  const rows = await repo.raw(
    repo.selectSitesSql() +
      " WHERE s.enabled = " + repo.enabledLiteral + " AND s.status = 'active' AND s.deleted_at IS NULL" +
      " ORDER BY s.created_at DESC, s.id ASC LIMIT ?",
    [limit],
  );
  return rows.map(rowToSite);
}

// 取某站点的持久化向量（BLOB 转 Float32Array）；没有或过短返回 null
export async function getEmbedding(repo: Repository, siteId: string): Promise<Float32Array | null> {
  const row = (await repo.raw("SELECT vector FROM embeddings WHERE site_id = ?", [siteId]))[0];
  const raw = row?.vector;
  if (!raw) return null;
  const buf = raw instanceof Uint8Array ? Buffer.from(raw) : Buffer.from(raw as ArrayBuffer);
  if (buf.byteLength < 4) return null;
  return new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
}
