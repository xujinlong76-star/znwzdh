import { getBrowserStorage, readRaw, readRawOrThrow, writeRaw } from '@/lib/browser-storage'

export interface VideoStudyNote {
  id: string
  videoId: string
  videoTitle: string
  timeSec: number
  imageDataUrl?: string
  ocrText?: string
  codeSnippet?: string
  userNote?: string
  createdAt: string
}

const NOTES_STORAGE_KEY = 'devops_video_study_notes_v1'

/**
 * Captures the current frame of an HTMLVideoElement into a PNG DataURL.
 */
export function captureVideoElementFrame(video: HTMLVideoElement): {
  dataUrl: string
  width: number
  height: number
} | null {
  try {
    if (!video || video.videoWidth === 0 || video.videoHeight === 0) {
      return null
    }

    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight

    const ctx = canvas.getContext('2d')
    if (!ctx) return null

    ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
    const dataUrl = canvas.toDataURL('image/png')
    return {
      dataUrl,
      width: canvas.width,
      height: canvas.height,
    }
  } catch {
    return null
  }
}

/**
 * Heuristically extracts code commands and configuration blocks from raw OCR text.
 */
export function extractCodeFromOCR(ocrRaw: string): { codeSnippet?: string; plainText: string } {
  if (!ocrRaw) return { plainText: '' }

  const lines = ocrRaw.split('\n').map(l => l.trim()).filter(Boolean)
  const codeLines: string[] = []
  const textLines: string[] = []

  const commandPrefixes = [
    '$ ', '# ', 'curl ', 'git ', 'docker ', 'kubectl ', 'pnpm ', 'npm ', 'yarn ',
    'import ', 'export ', 'const ', 'function ', 'class ', 'def ', 'package ',
    'apiVersion:', 'kind:', 'metadata:', 'spec:', 'services:',
  ]

  for (const line of lines) {
    const isCode = commandPrefixes.some(prefix => line.toLowerCase().startsWith(prefix.toLowerCase())) ||
      line.includes('=>') || line.includes('();') || line.includes('{') || line.includes('}')
    if (isCode) {
      codeLines.push(line)
    } else {
      textLines.push(line)
    }
  }

  return {
    codeSnippet: codeLines.length > 0 ? codeLines.join('\n') : undefined,
    plainText: textLines.join('\n'),
  }
}

/**
 * Saves a study note into persistent storage.
 * @returns 是否真的落盘：无存储、读失败、存量损坏、配额满均返回
 * false，调用方不得按保存成功收尾（清输入/关弹窗）。
 * 读走 readRawOrThrow：readRaw 把 getItem 抛错也回 null，与「无存量」
 * 不可区分，旧写法会把读失败当空表写入、覆盖掉全部存量笔记。
 */
export function saveStudyNote(note: VideoStudyNote): boolean {
  const storage = getBrowserStorage()
  if (!storage) return false

  try {
    const raw = readRawOrThrow(NOTES_STORAGE_KEY, storage)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    if (!Array.isArray(parsed)) return false
    const list = parsed as VideoStudyNote[]
    const idx = list.findIndex(n => n.id === note.id)
    if (idx >= 0) {
      list[idx] = note
    } else {
      list.unshift(note)
    }
    // Limit to 100 notes
    if (list.length > 100) list.length = 100
    // writeRaw 配额满/不可用返回 false 不抛异常，返回值必须透传
    return writeRaw(NOTES_STORAGE_KEY, JSON.stringify(list), storage)
  } catch {
    return false
  }
}

/**
 * Retrieves all notes, optionally filtered by videoId.
 */
export function listStudyNotes(videoId?: string): VideoStudyNote[] {
  const storage = getBrowserStorage()
  if (!storage) return []

  try {
    const raw = readRaw(NOTES_STORAGE_KEY, storage)
    if (!raw) return []
    const list: VideoStudyNote[] = JSON.parse(raw)
    if (videoId) {
      return list.filter(n => n.videoId === videoId)
    }
    return list
  } catch {
    return []
  }
}

/**
 * Deletes a note by ID.
 * @returns 是否真的落盘（无存量视为已删除，返回 true）；无存储、
 * 读失败、存量损坏、配额满返回 false，不报删除假成功。
 */
export function deleteStudyNote(noteId: string): boolean {
  const storage = getBrowserStorage()
  if (!storage) return false

  try {
    const raw = readRawOrThrow(NOTES_STORAGE_KEY, storage)
    if (!raw) return true
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return false
    const filtered = (parsed as VideoStudyNote[]).filter(n => n.id !== noteId)
    return writeRaw(NOTES_STORAGE_KEY, JSON.stringify(filtered), storage)
  } catch {
    return false
  }
}

/**
 * Exports notes collection as formatted Markdown.
 */
export function exportNotesAsMarkdown(notes: VideoStudyNote[], videoTitle: string): string {
  let md = `# ${videoTitle} · 视频学习笔记与代码快照\n\n`
  md += `*生成时间: ${new Date().toLocaleString(undefined, { timeZone: 'Asia/Shanghai' })} | 包含 ${notes.length} 条笔记*\n\n---\n\n`

  for (const n of notes) {
    const m = Math.floor(n.timeSec / 60)
    const s = Math.floor(n.timeSec % 60)
    const timeFormatted = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`

    md += `### ⏱️ [${timeFormatted}] ${n.userNote || '时间戳快照'}\n\n`
    if (n.ocrText) {
      md += `> 画面提取文本: ${n.ocrText}\n\n`
    }
    if (n.codeSnippet) {
      md += '```text\n' + n.codeSnippet + '\n```\n\n'
    }
    if (n.imageDataUrl) {
      md += `![快照](${n.imageDataUrl.slice(0, 100)}...)\n\n`
    }
  }

  return md
}
