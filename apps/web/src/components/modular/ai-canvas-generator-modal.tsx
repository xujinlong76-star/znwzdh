'use client'

import React, { useState } from 'react'
import { X, Sparkles, Wand2, Loader2, Check, Layers, Info } from 'lucide-react'
import { Button } from '@/registry/new-york/ui/button'
import { useOverlayBehavior } from '@/components/ui/overlay'
import { generateAiCanvas, type HubAiCanvasGenerateResult } from '@/lib/navhub-api/ai';
import { getIdentity } from '@/lib/identity'
import { WIDGET_REGISTRY } from '@/lib/modular/registry'
import type { ModularPageLayout } from '@/types/modular'

interface AiCanvasGeneratorModalProps {
  isOpen: boolean
  onClose: () => void
  onApplyLayout: (layout: ModularPageLayout, mode: 'replace' | 'new-board') => void
  availableCategories?: string[]
}

const PRESET_PROMPTS = [
  {
    tag: '全栈开发',
    title: '全栈工程师工作站',
    prompt: '为全栈开发者规划一个看板：包含技术全网搜索、常用工具收藏底座、GitHub代码贡献热力图、随手便签与热门趋势。',
  },
  {
    tag: 'SRE运维',
    title: 'SRE 与云原生监控屏',
    prompt: '规划一个针对系统运维与SRE工程师的仪表盘：包含站点指标、即时快捷小工具、RSS运维资讯与核心监控控制台。',
  },
  {
    tag: 'AI 研究',
    title: 'AI 极客与论文研究室',
    prompt: '专为人工智能研究员设计：包含学术模型搜索、精选AI工具导航、技术雷达与深度笔记便签。',
  },
  {
    tag: '极简日常',
    title: '极简专注生产力',
    prompt: '极简风格日常工作台：包含翻页时钟、当地实时天气、常用高频书签底座与每日轻量待办。',
  },
]

/**
 * AI 生成工作台弹窗：一句话描述让 AI 规划工作台布局，可替换当前看板或新建看板。
 * @param isOpen 是否打开
 * @param onClose 关闭回调
 * @param onApplyLayout 应用布局回调
 * @param availableCategories 可用分类
 * @returns AI 生成工作台弹窗；未打开时返回 null
 */
