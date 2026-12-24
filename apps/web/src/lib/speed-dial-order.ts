/**
 * 速览坞顺序（共享版）：从 speed-dial-dock.tsx 抽出的纯函数。
 *
 * 顺序与今日坞逐字一致，上限从 10 改为 9（SPEED_DIAL_LIMIT）——
 * 数字直达只取前 9 个，坞与映射必须读同一份顺序，禁止任何一方自己重算：
 * navigation-content 的数字映射、坞自己的芯片列表、useNumberDial 的
 * 打开目标，三方都调 computeSpeedDialSites。
 *
 * 顺序：
 *   ① speedDialPinnedIds（用户钉选，按钉选顺序，跳过已删站点）；
 *   ② 本机离线最近访问前 3（readOfflineVisits 读到的新→旧列表，按 id 或 href 匹配）；
 *   ③ 工作区关键词匹配（WORKSPACE_KEYWORDS，按关键词表顺序）；
 *   ④ allSites 顺序补足。
 */
import type { DialSite } from '@/lib/number-dial'

/** 速览坞与数字直达共用的上限：坞 Top 9 = 数字键 1~9 */
export const SPEED_DIAL_LIMIT = 9

/** 最近访问里最多优先插入的条数（坞原有口径，不动） */
const RECENT_VISIT_TOP_N = 3

export const WORKSPACE_KEYWORDS: Record<string, string[]> = {
  dev: ['next', 'vite', 'react', 'vue', 'github', 'docker', 'redis', 'npm', 'postgres', 'tailwind'],
  design: ['figma', 'dribbble', 'behance', 'iconfont', 'unsplash', 'canva', 'mobbin', 'mastergo', 'freepik', 'ui faces'],
  ai: ['gemini', 'chatgpt', 'claude', 'kimi', 'cursor', 'copilot', 'midjourney', '智谱', '豆包', '通义'],
  efficiency: ['notion', '飞书', '语雀', 'wps', 'google 文档', '小宇宙', 'obsidian', 'processon', 'snipaste', 'umi-ocr'],
  all: ['gemini', 'kimi', '豆包', 'cursor', 'next', 'vite', 'figma', 'github', 'notion', 'v0'],
}

export interface SpeedDialSite extends DialSite {
  /** 来自本机最近访问（坞芯片上打「足迹」标） */
  isRecent?: boolean
}

interface ComputeSpeedDialSitesArgs {
  allSites: DialSite[]
  speedDialPinnedIds?: readonly string[]
  recentVisits?: ReadonlyArray<{ id: string; href: string }>
  activeWorkspace?: string
}

/**
 * 算快速拨号要展示的站点：DIY 锁定在前、高频访问插前 3、工作区关键词凑满，仍不足用高质量站点补足。
 * @param args 全部站点、DIY 锁定 id、近期访问与当前工作区
 * @returns 快速拨号站点（上限 9 个）
 */
export function computeSpeedDialSites(args: ComputeSpeedDialSitesArgs): SpeedDialSite[] {
  const { allSites, speedDialPinnedIds, recentVisits, activeWorkspace = 'all' } = args
  if (!allSites || allSites.length === 0) return []
  const siteMap = new Map<string, DialSite>()
  for (const s of allSites) {
    if (s && s.id) siteMap.set(s.id, s)
  }

  const pinned: SpeedDialSite[] = []
  const seenIds = new Set<string>()

  // 1. 优先展示用户在 DIY 中明确锁定的站点
  if (speedDialPinnedIds && speedDialPinnedIds.length > 0) {
    for (const id of speedDialPinnedIds) {
      const found = siteMap.get(id)
      if (found && !seenIds.has(found.id)) {
        pinned.push(found)
        seenIds.add(found.id)
      }
    }
  }

  // 2. 融入本机高频离线访问历史权重点亮（最多优先插入前 3 个常用）
  if (recentVisits && recentVisits.length > 0) {
    let recentCount = 0
    for (const v of recentVisits) {
      if (recentCount >= RECENT_VISIT_TOP_N) break
      const match = allSites.find(
        (s) => (s?.id && s.id === v.id) || (s?.href && v.href && s.href === v.href),
      )
      if (match && !seenIds.has(match.id)) {
        pinned.push({ ...match, isRecent: true })
        seenIds.add(match.id)
        recentCount++
      }
    }
  }

  // 3. 与工作区联动匹配 Top 9 核心工具
  const keywords = (Object.hasOwn(WORKSPACE_KEYWORDS, activeWorkspace) ? WORKSPACE_KEYWORDS[activeWorkspace] : undefined) || WORKSPACE_KEYWORDS.all
  for (const kw of keywords) {
    if (pinned.length >= SPEED_DIAL_LIMIT) break
    const match = allSites.find((s) => s?.title?.toLowerCase().includes(kw))
    if (match && !seenIds.has(match.id)) {
      pinned.push(match)
      seenIds.add(match.id)
    }
  }

  // 4. 兜底补位（A16）：按一级类目轮转取站，而不是顺着 allSites 的类目
  // 分组顺序连取——旧实现给新访客的坞塞满第一个类目的前 9 站，与正下方
  // 类目区逐卡重复。轮转后坞是跨类目的速览带；无 groupKey 时退回顺序补位。
  const groups = new Map<string, DialSite[]>()
  for (const s of allSites) {
    const key = s.groupKey ?? ''
    const list = groups.get(key) ?? []
    list.push(s)
    groups.set(key, list)
  }
  const groupLists = [...groups.values()]
  let progressed = true
  while (pinned.length < SPEED_DIAL_LIMIT && progressed) {
    progressed = false
    for (const list of groupLists) {
      if (pinned.length >= SPEED_DIAL_LIMIT) break
      const next = list.find((s) => !seenIds.has(s.id))
      if (next) {
        pinned.push(next)
        seenIds.add(next.id)
        progressed = true
      }
    }
  }

  return pinned.slice(0, SPEED_DIAL_LIMIT)
}
