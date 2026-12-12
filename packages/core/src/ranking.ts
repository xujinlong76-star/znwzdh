/**
 * 排序公式（纯函数）。
 *
 * 两个榜单模式，刻意都是「独立排序」而不是搜索融合后的乘数：
 *   - trend：热度 = 近期点击 + 近期收藏 − 站点年龄惩罚
 *   - fresh：新品 = 创建时间倒序
 *
 * 为什么热度不能进 RRF 融合：实测证明 RRF(k=60) 把靠前名次压得非常近
 * （排 1 与排 8 仅差约 11%），任何事后加成都能轻易翻转相关性顺序——
 * 「越用越懂你」会退化成「搜什么都搜不到」。个性化只走 personal 通道
 * （权重 0.3）就是同一个教训的产物，热度同理：它是浏览场景的排序键，
 * 不是相关性的修正项。
 *
 * 公式取对数：点击从 1 到 10 的边际递减，避免老站点凭累计永远霸榜；
 * 年龄惩罚线性：新站点有曝光机会，但不会仅凭新就压过高热站点。
 */

import { siteDedupeKey } from "./types.ts";

export interface TrendInput {
  /** 近 7 天点击次数 */
  visits7d: number
  /** 近 7 天被收藏次数 */
  favorites7d: number
  /** 站点年龄（天） */
  ageDays: number
}

export const TREND_WEIGHTS = {
  visits: 1.0,
  favorites: 1.5,
  /** 每天惩罚 0.1：半衰期约 15 天（无新互动时热度减半） */
  agePenaltyPerDay: 0.1,
} as const;

/**
 * 热度分：7 日访问与收藏取对数加权，减去每天 0.1 的年龄惩罚。
 * @param input 7 日访问/收藏数与站龄天数
 * @param now 现在（毫秒戳，默认 Date.now()）
 * @returns ≥0 的热度分（保留 6 位小数）；入参非法按 0 处理
 */
export function trendScore(input: TrendInput, now: number = Date.now()): number {
  // 入参净化：任一通道拿到 NaN/Infinity 都按 0 处理（调用方数据脏不该让全站任务失败）
  const safe = (v: number) => (Number.isFinite(v) ? Math.max(0, v) : 0);
  const visits = safe(input.visits7d);
  const favorites = safe(input.favorites7d);
  const ageDays = safe(input.ageDays);
  const raw =
    TREND_WEIGHTS.visits * Math.log1p(visits) +
    TREND_WEIGHTS.favorites * Math.log1p(favorites) -
    TREND_WEIGHTS.agePenaltyPerDay * ageDays;
  // 下限 0：没有互动的老站点不会变成负分（浏览排序里排在手工序之前仍 >= 0）
  //
  // 2026-11-08：补一道有限性闸门。`Math.max(0, NaN) === NaN`，`NaN.toFixed`
  // 得到字符串 "NaN"，`Number("NaN")` 还是 NaN —— 也就是原本这三步「看起来在兜底」
  // 的写法对 NaN 完全无效，NaN 会直接进 SQL 绑定参数变成 NULL。
  // 任何非有限中间值都归零：热度算不出来时，正确结果是「没有热度」而不是让任务崩。
  const rounded = Number(raw.toFixed(6));
  return Number.isFinite(rounded) ? Math.max(0, rounded) : 0;
}

/**
 * 新品分：创建时间越晚分越高（与 trend 同向：大 = 好）。
 * 注意曾经写反成 `now - createdAt`（那是「年龄」不是「新鲜度」），
 * 会导致越老的站点分越高——已被单测锁定。
 */
export function freshnessScore(createdAt: number): number {
  return createdAt;
}

/**
 * 站点知名度排序比较器（方案 A，2026-12-01；快照投影 S2 的叶内站序）。
 *
 * 键序：pin DESC → popularity DESC → sort ASC → trend DESC → visit DESC → id ASC。
 *   - pin：editorial pin（官方入口叶，如考试备考的官方报名站）排在叶内最前，
 *     是编辑意图而非知名度结果；
 *   - popularity：外部知名度分（版本化数据文件回填），冷启动即生效；
 *   - sort：手工/文件序，只做决胜与人工序兜底（无分站之间按 sort 排）；
 *   - trend/visit：站内热度渐进接管同分决胜；
 *   - id：末级决胜，保证全序（同一输入任何引擎排序结果一致）。
 *
 * 为什么不用旧 compareSitesByRank 的「双方 sort>0 先比 sort」分支：
 * 该分支使 sort=0 的每叶首站走另一条路径（先比 weight 再比 sort），
 * 比较器不传递（A<B<C<A 可构造），且 sort>0 时 sort 完全压制热度，
 * 高热站沉底。词典序比较天然传递、无特殊路径。
 *
 * 注意 weight 不进键：weight 与 trend_score 同源（setTrendScores 双写），
 * 两个键一起排等于热度双计（01 机制报告 §1.3）。
 */
