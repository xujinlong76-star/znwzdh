/**
 * /drama 页内搜剧 + 题材筛选的纯函数（U-D2）。
 *
 * 语料 = 热门 18 部（题材只取 featured.json 里核实过的 genres）
 *       + 三榜条目（题材取榜单卡题材行）
 *       + 日历标题（无题材标签，只参与搜剧名、不参与题材筛选）。
 * 筛选与搜索可叠加；空结果由调用方如实写“这个题材暂无收录”/
 * “没找到叫「xxx」的剧”，这里只返回空数组、不拿别的题材凑数。
 *
 * 计数口径（2026-11-30 短剧重构 P1-3）：chips 只计主网格（热门剧真人区）
 * 的题材——旧口径把三榜 78 条的题材也加进来，致“爱情（31）”点开后主网格
 * 0 部。榜单相关剧仍在筛选时于次级列表展示，但不进 chip 数字。
 * 同义词（恋爱→爱情、家族/家庭→豪门家族/家庭伦理）由构建时清洗统一归一，
 * 前端不得自带别名表副本：这里只计数据里已归一化的 genres 原值。
 */
import type { DramaFeatured } from "./drama-featured";
import { isComicLongFeatured } from "./drama-featured";
import type {
  DramaCalendarResponse,
  DramaRankingsResponse,
} from "./rest-contracts.generated";
import { normalizeDramaTitle } from "./watchlist";

/** 搜剧名匹配：归一化后包含即命中；比对时再去掉全部空白——用户敲不敲
 * 剧名里的空格都应命中（只影响搜索比对，不动共享的 normalizeDramaTitle
 * 算法，dramaKey 不变）。 */
export function dramaTitleMatches(title: string, query: string): boolean {
  if (query === "") return true;
  // 剧名归一化后比对：去掉空白再判包含（剧名搜索的模糊匹配）
  const norm = (s: string) => normalizeDramaTitle(s).replace(/\s+/g, "");
  return norm(title).includes(norm(query));
}

/** 热门剧过滤：题材（无题材的剧不参与题材筛选）+ 剧名。 */
export function filterFeaturedDramas(
  dramas: DramaFeatured[],
  query: string,
  genre: string,
): DramaFeatured[] {
  const q = query.trim();
  return dramas.filter(
    (d) =>
      (genre === "" || (d.genres ?? []).includes(genre)) &&
      dramaTitleMatches(d.title, q),
  );
}

/**
 * 题材 chips：只计主网格（热门剧真人区）的题材，按出现次数倒序。
 * 漫剧分区的剧不进 chips（它不在主网格里，计入会让 chip 数字与主网格结果数
 * 对不上）；榜单条目不进 chips（它们只在次级“榜单与日历里的相关剧”里展示）。
 * 点任意 chip，主网格结果数与 chip 数字一致。
 */
export function dramaGenreOptions(
  dramas: DramaFeatured[],
): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const drama of dramas) {
    if (isComicLongFeatured(drama)) continue;
    for (const g of drama.genres ?? []) counts.set(g, (counts.get(g) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh-CN"));
}

interface RankingSearchHit {
  title: string;
  label: string;
  detailUrl: string;
  genre: string | null;
}

interface CalendarSearchHit {
  title: string;
  label: string;
}

interface DramaExtraResults {
  ranking: RankingSearchHit[];
  calendar: CalendarSearchHit[];
}

/**
 * 榜单与日历里的相关剧：只在筛选/搜索激活时由调用方取用。
 * 题材筛选时日历标题不参与（无题材标签）；搜剧名时三者都参与。
 */
export function collectDramaExtraResults(
  rankings: DramaRankingsResponse | null,
  calendar: DramaCalendarResponse | null,
  query: string,
  genre: string,
): DramaExtraResults {
  const q = query.trim();
  const ranking: RankingSearchHit[] = [];
  if (rankings) {
    for (const list of rankings.lists) {
      for (const entry of list.entries) {
        if (genre !== "" && entry.genre !== genre) continue;
        if (!dramaTitleMatches(entry.title, q)) continue;
        ranking.push({
          title: entry.title,
          label: `${list.label}第 ${entry.rank} 名`,
          detailUrl: entry.detailUrl,
          genre: entry.genre,
        });
      }
    }
  }
  const calendarHits: CalendarSearchHit[] = [];
  if (calendar && genre === "") {
    const seen = new Set<string>();
    // 把匹配查询的剧名按去重后推入日历命中列表（label 标明来源）
    const push = (title: string, label: string) => {
      const key = normalizeDramaTitle(title);
      if (seen.has(key)) return;
      seen.add(key);
      if (dramaTitleMatches(title, q)) calendarHits.push({ title, label });
    };
    for (const day of calendar.days) {
      for (const item of day.items) push(item.title, `预计 ${item.premiereDate} 上线`);
    }
    for (const group of calendar.monthPending) {
      for (const item of group.items) push(item.title, `${group.label}待上线`);
    }
    for (const item of calendar.expired) {
      push(item.title, `原定 ${item.premiereDate} 上线，未兑现`);
    }
  }
  return { ranking, calendar: calendarHits };
}
