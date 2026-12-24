/**
 * 问问我的收藏：前端客户端（/ask）。
 *
 * 与中枢的分工（见 apps/api/src/routes/ask.ts）：
 *  - GET /api/ask/status：收藏条数、够不够 5 条开问、模型是否就绪、3 条动态示例标题；
 *  - POST /api/ask：SSE 流式。模型输出是严格 JSON，没有可渲染的逐字正文；
 *    流里有 `: progress` 注释帧（retrieved/generating 两段）、segment 段帧与
 *    终稿 done。segment 是服务端已过引用白名单校验的一句结论（候选外引用
 *    已删、外链已降级），可渐进渲染；但 done 仍是唯一权威终稿：前端必须以
 *    done 的 answer 校准（覆盖）已渲染的草稿段。降级（未配置/额度/0 命中）不开流，回一次性 JSON，
 *    前端按 content-type 分流，降级横幅的口径与 Copilot 一致。
 *  - 引用只渲染服务端返回的引用表（citations），不渲染模型原文里的任何链接；
 *    引用点击第一跳站内站点页（/site/:id），卡片上再给「打开原站」外链。
 *
 * 本机历史：最近 20 条问答只存 localStorage（问题 + 答案摘要 + 引用 siteId），
 * 服务端不存问答内容；/ask 页一键清空。
 */
import { getApiToken, hubGet, hubUrl } from './navhub-api/core'
import { parseCopilotFrame } from './copilot-frame'
import { getBrowserStorage, readRaw, removeRaw, writeRaw } from './browser-storage'


export interface AskStatus {
  favoritesCount: number
  canAsk: boolean
  llmReady: boolean
  samples: string[]
}

export interface AskCitationCard {
  siteId: string
  slug?: string | null
  title: string
  url: string
  description: string | null
  note: string | null
  tags: string[]
  createdAt: number
  referenceOnly?: boolean
}

export interface AskAnswerSegment {
  text: string
  citations: string[]
}

type AskDegraded = 'unconfigured' | 'quota' | 'error' | null

/** 一次性 JSON 体与 SSE done 帧共用的终稿形状。 */
export interface AskFinalBody {
  ok: boolean
  mode?: 'ai' | 'local'
  degraded?: AskDegraded
  unknown?: boolean
  answer?: AskAnswerSegment[] | null
  citations?: AskCitationCard[]
  suggestions?: string[]
  message?: string
  error?: string
  retrieval?: {
    totalFavorites: number
    matched: number
    lexical: number
    semantic: number
    correction: { from: string; to: string } | null
    semanticAvailable: boolean
  }
  quota?: {
    scope: string
    metric: string
    limit: number
    used: number
    retryAfterSeconds: number
  }
}

type AskProgressStage = 'retrieved' | 'generating'

interface AskProgress {
  stage: AskProgressStage
  total?: number
  matched?: number
}

/** 增量段帧（服务端已校验）：段序号 + 结论句 + 本段引用卡片。 */
export interface AskStreamSegment {
  index: number
  segment: AskAnswerSegment
  citations: AskCitationCard[]
}

interface AskStreamCallbacks {
  onProgress?: (progress: AskProgress) => void
  /** 已校验的答案段增量（草稿）：done 到达后必须以 done.answer 校准覆盖。 */
  onSegment?: (segment: AskStreamSegment) => void
  signal?: AbortSignal
}

// 拉取问答服务状态（是否可用、限额等），直接透传中枢 /api/ask/status 的返回
export async function fetchAskStatus(): Promise<AskStatus> {
  return hubGet<AskStatus>('/api/ask/status')
}

// 构造带 HTTP 状态码的 Error，供调用方按状态码分支处理
function httpError(status: number, message: string): Error & { status: number } {
  const err = new Error(message) as Error & { status: number }
  err.status = status
  return err
}

