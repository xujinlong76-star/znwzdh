import type { VideoChapter } from '@/types/navigation'
import { getBrowserStorage, readRaw, writeRaw } from '@/lib/browser-storage'
/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

export interface VideoAISummary {
  videoId: string
  title: string
  overview: string
  keyTakeaways: string[]
  chapters: VideoChapter[]
  generatedAt: string
  source: 'heuristic-extractor' | 'cache'
  /** 章节为按时长均分的估算大纲（非视频真实章节）时为 true，UI 须显式标注 */
  estimatedChapters?: boolean
}

// v2：F9 修复后旧缓存的「按总时长均分」文案作废，换键失效旧条目
const SUMMARY_STORAGE_KEY = 'devops_video_ai_summaries_v2'
const memoryCache = new Map<string, VideoAISummary>()

/**
 * Converts a timestamp string (HH:MM:SS or MM:SS) to total seconds.
 */


export function parseTimestampToSeconds(ts: string): number {
  const parts = ts.trim().split(':').map(part => parseInt(part, 10))
  if (parts.some(p => isNaN(p))) return 0
  if (parts.length === 3) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2]
  }
  if (parts.length === 2) {
    return parts[0] * 60 + parts[1]
  }
  return 0
}

/** 秒 → m:ss（仅用于占位小节的标题提示） */
function formatClock(totalSec: number): string {
  const m = Math.floor(totalSec / 60)
  const s = Math.floor(totalSec % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

/**
 * Extracts chapters, timestamps, and embedded code blocks from description text heuristics.
 */
export function extractHeuristicChapters(
  title: string,
  description: string = '',
  durationSec?: number
): { chapters: VideoChapter[]; keyTakeaways: string[]; overview: string; estimatedChapters: boolean } {
  const knownDuration = typeof durationSec === 'number' && durationSec > 60 ? durationSec : null
  const chapters: VideoChapter[] = []
  const keyTakeaways: string[] = []
  /** 是否走了「无时间戳」的估算分支——overview 必须如实说明，不能宣称是提炼结果 */
  let synthesized = false

  const lines = description.split('\n')
  let currentChapter: VideoChapter | null = null
  let inCodeBlock = false
  let currentCode = ''
  let currentLang = 'bash'

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i]
    const trimmed = rawLine.trim()

    // Handle markdown code block boundary
    if (trimmed.startsWith('```')) {
      if (!inCodeBlock) {
        inCodeBlock = true
        currentLang = trimmed.slice(3).trim() || 'bash'
        currentCode = ''
      } else {
        inCodeBlock = false
        if (currentChapter && !currentChapter.codeSnippet) {
          currentChapter.codeSnippet = currentCode.trim()
          currentChapter.codeLanguage = currentLang
        }
      }
      continue
    }

    if (inCodeBlock) {
      currentCode += (currentCode ? '\n' : '') + rawLine
      continue
    }

    if (!trimmed) continue

    // Check if line contains a timestamp: e.g. 01:23, 01:23:45, [02:30], (05:12)
    const tsMatch = trimmed.match(/(?:\[|\()?(?:(\d{1,2}:\d{2}(?::\d{2})?))(?:\]|\))?\s*[-–—:]?\s*(.+)/)
    if (tsMatch && tsMatch[1] && tsMatch[2]) {
      const startTime = parseTimestampToSeconds(tsMatch[1])
      const chapterTitle = tsMatch[2].replace(/[#*`_]/g, '').trim()

      currentChapter = {
        id: `ch-${chapters.length + 1}-${startTime}`,
        title: chapterTitle,
        startTime,
        summary: `聚焦于 ${chapterTitle} 的核心架构与最佳实践`,
      }
      chapters.push(currentChapter)
      keyTakeaways.push(chapterTitle)
    }
  }

  // If no timestamp chapters were found in description, synthesize logical milestone chapters.
  //
  // 注意：这里**只做按时长均分的占位骨架**，不编造代码。
  // 原实现给每个里程碑塞了硬编码的 `git clone https://github.com/example/demo.git`、
  // docker-compose 片段、TypeScript 函数——它们与视频内容毫无关系，却以「AI 章节 +
  // 代码摘要」的名义展示给用户。没有真实字幕/简介时间戳时，诚实的产出就是「估算大纲」。
  if (chapters.length === 0) {
    synthesized = true
    // 时长未知时按假设 600s 均分，文案必须明说「假设时长」而非「总时长」
    const safeDuration = knownDuration ?? 600
    const step = Math.floor(safeDuration / 4)
    const milestones = [
      { offset: 0, title: '开场与背景铺垫' },
      { offset: step, title: '核心概念与原理讲解' },
      { offset: step * 2, title: '动手实践与问题排查' },
      { offset: step * 3, title: '总结与延伸阅读' },
    ]

    for (let i = 0; i < milestones.length; i++) {
      const m = milestones[i]
      chapters.push({
        id: `ch-auto-${i + 1}-${m.offset}`,
        title: `${m.title}（约 ${formatClock(m.offset)}）`,
        startTime: m.offset,
        summary: '该视频未提供章节时间戳，此段为按时长均分的估算区间，不代表真实小节标题。',
      })
      keyTakeaways.push(m.title)
    }
  }

  // Assign endTime for each chapter
  for (let i = 0; i < chapters.length; i++) {
    if (i < chapters.length - 1) {
      chapters[i].endTime = chapters[i + 1].startTime
    } else if (knownDuration) {
      // 时长未知时末章不编 600 终点，endTime 留空
      chapters[i].endTime = knownDuration
    }
  }

  // 如实描述来源：有时间戳就是「按简介时间戳整理」，没有就是「按时长估算」。
  // 旧文案一律称「深度技术拆解 / 核心关键里程碑」，对估算结果同样使用，属于夸大。
  const overview = synthesized
    ? knownDuration
      ? `${title}：该视频未提供章节时间戳，以下 ${chapters.length} 段为按总时长均分的估算大纲，仅用于定位播放位置。`
      : `${title}：该视频未提供章节时间戳且时长未知，以下 ${chapters.length} 段为按假设时长（约 10 分钟）均分的估算大纲，仅用于定位播放位置。`
    : `${title}：根据视频简介中的时间戳整理出 ${chapters.length} 个章节。`

  return { chapters, keyTakeaways, overview, estimatedChapters: synthesized }
}


/** 缓存形状清洗：localStorage 存量可能来自旧版本/扩展/同源脚本，裸断言会让脏
 * chapters（字符串、[null]、对象 title）直达播放器渲染崩溃，且命中缓存永不
 * 重生成、永久毒化该 videoId。不合格条目返回 null，交启发式重生成覆盖。 */
function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function cleanCachedChapter(raw: unknown, index: number): VideoChapter | null {
  if (!isPlainRecord(raw)) return null
  const title = typeof raw.title === 'string' ? raw.title.trim() : ''
  if (!title) return null
  const chapter: VideoChapter = {
    id: typeof raw.id === 'string' && raw.id ? raw.id : `ch-cache-${index + 1}`,
    title: title.slice(0, 300),
  }
  for (const key of ['startTime', 'endTime', 'timeSec', 'duration'] as const) {
    const v = raw[key]
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) chapter[key] = v
  }
  for (const key of ['summary', 'codeSnippet', 'codeLanguage'] as const) {
    if (typeof raw[key] === 'string') chapter[key] = raw[key] as string
  }
  if (Array.isArray(raw.keyPoints)) {
    chapter.keyPoints = raw.keyPoints.filter((k): k is string => typeof k === 'string')
  }
  return chapter
}

export function normalizeCachedSummary(videoId: string, raw: unknown): VideoAISummary | null {
  if (!isPlainRecord(raw) || !Array.isArray(raw.chapters)) return null
  const chapters = raw.chapters
    .slice(0, 200)
    .map((c, i) => cleanCachedChapter(c, i))
    .filter((c): c is VideoChapter => c !== null)
  // 启发式产出恒有章节；清洗后为空说明存量全脏，返回 null 让其重生成而非永久空章节
  if (chapters.length === 0) return null
  return {
    videoId,
    title: typeof raw.title === 'string' ? raw.title : '',
    overview: typeof raw.overview === 'string' ? raw.overview : '',
    keyTakeaways: Array.isArray(raw.keyTakeaways)
      ? raw.keyTakeaways.filter((k): k is string => typeof k === 'string')
      : [],
    chapters,
    generatedAt: typeof raw.generatedAt === 'string' ? raw.generatedAt : '',
    source: 'cache',
    // 估算标注只认严格 true，脏真值不得绕过诚实标注、也不得伪造标注
    estimatedChapters: raw.estimatedChapters === true,
  }
}

function parseSummaryDict(raw: string | null): Record<string, unknown> {
  if (!raw) return {}
  const parsed: unknown = JSON.parse(raw)
  // dict 为数组时命名属性会被 JSON.stringify 静默丢弃（假持久化），一律重置
  return isPlainRecord(parsed) ? parsed : {}
}

/**
 * Get cached summary from memory or storage.
 */
export function getCachedAISummary(videoId: string): VideoAISummary | null {
  if (memoryCache.has(videoId)) {
    return memoryCache.get(videoId)!
  }

  try {
    const storage = getBrowserStorage()
    if (!storage) return null
    const raw = readRaw(SUMMARY_STORAGE_KEY, storage)
    if (!raw) return null
    const dict = parseSummaryDict(raw)
    const item = Object.hasOwn(dict, videoId)
      ? normalizeCachedSummary(videoId, dict[videoId])
      : null
    if (item) {
      memoryCache.set(videoId, item)
      return item
    }
  } catch {
    // Ignore storage parse errors
  }
  return null
}

/**
 * Save summary to cache.
 */
export function saveAISummaryToCache(summary: VideoAISummary): void {
  memoryCache.set(summary.videoId, summary)
  try {
    const storage = getBrowserStorage()
    if (!storage) return
    const raw = readRaw(SUMMARY_STORAGE_KEY, storage)
    const dict = parseSummaryDict(raw)
    setOwnRecordValue(dict, summary.videoId, summary)
    writeRaw(SUMMARY_STORAGE_KEY, JSON.stringify(dict), storage)
  } catch {
    // Ignore
  }
}

/**
 * 生成视频结构化摘要：只走本地启发式提取（标题/简介时间戳与代码块解析）。
 *
 * 此前这里有一条浏览器端直连 Gemini 的路径：process.env 在浏览器恒
 * undefined、调用方从不传 apiKey，实际不可达；且 key 拼进 URL query
 * 有暴露面。已删除（L11）——真要模型摘要应走中枢服务端接口，
 * 不在浏览器端拼 key。UI 如实标注「本地启发式摘要」。
 */
export async function getVideoAISummary(params: {
  videoId: string
  title: string
  description?: string
  durationSec?: number
}): Promise<VideoAISummary> {
  const { videoId, title, description = '', durationSec } = params

  const cached = getCachedAISummary(videoId)
  if (cached) {
    return { ...cached, source: 'cache' }
  }

  // Heuristic Extractor（本地解析，不联网、不编造模型结论）
  const heuristic = extractHeuristicChapters(title, description, durationSec)
  const summary: VideoAISummary = {
    videoId,
    title,
    overview: heuristic.overview,
    keyTakeaways: heuristic.keyTakeaways,
    chapters: heuristic.chapters,
    generatedAt: new Date().toISOString(),
    source: 'heuristic-extractor',
    estimatedChapters: heuristic.estimatedChapters,
  }

  saveAISummaryToCache(summary)
  return summary
}
