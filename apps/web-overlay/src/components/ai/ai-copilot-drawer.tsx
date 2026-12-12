'use client'

/**
 * 智能导航伴侣抽屉 (AI Web Copilot Drawer)
 *
 * 核心能力：
 * 1. 全局唤醒：响应 Cmd+J / Ctrl+J 快捷键或 Spotlight 派发的 open-ai-copilot 事件；
 * 2. 意图洞察与工具链推荐：基于最新全站现场图谱与分类；
 * 3. 动态行动预设：一键发送极客效率、全站 AI 工具链、离线微工具、自治健康度等探索任务；
 * 4. Markdown 智能渲染：原生解析推荐站点直达超链 [标题](链接)，链接一律过 safeHref 安全闸；
 * 5. 可验证引用：中枢只把「本次检索召回且真实出现在回答里」的站点放进 citations，
 *    抽屉在回答下方单独列出来源，用户能核对每条推荐的真实出处；
 * 6. 逐段输出（AI-3）：模型能跑时按 SSE 增量渲染草稿，首个 token 前保留等待进度，
 *    随时可停止。草稿一律不解析链接（未定稿的 URL 不可点击），终稿以 done 事件的
 *    权威正文整体覆盖；额度用尽 / 未配置模型这两类降级不开流，仍回一次性 JSON。
 *
 * 界面不写死任何厂商模型名：管理员可换 DeepSeek / Ollama 等，前端只有在中枢回报
 * `model` 之后才知道是谁在回答；降级为站内匹配时也必须让用户看见（degraded 条）。
 */

import { useState, useEffect, useRef, useCallback } from 'react'
import { safeHref } from '@/lib/safe-url'
import {
  AlertTriangle,
  Sparkles,
  X,
  Send,
  RotateCcw,
  Bot,
  User,
  Compass,
  ArrowRight,
  ExternalLink,
  Loader2,
  Square,
  Wand2,
} from 'lucide-react'
import { hubSend } from '@/lib/navhub-api/core';
import { recordOfflineVisit } from '@/lib/offline-recent'
import { recordGrowthEvent } from '@/lib/growth-lazy'
import { streamCopilotChat, type CopilotCitation, type CopilotReplyBody } from '@/lib/copilot-stream'
import { describeDegrade } from '@/lib/degrade'
import {
  AI_STUDIO_OPEN_EVENT,
  COPILOT_OPEN_EVENT,
  markCopilotDrawerReady,
  normalizeAiStudioOpenDetail,
  normalizeCopilotOpenDetail,
  takeStashedCopilotOpen,
  type CopilotOpenDetail,
} from '@/lib/ai-entry'
import { Button } from '@/registry/new-york/ui/button'
import { Badge } from '@/components/ui/badge'
import { AiPluginStudioModal } from '../plugins/ai-plugin-studio-modal'

interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  reasoningContent?: string
  model?: string
  suggestions?: string[]
  degraded?: CopilotReplyBody['degraded']
  quota?: CopilotReplyBody['quota']
  /**
   * 中枢校验过的站内引用（siteId + 库里的原始 URL）。
   * 类型来自 copilot-stream.ts 而不是 navhub-api.ts：后者与并行会话共享，
   * 新增字段若在共享文件里改，冲突成本高于收益。
   */
  citations?: CopilotCitation[]
  /**
   * 一键重试要带的原始提问。只有「重试有意义」的失败/取消才写这个字段
   * （鉴权与额度用尽类重试没用），渲染层据此决定要不要出按钮。
   */
  retryText?: string
  timestamp: number
}

const PRESET_PROMPTS = [
  { icon: '✨', label: '自然语言生成插件', prompt: '帮我规划并生成一个前沿技术导航插件', action: 'open_studio' },
  { icon: '🚀', label: '前端开发效率神器', prompt: '请根据当前全站收录，推荐最适合现代前端全栈开发的提效工具链。' },
  { icon: '🤖', label: '盘点全站 AI 工具生态', prompt: '帮我盘点全站收录的核心 AI 工具与开源大模型平台，并给出对比建议。' },
  { icon: '🛠️', label: '离线极客微工具推荐', prompt: '山羊胡有哪些支持断网纯离线运行的实用极客微工具？' },
  { icon: '🩺', label: '全站健康度与死链自愈', prompt: '帮我诊断当前全站有哪些异常或失效站点，并推荐对应的高活跃平替。' },
]

const LOCAL_MATCH_MODEL = 'local-heuristic-match'

/** 降级说明：把「这次不是模型答的」讲清楚，并把恢复时间如实转达（数值来自中枢额度窗口） */
function degradedNotice(msg: Pick<ChatMessage, 'degraded' | 'quota'>): string | null {
  if (msg.degraded === 'quota') {
    const q = msg.quota
    const hours = q ? Math.max(1, Math.ceil(q.retryAfterSeconds / 3600)) : null
    const used = q ? `（${q.metric} ${q.used}/${q.limit}）` : ''
    return `今天的 AI 对话额度已用完${used}${hours ? `，约 ${hours} 小时后恢复` : ''}。以下结果由站内混合检索给出，未经模型生成。`
  }
  if (msg.degraded === 'unconfigured') {
    return '管理端尚未配置可用的模型密钥，以下结果由站内混合检索给出。'
  }
  if (msg.degraded === 'error') {
    // 以前这句结尾是一句空口承诺，却没有对应的按钮。
    // 现在重试是消息下方那颗真控件（带 retryText 才渲染），这里只交代事实。
    return '模型这次调用失败，以下结果由站内混合检索给出，未经模型生成。'
  }
  return null
}