// 从错误响应体里取服务端消息：优先 message 字段，其次 error 字段；解析失败或无消息返回空串
async function serverMessage(res: Response): Promise<string> {
  try {
    const text = (await res.text()).trim()
    if (!text) return ''
    const parsed = JSON.parse(text) as { message?: unknown; error?: unknown }
    if (typeof parsed.message === 'string' && parsed.message.trim()) return parsed.message.trim()
    if (typeof parsed.error === 'string' && parsed.error.trim()) return parsed.error
    return ''
  } catch {
    return ''
  }
}

// 在 SSE 缓冲区里找第一个帧分隔符（优先 \r\n\r\n，其次 \n\n），返回位置与分隔符长度
function frameBoundary(buffer: string): { index: number; length: number } | null {
  const lf = buffer.indexOf('\n\n')
  const crlf = buffer.indexOf('\r\n\r\n')
  if (crlf !== -1 && (lf === -1 || crlf < lf)) return { index: crlf, length: 4 }
  if (lf !== -1) return { index: lf, length: 2 }
  return null
}

/** 解析一帧：data 行走 Copilot 帧协议，`: progress {...}` 注释行是 ask 的进度帧。 */
export function parseAskSseBlock(
  block: string,
): { frame: ReturnType<typeof parseCopilotFrame> } | { progress: AskProgress } | null {
  const dataLines: string[] = []
  for (const line of block.split(/\r?\n/)) {
    if (!line) continue
    if (line.startsWith(': progress ')) {
      try {
        const parsed = JSON.parse(line.slice(': progress '.length)) as AskProgress
        if (parsed && (parsed.stage === 'retrieved' || parsed.stage === 'generating')) {
          return { progress: parsed }
        }
      } catch {
        return null
      }
    }
    if (line.startsWith(':')) continue
    if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''))
  }
  if (dataLines.length === 0) return null
  return { frame: parseCopilotFrame(dataLines.join('\n')) }
}

/**
 * 向中枢 /api/ask 发流式问答：SSE 帧边到边解析，进度回调 onProgress，终稿帧返回；非流式响应直接按 JSON 返回。
 * @param question 用户问题
 * @param history 本次携带的多轮对话历史
 * @param callbacks 流式回调（onProgress 进度、signal 取消信号）
 * @returns 终稿内容；流中断或无终稿时抛错
 */
