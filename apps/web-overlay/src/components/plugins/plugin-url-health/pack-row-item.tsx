'use client'

/**
 * 单个网址包卡片行（React.memo）：行头 + 展开抽屉（深检/指标/趋势/Tab 明细/AI 自愈）。
 * 由 plugin-url-health-panel.tsx 拆分（Wave 3 §6.3），行为不变。
 */

import { memo } from 'react'
import { deriveHealthPanelState } from '@/lib/health-panel-state'
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Clock,
  History,
  Loader2,
  PlayCircle,
  Square,
  Wand2,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  SitePackListItem,
  HistoricalSummary,
  AuditResult,
  HealthTrendResult,
  DeepDiagnoseResult,
  AiHealResult,
  TREND_META,
  reasonSummary,
  formatRelativeTime,
  getHealthBadge,
} from './types'
import { PackHealthBar } from './pack-row-parts'
import { PackDeepPanel } from './pack-deep-panel'
import { PackTabLists } from './pack-tab-lists'
import { PackAiHeal } from './pack-ai-heal'

interface PackRowItemProps {
  pack: SitePackListItem
  snap?: HistoricalSummary | AuditResult
  auditResult?: AuditResult
  isRunning: boolean
  isExpanded: boolean
  isSelected: boolean
  aiHeal?: AiHealResult
  isAiLoading: boolean
  isFixing: boolean
  fixSuccess?: string
  activeTab: 'issues' | 'broken' | 'suspicious' | 'blocked' | 'ai'
  isBatchRunning: boolean
  onToggleSelect: (slug: string) => void
  onToggleExpand: (slug: string) => void
  onSetTab: (slug: string, tab: 'issues' | 'broken' | 'suspicious' | 'blocked' | 'ai') => void
  onRunAudit: (slug: string) => void
  onRunAutoHealPack: (slug: string) => void
  onRunAiHeal: (slug: string) => void
  onApplyHealthFix: (slug: string, urls: string[]) => void
  onExecuteReplacement: (slug: string, oldUrl: string, newUrl: string, newTitle: string) => void
  onExecuteBatchReplacement: (slug: string, replacements: Array<{ oldUrl: string; newUrl: string; newTitle: string }>) => void
  onDismissFixSuccess: (slug: string) => void
  /** 单站点深度取证：点某条 URL 的「深检」时触发 */
  onDeepDiagnose: (slug: string, url: string) => void
  deepResult?: DeepDiagnoseResult | null
  deepLoadingUrl?: string | null
  onCloseDeep: (slug: string) => void
  /** 历史趋势（按需加载，不在首屏请求） */
  onLoadTrend: (slug: string) => void
  trend?: HealthTrendResult | null
  isTrendLoading: boolean
}

