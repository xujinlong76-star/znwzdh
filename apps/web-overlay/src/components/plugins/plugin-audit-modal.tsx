'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react'
import {
  fetchPluginAudit,
  type HubPluginAuditReport,
  type HubPluginItem,
} from '@/lib/navhub-api'
import { AuditDimensionTile } from '@/components/plugins/audit-dimension-tile'
import { pluginDetailHref } from '@/lib/plugins/detail-href'

export interface PluginAuditModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  plugin: HubPluginItem
}

const LEVEL_BADGE: Record<
  HubPluginAuditReport['level'],
  { label: string; className: string }
> = {
  safe: {
    label: '安全准入 (SAFE)',
    className: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  },
  low_risk: {
    label: '低风险 (LOW RISK)',
    className: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
  },
  medium_risk: {
    label: '中风险 (MEDIUM)',
    className: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
  },
  high_risk: {
    label: '高风险 (HIGH RISK)',
    className: 'bg-destructive/15 text-destructive-text border-destructive/30',
  },
}

const BASIS_LABEL: Record<NonNullable<HubPluginAuditReport['scoreBasis']>, string> = {
  full: '四维全量审理（静态 + 探活 + 模型合规/相关性）',
  static_plus_probe: '静态安全 + 外链探活（AI 审理缺席）',
  static_only: '仅静态清单检查（未执行探活与 AI 审理）',
}

const SKIP_REASON: Record<Exclude<NonNullable<HubPluginAuditReport['reviewSkipped']>, null>, string> = {
  quota: '今日 AI 审理配额已耗尽，仅展示了确定性静态检查结果',
  unconfigured: '服务端尚未配置 AI 审理模型，仅展示了静态检查结果',
  error: 'AI 审理服务调用失败，已跳过模型维度，绝不伪造分数',
  not_audited: '该插件尚未触发 AI 审理流水线，下方仅反映当前静态扫描口径',
}