export function AiCanvasGeneratorModal({
  isOpen,
  onClose,
  onApplyLayout,
  availableCategories,
}: AiCanvasGeneratorModalProps) {
  const { containerProps, scrim } = useOverlayBehavior({
    open: isOpen,
    onClose,
    // 名称指向可见标题：没有它，读屏进入这个弹窗时只知道「有个对话框」
    ariaLabelledBy: 'navhub-ai-canvas-modal-title',
  })
  const [prompt, setPrompt] = useState(PRESET_PROMPTS[0].prompt)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<HubAiCanvasGenerateResult | null>(null)

  if (!isOpen) return null

  // 调用 AI 生成工作台布局：空提示或生成中不重复提交
  async function handleGenerate() {
    if (!prompt.trim() || loading) return
    setLoading(true)
    setError(null)
    setResult(null)

    try {
      const res = await generateAiCanvas(getIdentity(), prompt.trim(), availableCategories)
      setResult(res)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'AI 规划工作台失败，请确认模型配置或网络连接')
    } finally {
      setLoading(false)
    }
  }

  // 应用 AI 生成的布局：替换当前看板或新建看板，随后关闭弹窗
  function handleApply(mode: 'replace' | 'new-board') {
    if (!result?.layout) return
    onApplyLayout(result.layout, mode)
    onClose()
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      {scrim}
      <div
        {...containerProps}
        className="relative w-full max-w-2xl bg-background border border-border/80 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[88dvh] outline-none"
      >
        {/* 顶部标题栏 */}
        <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 sm:py-4 border-b border-border/50 bg-muted/20">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-purple-500/10 border border-purple-500/20 flex items-center justify-center text-purple-700 dark:text-purple-400 shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="navhub-ai-canvas-modal-title" className="text-sm sm:text-base font-bold text-foreground truncate">一句话 AI 生成工作台</h2>
                <span className="text-[10px] sm:text-[11px] font-mono px-2 py-0.5 rounded-full bg-purple-500/10 text-purple-700 dark:text-purple-400 border border-purple-500/20 shrink-0">
                  AI 智能规划
                </span>
              </div>
              <p className="text-xs text-muted-foreground truncate sm:whitespace-normal">输入工作场景或需求，由大模型为您量身编排 12 栅格微组件组合</p>
            </div>
          </div>
          <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full shrink-0" aria-label="关闭" title="关闭" onClick={onClose}>
            <X className="w-4 h-4" />
          </Button>
        </div>

        {/* 内容区 */}
        <div className="p-4 sm:p-6 space-y-4 overflow-y-auto">
          {/* 预设情境快捷选择 */}
          <div className="space-y-1.5">
            <span className="text-xs font-semibold text-muted-foreground">情境灵感推荐：</span>
            <div className="flex items-center gap-1.5 flex-wrap">
              {PRESET_PROMPTS.map((p) => (
                <button
                  key={p.tag}
                  type="button"
                  onClick={() => setPrompt(p.prompt)}
                  className={`text-xs px-2.5 py-1 rounded-lg border transition-all ${
                    prompt === p.prompt
                      ? 'border-purple-500 bg-purple-500/10 text-purple-700 dark:text-purple-300 font-medium'
                      : 'border-border/70 bg-card/60 hover:bg-card text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {p.tag}
                </button>
              ))}
            </div>
          </div>

          {/* 需求描述输入框 */}
          <div className="space-y-1.5">
            <label htmlFor="ai-canvas-prompt" className="text-xs font-semibold text-foreground">
              请描述您期望的工作台目标或角色：
            </label>
            <textarea
              id="ai-canvas-prompt"
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="例如：我是一名独立出海开发者，需要包含跨国搜索、外汇时钟、GitHub热力图与便签..."
              className="w-full text-base sm:text-xs p-3 rounded-xl border border-border bg-background/50 focus:bg-background focus:ring-1 focus:ring-purple-500 outline-none resize-none transition-all leading-relaxed"
            />
          </div>

          {/* 生成动作 */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Info className="w-3.5 h-3.5 text-purple-500 shrink-0" />
              <span>智能根据 12 栅格排版规律合理分配组件尺寸与位置</span>
            </div>
            <Button
              type="button"
              disabled={loading || !prompt.trim()}
              onClick={() => void handleGenerate()}
              className="bg-purple-600 hover:bg-purple-700 text-white rounded-xl text-xs h-8 px-4 gap-1.5 shadow-xs w-full sm:w-auto shrink-0"
            >
              {loading ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>正在深度规划布局…</span>
                </>
              ) : (
                <>
                  <Wand2 className="w-3.5 h-3.5" />
                  <span>立即生成工作台</span>
                </>
              )}
            </Button>
          </div>

          {/* 错误提示 */}
          {error && (
            <div className="p-3 rounded-xl border border-red-500/20 bg-red-500/10 text-red-700 dark:text-red-400 text-xs">
              {error}
            </div>
          )}

          {/* 生成结果展示卡片 */}
          {result && (
            <div className="rounded-xl border border-purple-500/30 bg-purple-500/5 p-4 space-y-3.5 animate-in fade-in slide-in-from-bottom-2 duration-300">
              <div className="flex items-start justify-between gap-3 border-b border-border/40 pb-3">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-sm text-foreground">{result.layout.title}</span>
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-purple-500/15 text-purple-600 dark:text-purple-300">
                      {result.fallbackUsed
                        ? `系统保底 ${result.layout.widgets.length} 张卡 · ${result.latencyMs}ms`
                        : `${result.layout.widgets.length} 个规划组件 · ${result.latencyMs}ms`}
                    </span>
                  </div>
                  {result.layout.description && (
                    <p className="text-xs text-muted-foreground">{result.layout.description}</p>
                  )}
                </div>
              </div>

              {result.layout.rationale && (
                <div className="p-2.5 rounded-lg bg-background/60 border border-border/50 text-xs text-muted-foreground leading-relaxed">
                  <span className="font-semibold text-foreground">💡 规划思路：</span>
                  {result.layout.rationale}
                </div>
              )}

              {/* 模型规划了本站不认识的模块：明说被丢弃的类型，而不是让卡片凭空少掉 */}
              {result.droppedTypes && result.droppedTypes.length > 0 && (
                <div className="p-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 text-xs text-amber-700 dark:text-amber-400 leading-relaxed">
                  <span className="font-semibold">其中 {result.droppedTypes.length} 类模块本站没有对应卡片，已跳过：</span>
                  <span className="font-mono ml-1">{result.droppedTypes.join('、')}</span>
                  <span className="block mt-1 text-muted-foreground">让它改用现有模块重新规划一次，即可补齐这部分排版。</span>
                </div>
              )}

              {/* 保底布局：一张合法卡都没拿到，这是系统兜底而不是模型规划的结果 */}
              {result.fallbackUsed && (
                <div role="alert" className="p-2.5 rounded-lg border border-destructive/40 bg-destructive/15 text-xs text-destructive-text leading-relaxed">
                  <span className="font-semibold">保底布局：未按原规划生成。</span>
                  <span className="block mt-1 text-muted-foreground">
                    这次没有拿到任何可用模块（见下方原因），下面是系统给的通用三件套。可以直接用，也可以重新规划一次。
                  </span>
                </div>
              )}

              {/* 逐条改动台账：跨度夹紧、配置回退、字段丢弃都记在这里，不许静默发生 */}
              {result.canvasIssues && result.canvasIssues.length > 0 && (
                <details className="rounded-lg border border-border/50 bg-background/60 text-xs">
                  <summary className="cursor-pointer px-2.5 py-2 text-muted-foreground">
                    校验改动了 {result.canvasIssueTotal ?? result.canvasIssues.length} 处
                    {result.canvasIssueTotal && result.canvasIssueTotal > result.canvasIssues.length
                      ? `（仅列出前 ${result.canvasIssues.length} 处）`
                      : ''}
                  </summary>
                  <ul className="px-4 pb-2.5 space-y-1 list-disc">
                    {result.canvasIssues.map((issue, i) => (
                      <li key={`${issue.index}-${issue.key}-${i}`}>
                        <span className="font-mono text-[10px] text-muted-foreground mr-1">#{issue.index + 1} {issue.type}</span>
                        {issue.message}
                      </li>
                    ))}
                  </ul>
                </details>
              )}

              {/* 组件矩阵预览 */}
              <div className="space-y-2">
                <span className="text-xs font-semibold text-foreground">包含组件清单：</span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {result.layout.widgets.map((w, idx) => {
                    const reg = WIDGET_REGISTRY[w.type]
                    return (
                      <div
                        key={w.id || idx}
                        className="p-2.5 rounded-lg border border-border/60 bg-background/80 flex items-center justify-between text-xs"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="w-5 h-5 rounded-md bg-purple-500/10 text-purple-700 dark:text-purple-300 flex items-center justify-center text-[10px] font-mono">
                            #{idx + 1}
                          </span>
                          <div className="truncate">
                            <span className="font-medium text-foreground">{w.customTitle || reg?.title || w.type}</span>
                            <span className="text-muted-foreground text-[10px] ml-1.5 font-mono">
                              ({reg?.title || w.type})
                            </span>
                          </div>
                        </div>
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-muted text-muted-foreground whitespace-nowrap">
                          宽 {w.colSpan}/12 · 高 {w.rowSpan}
                        </span>
                      </div>
                    )
                  })}
                </div>
              </div>

              {/* 应用操作按钮组 */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-2 pt-2 border-t border-border/40">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="rounded-xl text-xs h-8 px-3 gap-1 w-full sm:w-auto"
                  onClick={() => handleApply('new-board')}
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>添加为新看板标签</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  className="bg-primary hover:bg-primary/90 text-primary-foreground rounded-xl text-xs h-8 px-3 gap-1 shadow-xs w-full sm:w-auto"
                  onClick={() => handleApply('replace')}
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>覆盖当前看板</span>
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
