import { readRaw, writeRaw } from './browser-storage'
/**
 * 无上限挂机陪伴体系：阶段划分、30 分钟陪伴盲盒与 16 大自动解锁趣味玩法。
 *
 * 纯常量与纯函数模块，零 React / 引擎重型依赖，供 GrowthTracker、GrowthPanel、
 * IdlePlayground 与 IdleExtraToys 共用，避免首屏误拖入整套成长引擎。
 */

export const IDLE_BOX_INTERVAL_MINUTES = 30

interface IdleStageInfo {
  id: 'warmup' | 'flow' | 'master' | 'resident' | 'legend'
  label: string
  icon: string
  xpRule: string
}

export const IDLE_TIERS: readonly IdleStageInfo[] = [
  { id: 'warmup', label: '热身专注', icon: '🌱', xpRule: '每分钟 +1 XP（高效档）' },
  { id: 'flow', label: '沉浸伴航', icon: '🔥', xpRule: '每 2 分钟 +1 XP + 每 30 分钟掉盲盒' },
  { id: 'master', label: '摸鱼大师', icon: '⚡', xpRule: '每 2 分钟 +1 XP + 解锁趣味工坊' },
  { id: 'resident', label: '赛博常驻', icon: '🌙', xpRule: '每 5 分钟 +1 XP（无上限）+ 盲盒持续掉落' },
  { id: 'legend', label: '殿堂挂机王', icon: '👑', xpRule: '全天候陪伴荣耀 + 盲盒双倍暴击' },
]

export type IdlePerkCategory = 'focus' | 'relax' | 'game' | 'ritual'

export const IDLE_PERK_CATEGORIES: ReadonlyArray<{ id: 'all' | IdlePerkCategory; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'focus', label: '专注效率' },
  { id: 'relax', label: '解压摸鱼' },
  { id: 'game', label: '趣味小游戏' },
  { id: 'ritual', label: '视觉仪式' },
]

export type IdlePerkId =
  | 'water'
  | 'bubble'
  | 'fortune'
  | 'breath'
  | 'ambient'
  | 'eat'
  | 'pomodoro'
  | 'eyecare'
  | 'muyu'
  | 'reaction'
  | 'zen-clock'
  | 'piano'
  | 'memory'
  | 'mystery-box'
  | 'dice'
  | 'fireworks'

interface IdlePlayablePerk {
  id: IdlePerkId
  category: IdlePerkCategory
  unlockMinutes: number
  icon: string
  title: string
  desc: string
}

