/**
 * /drama「继续追」区上方的轻量统计（全部本地算、零新增请求）。
 *
 * - 在追 X 部：清单里节奏不是“已完结”的条目数（含预约态——预约的剧也是已追的剧，
 *   工具栏角标须立即反映；已完结的留着补看，不叫在追）。
 * - 本周看了 Y 集：本地进度日志里本周（周一 00:00 起）正向增量合计；
 *   日志只从本功能上线后才有数，上线前看过的不计入。
 * - 记录超进度 Z 部：资料站记录的集数大于“看到第几集”的在追剧数
 *   （资料站记录的是总集数、不是已播集数，不得断言已更新）；
 *   只在服务端确实有基线数据时才给数——没基线（匿名、或关注的剧都没
 *   有可查的检查）时返回 null，调用方整段不显示，不编 0。
 * “记录超进度”只数在追剧：已完结的剧记录集数再大也不贴角标。
 */
import type { WatchEntry } from "./watchlist";
import { dramaKeyFor, isReservedEntry } from "./watchlist";
import {
  episodesWatchedThisWeek,
  type WatchProgressLogEntry,
} from "./watch-progress-log";

/** 一部剧的服务端集数检查状态（与 GET /api/me/drama-check-states 的 states[] 同形）。 */
export interface DramaCheckState {
  dramaKey: string;
  latestEpisode: number | null;
  lastCheckedAt: number;
  lastError: string | null;
}

export interface DramaWatchStats {
  /** 在追的部数（节奏非“已完结”，含预约态）。 */
  tracking: number;
  /** 本周看了的集数（本地进度日志合计）。 */
  watchedThisWeek: number;
  /** 记录超进度的部数；无服务端基线时为 null（不显示）。 */
  hasNew: number | null;
}

/**
 * 计算追剧统计：在追部数（完结与预约态不算）、本周已看集数、记录超进度的在追部数（无检查数据时为 null）。
 * @param entries 追剧条目
 * @param checkStates 各剧的最新检查状态
 * @param progressLog 观看进度日志
 * @param now 当前时间，默认此刻
 * @returns 追剧统计
 */
export function computeDramaWatchStats(
  entries: WatchEntry[],
  checkStates: ReadonlyMap<string, DramaCheckState>,
  progressLog: WatchProgressLogEntry[],
  now: Date = new Date(),
): DramaWatchStats {
  // 在追的部数：只排除已完结；预约态（还没开播、无平台）也是已追的剧，
  // 工具栏角标要立即反映预约（2026-11-30 真机复核 ISSUE-1：预约后角标
  // 仍为 0 部，就是预约态被排除在 tracking 之外）。
  const trackingEntries = entries.filter((e) => e.cadence.kind !== "finished");
  // 记录超进度只数有检查基线的在追剧：预约态不进集数检查、无基线，永不计入。
  const checkableEntries = trackingEntries.filter((e) => !isReservedEntry(e));
  const hasNew =
    checkStates.size === 0
      ? null
      : checkableEntries.filter((e) => {
          const state = dramaCheckStateFor(e, checkStates);
          return (
            state !== undefined &&
            state.latestEpisode !== null &&
            state.latestEpisode > e.episode
          );
        }).length;
  return {
    tracking: trackingEntries.length,
    watchedThisWeek: episodesWatchedThisWeek(progressLog, now),
    hasNew,
  };
}

/**
 * 取某条目的服务端集数检查状态：先按条目 key 查；P1-7 迁移后条目 key
 * 已是 dr_ id，而检查状态仍按旧平台键（platformSiteId::归一化剧名）
 * 索引——有平台时按平台 + 剧名回查旧键，查不到才返回 undefined。
 * 预约态（无平台）本来就没有检查基线，不回查。
 */
export function dramaCheckStateFor(
  entry: WatchEntry,
  checkStates: ReadonlyMap<string, DramaCheckState>,
): DramaCheckState | undefined {
  const direct = checkStates.get(entry.key);
  if (direct !== undefined) return direct;
  if (!entry.platformSiteId) return undefined;
  return checkStates.get(dramaKeyFor(entry.platformSiteId, entry.title));
}

/** 清单行“资料站记录 X 集”文案：X 是资料站记录的总集数、不是已播集数；
 * 有基线才有数，无基线时调用方按 featured 检查决定是否写“资料站未查到集数”。 */
export function latestEpisodeText(
  state: DramaCheckState | undefined,
): string | null {
  if (state === undefined) return null;
  if (state.latestEpisode === null) return "资料站未查到集数";
  return `资料站记录 ${state.latestEpisode} 集`;
}

/** 该行是否该贴“记录超进度”角标：只数在追剧（已完结不贴）。预约态永不贴：
 * 预约态不进集数检查、没有检查基线，latestEpisodeText(undefined) 本就是
 * null；这里再显式守一道，免得以后检查口径变化时把“资料站未查到集数”
 * 噪音带进预约行。 */
export function hasNewEpisodes(
  entry: WatchEntry,
  state: DramaCheckState | undefined,
): boolean {
  if (entry.cadence.kind === "finished") return false;
  if (isReservedEntry(entry)) return false;
  return (
    state !== undefined &&
    state.latestEpisode !== null &&
    state.latestEpisode > entry.episode
  );
}