// 插件包行：展示单个包的 URL 健康快照、审计结果与修复操作
export const PackRowItem = memo(function PackRowItem({
  pack,
  snap,
  auditResult,
  isRunning,
  isExpanded,
  isSelected,
  aiHeal,
  isAiLoading,
  isFixing,
  fixSuccess,
  activeTab,
  isBatchRunning,
  onToggleSelect,
  onToggleExpand,
  onSetTab,
  onRunAudit,
  onRunAutoHealPack,
  onRunAiHeal,
  onApplyHealthFix,
  onExecuteReplacement,
  onExecuteBatchReplacement,
  onDismissFixSuccess,
  onDeepDiagnose,
  deepResult,
  deepLoadingUrl,
  onCloseDeep,
  onLoadTrend,
  trend,
  isTrendLoading,
}: PackRowItemProps) {
  const badge = getHealthBadge(
    snap?.reachability,
    snap?.brokenCount ?? 0,
    snap?.suspiciousCount ?? 0,
    snap?.stale === true,
  )
  const brokenCount = snap?.brokenCount ?? 0
  const suspiciousCount = snap?.suspiciousCount ?? 0
  /**
   * 视图状态的唯一来源。下面所有分支都读 `panelState.kind`，不再各自判 `snap`/`stale`——
   * 之前正是因为两处各自判断，才写出过一个永远跑不到的分支（前端门禁 TS2339）。
   */
  const panelState = deriveHealthPanelState(snap)

  return (
    // 行根节点带 data-testid：回归脚本原先按文案过滤 div 定位单行，会命中整个列表容器，
    // 于是「这一行有没有伪造健康度」「点的是哪一行的详情」全看错了对象。按 slug 定位才是一行一对象。
    <li
      className={`space-y-2 p-3.5 transition-colors ${isRunning || isAiLoading || isFixing ? 'bg-primary/5' : 'hover:bg-muted/10'}`}
      data-testid={`pack-row-${pack.slug}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          {/* 复选框 */}
          <button
            type="button"
            onClick={() => onToggleSelect(pack.slug)}
            className="inline-flex min-h-9 min-w-9 items-center justify-center text-muted-foreground hover:text-foreground transition-colors shrink-0"
            title={isSelected ? '取消选中' : '选中此包'}
          >
            {isSelected ? (
              <CheckSquare className="h-4 w-4 text-primary" />
            ) : (
              <Square className="h-4 w-4 text-muted-foreground" />
            )}
          </button>

          <span aria-hidden className="text-xl leading-none shrink-0 p-1.5 rounded-md bg-muted/60 border border-border/50">
            {pack.icon ?? '📦'}
          </span>

          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="truncate text-sm font-semibold">{pack.name}</span>
              <code className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{pack.slug}</code>
              <span className="text-[11px] text-muted-foreground font-mono">v{pack.version}</span>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
              <span className="flex items-center gap-1">
                <Clock className="h-3 w-3" />
                {formatRelativeTime(snap?.auditedAt)}
              </span>
              {snap?.declared !== null && snap?.declared !== undefined && <span>声明 {snap.declared} 站点</span>}
              {snap?.sampled !== null && snap?.sampled !== undefined && <span>抽样 {snap.sampled} 站点</span>}
              {brokenCount > 0 && (
                <span className="text-destructive-text font-medium flex items-center gap-0.5">
                  <AlertCircle className="h-3 w-3" /> {brokenCount} 死链
                </span>
              )}
              {suspiciousCount > 0 && (
                <span className="text-amber-700 dark:text-amber-400 font-medium flex items-center gap-0.5">
                  <AlertTriangle className="h-3 w-3" /> {suspiciousCount} 疑似停放
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/*
            单包健康微条。
            待复检时计数全是 null，硬画会得到一条「全零空条」——它看起来像「0 个健康」，
            和「没有测量值」是两回事。宁可整条不画，让「待复检」徽标独占解释权。
          */}
          {snap && !snap.stale && (
            <div className="hidden sm:block">
              <PackHealthBar
                ok={snap.okCount ?? 0}
                blocked={snap.blockedCount ?? 0}
                suspicious={snap.suspiciousCount ?? 0}
                broken={snap.brokenCount ?? 0}
              />
            </div>
          )}

          <Badge variant={badge.variant} className="text-xs font-medium px-2 py-0.5 shadow-sm">
            {badge.label}
          </Badge>

          {(brokenCount > 0 || suspiciousCount > 0) && (
            <Button
              size="sm"
              className="h-8 bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm font-medium"
              disabled={isRunning || isAiLoading || isFixing || isBatchRunning}
              onClick={() => void onRunAutoHealPack(pack.slug)}
              title="全程自动化：实时探活 ➔ L3 AI 最优匹配 ➔ 自动去重采纳平替并更新保存"
            >
              {isAiLoading || isFixing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Wand2 className="h-3.5 w-3.5" />
              )}
              <span className="ml-1.5">
                {isAiLoading || isFixing ? '自动平替中…' : '一键自动平替'}
              </span>
            </Button>
          )}

          <Button
            size="sm"
            variant="secondary"
            disabled={isRunning || isAiLoading || isFixing || isBatchRunning}
            onClick={() => void onRunAudit(pack.slug)}
            className="h-8 shadow-sm"
          >
            {isRunning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PlayCircle className="h-3.5 w-3.5" />}
            <span className="ml-1.5">{isRunning ? '体检中…' : '抽样体检'}</span>
          </Button>

          <Button
            size="sm"
            variant="ghost"
            onClick={() => onToggleExpand(pack.slug)}
            className="h-8 text-muted-foreground hover:text-foreground"
          >
            {isExpanded ? (
              <>
                <span>收起</span>
                <ChevronUp className="h-3.5 w-3.5 ml-1" />
              </>
            ) : (
              <>
                <span>详情</span>
                <ChevronDown className="h-3.5 w-3.5 ml-1" />
              </>
            )}
          </Button>
        </div>
      </div>

      {/* 展开的体检详情抽屉 */}
      {isExpanded && (
        <div
          className="space-y-3 rounded-lg border bg-muted/30 p-3.5 text-xs mt-2 animate-in fade-in duration-200"
          data-testid={`pack-detail-${pack.slug}`}
        >
          {/* 修复成功提示 */}
          {fixSuccess && (
            <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-emerald-700 dark:text-emerald-300 flex items-center justify-between">
              <span className="flex items-center gap-1.5 font-medium">
                <CheckCircle2 className="h-4 w-4" />
                {fixSuccess}
              </span>
              <Button size="sm" variant="ghost" className="h-6 text-xs" onClick={() => onDismissFixSuccess(pack.slug)}>
                知道了
              </Button>
            </div>
          )}

          {deepResult && <PackDeepPanel packSlug={pack.slug} deepResult={deepResult} onCloseDeep={onCloseDeep} />}
          {/* 抽样指标明细 */}
          {panelState.kind === "stale" ? (
            <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-amber-800 dark:text-amber-200 font-medium">
                <AlertTriangle className="h-4 w-4" />
                清单已改动（现有 {panelState.declared ?? '--'} 条），健康度待复检
              </span>
              <span className="text-[11px] text-muted-foreground">
                替换与剔除之后没有有效的测量值，系统不会用推算值填补
              </span>
            </div>
          ) : snap && (panelState.kind === "verified" || panelState.kind === "no-data") ? (
            <div className="flex flex-wrap items-center gap-3 text-muted-foreground border-b pb-2.5">
              <span>声明 {snap.declared ?? '--'} 条</span>
              <span>抽样 {snap.sampled ?? '--'} 条</span>
              <span className="text-emerald-700 dark:text-emerald-400 font-medium">真健康 {snap.okCount ?? 0}</span>
              {(snap.blockedCount ?? 0) > 0 && (
                <span className="text-sky-700 dark:text-sky-400" title="站点存活，只是 WAF 拒绝了爬虫，已计入可达">
                  WAF放行 {snap.blockedCount}
                </span>
              )}
              {(snap.suspiciousCount ?? 0) > 0 && (
                <span className="text-amber-700 dark:text-amber-400 font-medium">
                  疑似停放/软404 {snap.suspiciousCount}
                </span>
              )}
              <span className={brokenCount > 0 ? 'text-destructive-text font-semibold' : ''}>
                确认死链 {brokenCount}
              </span>
              {auditResult?.redirected ? (
                <span>重定向 {auditResult.redirected}</span>
              ) : null}
              {auditResult?.brokenByReason && reasonSummary(auditResult.brokenByReason) && (
                <span className="text-muted-foreground">（{reasonSummary(auditResult.brokenByReason)}）</span>
              )}
            </div>
          ) : (
            <p className="text-muted-foreground">该网址包尚未运行过抽样体检，请点击「抽样体检」或「一键自动平替」开始探测。</p>
          )}

          {/* 历史趋势：按需加载，stale 包不显示（它没有有效测量值） */}
          {snap && !snap.stale && (
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              {/*
                三种状态必须分开，不能共用一套渲染：
                  1) 没有有效测量值 —— 画空柱图会被读成「连续 0 次体检」，要说清楚；
                  2) 有数据 —— null 点单独用中性灰，绝不能落进 rose（恶化语义）；
                  3) 还没加载 —— 给按钮。
                reachability 为 null 表示「这次没有分母」（total=0），不是「0% 可达」。
              */}
              {trend && trend.validPoints === 0 ? (
                <>
                  <span className="text-muted-foreground">
                    {trend.points.length === 0 ? '暂无体检历史' : '历史记录里没有有效测量值'}
                    {trend.skippedStale > 0 ? `（已排除 ${trend.skippedStale} 条待复检记录）` : ''}
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 px-1.5 text-[10px] gap-1"
                    disabled={isTrendLoading}
                    onClick={() => onLoadTrend(pack.slug)}
                    aria-label={`重新加载 ${pack.name} 的体检历史趋势`}
                  >
                    {isTrendLoading ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <History className="h-3 w-3" />
                    )}
                    重新加载
                  </Button>
                </>
              ) : trend ? (
                <>
                  <span className="text-muted-foreground">近 {trend.validPoints} 次有效体检</span>
                  <div
                    className="flex items-end gap-0.5 h-6"
                    role="img"
                    aria-label={`可达率趋势：${TREND_META[trend.trend]?.label ?? trend.trend}，共 ${trend.validPoints} 个有效数据点`}
                  >
                    {trend.points.map((point, pointIdx) => {
                      const pct =
                        point.reachability === null ? null : Math.round(point.reachability * 100)
                      const tone =
                        pct === null
                          ? 'bg-muted-foreground/25'
                          : pct >= 90
                            ? 'bg-emerald-500'
                            : pct >= 70
                              ? 'bg-amber-400'
                              : 'bg-rose-500'
                      return (
                        <div
                          /* at 是毫秒时间戳，同毫秒两次写入会撞 key，带上下标兜底 */
                          key={`${point.at}-${pointIdx}`}
                          className={`w-1.5 rounded-sm ${tone}`}
                          style={{ height: pct === null ? '8%' : `${Math.max(8, pct)}%` }}
                          title={
                            pct === null
                              ? `${formatRelativeTime(point.at)}：本次无有效测量值`
                              : `${formatRelativeTime(point.at)}：${pct}%`
                          }
                        />
                      )
                    })}
                  </div>
                  <span className={`font-medium ${TREND_META[trend.trend]?.className ?? ''}`}>
                    {TREND_META[trend.trend]?.label ?? trend.trend}
                    {trend.validPoints >= 2
                      ? `（${trend.delta > 0 ? '+' : ''}${Math.round(trend.delta * 100)} 个百分点）`
                      : ''}
                  </span>
                  {trend.skippedStale > 0 && (
                    <span className="text-muted-foreground">已排除 {trend.skippedStale} 条待复检记录</span>
                  )}
                </>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-1.5 text-[10px] gap-1"
                  disabled={isTrendLoading}
                  onClick={() => onLoadTrend(pack.slug)}
                  aria-label={`加载 ${pack.name} 的体检历史趋势`}
                >
                  {isTrendLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : <History className="h-3 w-3" />}
                  查看历史趋势
                </Button>
              )}
            </div>
          )}

          {/* 抽屉分栏 Tab 切换器（已合并相似视图，默认一屏总览风险与智能平替） */}
          {snap && (
            <div className="flex flex-wrap items-center gap-1 border-b pb-2">
              <button
                type="button"
                onClick={() => onSetTab(pack.slug, 'issues')}
                className={`px-2.5 py-1 rounded text-xs font-medium transition-colors flex items-center gap-1 ${
                  activeTab === 'issues' || activeTab === 'ai'
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'hover:bg-muted text-muted-foreground'
                }`}
              >
                <Wand2 className="h-3 w-3" />
                风险与智能平替总览 ({brokenCount + suspiciousCount})
              </button>
              {brokenCount > 0 && (
                <button
                  type="button"
                  onClick={() => onSetTab(pack.slug, 'broken')}
                  className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                    activeTab === 'broken' ? 'bg-destructive text-destructive-foreground shadow-sm' : 'hover:bg-muted text-destructive-text'
                  }`}
                >
                  仅看死链 ({brokenCount})
                </button>
              )}
              {suspiciousCount > 0 && (
                <button
                  type="button"
                  onClick={() => onSetTab(pack.slug, 'suspicious')}
                  className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                    activeTab === 'suspicious' ? 'bg-amber-500 text-white shadow-sm' : 'hover:bg-muted text-amber-700 dark:text-amber-400'
                  }`}
                >
                  仅看停放 ({suspiciousCount})
                </button>
              )}
              {(snap.blockedCount ?? 0) > 0 && (
                <button
                  type="button"
                  onClick={() => onSetTab(pack.slug, 'blocked')}
                  className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                    activeTab === 'blocked' ? 'bg-sky-500 text-white shadow-sm' : 'hover:bg-muted text-sky-700 dark:text-sky-400'
                  }`}
                >
                  WAF放行 ({snap.blockedCount})
                </button>
              )}
            </div>
          )}

          {/* 若当前会话尚未拉取实时探活明细（仅有历史快照）时展示实时体检导引 */}
          {!auditResult && (
            <div className="rounded-lg border border-dashed border-border/80 bg-muted/20 p-4 text-center space-y-2.5">
              <div className="text-xs text-muted-foreground leading-relaxed">
                {snap?.auditedAt ? (
                  <span>
                    当前展示最近一次历史体检汇总快照（记录于 {formatRelativeTime(snap.auditedAt)}）。可点击下方按钮一键完成「实时探活 + L3 AI 最优匹配 + 自动去重采纳平替」。
                  </span>
                ) : (
                  <span>该插件包暂未执行过 URL 可达性体检，建议立即进行抽样探测与自动自愈。</span>
                )}
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                {(brokenCount > 0 || suspiciousCount > 0) && (
                  <Button
                    size="sm"
                    disabled={isRunning || isAiLoading || isFixing || isBatchRunning}
                    onClick={() => void onRunAutoHealPack(pack.slug)}
                    className="h-8 bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm font-medium"
                  >
                    {isAiLoading || isFixing ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                    ) : (
                      <Wand2 className="h-3.5 w-3.5 mr-1.5" />
                    )}
                    傻瓜式一键体检并自动平替自愈
                  </Button>
                )}
                <Button
                  size="sm"
                  variant={brokenCount > 0 || suspiciousCount > 0 ? 'outline' : 'default'}
                  disabled={isRunning || isAiLoading || isFixing || isBatchRunning}
                  onClick={() => void onRunAudit(pack.slug)}
                  className="h-8 shadow-sm"
                >
                  {isRunning ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" /> : <PlayCircle className="h-3.5 w-3.5 mr-1.5" />}
                  立即执行实时体检
                </Button>
              </div>
            </div>
          )}

          {/* 实时体检全绿时的空状态提示（stale 包不适用：它不是「没问题」，而是「还没测」） */}
          {auditResult &&
            !auditResult.stale &&
            auditResult.brokenItems.length === 0 &&
            (!auditResult.suspiciousItems || auditResult.suspiciousItems.length === 0) &&
            (activeTab === 'issues' || activeTab === 'broken' || activeTab === 'suspicious') && (
              <div className="rounded-md border border-emerald-500/30 bg-emerald-500/5 p-4 text-center space-y-1">
                <CheckCircle2 className="h-5 w-5 text-emerald-700 dark:text-emerald-400 mx-auto" />
                <div className="text-xs font-semibold text-emerald-800 dark:text-emerald-200">
                  未发现失效死链或疑似停放站点
                </div>
                <div className="text-[11px] text-muted-foreground">
                  抽样 {auditResult.sampled} 条中未检出失效死链或疑似停放站点，无需修复。
                </div>
              </div>
            )}

          <PackTabLists
            pack={pack}
            auditResult={auditResult}
            activeTab={activeTab}
            isFixing={isFixing}
            isAiLoading={isAiLoading}
            deepLoadingUrl={deepLoadingUrl}
            onDeepDiagnose={onDeepDiagnose}
            onRunAutoHealPack={onRunAutoHealPack}
            onApplyHealthFix={onApplyHealthFix}
          />

          {/* AI 深度自愈与平替推荐区（全程无弹窗自动化） */}
          <PackAiHeal
            pack={pack}
            brokenCount={brokenCount}
            suspiciousCount={suspiciousCount}
            aiHeal={aiHeal}
            isAiLoading={isAiLoading}
            isFixing={isFixing}
            onRunAiHeal={onRunAiHeal}
            onRunAutoHealPack={onRunAutoHealPack}
            onExecuteReplacement={onExecuteReplacement}
            onExecuteBatchReplacement={onExecuteBatchReplacement}
          />

          {auditResult?.caveat && (
            <p className="text-[11px] text-muted-foreground border-t pt-2">{auditResult.caveat}</p>
          )}
        </div>
      )}
    </li>
  )
})