export const IDLE_PLAYABLE_PERKS: readonly IdlePlayablePerk[] = [
  {
    id: 'water',
    category: 'focus',
    unlockMinutes: 1,
    icon: '💧',
    title: '科学喝水打卡机',
    desc: '每日 8 杯饮水进度与一键记录，挂机办公不忘补水',
  },
  {
    id: 'bubble',
    category: 'relax',
    unlockMinutes: 3,
    icon: '🫧',
    title: '无限解压泡泡纸',
    desc: '4×4 拟真气泡膜，点破发清脆「啵」声，无限换新张',
  },
  {
    id: 'fortune',
    category: 'relax',
    unlockMinutes: 5,
    icon: '🎲',
    title: '今日摸鱼运势签',
    desc: '摇出今日赛博灵签、宜忌指南与摸鱼幸运灵感',
  },
  {
    id: 'breath',
    category: 'focus',
    unlockMinutes: 10,
    icon: '🌬️',
    title: '4-7-8 呼吸引导球',
    desc: '吸气 4s / 屏息 7s / 呼气 8s 节律引导，快速平复焦虑',
  },
  {
    id: 'ambient',
    category: 'focus',
    unlockMinutes: 15,
    icon: '🌧️',
    title: '沉浸白噪音电台',
    desc: '4 轨纯浏览器合成白噪音（雨声 / 咖啡馆 / 壁炉 / 海浪），伴航专注办公',
  },
  {
    id: 'eat',
    category: 'relax',
    unlockMinutes: 20,
    icon: '🍜',
    title: '今天吃什么随机机',
    desc: '午晚餐防纠结滚动抽奖，支持自定义追加心仪美食',
  },
  {
    id: 'pomodoro',
    category: 'focus',
    unlockMinutes: 30,
    icon: '🍅',
    title: '陪伴番茄钟',
    desc: '25/5 专注计时 + 护眼喝水提醒，完成 1 个番茄额外奖励 +15 XP',
  },
  {
    id: 'eyecare',
    category: 'focus',
    unlockMinutes: 45,
    icon: '👀',
    title: '20-20-20 护眼闹钟',
    desc: '每 20 分钟提醒远眺 20 秒，保护双眼缓解疲劳',
  },
  {
    id: 'muyu',
    category: 'relax',
    unlockMinutes: 60,
    icon: '🐱',
    title: '赛博木鱼 & 撸猫连击',
    desc: '合成木鱼清脆音效 + 功德 / 灵感飘字连击解压',
  },
  {
    id: 'reaction',
    category: 'game',
    unlockMinutes: 90,
    icon: '⚡',
    title: '毫秒反应力测试',
    desc: '红绿灯起跑毫秒测速，记录你的历史最快反应 PB',
  },
  {
    id: 'zen-clock',
    category: 'ritual',
    unlockMinutes: 120,
    icon: '🌌',
    title: '极光禅意屏保',
    desc: '一键开启极简全屏挂机时钟与呼吸极光，把浏览器变成桌面摆件',
  },
  {
    id: 'piano',
    category: 'game',
    unlockMinutes: 150,
    icon: '🎹',
    title: '赛博迷你电子琴',
    desc: '8 键 C 大调合成器（支持键盘 A-K 弹奏与一键示范）',
  },
  {
    id: 'memory',
    category: 'game',
    unlockMinutes: 180,
    icon: '🧠',
    title: '表情记忆翻牌挑战',
    desc: '3×4 经典翻牌配对小游戏，挑战最少步数通关',
  },
  {
    id: 'mystery-box',
    category: 'ritual',
    unlockMinutes: 240,
    icon: '🎁',
    title: '殿堂盲盒工坊',
    desc: '解锁陪伴盲盒双倍暴击概率与「殿堂挂机王」荣耀印记',
  },
  {
    id: 'dice',
    category: 'relax',
    unlockMinutes: 360,
    icon: '🪙',
    title: '硬币决策 & D20 骰子',
    desc: '二选一硬币抛掷与 D6 / D20 幸运骰子，告别选择困难',
  },
  {
    id: 'fireworks',
    category: 'ritual',
    unlockMinutes: 600,
    icon: '🎆',
    title: '烟花礼花庆祝台',
    desc: '纯 Canvas 粒子烟火画布，点击任意处放飞多彩礼花',
  },
]

/**
 * 按累计挂机分钟取挂机阶段：0/30/60/120/240 分钟五档，返回对应阶段信息。
 * @param minutes 累计挂机分钟
 * @returns 挂机阶段信息
 */
export function getIdleStage(minutes: number): IdleStageInfo {
  const m = Math.max(0, Math.floor(minutes))
  if (m >= 240) return IDLE_TIERS[4]!
  if (m >= 120) return IDLE_TIERS[3]!
  if (m >= 60) return IDLE_TIERS[2]!
  if (m >= 30) return IDLE_TIERS[1]!
  return IDLE_TIERS[0]!
}

export interface IdlePerkStatus extends IdlePlayablePerk {
  unlocked: boolean
  remainingMinutes: number
  progressPct: number
}

/**
 * 计算全部挂机小玩意儿的解锁状态：是否解锁、剩余分钟与进度百分比。
 * @param totalMinutes 累计挂机分钟
 * @returns 各玩意儿的解锁状态
 */
export function getIdlePerkStatuses(totalMinutes: number): IdlePerkStatus[] {
  const total = Math.max(0, Math.floor(totalMinutes))
  return IDLE_PLAYABLE_PERKS.map((perk) => {
    const unlocked = total >= perk.unlockMinutes
    const remainingMinutes = Math.max(0, perk.unlockMinutes - total)
    const progressPct = Math.min(100, Math.round((total / perk.unlockMinutes) * 100))
    return {
      ...perk,
      unlocked,
      remainingMinutes,
      progressPct,
    }
  })
}

// 取下一个未解锁的挂机玩意儿：全部解锁返回 null
export function getNextLockedPerk(totalMinutes: number): IdlePerkStatus | null {
  return getIdlePerkStatuses(totalMinutes).find((item) => !item.unlocked) ?? null
}

