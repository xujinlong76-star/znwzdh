import type { HubSearchHit } from './navhub-api'

/**
 * 算法实验室：静态 RRF 与动态 LinUCB 的本地复算。
 * 仅供实验室 A/B 对比使用；复算分数不写回生产权重。
 */

/** 静态 RRF 权重，与生产检索默认权重一致（packages/store/src/search.ts）。 */
export const LAB_STATIC_WEIGHTS: Record<string, number> = {
  exact: 1.4,
  fts: 1.0,
  pinyin: 0.9,
  semantic: 1.15,
  personal: 0.3,
}
/**
 * 覆盖因子：参与的非 personal 通道越多，分值越高；
 * personal 通道不计入（避免个性化权重抬高通用命中）。
 */
export function labCoverageFactor(hit: HubSearchHit): number {
  const nonPersonal = Object.keys(hit.contributions ?? {}).filter((c) => c !== 'personal')
  return 1 + 0.35 * Math.log2(Math.max(nonPersonal.length, 1))
}

/** 单条命中的 RRF 分数：分数 = 求和 权重/(60+名次)，再乘覆盖因子。 */
export function labScoreHit(hit: HubSearchHit, weights: Record<string, number>): number {
  const coverage = labCoverageFactor(hit)
  let sum = 0
  for (const [channel, c] of Object.entries(hit.contributions ?? {})) {
    const w = weights[channel]
    if (w === undefined) continue
    sum += w / (60 + c.rank)
  }
  return sum * coverage
}
export interface LabScoredHit {
  hit: HubSearchHit
  score: number
  usedChannels: string[]
}

/** 按给定权重取 Top 3（分数降序；同分按 siteId 稳定排序）。 */
export function labTop3(hits: HubSearchHit[], weights: Record<string, number>): LabScoredHit[] {
  return hits
    .map((hit) => ({
      hit,
      score: labScoreHit(hit, weights),
      usedChannels: Object.keys(hit.contributions ?? {}),
    }))
    .sort((a, b) => b.score - a.score || a.hit.siteId.localeCompare(b.hit.siteId))
    .slice(0, 3)
}

/** 两套 Top 3 的名次差异：供 A/B 区逐行标徽章与顶部小结（B7）。 */
export type Top3RankDirection = 'up' | 'down' | 'same' | 'enter' | 'exit'

export interface Top3RankChange {
  siteId: string
  /** 在另一套 Top 3 里的名次（1 起）；不在另一套 Top 3 里为 null。 */
  otherRank: number | null
  direction: Top3RankDirection
}

export interface Top3Diff {
  /** 两套 Top 3 同一名次位置上站点不同的位置数（0–3）。 */
  changedPositions: number
  /** 按动态名次顺序：每行在静态 Top 3 里的名次变化。 */
  dynamic: Top3RankChange[]
  /** 按静态名次顺序：每行在动态 Top 3 里的名次变化。 */
  static: Top3RankChange[]
}

/** 比较两套 Top 3：changedPositions 计位置不同的个数；方向按名次升降判定。 */
export function top3Diff(staticTop: LabScoredHit[], dynamicTop: LabScoredHit[]): Top3Diff {
  const staticRank = new Map(staticTop.map((s, i) => [s.hit.siteId, i + 1]))
  const dynamicRank = new Map(dynamicTop.map((s, i) => [s.hit.siteId, i + 1]))
  const rankChange = (
    siteId: string,
    rank: number,
    other: number | null,
    upWhenOtherGreater: boolean,
  ): Top3RankChange => {
    if (other === null) {
      return { siteId, otherRank: null, direction: upWhenOtherGreater ? 'enter' : 'exit' }
    }
    // 先判相等；再看 other > rank 与 upWhenOtherGreater 是否同真假：
    // 动态列里旧名次更大 = 从低处升上来；静态列里动态名次更大 = 掉下去了。
    const direction: Top3RankDirection =
      other === rank ? 'same' : (other > rank) === upWhenOtherGreater ? 'up' : 'down'
    return { siteId, otherRank: other, direction }
  }
  const dynamic = dynamicTop.map((s, i) =>
    rankChange(s.hit.siteId, i + 1, staticRank.get(s.hit.siteId) ?? null, true),
  )
  const stat = staticTop.map((s, i) =>
    rankChange(s.hit.siteId, i + 1, dynamicRank.get(s.hit.siteId) ?? null, false),
  )
  let changedPositions = 0
  for (let i = 0; i < 3; i++) {
    if (staticTop[i]?.hit.siteId !== dynamicTop[i]?.hit.siteId) changedPositions++
  }
  return { changedPositions, dynamic, static: stat }
}
