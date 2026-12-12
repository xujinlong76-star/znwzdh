'use client'

/** AI 深度自愈与平替推荐区（全程无弹窗自动化）。由 plugin-url-health-panel.tsx 拆分。 */

import {
  AlertTriangle,
  ArrowRightLeft,
  Check,
  CheckCircle2,
  ExternalLink,
  History,
  Loader2,
  Sparkles,
  Zap,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  SitePackListItem,
  AiHealResult,
  REASON_LABELS,
  AUTO_APPLY_REASON_LABELS,
  CANDIDATE_GRADE_META,
} from './types'
import { safeHref } from '@/lib/safe-url'
import { CopyButton, LatencyBadge } from './pack-row-parts'

export function PackAiHeal({
  pack,
  brokenCount,
  suspiciousCount,
  aiHeal,
  isAiLoading,
  isFixing,
  onRunAiHeal,
  onRunAutoHealPack,
  onExecuteReplacement,
  onExecuteBatchReplacement,
}: {
  pack: SitePackListItem
  brokenCount: number
  suspiciousCount: number
  aiHeal?: AiHealResult
  isAiLoading: boolean
  isFixing: boolean
  onRunAiHeal: (slug: string) => void
  onRunAutoHealPack: (slug: string) => void
  onExecuteReplacement: (slug: string, oldUrl: string, newUrl: string, newTitle: string) => void
  onExecuteBatchReplacement: (slug: string, replacements: Array<{ oldUrl: string; newUrl: string; newTitle: string }>) => void
}) {
          const usedPreviewUrls = new Set<string>()
          const isAllResolved = Boolean(
            aiHeal?.diagnoses &&
              aiHeal.diagnoses.length > 0 &&
              aiHeal.diagnoses.every((d) => d.resolved),
          )
          const topReplacements = aiHeal?.diagnoses
            ? aiHeal.diagnoses
                .filter((d) => !d.resolved && d.suggestedReplacements && d.suggestedReplacements.length > 0)
                .map((d) => {
                  const top =
                    d.suggestedReplacements.find((r) => !usedPreviewUrls.has(r.url.trim().toLowerCase())) ||
                    d.suggestedReplacements[0]
                  usedPreviewUrls.add(top.url.trim().toLowerCase())
                  return {
                    oldUrl: d.url,
                    newUrl: top.url,
                    newTitle: top.title,
                    reason: top.reason,
                    tag: top.tag,
                    qualityScore: top.qualityScore,
                    verified: top.verified,
                    latencyMs: top.latencyMs,
                  }
                })
            : []

          return (
            <div className="rounded-lg border border-primary/20 bg-primary/5 p-3.5 space-y-3">
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="font-semibold text-primary flex items-center gap-1.5">
                    <Sparkles className="h-4 w-4" />
                    L3 后端 AI 模型平替与时光机自愈引擎
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    结合大模型深度推理、7大垂类权威标杆站点库与 200 OK 实时探活，一键全自动采纳所有最优平替并持久化更新清单。
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {isAllResolved ? (
                    <Button
                      size="sm"
                      disabled
                      className="h-8 bg-emerald-600/80 text-white shadow-sm font-medium cursor-default"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5 mr-1" />
                      <span>全部受损站点已自愈完毕</span>
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      className="h-8 bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm font-medium"
                      disabled={
                        isFixing ||
                        isAiLoading ||
                        (brokenCount === 0 && suspiciousCount === 0 && topReplacements.length === 0)
                      }
                      onClick={() => {
                        if (topReplacements.length > 0) {
                          void onExecuteBatchReplacement(
                            pack.slug,
                            topReplacements.map((i) => ({
                              oldUrl: i.oldUrl,
                              newUrl: i.newUrl,
                              newTitle: i.newTitle,
                            })),
                          )
                        } else {
                          void onRunAutoHealPack(pack.slug)
                        }
                      }}
                    >
                      {isFixing || isAiLoading ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin mr-1 text-emerald-100" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5 mr-1 text-emerald-100" />
                      )}
                      <span>
                        {topReplacements.length > 0
                          ? `傻瓜式一键采纳所有最优平替 (${topReplacements.length})`
                          : '傻瓜式一键全自动平替自愈'}
                      </span>
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 border-primary/30 text-primary hover:bg-primary/10 shadow-sm"
                    disabled={isAiLoading || isFixing || (brokenCount === 0 && suspiciousCount === 0)}
                    onClick={() => void onRunAiHeal(pack.slug)}
                  >
                    {isAiLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />}
                    <span className="ml-1.5">{isAiLoading ? 'AI 诊断研判中…' : '仅预览平替候选'}</span>
                  </Button>
                </div>
              </div>

              {aiHeal && (
                <div className="space-y-3 pt-2 border-t border-primary/10">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="font-medium text-primary">诊断模型：{aiHeal.model}</span>
                    <div className="flex items-center gap-1.5">
                      {aiHeal.autoApplied &&
                        (aiHeal.autoApplied.applied === false ? (
                          <Badge
                            variant="outline"
                            className="text-[10px] text-amber-700 dark:text-amber-400 border-amber-500/40 bg-amber-500/10"
                            title={aiHeal.autoApplied.detail}
                          >
                            未应用：{(Object.hasOwn(AUTO_APPLY_REASON_LABELS, aiHeal.autoApplied.reason ?? '') ? AUTO_APPLY_REASON_LABELS[aiHeal.autoApplied.reason ?? ''] : undefined) ?? '未说明'}
                          </Badge>
                        ) : (
                          <Badge
                            variant="outline"
                            className="text-[10px] text-emerald-700 dark:text-emerald-400 border-emerald-500/40 bg-emerald-500/10"
                          >
                            已自动平替 {aiHeal.autoApplied.replacedCount} 条 · 清理 {aiHeal.autoApplied.removedCount} 条
                          </Badge>
                        ))}
                      {aiHeal.aiDegraded && (
                        <Badge variant="outline" className="text-[10px] text-amber-700 dark:text-amber-400 border-amber-500/40">
                          {aiHeal.aiDegraded === 'quota' ? '垂类权威标杆兜底' : aiHeal.aiDegraded === 'unconfigured' ? '垂类标杆引擎' : '智能兜底模式'}
                        </Badge>
                      )}
                    </div>
                  </div>

                  {aiHeal.overview && (
                    <div className="rounded bg-background/90 p-3 text-[11px] text-foreground leading-relaxed border whitespace-pre-line shadow-sm">
                      {aiHeal.overview}
                    </div>
                  )}

                  {/*
                    被后端拒绝处理的 URL 必须露面。
                    旧实现把 ignoredUrls 收进类型就再没用过：调用方传了不属于本包的网址，
                    界面上什么提示都没有，只能看到「AI 说没问题」——比报错更误导。
                  */}
                  {aiHeal.ignoredUrls && aiHeal.ignoredUrls.length > 0 && (
                    <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-[11px] text-amber-800 dark:text-amber-200 space-y-1">
                      <span className="flex items-center gap-1.5 font-medium">
                        <AlertTriangle className="h-3.5 w-3.5" />
                        有 {aiHeal.ignoredUrls.length} 条网址不属于本包，已跳过诊断
                      </span>
                      <ul className="list-disc pl-5 space-y-0.5 break-all">
                        {aiHeal.ignoredUrls.slice(0, 5).map((ignored) => (
                          <li key={ignored}>
                            <code className="font-mono">{ignored}</code>
                          </li>
                        ))}
                        {aiHeal.ignoredUrls.length > 5 && <li>等共 {aiHeal.ignoredUrls.length} 条</li>}
                      </ul>
                    </div>
                  )}

                  {aiHeal.diagnoses && aiHeal.diagnoses.length > 0 && (
                    <div className="space-y-2">
                      <span className="font-semibold text-xs text-foreground">受损网址拯救方案：</span>
                      <div className="space-y-3">
                        {aiHeal.diagnoses.map((diag) => (
                          <div key={diag.url} className={`rounded-md border p-3 space-y-3 shadow-sm transition-colors ${diag.resolved ? 'bg-muted/20 border-emerald-500/30' : 'bg-background'}`}>
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                {diag.resolved ? (
                                  <Badge className="text-[10px] shrink-0 bg-emerald-600 text-white font-medium flex items-center gap-1">
                                    <Check className="h-2.5 w-2.5" /> 已自愈平替
                                  </Badge>
                                ) : (
                                  <Badge variant={diag.kind === 'suspicious' ? 'secondary' : 'destructive'} className="text-[10px] shrink-0">
                                    {diag.kind === 'suspicious' ? '疑似停放' : '死链'}
                                  </Badge>
                                )}
                                <span className={`font-semibold text-xs truncate ${diag.resolved ? 'line-through text-muted-foreground' : ''}`}>{diag.title}</span>
                                <code className={`text-[10px] truncate ${diag.resolved ? 'line-through text-muted-foreground' : 'text-muted-foreground'}`}>{diag.url}</code>
                                <CopyButton text={diag.url} />
                                {diag.evidence?.source === 'client-claimed' && (
                                  <Badge
                                    variant="outline"
                                    className="text-[10px] shrink-0 text-amber-700 dark:text-amber-400 border-amber-500/40"
                                    title="该 URL 由调用方提供，本轮没有实测证据；诊断原因是「未验证」，不是实测结论"
                                  >
                                    结论未实测
                                  </Badge>
                                )}
                                {diag.evidence?.source === 'live-probe' && diag.evidence.failureKind && (
                                  <span className="text-[10px] text-muted-foreground shrink-0">
                                    实测：{(Object.hasOwn(REASON_LABELS, diag.evidence.failureKind) ? REASON_LABELS[diag.evidence.failureKind] : undefined) ?? diag.evidence.failureKind}
                                    {diag.evidence.status ? ` (HTTP ${diag.evidence.status})` : ''}
                                  </span>
                                )}
                              </div>
                              <a
                                href={diag.waybackUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="text-xs text-primary hover:underline flex items-center gap-1 font-medium shrink-0"
                              >
                                <History className="h-3.5 w-3.5" />
                                时光机历史快照 ↗
                              </a>
                            </div>

                            {/* 推荐高质量平替候选 */}
                            {diag.suggestedReplacements && diag.suggestedReplacements.length > 0 && (
                              <div className="rounded-md bg-muted/40 p-3 space-y-2 border border-border/50">
                                <div className="flex items-center justify-between text-[11px] font-semibold text-muted-foreground">
                                  <span className="flex items-center gap-1.5">
                                    <Sparkles className="h-3.5 w-3.5 text-primary" />
                                    平替候选（已自动探活筛选；参考分与可信度为按召回来源分档的启发式估算，非逐站实测，点击即刻替换）：
                                  </span>
                                </div>
                                <ul className="space-y-2 text-[11px]">
                                  {diag.suggestedReplacements.map((rep, repIdx) => (
                                    // 可信度分解挂在行上，而不是只挂在「质量分」徽标上：
                                    // 徽标只有 qualityScore 是数字时才渲染，AI 直接给出的候选
                                    // 往往没有质量分，那样刚算出来的可信度就没人看得见。
                                    <li
                                      key={rep.url}
                                      title={
                                        rep.confidence
                                          ? `启发式估算可信度：可达性 ${rep.confidence.reachability} × 0.5 + 内容健康 ${rep.confidence.contentHealth} × 0.3 + 领域匹配 ${rep.confidence.domainFit} × 0.2 = ${rep.confidence.total}`
                                          : undefined
                                      }
                                      className={`flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-lg bg-background p-2.5 border shadow-2xs transition-colors ${
                                        repIdx === 0
                                          ? 'border-emerald-500/40 bg-emerald-500/[0.03]'
                                          : 'border-border/60 hover:border-primary/40'
                                      }`}
                                    >
                                      <div className="space-y-1.5 min-w-0 flex-1">
                                        <div className="flex flex-wrap items-center gap-1.5">
                                          {repIdx === 0 && (
                                            <Badge className="text-[10px] bg-emerald-600 hover:bg-emerald-600 text-white py-0 px-1.5">
                                              最优首选
                                            </Badge>
                                          )}
                                          <span className="font-semibold text-xs text-foreground">{rep.title}</span>
                                          {rep.tag && (
                                            <Badge
                                              variant="outline"
                                              className="text-[10px] font-medium border-primary/30 text-primary bg-primary/10 py-0"
                                            >
                                              {rep.tag}
                                            </Badge>
                                          )}
                                          {typeof rep.qualityScore === 'number' && (
                                            <Badge
                                              variant="outline"
                                              className="text-[10px] font-bold border-emerald-500/30 text-emerald-700 dark:text-emerald-400 bg-emerald-500/10 py-0"
                                              title={
                                                rep.confidence
                                                  ? `启发式估算可信度：可达性 ${rep.confidence.reachability} × 0.5 + 内容健康 ${rep.confidence.contentHealth} × 0.3 + 领域匹配 ${rep.confidence.domainFit} × 0.2`
                                                  : undefined
                                              }
                                            >
                                              <Sparkles className="h-2.5 w-2.5 mr-0.5 inline text-emerald-500" />
                                              参考分 {rep.qualityScore}（启发式）
                                            </Badge>
                                          )}
                                          {rep.grade && Object.hasOwn(CANDIDATE_GRADE_META, rep.grade) ? (
                                            <Badge
                                              variant="outline"
                                              className={`text-[10px] py-0 ${CANDIDATE_GRADE_META[rep.grade].className}`}
                                              title={rep.gradeReason}
                                            >
                                              {CANDIDATE_GRADE_META[rep.grade].label}
                                              {rep.latencyMs ? ` · ${rep.latencyMs}ms` : ''}
                                            </Badge>
                                          ) : rep.verified === false ? (
                                            <span className="inline-flex items-center gap-1 text-[10px] text-amber-700 dark:text-amber-400 bg-amber-500/10 px-1.5 py-0.5 rounded border border-amber-500/20">
                                              待复测
                                            </span>
                                          ) : null}
                                          {rep.source && (
                                            <span className="text-[10px] text-muted-foreground font-mono">
                                              [{rep.source === 'ai' ? '大模型精选' : rep.source === 'catalog' ? '垂类权威标杆' : '类目匹配'}]
                                            </span>
                                          )}
                                        </div>

                                        <div className="flex items-center gap-2">
                                          <a
                                            href={safeHref(rep.url)}
                                            target="_blank"
                                            rel="noreferrer"
                                            className="text-[11px] font-mono text-muted-foreground hover:text-primary transition-colors flex items-center gap-1 hover:underline break-all"
                                            title="在新标签页测试访问此平替网址"
                                          >
                                            <span>{rep.url}</span>
                                            <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                                          </a>
                                          <CopyButton text={rep.url} />
                                        </div>

                                        <p className="text-[11px] text-muted-foreground leading-relaxed">
                                          <span className="font-medium text-foreground/80">推荐理由：</span>
                                          {rep.reason}
                                        </p>
                                      </div>

                                      <div className="shrink-0 flex sm:flex-col items-end justify-between gap-1 pt-1 sm:pt-0 border-t sm:border-t-0 border-border/30">
                                        {diag.resolved ? (
                                          <Button
                                            size="sm"
                                            variant="ghost"
                                            disabled
                                            className="h-7 text-xs text-emerald-700 dark:text-emerald-400 font-medium cursor-default"
                                          >
                                            <Check className="h-3 w-3 mr-1" />
                                            已采纳
                                          </Button>
                                        ) : (
                                          <Button
                                            size="sm"
                                            variant={repIdx === 0 ? 'default' : 'secondary'}
                                            disabled={isFixing}
                                            className={
                                              repIdx === 0
                                                ? 'h-7 text-xs bg-emerald-600 hover:bg-emerald-700 text-white shadow-2xs font-medium'
                                                : 'h-7 text-xs text-primary hover:bg-primary/10 shadow-2xs font-medium'
                                            }
                                            onClick={() => {
                                              void onExecuteReplacement(pack.slug, diag.url, rep.url, rep.title)
                                            }}
                                          >
                                            <ArrowRightLeft className="h-3 w-3 mr-1" />
                                            采纳平替
                                          </Button>
                                        )}
                                      </div>
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )
}