export async function streamAskQuestion(
  question: string,
  history: Array<{ role: 'user' | 'assistant'; content: string }>,
  callbacks: AskStreamCallbacks = {},
): Promise<AskFinalBody> {
  const headers: Record<string, string> = {
    Accept: 'text/event-stream, application/json',
    'Content-Type': 'application/json',
  }
  const token = getApiToken()
  if (token) headers.Authorization = 'Bearer ' + token

  const res = await fetch(hubUrl('/api/ask'), {
    method: 'POST',
    headers,
    body: JSON.stringify({ question, history }),
    signal: callbacks.signal,
  })

  if (!res.ok) {
    throw httpError(res.status, (await serverMessage(res)) || '58q8中枢返回 HTTP ' + res.status)
  }

  const contentType = res.headers.get('content-type') ?? ''
  if (!contentType.includes('text/event-stream')) {
    const text = await res.text()
    return (text ? JSON.parse(text) : {}) as AskFinalBody
  }
  if (!res.body) {
    throw new Error('本次回答以事件流返回，但当前浏览器环境不支持流式读取响应体。')
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let final: AskFinalBody | null = null

  try {
    while (true) {
      const { value, done: streamEnded } = await reader.read()
      if (streamEnded) break
      buffer += decoder.decode(value, { stream: true })
      let boundary = frameBoundary(buffer)
      while (boundary) {
        const parsed = parseAskSseBlock(buffer.slice(0, boundary.index))
        buffer = buffer.slice(boundary.index + boundary.length)
        if (parsed && 'progress' in parsed) {
          callbacks.onProgress?.(parsed.progress)
        } else if (parsed && 'frame' in parsed && parsed.frame?.type === 'segment') {
          callbacks.onSegment?.({
            index: parsed.frame.index,
            segment: parsed.frame.segment,
            citations: (parsed.frame.citations ?? []) as AskCitationCard[],
          })
        } else if (parsed && 'frame' in parsed && parsed.frame?.type === 'done') {
          final = parsed.frame as unknown as AskFinalBody
          break
        }
        boundary = frameBoundary(buffer)
      }
      if (final) break
    }
  } finally {
    reader.cancel().catch(() => {
      /* 流已被 abort 或已正常结束：这条 cancel 只是幂等的收尾，失败无需上报 */
    })
  }

  if (!final) {
    throw new Error('流式回答在中途断开：中枢没有给出终稿，本次内容不作为结果。')
  }
  return final
}

/* ------------------------------------------------------------------ *
 * 本机问答历史：最近 20 条，只存 localStorage（问题 + 答案摘要 + 引用 siteId）
 * ------------------------------------------------------------------ */

export const ASK_HISTORY_STORAGE_KEY = 'navhub.ask.history.v1'
export const ASK_HISTORY_LIMIT = 20

export interface AskHistoryEntry {
  question: string
  /** 答案摘要：首句结论（≤120 字）；「不知道」分支存固定文案 */
  summary: string
  siteIds: string[]
  at: number
}

// 读 localStorage 里的问答历史：解析失败或结构不对返回空数组，不抛错
function readStorage(): AskHistoryEntry[] {
  try {
    if (typeof window === 'undefined' || !getBrowserStorage()) return []
    const raw = readRaw(ASK_HISTORY_STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (e): e is AskHistoryEntry =>
        !!e && typeof e === 'object' && typeof (e as { question?: unknown }).question === 'string',
    )
  } catch {
    return []
  }
}

// 加载本机问答历史（最近 ASK_HISTORY_LIMIT 条）
export function loadAskHistory(): AskHistoryEntry[] {
  return readStorage().slice(0, ASK_HISTORY_LIMIT)
}

/**
 * 保存一条问答历史到 localStorage：问题截断 500 字、摘要截断 120 字，同问题去重后置顶，超限截断；存储失败静默丢弃。
 * @param entry 待保存的历史条目
 * @returns 保存后的完整历史列表
 */
export function saveAskHistoryEntry(entry: AskHistoryEntry): AskHistoryEntry[] {
  const next = [
    { ...entry, question: entry.question.slice(0, 500), summary: entry.summary.slice(0, 120) },
    ...readStorage().filter((e) => e.question !== entry.question),
  ].slice(0, ASK_HISTORY_LIMIT)
  try {
    writeRaw(ASK_HISTORY_STORAGE_KEY, JSON.stringify(next))
  } catch {
    /* 存储满/被禁时静默丢弃：历史只是本机便利，不阻断问答 */
  }
  return next
}

// 清空本机问答历史；删除失败也静默，下次读取仍以现有内容为准
export function clearAskHistory(): void {
  try {
    removeRaw(ASK_HISTORY_STORAGE_KEY)
  } catch {
    /* 清空失败也静默：下次读取仍以现有内容为准 */
  }
}

/** 追问上下文：最近 3 轮（问题 + 答案摘要），每条 ≤500 字，由客户端带给服务端。
 * loadAskHistory 返回 newest-first，这里先取最近 3 条再反转为时间顺序（最旧在前、
 * 最新在后），否则模型收到的是倒序对话，追问指代（“它呢？”“还有呢？”）会被误导。 */
export function askHistoryForRequest(
  entries: readonly AskHistoryEntry[],
): Array<{ role: 'user' | 'assistant'; content: string }> {
  const turns: Array<{ role: 'user' | 'assistant'; content: string }> = []
  for (const entry of [...entries.slice(0, 3)].reverse()) {
    turns.push({ role: 'user', content: entry.question.slice(0, 500) })
    if (entry.summary) turns.push({ role: 'assistant', content: entry.summary.slice(0, 500) })
  }
  return turns.slice(-6)
}
