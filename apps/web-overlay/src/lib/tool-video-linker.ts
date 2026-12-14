/**
 * 工具库 ↔ 视频库双向精准关联 + Obsidian/Notion 带时间戳回链 Markdown 导出（P1-A）。
 *
 * 设计约束：
 *   - 宁缺毋滥：只认精确词边界命中（如 `Cursor`、`DeepSeek`、`Docker`、`n8n`、`OpenHands`），
 *     过滤通用泛词（AI / App / Web / 工具 / 官网等），绝不出现 `Go` 误匹配 `Google` 类噪音。
 *   - 零外部依赖、客户端与单测复用。
 */
import { formatDuration } from '@/lib/video-format'

export interface LinkableVideoEntry {
  id: string
  title: string
  durationSec?: number
}

export interface LinkableToolEntry {
  id: string
  title: string
  url: string
  description?: string
}

const GENERIC_TOKENS = new Set([
  'ai', 'app', 'web', 'pro', 'hub', 'lab', 'labs', 'dev', 'api', 'sdk', 'cli', 'ide',
  'tool', 'tools', 'open', 'free', 'cloud', 'code', 'chat', 'bot', 'agent', 'video',
  'data', 'doc', 'docs', 'site', 'home', 'plus', 'studio', 'online', 'search', 'design',
  '工具', '官网', '官方', '平台', '社区', '文档', '教程', '大全', '导航', '在线', '免费',
  '开源', '视频', '网站', '助手', '系统', '软件', '服务', '中文', '学习', '开发', '编程',
])

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 从工具标题与域名提取高辨识度检索词（排除泛词与过短词） */
export function extractToolMatchTokens(tool: { title: string; href?: string }): string[] {
  const out = new Set<string>()
  const rawTitle = (tool.title || '').trim()

  // 1. 完整核心名称（去掉括号补充）
  const baseName = rawTitle.replace(/[（(][^）)]*[）)]/g, ' ').trim()
  if (baseName.length >= 2 && !GENERIC_TOKENS.has(baseName.toLowerCase())) {
    out.add(baseName)
  }

  // 2. 拆分英文/数字词元（如 "GitHub Copilot", "Claude Code", "n8n", "ComfyUI"）
  for (const m of baseName.matchAll(/[A-Za-z][A-Za-z0-9.+#-]{2,}/g)) {
    const tok = m[0]
    if (!GENERIC_TOKENS.has(tok.toLowerCase())) {
      out.add(tok)
    }
  }

  // 3. 域名主干（仅当非托管平台如 github.com / huggingface.co）
  if (tool.href) {
    try {
      const host = new URL(tool.href).hostname.replace(/^www\./i, '').toLowerCase()
      const parts = host.split('.')
      const stem = parts.length >= 2 ? parts[parts.length - 2] : host
      if (
        stem &&
        stem.length >= 4 &&
        !['github', 'gitlab', 'gitee', 'google', 'baidu', 'qq', 'aliyun', 'tencent', 'microsoft', 'huggingface', 'notion', 'vercel', 'netlify'].includes(stem) &&
        !GENERIC_TOKENS.has(stem)
      ) {
        out.add(stem)
      }
    } catch { /* ignore invalid href */ }
  }

  return Array.from(out)
}

function matchesTokenInText(token: string, haystack: string): boolean {
  if (!token || !haystack) return false
  if (/^[A-Za-z0-9.+#-]+$/.test(token)) {
    // 英文/数字词元必须按词边界匹配，避免 "go" 误命中 "google" 或 "git" 误命中 "digital"
    const re = new RegExp(`(?<![A-Za-z0-9])${escapeRegex(token)}(?![A-Za-z0-9])`, 'i')
    return re.test(haystack)
  }
  return haystack.toLowerCase().includes(token.toLowerCase())
}

/** 为指定工具匹配站内高相关上手视频（按命中精度排序，最多返回 limit 条） */
export function matchVideosForTool(
  tool: { title: string; href?: string },
  videos: LinkableVideoEntry[],
  limit = 3,
): LinkableVideoEntry[] {
  const tokens = extractToolMatchTokens(tool)
  if (tokens.length === 0 || videos.length === 0) return []

  const scored: Array<{ video: LinkableVideoEntry; score: number }> = []
  const primaryName = (tool.title || '').replace(/[（(][^）)]*[）)]/g, ' ').trim()

  for (const v of videos) {
    if (!v.title) continue
    let score = 0
    if (primaryName.length >= 2 && !GENERIC_TOKENS.has(primaryName.toLowerCase()) && matchesTokenInText(primaryName, v.title)) {
      score += 10
    }
    for (const tok of tokens) {
      if (tok === primaryName) continue
      if (matchesTokenInText(tok, v.title)) {
        score += tok.length >= 5 ? 5 : 3
      }
    }
    if (score >= 5) {
      // 教程/实战/上手类标题略加权
      if (/(教程|实战|上手|入门|部署|指南|详解|配置|教学|保姆级)/.test(v.title)) {
        score += 1
      }
      scored.push({ video: v, score })
    }
  }

  scored.sort((a, b) => b.score - a.score || (b.video.durationSec ?? 0) - (a.video.durationSec ?? 0))
  return scored.slice(0, limit).map((s) => s.video)
}

/** 从视频标题与标签提取适合检索相关工具的精简关键词 */
export function extractVideoToolQuery(video: { title: string; tags?: string[] }): string {
  const picks: string[] = []
  const seen = new Set<string>()
  const add = (w: string) => {
    const clean = w.trim()
    const key = clean.toLowerCase()
    if (!clean || clean.length < 2 || GENERIC_TOKENS.has(key) || seen.has(key)) return
    seen.add(key)
    picks.push(clean)
  }

  for (const m of (video.title || '').matchAll(/[A-Za-z][A-Za-z0-9.+#-]{2,}/g)) {
    add(m[0])
  }
  for (const t of video.tags ?? []) {
    add(t)
  }
  return picks.slice(0, 3).join(' ')
}

/** 格式化视频笔记为 Obsidian / Notion 标准 Markdown（每条附带可点击时间戳回链） */
export function formatNotesForObsidianMarkdown(opts: {
  videoId: string
  videoTitle: string
  origin?: string
  notes: Array<{ timeSec: number; userNote?: string; codeSnippet?: string }>
}): string {
  const base = (opts.origin || 'https://58q8.com').replace(/\/$/, '')
  const playerBase = `${base}/videos/player?id=${encodeURIComponent(opts.videoId)}`
  const lines: string[] = [
    `# ${opts.videoTitle}`,
    '',
    `> 来源：[山羊胡导航 · AI 视频伴学](${playerBase})`,
    '',
  ]

  const sorted = [...opts.notes].sort((a, b) => a.timeSec - b.timeSec)
  for (const n of sorted) {
    const sec = Math.max(0, Math.floor(n.timeSec))
    const ts = formatDuration(sec)
    const link = `${playerBase}&t=${sec}`
    lines.push(`- **[${ts}](${link})** ${(n.userNote || '').trim()}`)
    if (n.codeSnippet && n.codeSnippet.trim()) {
      lines.push('')
      lines.push('  ```')
      for (const codeLine of n.codeSnippet.trim().split('\n')) {
        lines.push(`  ${codeLine}`)
      }
      lines.push('  ```')
    }
  }

  return lines.join('\n').trim() + '\n'
}
