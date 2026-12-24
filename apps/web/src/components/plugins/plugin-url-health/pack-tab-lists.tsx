'use client'

/** 抽屉 Tab 明细：疑似停放 / 确认死链 / WAF 放行三份清单。由 plugin-url-health-panel.tsx 拆分。 */

import {
  AlertCircle,
  AlertTriangle,
  ExternalLink,
  Globe,
  Loader2,
  Microscope,
  Trash2,
  Wand2,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  SitePackListItem,
  AuditResult,
  REASON_LABELS,
} from './types'
import { safeHref } from '@/lib/safe-url'
import { CopyButton, LatencyBadge } from './pack-row-parts'

export function PackTabLists({
  pack,
  auditResult,
  activeTab,
  isFixing,
  isAiLoading,
  deepLoadingUrl,
  onDeepDiagnose,
  onRunAutoHealPack,
  onApplyHealthFix,
}: {
  pack: SitePackListItem
  auditResult?: AuditResult
  activeTab: 'issues' | 'broken' | 'suspicious' | 'blocked' | 'ai'
  isFixing: boolean
  isAiLoading: boolean
  deepLoadingUrl?: string | null
  onDeepDiagnose: (slug: string, url: string) => void
  onRunAutoHealPack: (slug: string) => void
  onApplyHealthFix: (slug: string, urls: string[]) => void
}) {
  return (
    <>
          {/* Tab 1: 风险汇总或全部死链与疑似停放 */}
          {(activeTab === 'issues' || activeTab === 'suspicious') &&
            auditResult?.suspiciousItems &&
            auditResult.suspiciousItems.length > 0 && (
              <div className="rounded-md border border-amber-500/30 bg-amber-500/5 p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-amber-700 dark:text-amber-300 flex items-center gap-1.5">
                    <AlertTriangle className="h-4 w-4" />
                    L2 内容级防劫持告警（疑似停放/软 404/低信息熵空壳页）
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    共检出 {auditResult.suspiciousItems.length} 处
                  </span>
                </div>
                <ul className="space-y-1.5">
                  {auditResult.suspiciousItems.map((item) => (
                    <li key={item.url} className="rounded bg-background/80 p-2.5 border border-amber-500/20 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <a
                            href={safeHref(item.url)}
                            target="_blank"
                            rel="noreferrer"
                            className="font-medium text-amber-900 dark:text-amber-200 hover:underline flex items-center gap-1 break-all"
                          >
                            {item.title ? `${item.title} — ` : ''}
                            {item.url}
                            <ExternalLink className="h-3 w-3 shrink-0" />
                          </a>
                          <CopyButton text={item.url} />
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <LatencyBadge ms={item.latencyMs} />
                          <Badge variant="outline" className="text-[10px] text-amber-700 dark:text-amber-400 border-amber-500/40">
                            HTTP {item.status ?? '—'}
                          </Badge>
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-6 px-1.5 text-[10px] gap-1"
                            disabled={deepLoadingUrl === item.url}
                            onClick={() => onDeepDiagnose(pack.slug, item.url)}
                            aria-label={`深度取证：${item.url}`}
                          >
                            {deepLoadingUrl === item.url ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Microscope className="h-3 w-3" />
                            )}
                            深检
                          </Button>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
                        <span>原因：{item.reason}</span>
                        {item.shannonEntropy !== undefined && <span>Shannon 熵：{item.shannonEntropy}</span>}
                        {item.matchedKeywords && item.matchedKeywords.length > 0 && (
                          <span>命中黑词：[{item.matchedKeywords.join(', ')}]</span>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}

          {/* 确认死链明细与一键无弹窗直通修复按钮 */}
          {(activeTab === 'issues' || activeTab === 'broken') &&
            auditResult?.brokenItems &&
            auditResult.brokenItems.length > 0 && (
              <div className="rounded-md border border-destructive/30 bg-destructive/5 p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-destructive-text flex items-center gap-1.5">
                    <AlertCircle className="h-4 w-4" />
                    确认不可达死链清单（共 {auditResult.brokenItems.length} 条）
                  </span>
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      className="h-7 text-xs bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm"
                      disabled={isFixing || isAiLoading}
                      onClick={() => void onRunAutoHealPack(pack.slug)}
                    >
                      {isFixing || isAiLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : <Wand2 className="h-3 w-3" />}
                      <span className="ml-1">一键最优平替</span>
                    </Button>
                    <Button
                      size="sm"
                      variant="destructive"
                      className="h-7 text-xs shadow-sm"
                      disabled={isFixing || isAiLoading}
                      onClick={() => {
                        const urls = auditResult.brokenItems.map((i) => i.url)
                        // 二次确认（Phase 2 批 E）：剔除即从包中移除死链，与下架/隔离/删除同口径
                        if (
                          !window.confirm(
                            `确定要剔除这 ${urls.length} 条死链吗？\n\n被剔除的站点将从「${pack.name}」中移除，包内只保留健康站点。该操作不可一键撤销。`,
                          )
                        )
                          return
                        void onApplyHealthFix(pack.slug, urls)
                      }}
                    >
                      {isFixing ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
                      <span className="ml-1">一键净网剔除死链</span>
                    </Button>
                  </div>
                </div>
                <ul className="space-y-1">
                  {auditResult.brokenItems.map((item) => (
                    <li key={item.url} className="flex items-start justify-between gap-2 rounded bg-background/80 p-2 border border-destructive/20">
                      <div className="flex items-center gap-1 min-w-0">
                        <code className="break-all text-destructive-text font-mono text-[11px]">{item.url}</code>
                        <CopyButton text={item.url} />
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0 text-muted-foreground text-[11px]">
                        <LatencyBadge ms={item.latencyMs} />
                        <span>
                          {item.failureKind ? (Object.hasOwn(REASON_LABELS, item.failureKind) ? REASON_LABELS[item.failureKind] : undefined) ?? item.failureKind : '网络异常'}
                          {item.status ? ` (HTTP ${item.status})` : ''}
                        </span>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-6 px-1.5 text-[10px] gap-1"
                          disabled={deepLoadingUrl === item.url}
                          onClick={() => onDeepDiagnose(pack.slug, item.url)}
                          aria-label={`深度取证：${item.url}`}
                        >
                          {deepLoadingUrl === item.url ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Microscope className="h-3 w-3" />
                          )}
                          深检
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}

          {/* WAF 放行明细 */}
          {activeTab === 'blocked' && auditResult?.blockedItems && auditResult.blockedItems.length > 0 && (
            <div className="rounded-md border border-sky-500/30 bg-sky-500/5 p-3 space-y-2">
              <span className="font-semibold text-sky-700 dark:text-sky-300 flex items-center gap-1.5">
                <Globe className="h-4 w-4" />
                受 WAF 反爬保护放行条目（共 {auditResult.blockedItems.length} 条）
              </span>
              <ul className="space-y-1">
                {auditResult.blockedItems.map((item) => (
                  <li key={item.url} className="flex items-center justify-between gap-2 text-[11px] rounded bg-background/80 p-2 border border-sky-500/20">
                    <div className="flex items-center gap-1 min-w-0">
                      <code className="break-all">{item.url}</code>
                      <CopyButton text={item.url} />
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <LatencyBadge ms={item.latencyMs} />
                      <Badge variant="outline" className="text-[10px] text-sky-700 dark:text-sky-400 border-sky-500/30">
                        {item.status ? `HTTP ${item.status}` : '被拦截'}
                      </Badge>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* AI 深度自愈与平替推荐区（全程无弹窗自动化） */}
    </>
  )
}
