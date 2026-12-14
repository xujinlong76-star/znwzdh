'use client'

import { useMemo, useState } from 'react'
import { Check, Copy, ExternalLink, Sparkles } from 'lucide-react'
import { copyText } from '@/lib/clipboard'
import { safeHref } from '@/lib/safe-url'
import { cn } from '@/lib/utils'

interface PromptTemplate {
  id: string
  badge: string
  title: string
  prompt: string
}

/**
 * 基于站点标题、分类与标签智能匹配 2–3 条开箱即用实战指令（纯本地模板，无虚假承诺）。
 * 仅在 AI / 写作 / 编程 / 科研 / 办公效率类工具上渲染，普通新闻/政务/购物站不强行展示。
 */
export function selectSitePromptTemplates(input: {
  title: string
  categoryTitle?: string | null
  tags?: string[]
  description?: string | null
}): PromptTemplate[] {
  const hay = `${input.title} ${input.categoryTitle ?? ''} ${(input.tags ?? []).join(' ')} ${input.description ?? ''}`.toLowerCase()

  const isAiOrOffice =
    /(ai|大模型|智能体|agent|写作|长文|文档|pdf|笔记|总结|研报|学术|论文|编程|代码|ide|ppt|办公|效率|搜索|翻译|生图|绘画|设计|视频)/.test(
      hay,
    )
  if (!isAiOrOffice) return []

  if (/(长文|写作|文档|pdf|学术|论文|研报|阅读|总结|办公|笔记|知识库)/.test(hay)) {
    return [
      {
        id: 'longdoc-summary',
        badge: '长文精读',
        title: '三段式研报 / PDF 结构化拆解',
        prompt:
          '请基于我上传的文档输出三部分：① 300字核心结论（标出关键数据与页码来源）；② 5条可落地行动建议；③ 潜在争议点或需要进一步核实的数据清单。',
      },
      {
        id: 'table-extract',
        badge: '数据提取',
        title: '长文档核心指标转 Markdown 对比表',
        prompt:
          '请从全文中提取所有涉及时间、金额、增长率与竞品对比的事实数据，按「指标维度 / 数值 / 原文依据」整理成 Markdown 表格，未提及项标注“原文未说明”。',
      },
      {
        id: 'outline-draft',
        badge: '高效成稿',
        title: '职场 / 学术长文大纲与分段扩写',
        prompt:
          '请围绕「[填写你的主题]」先给出一份逻辑严密的三级提纲（含每节核心论点与预计字数），确认后再按“结论先行 + 案例佐证 + 数据支撑”的风格逐节撰写。',
      },
    ]
  }

  if (/(编程|代码|ide|开发|agent|智能体|调试|框架|sdk|github)/.test(hay)) {
    return [
      {
        id: 'code-review',
        badge: '代码体检',
        title: '边界条件与并发隐患排查',
        prompt:
          '请作为资深架构师审查以下代码：重点指出空值边界、并发竞态、性能热点与安全隐患，按 P0/P1/P2 分级给出最小改动修复 Diff。',
      },
      {
        id: 'arch-compare',
        badge: '技术选型',
        title: '架构方案利弊与迁移路径评估',
        prompt:
          '请对比「[方案A]」与「[方案B]」在团队维护成本、冷启动性能、长期扩展性与踩坑风险上的差异，给出 2 周内可落地的最小验证步骤。',
      },
    ]
  }

  if (/(生图|绘画|设计|ui|海报|视频|剪辑|音频|多模态)/.test(hay)) {
    return [
      {
        id: 'visual-brief',
        badge: '出图指令',
        title: '高质感商业视觉提示词结构',
        prompt:
          '主体：[描述核心对象与动作]；构图：极简三分法、留白充足；光影：柔和漫射自然光 + 轻微边缘轮廓光；风格：现代工业设计杂志摄影，高细节、无多余文字水印，16:9。',
      },
      {
        id: 'storyboard',
        badge: '分镜脚本',
        title: '60 秒产品演示短视频分镜',
        prompt:
          '请为「[你的产品/主题]」写一份 60 秒短视频分镜脚本，按「秒数 / 画面描述 / 旁白文案 / 字幕关键词」四列输出，前 3 秒必须用痛点反问抓住注意力。',
      },
    ]
  }

  return [
    {
      id: 'general-workflow',
      badge: '效率起手式',
      title: '拆解复杂任务为可执行清单',
      prompt:
        '请帮我把「[填写目标]」拆解为 5 个可验证的里程碑步骤，为每一步列出核心产出物、预计耗时与最容易踩的 1 个坑。',
    },
    {
      id: 'general-research',
      badge: '深度调研',
      title: '联网多源对比与事实核查',
      prompt:
        '请围绕「[填写问题]」汇总主流方案的真实优缺点与收费门槛，用表格横向对比，并在每条关键结论后注明参考来源。',
    },
  ]
}