export interface PopularityRankSite {
  id?: string;
  popularityPin?: boolean;
  popularityScore?: number;
  sort: number;
  trendScore?: number;
  visitCount?: number;
}

// 知名度排序比较器：pin 降序 → popularity 降序 → sort 升序 → trend 降序 → visit 降序 → id 升序
export function compareSitesByPopularityRank(a: PopularityRankSite, b: PopularityRankSite): number {
  const num = (v: number | undefined): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const pinA = a.popularityPin ? 1 : 0;
  const pinB = b.popularityPin ? 1 : 0;
  if (pinA !== pinB) return pinB - pinA;
  const popA = num(a.popularityScore);
  const popB = num(b.popularityScore);
  if (popA !== popB) return popB - popA;
  const sortA = num(a.sort);
  const sortB = num(b.sort);
  if (sortA !== sortB) return sortA - sortB;
  const trendA = num(a.trendScore);
  const trendB = num(b.trendScore);
  if (trendA !== trendB) return trendB - trendA;
  const visitA = num(a.visitCount);
  const visitB = num(b.visitCount);
  if (visitA !== visitB) return visitB - visitA;
  const idA = a.id ?? "";
  const idB = b.id ?? "";
  return idA < idB ? -1 : idA > idB ? 1 : 0;
}

/**
 * 管理端手工序比较器（William 2026-12-09 定版：管理端按手工序读）。
 *
 * 键序：sort ASC → pin DESC → popularity DESC → trend DESC → visit DESC → id ASC。
 *
 * 与知名度比较器的取舍：手工序（sort，拖拽保存时按数组下标写入）是管理
 * 员的显式编排，管理端读回必须逐位复现，否则拖完刷新就被知名度投影
 * 盖掉、看似「没保存上」。sort 相同的站（从未被拖拽区分过的存量，如
 * 非快照通道建站默认 sort=0）没有手工序可言，回落知名度链决胜——
 * 「有手工序用手工序，无手工序回落知名度序」。
 *
 * pin 在手工序之后：pin 是前台展示的编辑意图，管理员手动拖动后以手工
 * 序为准（前台 public 投影仍用知名度比较器，pin 优先不变）。
 * 同为词典序，天然传递、全序，与知名度比较器同构。
 */
export function compareSitesByManualRank(a: PopularityRankSite, b: PopularityRankSite): number {
  const num = (v: number | undefined): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const sortA = num(a.sort);
  const sortB = num(b.sort);
  if (sortA !== sortB) return sortA - sortB;
  const pinA = a.popularityPin ? 1 : 0;
  const pinB = b.popularityPin ? 1 : 0;
  if (pinA !== pinB) return pinB - pinA;
  const popA = num(a.popularityScore);
  const popB = num(b.popularityScore);
  if (popA !== popB) return popB - popA;
  const trendA = num(a.trendScore);
  const trendB = num(b.trendScore);
  if (trendA !== trendB) return trendB - trendA;
  const visitA = num(a.visitCount);
  const visitB = num(b.visitCount);
  if (visitA !== visitB) return visitB - visitA;
  const idA = a.id ?? "";
  const idB = b.id ?? "";
  return idA < idB ? -1 : idA > idB ? 1 : 0;
}

/**
 * 站点年龄（天）。
 *
 * 2026-11-08 修复：入参可能是「看起来像数字、其实是脏数据」的值——
 * 库里实测有 3 条站的 created_at 存成了 TEXT 日期串（"2026-11-07 06:47:11"），
 * `Number()` 之后是 NaN，于是 (now - NaN)/86400000 = NaN，
 * `Math.max(0, NaN)` 仍然是 NaN（Math.max 不吞 NaN），一路传到 SQL 参数里
 * 被 SQLite 当成 NULL，撞上 `sites.weight NOT NULL` —— 整个 recompute_rank
 * 任务每小时失败一次，全站 trend_score 永远停在 0。
 *
 * 这里把「算不出年龄」收敛成一个明确的有限值（视为 0 天，即按新站处理），
 * 而不是让 NaN 继续外泄。脏数据本身由调用方负责修正。
 */