/**
 * 中枢会在降级正文开头自带一段状态说明（对任何消费方都诚实），而抽屉又有
 * 同义的琥珀色横幅——正文里再显示一遍就是同一句话说两次（浏览器实测）。
 * 这里把「已由横幅承载」的首段从正文剥掉，只留真正的检索结果。
 * 前缀一旦变化就自动不剥离：宁可重复，也绝不吞掉正文。
 */
const DEGRADED_PREAMBLE_PREFIXES = [
  '今天的 AI 对话额度已用完',
  '管理端尚未配置可用的模型密钥',
  '模型暂时不可用，已降级为站内混合检索',
] as const

// 把降级提示前缀从 AI 回复正文里拆出来：首段命中降级前缀时单独作提示条，余下作正文
function splitDegradedPreamble(content: string): { notice: string | null; body: string } {
  const splitAt = content.indexOf('\n\n')
  if (splitAt > 0) {
    const first = content.slice(0, splitAt)
    if (DEGRADED_PREAMBLE_PREFIXES.some((prefix) => first.startsWith(prefix))) {
      return { notice: first, body: content.slice(splitAt + 2) }
    }
  }
  return { notice: null, body: content }
}

/**
 * AI 助手抽屉：站内 Copilot 对话入口，支持流式逐段输出、思维链、Cmd/Ctrl+J 开关与焦点圈养。
 * 标题栏的模型名只取服务端首次回报，换模型后不替旧名字说谎。
 * @returns 助手对话抽屉
 */