export function SitePromptTemplates({
  siteTitle,
  siteUrl,
  categoryTitle,
  tags,
  description,
  externalRel,
}: {
  siteTitle: string
  siteUrl: string
  categoryTitle?: string | null
  tags?: string[]
  description?: string | null
  externalRel: string
}) {
  const templates = useMemo(
    () =>
      selectSitePromptTemplates({
        title: siteTitle,
        categoryTitle,
        tags,
        description,
      }),
    [siteTitle, categoryTitle, tags, description],
  )
  const [copiedId, setCopiedId] = useState<string | null>(null)

  if (templates.length === 0) return null

  const handleCopy = async (tpl: PromptTemplate, openAfter: boolean) => {
    const res = await copyText(tpl.prompt)
    if (res.ok) {
      setCopiedId(tpl.id)
      window.setTimeout(() => setCopiedId((prev) => (prev === tpl.id ? null : prev)), 2000)
    }
    if (openAfter) {
      const target = safeHref(siteUrl)
      if (target) {
        window.open(target, '_blank', externalRel.includes('noreferrer') ? 'noopener,noreferrer' : 'noopener')
      }
    }
  }

  return (
    <section
      aria-labelledby="site-prompt-templates-heading"
      data-testid="site-prompt-templates"
      className="rounded-2xl border border-border/70 bg-card/70 p-4 sm:p-5 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-scene-ai/10 text-scene-ai-foreground">
            <Sparkles className="w-3.5 h-3.5" aria-hidden />
          </span>
          <h2 id="site-prompt-templates-heading" className="text-sm font-bold text-foreground">
            开箱即用实战 Prompt（复制即用）
          </h2>
        </div>
        <span className="text-[11px] text-muted-foreground">
          一键复制指令并直达「{siteTitle}」开始干活
        </span>
      </div>

      <div className={cn('grid grid-cols-1 gap-3', templates.length >= 3 ? 'md:grid-cols-3' : 'md:grid-cols-2')}>
        {templates.map((tpl) => {
          const isCopied = copiedId === tpl.id
          return (
            <div
              key={tpl.id}
              className="flex flex-col justify-between rounded-xl border border-border/60 bg-background/70 p-3.5 space-y-3 hover:border-primary/35 transition-colors"
            >
              <div className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <span className="rounded-md bg-scene-ai/10 px-1.5 py-0.5 text-[10px] font-semibold text-scene-ai-foreground">
                    {tpl.badge}
                  </span>
                  <h3 className="text-xs font-semibold text-foreground truncate" title={tpl.title}>
                    {tpl.title}
                  </h3>
                </div>
                <p className="text-[11px] leading-relaxed text-muted-foreground line-clamp-3">
                  {tpl.prompt}
                </p>
              </div>

              <div className="flex items-center gap-1.5 pt-1 border-t border-border/40">
                <button
                  type="button"
                  onClick={() => void handleCopy(tpl, false)}
                  className="inline-flex h-7 items-center gap-1 rounded-lg border border-border bg-background px-2.5 text-[11px] font-medium text-foreground hover:bg-muted transition-colors cursor-pointer"
                >
                  {isCopied ? (
                    <>
                      <Check className="w-3 h-3 text-success-foreground" />
                      <span>已复制</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3 text-muted-foreground" />
                      <span>复制指令</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopy(tpl, true)}
                  className="ml-auto inline-flex h-7 items-center gap-1 rounded-lg bg-primary/10 px-2.5 text-[11px] font-medium text-primary hover:bg-primary/20 transition-colors cursor-pointer"
                >
                  <span>复制并直达</span>
                  <ExternalLink className="w-3 h-3" />
                </button>
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}