export function ageInDays(createdAt: number, now: number = Date.now()): number {
  const created = Number(createdAt);
  if (!Number.isFinite(created)) return 0;
  const days = (now - created) / 86_400_000;
  return Number.isFinite(days) ? Math.max(0, days) : 0;
}

/* ------------------------------------------------------------------ *
 * 榜单组装去重
 * ------------------------------------------------------------------ */

export interface RankedSiteLike {
  id: string;
  title: string;
  url: string;
}

/** 标题归一化：小写、折叠空白、去首尾标点——「Devin」与「 devin 」同名 */
function normalizeRankedTitle(title: string): string {
  const lowered = String(title ?? "").toLowerCase();
  // 线性逐码点扫描，不用正则替换：原 /^[\s\p{P}]+|[\s\p{P}]+$/ 对大量
  // \t/标点重复串是多项式回溯（CodeQL js/polynomial-redos，PR #615 新
  // 告警）；标题来自库内站点数据（不可控输入），逐码点判定保证 O(n)。
  // 语义与原链式 replace 等价：折叠空白串为单个空格、去首尾空白、再剥
  // 首尾的空白/标点码点。
  const isSpace = (cp: string): boolean => /\s/u.test(cp);
  const isStrip = (cp: string): boolean => /[\s\p{P}]/u.test(cp);
  const collapsed: string[] = [];
  let pendingSpace = false;
  for (const cp of lowered) {
    if (isSpace(cp)) {
      pendingSpace = collapsed.length > 0;
      continue;
    }
    if (pendingSpace) {
      collapsed.push(" ");
      pendingSpace = false;
    }
    collapsed.push(cp);
  }
  let start = 0;
  let end = collapsed.length;
  while (start < end) {
    const cp = collapsed[start];
    if (cp === undefined || !isStrip(cp)) break;
    start++;
  }
  while (end > start) {
    const cp = collapsed[end - 1];
    if (cp === undefined || !isStrip(cp)) break;
    end--;
  }
  return collapsed.slice(start, end).join("");
}

/** 主机归一化：小写、剥 www.；不可解析返回 ""（不参与同名判定） */
function rankedHost(rawUrl: string): string {
  try {
    const withScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
    const host = new URL(withScheme).hostname.toLowerCase();
    return host.startsWith("www.") ? host.slice(4) : host;
  } catch {
    return "";
  }
}

/**
 * 榜单组装去重：同一站点在榜单里只出现一次。
 *
 * 为什么组装层还要去重：入库守卫（siteDedupeKey 唯一键）挡的是新写入，
 * 但存量表里仍有历史重复行——URL 变体（www/http/尾斜杠/跟踪参数，
 * 规范化键相同）与同名同主机不同路径（如 codeium.com 与
 * codeium.com/windsurf 都叫 Codeium，键不同）都会让同一站点在热度榜
 * 出现两次。组装层按三重键合并：站点 id、规范化 URL 键
 * （siteDedupeKey）、归一化标题+主机；只登记**保留行**的键，被合并
 * 行的 URL 键不误伤后续真正的子页面条目（如定价页）。
 *
 * 入参须已按榜单序排好（热度降序/创建时间降序）：保留首次出现者，
 * 即热度最高（或最新）的那一行，输出相对顺序不变。同名不同主机、
 * 同主机不同标题都是不同站点，绝不误合并。
 */
export function dedupeRankedSites<T extends RankedSiteLike>(sites: readonly T[]): T[] {
  const seenIds = new Set<string>();
  const seenUrlKeys = new Set<string>();
  const seenTitleHosts = new Set<string>();
  const out: T[] = [];
  for (const site of sites) {
    const urlKey = siteDedupeKey(site.url);
    const host = rankedHost(site.url);
    const titleHost = host ? `${normalizeRankedTitle(site.title)}@${host}` : "";
    if (seenIds.has(site.id)) continue;
    if (urlKey && seenUrlKeys.has(urlKey)) continue;
    if (titleHost && seenTitleHosts.has(titleHost)) continue;
    seenIds.add(site.id);
    if (urlKey) seenUrlKeys.add(urlKey);
    if (titleHost) seenTitleHosts.add(titleHost);
    out.push(site);
  }
  return out;
}
