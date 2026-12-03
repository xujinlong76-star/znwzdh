'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/registry/new-york/ui/dialog'
import { Button } from '@/registry/new-york/ui/button'
import { ClipboardList } from 'lucide-react'
import {
  QUIZ_MAX_Q3_SELECTIONS,
  QUIZ_RULES,
  buildQuizResult,
  quizResultHref,
  type QuizAnswers,
  type QuizQ1Answer,
  type QuizQ2Answer,
  type QuizQ3Answer,
  type QuizResult,
} from '@/lib/find-site-quiz'
import {
  QUIZ_EBOOK_NOTE,
  QUIZ_NEXT,
  QUIZ_Q1_OPTION_LABEL,
  QUIZ_Q1_TITLE,
  QUIZ_Q2_TITLE,
  QUIZ_Q3_MAX_HINT,
  QUIZ_Q3_TITLE,
  QUIZ_SKIP,
  QUIZ_VIEW_RESULTS,
} from '@/lib/find-site-quiz-copy'

/**
 * P20 找站问卷 v1（W5）：3 题弹窗，Radix Dialog，命令面板懒加载。
 *
 * 约束（规约 + W1 计划 §2）：
 * - 答案只存浏览器内存（useState），不写 localStorage、不发任何请求（零 fetch）；
 * - 每题必有“跳过”按钮；未选点“下一步”亦视为跳过；
 * - 关闭（×）= 放弃，不记答案、不弹挽留；
 * - 完成即跳 /search，不留第 4 屏；不做首页弹窗、不做默认推荐、不打分、不排序。
 *
 * 逻辑与文案全部 import 自 W4 的 lib/find-site-quiz.ts / find-site-quiz-copy.ts
 * 与规则表（Q2/Q3 选项取自 QUIZ_RULES，不在本文件手写词表）。
 * 不得 import comparison.ts（winner/verdict/bestFor 禁复用，见 W3 审计 §4）。
 */

export interface FindSiteQuizDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 默认行为：关闭弹窗并跳到 quizResultHref(result)；传了则由调用方接管。 */
  onComplete?: (result: QuizResult) => void
}

export function FindSiteQuizDialog({ open, onOpenChange, onComplete }: FindSiteQuizDialogProps) {
  const router = useRouter()
  const [step, setStep] = useState(0)
  const [q1, setQ1] = useState<QuizQ1Answer>('free-novel')
  const [q2, setQ2] = useState<QuizQ2Answer>([])
  const [q3, setQ3] = useState<QuizQ3Answer>([])

  // 重开即全新一轮：上次的答案不保留（关闭 = 放弃）。
  useEffect(() => {
    if (open) {
      setStep(0)
      setQ1('free-novel')
      setQ2([])
      setQ3([])
    }
  }, [open ])

  const toggleQ2 = (id: string) =>
    setQ2((prev) => (prev.includes(id) ? prev.filter((v) => v !== id) : [...prev, id]))
  const toggleQ3 = (id: string) =>
    setQ3((prev) =>
      prev.includes(id)
        ? prev.filter((v) => v !== id)
        : prev.length >= QUIZ_MAX_Q3_SELECTIONS
          ? prev
          : [...prev, id],
    )

  /** 未选点下一步亦视为跳过：直接进下一步，不留空值以外的痕迹。 */
  const goNext = () => {
    if (step < 2) setStep(step + 1)
    else finish({ q1, q2, q3 })
  }
  /**
   * 跳过按钮：先把本题答案清为空，再进下一步（与空选点下一步同义）。
   * 注意：最后一步跳过时直接把清空后的答案传给 finish，不能先 setState 再读
   * state（setState 尚未生效，finish 会读到清空前的旧答案）。
   */
  const skipStep = () => {
    if (step === 0) setQ1(null)
    if (step === 1) setQ2([])
    if (step === 2) setQ3([])
    if (step < 2) {
      setStep(step + 1)
    } else {
      finish({ q1, q2, q3: [] })
    }
  }
  const finish = (answers: QuizAnswers) => {
    const result = buildQuizResult(answers)
    if (onComplete) {
      onComplete(result)
      return
    }
    onOpenChange(false)
    // 客户端路由跳转（W1 计划 §2.2 默认行为）；不用 window.location.assign，
    // 否则 url-hygiene 守卫会把 quizResultHref 当成未过安全闸的外部地址拦下。
    router.push(quizResultHref(result))
  }

  const isLast = step === 2
  const q3Full = q3.length >= QUIZ_MAX_Q3_SELECTIONS
  const chipClass = (selected: boolean) =>
    `rounded-full border px-3 py-1.5 text-sm transition-colors ${
      selected
        ? 'border-primary bg-primary/10 text-primary'
        : 'border-border bg-background hover:bg-accent/50'
    }`

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[calc(100%-2rem)] sm:max-w-md max-h-[85dvh] overflow-y-auto p-4 sm:p-6">
        <DialogHeader className="pr-8 sm:pr-6">
          <DialogTitle className="flex items-center gap-2 text-base">
            <ClipboardList className="w-5 h-5 text-amber-500" />
            <span>找站问卷</span>
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            答 3 道题，按规则筛出免费小说站。答案只留在当前页面，不上传、不保存。
          </DialogDescription>
        </DialogHeader>

        <p className="text-xs text-muted-foreground">第 {step + 1}/3 题</p>

        {step === 0 && (
          <div className="space-y-3">
            <p className="text-sm font-medium">{QUIZ_Q1_TITLE}</p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                aria-pressed={q1 === 'free-novel'}
                onClick={() => setQ1((prev) => (prev === 'free-novel' ? null : 'free-novel'))}
                className={chipClass(q1 === 'free-novel')}
              >
                {QUIZ_Q1_OPTION_LABEL}
              </button>
            </div>
          </div>
        )}

        {step === 1 && (
          <div className="space-y-3">
            <p className="text-sm font-medium">{QUIZ_Q2_TITLE}</p>
            <div className="flex flex-wrap gap-2">
              {QUIZ_RULES.q2Options.map((opt) => {
                const selected = q2.includes(opt.id)
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => toggleQ2(opt.id)}
                    className={chipClass(selected)}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </div>
            <p className="text-xs text-muted-foreground">{QUIZ_EBOOK_NOTE}</p>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-3">
            <p className="text-sm font-medium">{QUIZ_Q3_TITLE}</p>
            <div className="flex flex-wrap gap-2">
              {QUIZ_RULES.q3Options.map((opt) => {
                const selected = q3.includes(opt.id)
                const disabled = !selected && q3Full
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={selected}
                    disabled={disabled}
                    onClick={() => toggleQ3(opt.id)}
                    className={`${chipClass(selected)} ${disabled ? 'cursor-not-allowed opacity-40' : ''}`}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </div>
            {q3Full && <p className="text-xs text-muted-foreground">{QUIZ_Q3_MAX_HINT}</p>}
          </div>
        )}

        <div className="flex items-center justify-between gap-2 pt-1">
          <Button type="button" variant="outline" onClick={skipStep}>
            {QUIZ_SKIP}
          </Button>
          <Button type="button" onClick={goNext}>
            {isLast ? QUIZ_VIEW_RESULTS : QUIZ_NEXT}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