export function PluginAuditModal({ open, onOpenChange, plugin }: PluginAuditModalProps) {
  const [report, setReport] = useState<HubPluginAuditReport | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const loadReport = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetchPluginAudit(plugin.slug)
      if (!res?.ok || !res.report) {
        throw new Error('未获取到有效审计报告')
      }
      setReport(res.report)
    } catch (err) {
      setReport(null)
      setError(err instanceof Error ? err.message : '审计报告加载失败，请稍后重试')
    } finally {
      setLoading(false)
    }
  }, [plugin.slug])

  useEffect(() => {
    if (!open) return
    void loadReport()
  }, [open, loadReport])

  if (!plugin.aiAudit && !open) return null

  const levelMeta = report ? LEVEL_BADGE[report.level] ?? LEVEL_BADGE.low_risk : null

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-lg max-h-[85vh] overflow-y-auto p-4 sm:p-5 glass-surface border-border/80 shadow-2xl rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <DialogHeader className="space-y-1 pb-2 border-b border-border/50">
          <div className="flex items-center gap-2">
            <div className="p-2 rounded-xl bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
              {report?.level === 'high_risk' ? (
                <ShieldAlert className="w-5 h-5 text-destructive-text" />
              ) : (
                <ShieldCheck className="w-5 h-5" />
              )}
            </div>
            <div>
              <DialogTitle className="text-base font-bold">插件实时安全与合规审计报告</DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground">
                插件「{plugin.name}」的确定性静态检查与审理维度明细
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="py-2 space-y-3">
          {loading && (
            <div className="py-8 flex flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="w-5 h-5 animate-spin text-primary" />
              <span>正在拉取实时审计报告…</span>
            </div>
          )}

          {!loading && error && (
            <div
              role="alert"
              className="p-4 rounded-xl border border-destructive/30 bg-destructive/5 space-y-2.5 text-xs"
            >
              <div className="flex items-start gap-2 text-destructive-text font-medium">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>审计报告加载失败：{error}</span>
              </div>
              <p className="text-[11px] text-muted-foreground">
                未能从服务端验证各检查维度，界面不会显示缺省评分。
              </p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void loadReport()}
                className="h-7 text-xs gap-1"
              >
                <RefreshCw className="w-3 h-3" />
                重新加载
              </Button>
            </div>
          )}

          {!loading && !error && report && (
            <>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-3 rounded-xl bg-muted/40 border border-border/60">
                <div>
                  <div className="text-xs font-medium text-muted-foreground flex flex-wrap items-center gap-1.5">
                    <span>实时评分</span>
                    <Badge variant="outline" className="text-[10px] font-mono">
                      v{plugin.version}
                    </Badge>
                  </div>
                  <div className="text-2xl font-black text-foreground mt-0.5 font-mono">
                    {report.score} <span className="text-xs font-normal text-muted-foreground">/ 100 分</span>
                  </div>
                </div>
                {levelMeta && (
                  <Badge variant="outline" className={`text-xs font-semibold px-2.5 py-1 self-start sm:self-auto ${levelMeta.className}`}>
                    {levelMeta.label}
                  </Badge>
                )}
              </div>

              {report.scoreBasis && (
                <div className="text-[11px] px-2.5 py-1.5 rounded-lg bg-muted/30 border border-border/50 text-muted-foreground">
                  评分依据：{BASIS_LABEL[report.scoreBasis]}
                </div>
              )}

              {report.reviewSkipped && (
                <div className="flex items-start gap-2 p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/25 text-[11px] text-amber-800 dark:text-amber-200">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>{SKIP_REASON[report.reviewSkipped]}</span>
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <AuditDimensionTile label="静态安全 (30%)" value={report.dimensionScores?.security} />
                <AuditDimensionTile label="外链探活 (25%)" value={report.dimensionScores?.availability} />
                <AuditDimensionTile label="AI 合规 (25%)" value={report.dimensionScores?.compliance} />
                <AuditDimensionTile label="语义相关 (20%)" value={report.dimensionScores?.relevance} />
              </div>

              {report.checks && report.checks.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-muted-foreground">检查项明细</div>
                  <div className="space-y-1.5">
                    {report.checks.map((c, idx) => (
                      <div
                        key={idx}
                        className="flex items-start gap-2 p-2 rounded-lg bg-card border border-border/50 text-xs"
                      >
                        {c.skipped ? (
                          <AlertCircle className="w-3.5 h-3.5 text-muted-foreground shrink-0 mt-0.5" />
                        ) : c.passed ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                        ) : (
                          <XCircle className="w-3.5 h-3.5 text-destructive-text shrink-0 mt-0.5" />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="font-medium text-foreground">
                            {c.name}
                            {c.skipped ? '（未执行）' : ''}
                          </div>
                          <div className="text-[11px] text-muted-foreground leading-relaxed">{c.detail}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {report.aiRationale && (
                <div className="p-2.5 rounded-lg bg-muted/30 border border-border/50 text-[11px] text-muted-foreground leading-relaxed">
                  {report.aiRationale}
                </div>
              )}

              <div className="text-[11px] text-muted-foreground flex flex-wrap gap-2 items-center justify-between pt-1 font-mono">
                <span>报告时间：{new Date(report.auditedAt).toLocaleString()}</span>
                <span>
                  {report.llmReviewed && report.model
                    ? `审理模型：${report.model}`
                    : report.verifiedAuthor
                      ? '官方已认证作者'
                      : '社区提交清单'}
                </span>
              </div>
            </>
          )}

          <div className="pt-2 flex flex-col sm:flex-row justify-end gap-2">
            <Link
              href={pluginDetailHref(plugin.slug, plugin.status)}
              className="w-full sm:w-auto justify-center inline-flex items-center gap-1 px-3 py-1.5 text-xs rounded-lg bg-primary text-primary-foreground font-medium hover:opacity-90 transition-all"
              onClick={() => onOpenChange(false)}
            >
              <span>查看插件详情</span>
              <ExternalLink className="w-3 h-3" />
            </Link>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