interface DailyFortuneSlip {
  level: '上上签 · 大吉' | '中上签 · 顺遂' | '摸鱼吉签' | '灵感爆发签'
  headline: string
  good: string
  avoid: string
  tip: string
}

const FORTUNE_SLIPS: readonly DailyFortuneSlip[] = [
  {
    level: '上上签 · 大吉',
    headline: '思路如泉涌，Bug 一眼定位',
    good: '重构旧模块、清理浏览器标签、趁热学个新工具',
    avoid: '边开会边写关键逻辑',
    tip: '喝一口温水，把最难的那件事拆成 15 分钟小块。',
  },
  {
    level: '灵感爆发签',
    headline: '跨界收藏里藏着今日破局点',
    good: '逛一次陌生的导航分类、给常用站打个星标',
    avoid: '连续两小时不站起来活动肩颈',
    tip: '今天适合打开 AI 找站助手，用一句话试探一个新方向。',
  },
  {
    level: '摸鱼吉签',
    headline: '劳逸结合才是第一生产力',
    good: '开着白噪音挂机、看一段轻松短剧或技术热榜',
    avoid: '在疲惫时强行加班硬刚',
    tip: '挂机每满 30 分钟记得拆一枚陪伴盲盒，给自己微小正反馈。',
  },
  {
    level: '中上签 · 顺遂',
    headline: '需求少变更，上线一路绿灯',
    good: '整理个人工作空间、写下今日 3 件必办小事',
    avoid: '临时起意修改线上默认配置',
    tip: '把高频网页固定进首页速拨，减少每天重复找链接的摩擦。',
  },
  {
    level: '上上签 · 大吉',
    headline: '今天适合专注心流与深度输出',
    good: '开启一个 25 分钟陪伴番茄钟、做一次完整复盘',
    avoid: '被群消息频繁打断专注节奏',
    tip: '把网址导航留在手边独立窗口，让工作台一直陪着你。',
  },
  {
    level: '灵感爆发签',
    headline: '偶遇宝藏工具的绝佳时机',
    good: '探索开源与效率榜单、给插件市场装个新扩展',
    avoid: '一口气同时开超过 30 个标签页',
    tip: '迷茫时敲两下赛博木鱼，把大脑切回当下。',
  },
]

/**
 * 按日期 key 抽一张每日运势签：日期 + salt 做哈希取签，同一天同一 salt 结果固定。
 * @param dayKey 日期 key
 * @param salt 盐值，默认 0
 * @returns 当日运势签
 */
export function drawDailyFortune(dayKey: string, salt = 0): DailyFortuneSlip {
  let hash = Math.abs(Math.floor(salt)) * 131
  for (let i = 0; i < dayKey.length; i += 1) {
    hash = (hash * 31 + dayKey.charCodeAt(i)) >>> 0
  }
  return FORTUNE_SLIPS[hash % FORTUNE_SLIPS.length]!
}

/* ---------------- 新增 10 项挂机小玩法纯数据与本地状态 ---------------- */

export const DEFAULT_FOOD_LIST: readonly string[] = [
  '黄焖鸡米饭',
  '豚骨拉面',
  '沙县拌面蒸饺',
  '番茄牛腩盖饭',
  '轻食鸡胸沙拉',
  '川香麻辣烫',
  '隆江猪脚饭',
  '酸菜鱼米饭',
  '重庆小面',
  '广式烧腊双拼',
  '照烧鸡腿饭',
  '手抓饼配豆浆',
  '鲜虾云吞面',
  '咖喱猪排饭',
  '牛肉水饺',
  '新疆炒米粉',
]

export const PIANO_NOTES: ReadonlyArray<{ key: string; note: string; label: string; freq: number }> = [
  { key: 'a', note: 'C4', label: '1 Do', freq: 261.63 },
  { key: 's', note: 'D4', label: '2 Re', freq: 293.66 },
  { key: 'd', note: 'E4', label: '3 Mi', freq: 329.63 },
  { key: 'f', note: 'F4', label: '4 Fa', freq: 349.23 },
  { key: 'g', note: 'G4', label: '5 Sol', freq: 392.0 },
  { key: 'h', note: 'A4', label: '6 La', freq: 440.0 },
  { key: 'j', note: 'B4', label: '7 Si', freq: 493.88 },
  { key: 'k', note: 'C5', label: '1+ Do', freq: 523.25 },
]

