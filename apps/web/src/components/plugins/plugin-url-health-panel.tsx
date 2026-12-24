'use client'

import { startTransition } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Loader2,
  PackageSearch,
  TriangleAlert,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { PackRowItem } from './plugin-url-health/pack-row-item'
import { PanelToolbar } from './plugin-url-health/panel-toolbar'
import { useUrlHealthData } from './plugin-url-health/use-url-health-data'
import { useUrlHealthActions } from './plugin-url-health/use-url-health-actions'
import { useUrlHealthBatch } from './plugin-url-health/use-url-health-batch'
import { ownGet } from './plugin-url-health/types'

export type {
  SitePackListItem,
  HistoricalSummary,
  AuditResult,
  AiHealResult,
} from './plugin-url-health/types'

/**
 * 插件 URL 健康面板：各插件包的 URL 体检结果、问题列表、批量替换与 AI 修复。
 *
 * Wave 3 §6.3 拆分后本文件只做组合：数据层 use-url-health-data、
 * 单包操作 use-url-health-actions、批量编排 use-url-health-batch、
 * 头部区 PanelToolbar、单包行 PackRowItem（细节见 plugin-url-health/）。
 * @returns 插件 URL 健康面板
 */
export function PluginUrlHealthPanel() {
  const data = useUrlHealthData()
  const actions = useUrlHealthActions(data)
  const batch = useUrlHealthBatch(data)
  const {
    packs,
    history,
    results,
    loading,
    error,
    runningSingle,
    expandedPacks,
    selectedPacks,
    packTabs,
    aiHealResults,
    aiLoadingPacks,
    fixingPacks,
    fixSuccessPacks,
    deepResults,
    deepLoading,
    trendResults,
    trendLoading,
    batchState,
    setCurrentPage,
    pageSize,
    setPageSize,
    toggleSelect,
    toggleExpand,
    handleSetTab,
    handleDismissFixSuccess,
    handleCloseDeep,
    filteredPacks,
    pagedPacks,
    totalPages,
    validCurrentPage,
  } = data
  const {
    runAudit,
    runDeepDiagnose,
    loadTrend,
    runAiHeal,
    runAutoHealPack,
    applyHealthFix,
    executeReplacement,
    executeBatchReplacement,
  } = actions

  return (
    <Card className="border-border/60 shadow-sm overflow-hidden">
      <CardHeader className="space-y-4 pb-4 bg-card/60 backdrop-blur-sm border-b">
        <PanelToolbar data={data} actions={actions} batch={batch} />
      </CardHeader>

      <CardContent className="space-y-4 pt-4">
        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive-text">
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {loading && packs.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin text-primary" />
            正在加载网址包历史健康快照…
          </div>
        ) : filteredPacks.length === 0 ? (
          <EmptyState
            icon={PackageSearch}
            title="未找到匹配的网址包"
            description={packs.length === 0 ? '插件市场里还没有 site-pack 类型的插件。' : '根据当前的筛选与搜索条件未找到匹配项。'}
          />
        ) : (
          <div className="space-y-3">
            <ul className="divide-y rounded-lg border bg-card/60 shadow-sm">
              {pagedPacks.map((pack) => (
                <PackRowItem
                  key={pack.slug}
                  pack={pack}
                  snap={ownGet(results, pack.slug) || ownGet(history, pack.slug)}
                  auditResult={ownGet(results, pack.slug)}
                  isRunning={runningSingle === pack.slug || (batchState.isRunning && batchState.currentSlug === pack.slug)}
                  isExpanded={expandedPacks.has(pack.slug)}
                  isSelected={selectedPacks.has(pack.slug)}
                  aiHeal={ownGet(aiHealResults, pack.slug)}
                  isAiLoading={Boolean(ownGet(aiLoadingPacks, pack.slug))}
                  isFixing={Boolean(ownGet(fixingPacks, pack.slug))}
                  fixSuccess={ownGet(fixSuccessPacks, pack.slug)}
                  activeTab={ownGet(packTabs, pack.slug) || 'issues'}
                  isBatchRunning={batchState.isRunning}
                  onToggleSelect={toggleSelect}
                  onToggleExpand={toggleExpand}
                  onSetTab={handleSetTab}
                  onRunAudit={runAudit}
                  onRunAutoHealPack={runAutoHealPack}
                  onRunAiHeal={runAiHeal}
                  onApplyHealthFix={applyHealthFix}
                  onExecuteReplacement={executeReplacement}
                  onExecuteBatchReplacement={executeBatchReplacement}
                  onDismissFixSuccess={handleDismissFixSuccess}
                  onDeepDiagnose={runDeepDiagnose}
                  deepResult={ownGet(deepResults, pack.slug) ?? null}
                  deepLoadingUrl={deepLoading?.slug === pack.slug ? deepLoading.url : null}
                  onCloseDeep={handleCloseDeep}
                  onLoadTrend={loadTrend}
                  trend={ownGet(trendResults, pack.slug) ?? null}
                  isTrendLoading={trendLoading === pack.slug}
                />
              ))}
            </ul>

            {/* 分页控制栏 */}
            {filteredPacks.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 text-xs text-muted-foreground border-t border-border/40">
                <div className="flex items-center gap-2">
                  <span>
                    共 <strong className="text-foreground font-semibold">{filteredPacks.length}</strong> 个网址包
                  </span>
                  {pageSize > 0 && (
                    <span>
                      （第 <strong className="text-foreground font-semibold">{validCurrentPage}</strong> / {totalPages} 页）
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-3">
                  <div className="flex items-center gap-1.5">
                    <span>每页显示：</span>
                    <select
                      aria-label="每页显示条数"
                      value={pageSize}
                      onChange={(e) => {
                        const size = Number(e.target.value)
                        startTransition(() => {
                          setPageSize(size)
                          setCurrentPage(1)
                        })
                      }}
                      className="h-7 rounded border bg-background px-2 text-xs font-medium focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    >
                      <option value={20}>20 条</option>
                      <option value={50}>50 条</option>
                      <option value={0}>全部 ({filteredPacks.length})</option>
                    </select>
                  </div>

                  {pageSize > 0 && totalPages > 1 && (
                    <div className="flex items-center gap-1">
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-7 px-2 text-xs"
                        disabled={validCurrentPage <= 1}
                        onClick={() => {
                          startTransition(() => {
                            setCurrentPage((p) => Math.max(1, p - 1))
                          })
                        }}
                      >
                        <ChevronLeft className="h-3.5 w-3.5 mr-0.5" />
                        上一页
                      </Button>

                      <span className="px-2 text-xs font-mono font-medium text-foreground">
                        {validCurrentPage} / {totalPages}
                      </span>

                      <Button
                        variant="outline"
                        size="sm"
                        className="h-7 px-2 text-xs"
                        disabled={validCurrentPage >= totalPages}
                        onClick={() => {
                          startTransition(() => {
                            setCurrentPage((p) => Math.min(totalPages, p + 1))
                          })
                        }}
                      >
                        下一页
                        <ChevronRight className="h-3.5 w-3.5 ml-0.5" />
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