export function AiCopilotDrawer() {
  const [isOpen, setIsOpen] = useState(false)
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [enableThinking, setEnableThinking] = useState(true)
  const [studioOpen, setStudioOpen] = useState(false)
  const [studioPrompt, setStudioPrompt] = useState('')
  const [messages, setMessages] = useState<ChatMessage[]>([])
  // 中枢真正回报的模型名（首次回答前为空）。标题栏只在这一种来源下才报模型，
  // 否则管理员换模型后界面会一直替原厂商名字说谎。
  const [assistantModel, setAssistantModel] = useState<string | null>(null)
  // 已等待秒数：只用于肉眼可见的进度，不进读屏播报（每秒播报会把语音缓冲挤爆）
  const [elapsedMs, setElapsedMs] = useState(0)
  // 读屏播报只报阶段变化（开始/停止/失败/完成），容器常驻 DOM 才符合 WCAG 4.1.3
  const [statusMessage, setStatusMessage] = useState('')
  /**
   * 流式草稿（AI-3）：逐段输出期间的正文与思维链。
   *
   * 单独一个状态、而不是往 messages 里塞一条「进行中的助手消息」：
   *   - messages 每变一次就触发一次平滑滚动，按 token 追加会把滚动做成抽搐；
   *   - 草稿没有经过服务端的引用校验（done 才是权威终稿），不能和终稿混在
   *     同一个列表里——混了就会有「把编造链接渲染成可点击」的那一秒。
   * ref 是同一次生成的累加器：setState 传函数式更新也能做，但回调里读不到
   * 当前长度（要给读屏/字数用），留着 ref 更直白。
   */
  const [draft, setDraft] = useState<{ content: string; reasoning: string } | null>(null)
  const draftRef = useRef<{ content: string; reasoning: string } | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const drawerRef = useRef<HTMLDivElement | null>(null)
  const prevFocusRef = useRef<HTMLElement | null>(null)
  // 事件监听只挂一次，而 handleSend 每次渲染都会重建（依赖 messages/loading 等）。
  // ref 指向最新实现，避免监听器调用到首帧的 stale closure。
  const sendRef = useRef<((text?: string) => Promise<void>) | null>(null)
  const loadingRef = useRef(false)

  // 滚动至最新消息
  const scrollToBottom = useCallback(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [])

  useEffect(() => {
    if (messages.length > 0) {
      scrollToBottom()
    }
  }, [messages, scrollToBottom])

  // 每次渲染后把最新发送实现与 loading 同步给事件侧（effects 按声明顺序执行，
  // 这两个同步必须在下面的监听器挂载/取寄存意图之前）
  useEffect(() => {
    sendRef.current = handleSend
  })
  useEffect(() => {
    loadingRef.current = loading
  }, [loading])

  // 全局事件监听与快捷键
  useEffect(() => {
    // 外部事件打开抽屉：有提问时若正在生成则把问题放进输入框，否则直接发送
    const applyOpen = (detail: CopilotOpenDetail) => {
      setIsOpen(true)
      if (!detail.query) return
      if (loadingRef.current) {
        // 正在生成上一条回答：不再静默丢弃，把问题放进输入框并说明原因
        setInput(detail.query)
        setStatusMessage('正在生成上一条回答，这条问题已放入输入框，可稍后发送')
        return
      }
      void sendRef.current?.(detail.query)
    }

    // 处理打开抽屉事件：先作废网关寄存的旧意图，再按事件详情打开
    const handleOpen = (e: Event) => {
      // 事件已直接到达抽屉，网关寄存的旧意图作废（防止 HMR 等场景重复重放）
      takeStashedCopilotOpen()
      applyOpen(normalizeCopilotOpenDetail((e as CustomEvent).detail))
    }

    // 抽屉快捷键：Cmd/Ctrl+J 开关，Esc 关闭，Tab 在抽屉内循环焦点
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j') {
        e.preventDefault()
        setIsOpen((prev) => !prev)
      } else if (e.key === 'Escape' && isOpen) {
        setIsOpen(false)
      } else if (e.key === 'Tab' && isOpen && drawerRef.current) {
        // 焦点圈养：Tab/Shift+Tab 在抽屉内循环，别漏到背后的主页链接。
        const items = Array.from(
          drawerRef.current.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((el) => el.getClientRects().length > 0)
        if (items.length === 0) return
        const first = items[0]!
        const last = items[items.length - 1]!
        const active = document.activeElement
        if (!drawerRef.current.contains(active)) {
          e.preventDefault()
          ;(e.shiftKey ? last : first).focus({ preventScroll: true })
        } else if (e.shiftKey && active === first) {
          e.preventDefault()
          last.focus({ preventScroll: true })
        } else if (!e.shiftKey && active === last) {
          e.preventDefault()
          first.focus({ preventScroll: true })
        }
      }
    }

    // 处理打开 AI 工作台事件：把事件里的提示词带进工作台并打开
    const handleOpenStudio = (e: Event) => {
      setStudioPrompt(normalizeAiStudioOpenDetail((e as CustomEvent).detail).prompt || '')
      setStudioOpen(true)
    }

    window.addEventListener(COPILOT_OPEN_EVENT, handleOpen)
    window.addEventListener(AI_STUDIO_OPEN_EVENT, handleOpenStudio)
    window.addEventListener('keydown', handleKeyDown)
    // 登记后网关不再拦截事件
    markCopilotDrawerReady()
    // 首屏寄存的意图延后一个宏任务再取。StrictMode 会在挂载后立刻卸载再重挂，
    // 若在 effect 体内直接发请求，卸载清理会把它当成「关抽屉」掐断——
    // 浏览器实测表现为第一次唤起就显示「已停止本次回答」。
    const stashTimer = setTimeout(() => {
      const stashed = takeStashedCopilotOpen()
      if (stashed) applyOpen(stashed)
    }, 0)

    return () => {
      window.removeEventListener(COPILOT_OPEN_EVENT, handleOpen)
      window.removeEventListener(AI_STUDIO_OPEN_EVENT, handleOpenStudio)
      window.removeEventListener('keydown', handleKeyDown)
      clearTimeout(stashTimer)
    }
  }, [isOpen])

  // 展开抽屉时聚焦输入框；关闭后把焦点还给打开前的元素。
  useEffect(() => {
    if (isOpen) {
      prevFocusRef.current = document.activeElement as HTMLElement | null
      setTimeout(() => {
        inputRef.current?.focus()
      }, 150)
    } else if (prevFocusRef.current) {
      const target = prevFocusRef.current
      prevFocusRef.current = null
      if (document.contains(target)) target.focus({ preventScroll: true })
    }
  }, [isOpen])

  // 发送消息
  const handleSend = async (textToSend?: string) => {
    const content = (textToSend || input).trim()
    if (!content || loading) return
    recordGrowthEvent('ai_chat')

    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      role: 'user',
      content,
      timestamp: Date.now(),
    }

    setMessages((prev) => [...prev, userMsg])
    setInput('')
    setLoading(true)
    setElapsedMs(0)
    setStatusMessage(enableThinking ? '正在深度思考，可随时停止' : '正在检索全站并组织回答')

    // 一次请求一个控制器：停止按钮、关抽屉、卸载都走这一路 abort
    const controller = new AbortController()
    abortRef.current = controller
    const startedAt = Date.now()
    const tick = setInterval(() => setElapsedMs(Date.now() - startedAt), 1000)

    // 终稿入列与草稿销毁必须同批：否则会有「草稿 + 终稿」同屏的一帧，
    // 而草稿里的链接是没经过引用校验的，多显示一秒都是多一秒的谎。
    const commit = (msg: ChatMessage) => {
      draftRef.current = null
      setDraft(null)
      setMessages((prev) => [...prev, msg])
    }

    try {
      const history = messages.slice(-6).map((m) => ({
        role: m.role,
        content: m.content,
      }))

      let announcedStream = false
      // 流式输出追加到草稿（正文或思维链），首个 token 到达时播报一次开始提示
      const appendDraft = (key: 'content' | 'reasoning', text: string) => {
        const base = draftRef.current ?? { content: '', reasoning: '' }
        const next = { ...base, [key]: base[key] + text }
        draftRef.current = next
        setDraft(next)
        // 只在第一个 token 播报一次：每秒逐段都塞 live region 会把语音缓冲挤爆，
        // 与「已等待 Ns」不进气泡播报是同一个理由。
        if (!announcedStream) {
          announcedStream = true
          setStatusMessage('回答开始逐段输出，可随时停止')
        }
      }

      const { final: res } = await streamCopilotChat(content, history, {
        thinking: enableThinking,
        signal: controller.signal,
        onDelta: (text) => appendDraft('content', text),
        onReasoning: (text) => appendDraft('reasoning', text),
      })
      if (res.ok && res.reply) {
        const realModel = res.model?.trim() && res.model.trim() !== LOCAL_MATCH_MODEL ? res.model.trim() : undefined
        const assistantMsg: ChatMessage = {
          id: `bot-${Date.now()}`,
          role: 'assistant',
          // 逐段拼出来的草稿在这里整体作废：done.reply 是服务端引用校验后的正文，
          // 模型编造的链接已被降级成纯文本，两者可能不同。
          content: res.reply,
          reasoningContent: res.reasoningContent,
          // 只写中枢真正回报的模型名：以前缺省就硬编码一个模型名，
          // 管理员换成别的模型后界面仍在替厂商说谎。
          model: res.model?.trim() || undefined,
          degraded: res.degraded,
          quota: res.quota ?? undefined,
          citations: res.citations && res.citations.length > 0 ? res.citations : undefined,
          // 模型这次没答上、用站内匹配兜了底：这一类重试有意义，给出口
          retryText: res.degraded === 'error' ? content : undefined,
          suggestions: res.suggestions,
          timestamp: Date.now(),
        }
        commit(assistantMsg)
        if (realModel) setAssistantModel(realModel)
        setStatusMessage(`回答已生成${realModel ? `，由模型 ${realModel} 给出` : ''}`)
      } else {
        const assistantMsg: ChatMessage = {
          id: `bot-${Date.now()}`,
          role: 'assistant',
          // 中枢 200 但 ok=false 时会带可读原因（未配置密钥 / 额度用尽 / 内容为空），
          // 必须把它显示出来：一句「服务无响应」会把「你去配置一下就好」变成死路。
          content:
            res.error?.trim() ||
            '智能问答这次没拿到答复：请求已到达中枢，但中枢没有返回内容。',
          // 额度用尽 / 未配置密钥这两类重试不会改变结果，不给重试按钮（§8 禁用态要能解释）
          retryText: res.degraded && res.degraded !== 'error' ? undefined : content,
          timestamp: Date.now(),
        }
        commit(assistantMsg)
        setStatusMessage('这次没有拿到答复')
      }
    } catch (err) {
      // 草稿一律作废：它没经过引用校验，停止或失败后留在屏幕上就是把「编造的链接」
      // 交给用户点击。已产出多少字不由用户负责，由下一次完整生成负责。
      draftRef.current = null
      setDraft(null)
      if (controller.signal.aborted) {
        // 用户自己按了停止/关了抽屉：这不是故障，也不能骗用户说「模型答完了」。
        // 代理与中枢各有期限，前端 abort 只保证本端不再等待，上游可能还在收尾。
        const stopMsg: ChatMessage = {
          id: `bot-${Date.now()}`,
          role: 'assistant',
          content: '已停止本次回答：本机不再等待，中枢侧最多还会跑到代理期限（120 秒）。',
          retryText: content,
          timestamp: Date.now(),
        }
        commit(stopMsg)
        setStatusMessage('已停止本次回答')
        return
      }
      // 区分「代理等到超时主动掐断」「中枢没起来」「鉴权/限流」：
      // 三者对用户是三种不同的行动，原来统一写成「网络连接异常」。
      const notice = describeDegrade(err, '智能问答中枢')
      const errMsg: ChatMessage = {
        id: `bot-${Date.now()}`,
        role: 'assistant',
        content: notice.retryable ? `${notice.message}` : notice.message,
        retryText: notice.retryable ? content : undefined,
        timestamp: Date.now(),
      }
      commit(errMsg)
      setStatusMessage(notice.retryable ? '本次回答失败，可点重试再问一次' : '本次回答失败')
    } finally {
      clearInterval(tick)
      abortRef.current = null
      setLoading(false)
    }
  }

  // 停止 = 真的掐断这次 fetch（不是只把转圈藏起来）
  const stopGenerating = useCallback(() => {
    abortRef.current?.abort()
  }, [])

  /**
   * 停止控件在「等待首 token 的转圈气泡」与「流式草稿气泡」之间共用同一份实现：
   * 两处出现的是同一个真 abort，不存在「一个能停一个只是样子」。
   */
  const renderStopButton = () => (
    <button
      type="button"
      onClick={stopGenerating}
      className="self-start inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium border border-border bg-background text-foreground hover:border-primary/40 hover:text-primary transition-colors"
    >
      <Square className="h-3 w-3" />
      <span>停止</span>
    </button>
  )

  // 关抽屉 / 组件卸载：进行中请求一律中断，别留一个看不还在烧配额的调用。
  // 必须在「打开 → 关闭」的下降沿才断：首屏网关寄存的意图会在挂载的同一
  // commit 里直接发起请求，此时 isOpen 仍是 false——按状态值判会把正常请求秒掐。
  const wasOpenRef = useRef(isOpen)
  useEffect(() => {
    if (wasOpenRef.current && !isOpen) abortRef.current?.abort()
    wasOpenRef.current = isOpen
  }, [isOpen])
  useEffect(
    () => () => {
      abortRef.current?.abort()
    },
    []
  )

  // 安全 Markdown 超链接与排版解析（仅放行 http/https 与站内路径，阻断 javascript:/data: XSS）
  const renderMessageContent = (text: string) => {
    const parts = text.split(/(\[[^\]]+\]\([^)]+\))/g)
    return parts.map((part, idx) => {
      const linkMatch = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/)
      if (linkMatch) {
        const [, title, url] = linkMatch
        // 模型输出里的链接是外部内容：只认 safeHref 的口径（站内路径或干净 http(s)），
        // 伪协议、协议相对、带 userinfo 的伪装域名一律降级成纯文本标题。
        const safe = safeHref(url, '')
        if (safe) {
          return (
            <a
              key={idx}
              href={safe}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-medium text-primary underline underline-offset-4 hover:text-primary/80 transition-colors"
            >
              <span>{title}</span>
              <ExternalLink className="h-3 w-3 inline" />
            </a>
          )
        }
        return <span key={idx}>{title}</span>
      }
      return <span key={idx}>{part}</span>
    })
  }

  if (!isOpen) return null

    // 抽屉（模态框）层级须高于小猫猫挂件根容器（K1 后 z-index 60），否则它会压住发送按钮致点击超时。
  return (
    <div ref={drawerRef} className="fixed inset-0 z-[100000] overflow-hidden" role="dialog" aria-modal="true" aria-label="智能导航伴侣" tabIndex={-1}>
      {/* 遮罩背景 */}
      <div
        className="fixed inset-0 bg-black/40 backdrop-blur-sm transition-opacity"
        onClick={() => setIsOpen(false)}
        role="presentation"
        aria-hidden="true"
      />

      {/* 抽屉主面板 */}
      <div className="fixed inset-y-0 right-0 max-w-full flex pl-0 sm:pl-10">
        <aside
          aria-label="智能导航伴侣"
          className="w-screen max-w-md bg-background/95 backdrop-blur-2xl border-l border-border shadow-2xl flex flex-col transition-all duration-300 ease-in-out"
        >
          {/* Header 标头 */}
          <div className="px-5 py-4 border-b border-border flex items-center justify-between bg-muted/30">
            <div className="flex items-center gap-2.5">
              <div className="h-8 w-8 rounded-full bg-primary/10 border border-primary/20 flex items-center justify-center text-primary shadow-sm">
                <Sparkles className="h-4 w-4 animate-pulse" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-semibold tracking-tight text-foreground">
                    智能导航伴侣
                  </h2>
                  {/* 模型名只在中枢回报后才亮出来，「系统默认」这类凭据来源前端并不知道，不再冒充 */}
                  {assistantModel && (
                    <Badge variant="secondary" className="text-[10px] px-1.5 py-0 h-4 max-w-[11rem] truncate bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20">
                      {assistantModel}
                    </Badge>
                  )}
                </div>
                <p className="text-[11px] text-muted-foreground">智慧导航伴侣 · 全站意图感知</p>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setEnableThinking((prev) => !prev)}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium border transition-colors ${
                  enableThinking
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-400'
                    : 'bg-muted/40 border-border text-muted-foreground hover:text-foreground'
                }`}
                title="切换深度思考模式（是否请求模型的思维链输出）"
              >
                <span className={`h-1.5 w-1.5 rounded-full ${enableThinking ? 'bg-emerald-500 animate-pulse' : 'bg-muted-foreground/40'}`} />
                <span>深度思考</span>
              </button>

              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 rounded-md text-muted-foreground hover:text-foreground"
                onClick={() => setMessages([])}
                title="清空对话"
                disabled={messages.length === 0 || loading}
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 rounded-md text-muted-foreground hover:text-foreground"
                onClick={() => setIsOpen(false)}
                title="关闭抽屉 (Esc)"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          </div>

          {/* 消息滚动区域 */}
          <div className="flex-1 overflow-y-auto p-4 space-y-4" aria-busy={loading}>
            {messages.length === 0 ? (
              <div className="h-full flex flex-col justify-center items-center text-center px-4 py-8 space-y-6">
                <div className="h-16 w-16 rounded-2xl bg-gradient-to-tr from-primary/20 via-primary/10 to-transparent border border-primary/20 flex items-center justify-center shadow-inner">
                  <Bot className="h-8 w-8 text-primary" />
                </div>
                <div className="space-y-1.5">
                  <h3 className="text-base font-semibold text-foreground">您好，我是智能导航伴侣</h3>
                  <p className="text-xs text-muted-foreground max-w-xs leading-relaxed">
                    随时向我提问全站收录的工具、技术栈与高效站点。我已融合全站知识星图与实时健康度。
                  </p>
                </div>

                {/* 快捷推荐 Pills */}
                <div className="w-full space-y-2 pt-2">
                  <p className="text-[11px] font-medium text-muted-foreground text-left px-1">
                    快速探索灵感：
                  </p>
                  <div className="grid grid-cols-1 gap-2">
                    {PRESET_PROMPTS.map((item, idx) => (
                      <button
                        key={idx}
                        onClick={() => {
                          if ((item as any).action === 'open_studio') {
                            setStudioPrompt(item.prompt)
                            setStudioOpen(true)
                          } else {
                            handleSend(item.prompt)
                          }
                        }}
                        className="w-full flex items-center justify-between p-2.5 rounded-xl border border-border/70 bg-card/60 hover:bg-accent hover:border-primary/30 text-left transition-all duration-200 group text-xs text-foreground"
                      >
                        <div className="flex items-center gap-2">
                          <span className="text-base">{item.icon}</span>
                          <span className="font-medium group-hover:text-primary transition-colors">
                            {item.label}
                          </span>
                        </div>
                        <ArrowRight className="h-3.5 w-3.5 text-muted-foreground group-hover:text-primary group-hover:translate-x-0.5 transition-all" />
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              messages.map((m) => {
                // 降级说明只出现一次：横幅优先（带样式与额度明细），正文里的同义首段剥掉
                const shown = m.role === 'assistant' ? splitDegradedPreamble(m.content) : { notice: null, body: m.content }
                const notice = degradedNotice(m) ?? shown.notice
                return (
                <div
                  key={m.id}
                  className={`flex gap-2.5 ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  {m.role === 'assistant' && (
                    <div className="h-7 w-7 rounded-full bg-primary/10 border border-primary/20 flex items-center justify-center shrink-0 text-primary mt-0.5">
                      <Sparkles className="h-3.5 w-3.5" />
                    </div>
                  )}

                  <div
                    className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed ${
                      m.role === 'user'
                        ? 'bg-primary text-primary-foreground font-medium rounded-tr-sm shadow-sm'
                        : 'bg-muted/60 border border-border/80 text-foreground rounded-tl-sm shadow-sm'
                    }`}
                  >
                    {/* 降级来源条：额度 / 未配置 / 调用失败是三种不同行动，恢复时间取自中枢额度窗口 */}
                    {notice && (
                      <div className="mb-2.5 flex items-start gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-1.5 text-[11px] leading-relaxed text-amber-700 dark:text-amber-400">
                        <AlertTriangle className="h-3 w-3 mt-0.5 shrink-0" aria-hidden="true" />
                        <span>{notice}</span>
                      </div>
                    )}

                    {/* 深度思考过程折叠块 */}
                    {m.reasoningContent && (
                      <details className="mb-2.5 rounded-lg border border-primary/20 bg-primary/5 p-2 text-[11px] overflow-hidden">
                        <summary className="cursor-pointer font-medium text-primary select-none flex items-center gap-1.5 hover:text-primary/80 transition-colors">
                          <span>🧠 思考推演过程</span>
                          <span className="text-[10px] text-muted-foreground font-normal">(点击折叠/展开)</span>
                        </summary>
                        <div className="mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap font-mono text-[10px] leading-relaxed text-muted-foreground pl-2 border-l-2 border-primary/30">
                          {m.reasoningContent}
                        </div>
                      </details>
                    )}

                    <div className="whitespace-pre-wrap">{renderMessageContent(shown.body)}</div>

                    {/*
                      可验证引用：只列中枢校验过、且真的出现在回答里的站内站点。
                      链接仍走 safeHref（服务端已校验候选集，这里是第二道 XSS 闸）。
                      没有引用就不渲染空壳——「无来源」本身也是信息，不能伪装成有。
                    */}
                    {m.role === 'assistant' && m.citations && m.citations.length > 0 && (
                      <div
                        className="mt-2.5 rounded-lg border border-border/60 bg-background/60 px-2 py-1.5"
                        aria-label="参考来源"
                      >
                        <p className="mb-1 text-[10px] font-medium text-muted-foreground">
                          参考来源（站内收录 {m.citations.length} 条）
                        </p>
                        <ul className="space-y-1">
                          {m.citations.map((citation, index) => {
                            const href = safeHref(citation.url, '')
                            return (
                              <li key={citation.siteId} className="text-[11px] leading-relaxed">
                                {href ? (
                                  <a
                                    href={href}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    /*
                                      引用点击率的分母是服务端 copilot 事件的 meta.citations，
                                      分子就是这里。只带 position 与 source：
                                      query 是自由文本（本路由原则不记问题原文），
                                      channel 会喂给搜索排序的 LinUCB 通道权重——引用点击
                                      不是某一路召回的强化信号，传了就是往排序器里灌噪声。
                                    */
                                    onClick={() => {
                                      // 引用点击也是真实访问：服务端事件之外同步写离线最近访问（F-N5-5）
                                      recordOfflineVisit({ id: citation.siteId, title: citation.title, href })
                                      void hubSend('/api/events', 'POST', {
                                        kind: 'click',
                                        siteId: citation.siteId,
                                        position: index + 1,
                                        source: 'copilot_citation',
                                      }).catch(() => {
                                        /* 埋点失败只丢一条统计，不该影响用户已经点开的跳转：不重试、不打扰。 */
                                      })
                                    }}
                                    className="inline-flex items-center gap-1 font-medium text-primary underline underline-offset-4 hover:text-primary/80 transition-colors"
                                  >
                                    <span>{citation.title}</span>
                                    <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
                                  </a>
                                ) : (
                                  <span className="font-medium">{citation.title}</span>
                                )}
                                {citation.description ? (
                                  <span className="text-muted-foreground"> · {citation.description}</span>
                                ) : null}
                              </li>
                            )
                          })}
                        </ul>
                      </div>
                    )}

                    {/*
                      把 retryable 变成动作：以前失败只有一句话，用户得自己把问题重打一遍。
                      只有携带 retryText 的消息（可重试失败 / 用户主动停止）才出这颗按钮，
                      额度用尽与未配置密钥这类「重试没用」的分支不给假出口。
                    */}
                    {m.role === 'assistant' && m.retryText && (
                      <div className="pt-2 flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleSend(m.retryText)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium border border-primary/30 bg-primary/5 text-primary hover:bg-primary/10 transition-colors"
                        >
                          <RotateCcw className="h-3 w-3" />
                          <span>重试这次提问</span>
                        </button>
                        <span className="text-[10px] text-muted-foreground truncate max-w-[10rem]" title={m.retryText}>
                          原文：{m.retryText}
                        </span>
                      </div>
                    )}

                    {/* 逐条来源：额度中途耗尽时，历史消息与最新消息的生成方式并不相同 */}
                    {m.role === 'assistant' && !m.degraded && m.model && m.model !== LOCAL_MATCH_MODEL && (
                      <p className="pt-1.5 text-[10px] text-muted-foreground">由模型 {m.model} 生成</p>
                    )}

                    {/* 智能意图：在 AI 插件工坊中打包为插件（降级兜底结果不冒充「精选」来诱导打包） */}
                    {m.role === 'assistant' && !m.degraded && (m.content.includes('http') || m.content.includes('推荐') || m.content.includes('工具') || m.content.includes('插件')) && (
                      <div className="pt-2">
                        <button
                          type="button"
                          onClick={() => {
                            setStudioPrompt(`基于上述推荐的工具生态，为我打包规划一个精选插件清单：\n${m.content.slice(0, 180)}...`)
                            setStudioOpen(true)
                          }}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-gradient-to-r from-primary/10 to-violet-500/10 hover:from-primary/20 hover:to-violet-500/20 text-primary border border-primary/20 transition-all shadow-xs"
                        >
                          <Sparkles className="h-3 w-3" />
                          <span>在 AI 插件工坊中一键打包为插件</span>
                          <ArrowRight className="h-3 w-3" />
                        </button>
                      </div>
                    )}

                    {/* 推荐追问建议 */}
                    {m.suggestions && m.suggestions.length > 0 && (
                      <div className="mt-3 pt-2.5 border-t border-border/60 space-y-1.5">
                        <p className="text-[10px] text-muted-foreground font-medium flex items-center gap-1">
                          <Wand2 className="h-2.5 w-2.5" /> 建议探索：
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {m.suggestions.map((s, sIdx) => (
                            <button
                              key={sIdx}
                              onClick={() => handleSend(s)}
                              className="text-[11px] px-2 py-0.5 rounded-md bg-background/80 hover:bg-background border border-border/60 hover:border-primary/40 text-muted-foreground hover:text-primary transition-colors"
                            >
                              {s}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {m.role === 'user' && (
                    <div className="h-7 w-7 rounded-full bg-muted border border-border flex items-center justify-center shrink-0 text-muted-foreground mt-0.5">
                      <User className="h-3.5 w-3.5" />
                    </div>
                  )}
                </div>
                )
              })
            )}

            {/*
              流式草稿气泡（AI-3）：done 之前唯一的正文出口。
              两处刻意的「比终稿少」：
                1) 不做 Markdown 链接解析——草稿里的 URL 还没过服务端的引用校验，
                   编造链接在这一秒是可点击的就是漏洞（终稿由 renderMessageContent 走 safeHref 两道闸）；
                2) 不带参考来源 / 建议追问 / 打包按钮——那些是终稿的属性，提前渲染
                   等于承诺还没兑现的东西。
            */}
            {draft && (
              <div className="flex gap-2.5 justify-start items-start">
                <div className="h-7 w-7 rounded-full bg-primary/10 border border-primary/20 flex items-center justify-center shrink-0 text-primary mt-0.5">
                  <Sparkles className="h-3.5 w-3.5" />
                </div>
                <div className="max-w-[85%] bg-muted/60 border border-border/80 rounded-2xl rounded-tl-sm px-3.5 py-2.5 text-xs leading-relaxed text-foreground shadow-sm flex flex-col gap-2">
                  {draft.reasoning && (
                    <details className="rounded-lg border border-primary/20 bg-primary/5 p-2 text-[11px] overflow-hidden" open>
                      <summary className="cursor-pointer font-medium text-primary select-none">
                        🧠 思考推演中…
                      </summary>
                      <div className="mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap font-mono text-[10px] leading-relaxed text-muted-foreground pl-2 border-l-2 border-primary/30">
                        {draft.reasoning}
                      </div>
                    </details>
                  )}
                  <p className="whitespace-pre-wrap">
                    {draft.content}
                    <span
                      className="ml-0.5 inline-block h-3 w-1 align-middle animate-pulse bg-primary/60"
                      aria-hidden="true"
                    />
                  </p>
                  <div className="flex items-center gap-2">
                    {renderStopButton()}
                    <span className="text-[10px] text-muted-foreground">
                      已输出 {draft.content.length} 字（尚未定稿）
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/*
              加载指示器：以前是一个静态转圈 + 一句固定文案，对可能跑两分钟的请求
              既看不出「在算」还是「卡死」，也没有出路。现在给秒数 + 真中断按钮。
              秒数只给肉眼（aria-hidden），读屏由下面的 role="status" 报阶段变化——
              每秒都塞进 live region 会把语音缓冲挤爆，反而什么都听不清。
              首个 token 之后让位给上面的草稿气泡：进度已经写在屏幕上，
              再挂一个转圈是重复信息，还会把「停止」按钮做成两个。
            */}
            {loading && (
              draft ? null : (
              <div className="flex gap-2.5 justify-start items-start">
                <div className="h-7 w-7 rounded-full bg-primary/10 border border-primary/20 flex items-center justify-center shrink-0 text-primary mt-0.5">
                  <Sparkles className="h-3.5 w-3.5 animate-spin" />
                </div>
                <div className="bg-muted/60 border border-border/80 rounded-2xl rounded-tl-sm px-4 py-3 text-xs text-muted-foreground flex flex-col gap-2 min-h-[3.25rem] justify-center">
                  <span>
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-primary inline-block mr-1 align-[-2px]" aria-hidden="true" />
                    {enableThinking
                      ? '正在展开深度思维链推理并检索全站知识库'
                      : '正在检索全站并组织回答'}
                    <span aria-hidden="true">
                      {elapsedMs >= 1000 ? ` · 已等待 ${Math.floor(elapsedMs / 1000)}s` : '...'}
                    </span>
                    {elapsedMs >= 10_000 ? '（深度思考可能更久，可随时停止）' : ''}
                  </span>
                  {renderStopButton()}
                </div>
              </div>
              )
            )}

            {/*
              常驻读屏播报区（WCAG 2.2 SC 4.1.3 / ARIA22）：容器必须在变化前就在 DOM 里，
              所以它不在 loading 分支内，只随阶段更新文字。
            */}
            <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
              {statusMessage}
            </div>

            <div ref={messagesEndRef} />
          </div>

          {/* 底部输入框 */}
          <div className="p-3 pb-[max(env(safe-area-inset-bottom,0px),0.75rem)] border-t border-border bg-card/50">
            <form
              onSubmit={(e) => {
                e.preventDefault()
                handleSend()
              }}
              className="relative rounded-xl border border-border-strong bg-background/80 focus-within:ring-2 focus-within:ring-primary/20 focus-within:border-primary transition-all p-1"
            >
              <textarea
                ref={inputRef}
                aria-label="输入你的问题或需求"
                aria-describedby={loading ? 'copilot-busy-hint' : undefined}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    handleSend()
                  }
                }}
                rows={2}
                placeholder={loading ? '生成中可继续改问法，上一问结束前不会发出' : '询问任何工具或需求... (Enter 发送)'}
                className="w-full resize-none bg-transparent px-3 py-2 text-base sm:text-xs text-foreground placeholder:text-muted-foreground focus:outline-none disabled:opacity-50"
              />
              {loading && (
                <p id="copilot-busy-hint" className="px-3 pb-1 text-[10px] text-muted-foreground">
                  本次回答还在生成，发送与 Enter 暂时不生效：点气泡里的「停止」可立即中断并改问法。
                </p>
              )}
              <div className="flex items-center justify-between px-2 py-1 text-[10px] text-muted-foreground border-t border-border/40">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setEnableThinking((prev) => !prev)}
                    className={`inline-flex items-center gap-1 font-medium px-1.5 py-0.5 rounded transition-colors ${
                      enableThinking
                        ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-500/10'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${enableThinking ? 'bg-emerald-500' : 'bg-muted-foreground/40'}`} />
                    <span>深度思考{enableThinking ? '已开' : '关闭'}</span>
                  </button>
                  <span className="hidden sm:inline sm:pointer-coarse:hidden">·</span>
                  <div className="hidden sm:flex sm:pointer-coarse:hidden items-center gap-1">
                    <Compass className="h-3 w-3 text-primary" />
                    <span>Cmd/Ctrl+J 唤出</span>
                  </div>
                </div>
                <Button
                  type="submit"
                  size="sm"
                  disabled={!input.trim() || loading}
                  title={loading ? '上一问仍在生成：点回答气泡里的「停止」可立即中断' : undefined}
                  className="h-6 px-2.5 rounded-lg text-[11px] gap-1 shadow-sm"
                >
                  <span>发送</span>
                  <Send className="h-2.5 w-2.5" />
                </Button>
              </div>
            </form>
          </div>
        </aside>
      </div>

      {/* AI 插件工坊模态沙箱 */}
      <AiPluginStudioModal
        open={studioOpen}
        onOpenChange={setStudioOpen}
        initialPrompt={studioPrompt}
      />
    </div>
  )
}