export const MEMORY_ICONS: readonly string[] = ['🐱', '🚀', '☕', '🎧', '🌈', '🎯']

export interface MemoryCardItem {
  id: number
  icon: string
  matched: boolean
}

/**
 * 生成一副洗过的记忆翻牌：图标成对出现，Fisher-Yates 洗牌，返回带 id 与未翻开态的牌。
 * @param rng 随机数来源，默认 Math.random
 * @returns 洗好的牌组
 */
export function createShuffledMemoryDeck(rng: () => number = Math.random): MemoryCardItem[] {
  const pool = [...MEMORY_ICONS, ...MEMORY_ICONS]
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.max(0, Math.min(0.999999, rng())) * (i + 1))
    const tmp = pool[i]!
    pool[i] = pool[j]!
    pool[j] = tmp
  }
  return pool.map((icon, idx) => ({ id: idx, icon, matched: false }))
}

// 掷骰子：6 面或 20 面，返回 1–sides
export function rollDice(sides: 6 | 20, rng: () => number = Math.random): number {
  const r = Math.max(0, Math.min(0.999999, rng()))
  return Math.floor(r * sides) + 1
}

// 抛硬币：返回 heads 或 tails
export function flipCoin(rng: () => number = Math.random): 'heads' | 'tails' {
  return rng() < 0.5 ? 'heads' : 'tails'
}

export const IDLE_TOYS_STORAGE_KEY = 'navhub_idle_toys_v1'

export interface IdleToysState {
  waterDayKey: string
  waterCups: number
  bubblesPopped: number
  eyeBreaks: number
  bestReactionMs: number | null
  bestMemoryMoves: number | null
  customFoods: string[]
}

/**
 * 生成空闲小玩意儿的默认状态：喝水、戳泡泡、护眼、反应与记忆最佳成绩、自定义食物全部归零。
 * @param dayKey 日期 key，默认空串
 * @returns 默认小玩意儿状态
 */
export function defaultIdleToysState(dayKey = ''): IdleToysState {
  return {
    waterDayKey: dayKey,
    waterCups: 0,
    bubblesPopped: 0,
    eyeBreaks: 0,
    bestReactionMs: null,
    bestMemoryMoves: null,
    customFoods: [],
  }
}

/**
 * 读空闲小玩意儿状态：解析失败回默认态；喝水杯数只在同一天才保留，自定义食物最多 30 条。
 * @param dayKey 日期 key，默认空串
 * @returns 小玩意儿状态
 */
export function readIdleToysState(dayKey = ''): IdleToysState {
  const base = defaultIdleToysState(dayKey)
  if (typeof window === 'undefined') return base
  try {
    const raw = readRaw(IDLE_TOYS_STORAGE_KEY)
    if (!raw) return base
    const parsed = JSON.parse(raw) as Partial<IdleToysState>
    if (!parsed || typeof parsed !== 'object') return base
    const sameDay = !dayKey || parsed.waterDayKey === dayKey
    return {
      waterDayKey: dayKey || (typeof parsed.waterDayKey === 'string' ? parsed.waterDayKey : ''),
      waterCups: sameDay && typeof parsed.waterCups === 'number' ? Math.max(0, Math.floor(parsed.waterCups)) : 0,
      bubblesPopped: typeof parsed.bubblesPopped === 'number' ? Math.max(0, Math.floor(parsed.bubblesPopped)) : 0,
      eyeBreaks: typeof parsed.eyeBreaks === 'number' ? Math.max(0, Math.floor(parsed.eyeBreaks)) : 0,
      bestReactionMs: typeof parsed.bestReactionMs === 'number' && parsed.bestReactionMs > 0 ? Math.round(parsed.bestReactionMs) : null,
      bestMemoryMoves: typeof parsed.bestMemoryMoves === 'number' && parsed.bestMemoryMoves > 0 ? Math.floor(parsed.bestMemoryMoves) : null,
      customFoods: Array.isArray(parsed.customFoods)
        ? parsed.customFoods.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 30)
        : [],
    }
  } catch {
    return base
  }
}

// 写空闲小玩意儿状态到本机存储：服务端渲染时无操作，写失败静默
export function writeIdleToysState(next: IdleToysState): void {
  if (typeof window === 'undefined') return
  try {
    writeRaw(IDLE_TOYS_STORAGE_KEY, JSON.stringify(next))
  } catch {
    // 忽略受限存储异常
  }
}
