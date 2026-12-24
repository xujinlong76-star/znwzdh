/**
 * 卡片信任徽标呈现层（2026-12-24 服务端单源接通）。
 *
 * 口径唯一来源是服务端 trustBadgesOf（apps/api/src/site-decision.ts）：
 * 详情（D3）全量、卡面（D1）子集经 decision-batch 下发。客户端只做
 * 呈现映射（子集过滤、短标签、悬浮依据），绝不按 health/popularity
 * 原始信号重算——分支版客户端 resolveTrustBadges 的两处分叉
 * （freshness 缺失放行、详情 T6 放行）由此消除。
 *
 * 无服务端徽标一律零输出、不渲染灰色占位；未知 kind / 无 evidence /
 * T6 弱排名标签防御性丢弃（禁冒充、禁凑数）。
 */

export interface ServerTrustBadge {
  kind: string
  label: string
  evidence: string
}

export interface CardTrustBadge {
  kind: 'health_stable' | 'verified_facts' | 'popularity'
  label: string
  /** 悬浮/读屏展示的真实依据（服务端 evidence 原样） */
  title: string
}

const CARD_KINDS = new Set(['health_stable', 'verified_facts', 'popularity'])

/** popularity 长标签 → 卡面短标签（纯呈现缩写，不改档位口径） */
function shortPopularityLabel(label: string): string | null {
  const m = label.match(/Top\s*(100|1千|1万|10万|100万)\s*档/)
  return m ? `Top ${m[1]} 档` : null
}

/**
 * 服务端徽标 → 卡面徽标。输入畸形/缺失返回空数组（调用方不渲染占位）。
 */
export function cardTrustBadges(
  badges: readonly ServerTrustBadge[] | null | undefined,
): CardTrustBadge[] {
  if (!Array.isArray(badges)) return []
  const out: CardTrustBadge[] = []
  for (const b of badges) {
    if (!b || typeof b !== 'object') continue
    if (!CARD_KINDS.has(b.kind)) continue
    if (typeof b.label !== 'string' || !b.label.trim()) continue
    if (typeof b.evidence !== 'string' || !b.evidence.trim()) continue
    if (b.kind === 'popularity') {
      const short = shortPopularityLabel(b.label)
      // 非强排名档标签（T6「100万名外」等）防御丢弃，绝不冒充信任徽标
      if (!short) continue
      out.push({ kind: 'popularity', label: short, title: `${b.label} · ${b.evidence}` })
    } else {
      out.push({
        kind: b.kind as CardTrustBadge['kind'],
        label: b.label,
        title: b.evidence,
      })
    }
  }
  return out
}

export type SiteSignalsStatus = 'idle' | 'loading' | 'ready' | 'error'

/**
 * 筛选竞态守卫（G01）：「有信任依据」类筛选只有信号 ready 后才能判定
 * 结果（含空列表）；loading/error/idle 时判定为空是假绿（12-21 前科）。
 */
export function isTrustFilterSettled(status: SiteSignalsStatus): boolean {
  return status === 'ready'
}
