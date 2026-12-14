import { Button } from '@/registry/new-york/ui/button'
import { AlertCircle, CheckCircle, Download } from 'lucide-react'
import Link from 'next/link'
import { describeImportRollbackTier } from '@/lib/import-rollback-snapshot'
import { isAllSkippedSummary } from '@/lib/import-dedup-report'
import type { ImportRollbackPoint } from '@/lib/import-rollback-snapshot'
import type { DedupVerdictItem } from '@/lib/import-dedup-report'
import type { ImportResult, VaultLockPhase } from './bookmark-importer-meta'

export interface BookmarkImportSummaryProps {
  importResult: ImportResult
  importUndo: { label: string; count: number; updatedCount: number; run: () => Promise<{ ok: boolean; message?: string }> } | null
  isImporting: boolean
  lockPhase: VaultLockPhase
  lockRevision: number | null
  lockVerified: boolean | null
  lockVerifiedCount: number | null
  lockEnvelopeItemCount: number | null
  resetAll: () => void
  restoreImportRollback: () => Promise<void>
  retryRemaining: () => Promise<void>
  rollbackPoint: ImportRollbackPoint | null
  rollbackRestoreMessage: string | null
  skippedBreakdown: string
  summaryAddedItems: DedupVerdictItem[]
  undoDone: boolean
  undoDoneText: string | null
  undoImportFromSummary: () => Promise<void>
  downloadRemaining: () => void
}

/**
 * 汇总页（从 BookmarkImporter 拆出；调用方在 step===4 && importResult 时渲染）。
 */
export function BookmarkImportSummary({
  importResult,
  importUndo,
  isImporting,
  lockPhase,
  lockRevision,
  lockVerified,
  lockVerifiedCount,
  lockEnvelopeItemCount,
  resetAll,
  restoreImportRollback,
  retryRemaining,
  rollbackPoint,
  rollbackRestoreMessage,
  skippedBreakdown,
  summaryAddedItems,
  undoDone,
  undoDoneText,
  undoImportFromSummary,
  downloadRemaining,
}: BookmarkImportSummaryProps) {
  return (
      <div className={`p-4 rounded-xl text-xs space-y-3 ${
        importResult.failed + importResult.unconfirmed + importResult.reviewFailed > 0 || importResult.privateError || importResult.cancelled
          ? 'bg-amber-500/10 border border-amber-500/25 text-amber-700 dark:text-amber-300'
          : 'bg-emerald-500/10 border border-emerald-500/20 text-emerald-700 dark:text-emerald-400'
      }`} role="status">
        <div className="flex items-center gap-2 font-bold text-sm">
          {importResult.failed + importResult.unconfirmed > 0 || importResult.cancelled ? <AlertCircle className="w-4 h-4" aria-hidden="true" /> : <CheckCircle className="w-4 h-4" aria-hidden="true" />}
          <span>{importResult.cancelled
            ? '导入已取消'
            : importResult.plan && isAllSkippedSummary(importResult.plan, importResult.privateImported) && importResult.privateUpdated === 0 && importResult.success === 0 && importResult.reviewSubmitted === 0 && importResult.skippedCount > 0
              ? `没有新增内容：${importResult.skippedCount} 条均已存在`
              : importResult.failed + importResult.unconfirmed > 0
                ? '导入结束，但有内容没确认收录'
                : '导入完成！'}</span>
        </div>
        <p className="leading-relaxed">
          个人收藏新增 {importResult.privateImported} 条、更新 {importResult.privateUpdated} 条、跳过 {importResult.skippedCount + importResult.privateAlreadyExisted} 条{skippedBreakdown ? `（${skippedBreakdown}）` : ''}
          {importResult.privateSkippedInvalid > 0 ? `，格式不合法跳过 ${importResult.privateSkippedInvalid} 条` : ''}
          {importResult.privateError ? `（失败：${importResult.privateError}）` : ''}；
          {importResult.usedReviewFallback
            ? `公共库投稿审核：成功 ${importResult.reviewSubmitted} 条、已存在 ${importResult.reviewDuplicate} 条`
            : `公共库成功收录 ${importResult.success} 个站点`}
          {importResult.duplicate > 0 ? `，已存在跳过 ${importResult.duplicate} 个` : ''}
          {importResult.failed > 0 ? `，失败 ${importResult.failed} 个` : ''}
          {importResult.unconfirmed > 0 ? `，${importResult.unconfirmed} 个未能确认（服务端返回异常，可重新导入这批）` : ''}
          {importResult.degraded > 0 ? `；其中 ${importResult.degraded} 个所选分类不存在或是一级分类，已落到「未分类」` : ''}。
          {importResult.cancelled ? ` 已取消，未导入 ${importResult.cancelledCount} 条（已写入的不回滚）。` : ''}
        </p>
        <p className="leading-relaxed">
          个人收藏 {importResult.addedSiteIds.length} 条可撤销；公共库 {importResult.success + importResult.reviewSubmitted} 条已提交，不可撤销。
        </p>
        {lockPhase === 'locked' && lockRevision !== null && (
          <p className="leading-relaxed">
            导入信封已加密上锁并同步到云端金库（revision {lockRevision}
            {lockVerified === true ? `，已用恢复密钥解密验证，${lockVerifiedCount ?? lockEnvelopeItemCount ?? 0} 条与本机一致` : lockVerified === false ? '，拉取验证未通过' : ''}）。
            本地收藏本身仍为明文。
          </p>
        )}
        {importResult.usedReviewFallback && (
          <p className="leading-relaxed">
            当前为匿名访客，批量直入接口需要管理员授权，已自动改走公开投稿审核队列。
            {importResult.reviewRateLimited > 0 ? ` 投稿接口触发限流，本次剩余 ${importResult.remaining.length} 条未提交。` : ''}
            {importResult.reviewSkippedNoCategory > 0 ? ` 另有 ${importResult.reviewSkippedNoCategory} 条缺少可挂载分类，请在预览表批量改绑后重试。` : ''}
            {importResult.reviewFailed > 0 ? ` ${importResult.reviewFailed} 条投稿失败。` : ''}
          </p>
        )}
        {/* 每组 3 条示例 + 查看全部（清单来自冻结清单与逐条执行结果的 join） */}
        {importResult.plan && (
          <div className="space-y-2">
            <details className="rounded-lg border border-border/60 bg-background/40 p-2">
              <summary className="cursor-pointer font-semibold">个人收藏新增示例（{summaryAddedItems.length} 条）</summary>
              <ul className="mt-1.5 space-y-1">
                {summaryAddedItems.slice(0, 3).map((b) => (
                  <li key={b.id} className="truncate">{b.title} · <span className="font-mono">{b.url}</span></li>
                ))}
                {summaryAddedItems.length > 3 && (
                  <li className="text-muted-foreground">…其余 {summaryAddedItems.length - 3} 条见“查看导入结果”</li>
                )}
              </ul>
            </details>
            {importResult.plan.updatedItems.length > 0 && (
              <details className="rounded-lg border border-border/60 bg-background/40 p-2">
                <summary className="cursor-pointer font-semibold">个人收藏更新示例（{importResult.plan.updatedItems.length} 条）</summary>
                <ul className="mt-1.5 space-y-1">
                  {importResult.plan.updatedItems.slice(0, 3).map((b) => (
                    <li key={b.id} className="truncate">{b.title} · <span className="font-mono">{b.url}</span> — 已更新已存条目</li>
                  ))}
                  {importResult.plan.updatedItems.length > 3 && (
                    <li className="text-muted-foreground">…其余 {importResult.plan.updatedItems.length - 3} 条</li>
                  )}
                </ul>
              </details>
            )}
            {importResult.skippedItems.length > 0 && (
              <details className="rounded-lg border border-border/60 bg-background/40 p-2">
                <summary className="cursor-pointer font-semibold">跳过示例（{importResult.skippedItems.length} 条）</summary>
                <ul className="mt-1.5 space-y-1">
                  {importResult.skippedItems.slice(0, 3).map((b) => (
                    <li key={b.id} className="truncate">{b.title} · <span className="font-mono">{b.url}</span> — {b.reason}</li>
                  ))}
                  {importResult.skippedItems.length > 3 && (
                    <li className="text-muted-foreground">…其余 {importResult.skippedItems.length - 3} 条</li>
                  )}
                </ul>
              </details>
            )}
            <details className="rounded-lg border border-border/60 bg-background/40 p-2">
              <summary className="cursor-pointer font-semibold">公共库投稿示例（{importResult.plan.publicItems.length} 条）</summary>
              <ul className="mt-1.5 space-y-1">
                {importResult.plan.publicItems.slice(0, 3).map((b) => (
                  <li key={b.id} className="truncate">{b.title} · <span className="font-mono">{b.url}</span></li>
                ))}
                {importResult.plan.publicItems.length > 3 && (
                  <li className="text-muted-foreground">…其余 {importResult.plan.publicItems.length - 3} 条</li>
                )}
              </ul>
            </details>
          </div>
        )}
        {/* 失败 / 未确认 / 已取消逐条原因 + 重试 / 下载 */}
        {(importResult.remaining.length > 0 || importResult.remainingPrivate.length > 0) && (
          <div className="space-y-2">
            <p className="font-semibold">未完成条目（逐条原因）：</p>
            <ul className="space-y-1 max-h-40 overflow-y-auto">
              {importResult.remaining.map((b) => (
                <li key={`pub-${b.id}`} className="truncate">{b.title} · <span className="font-mono">{b.url}</span> — 本次未成功提交，可重试</li>
              ))}
              {importResult.remainingPrivate.map((b) => (
                <li key={`pri-${b.id}`} className="truncate">{b.title} · <span className="font-mono">{b.url}</span> — {importResult.cancelled ? '已取消，未导入' : '未写入个人收藏'}，可重试</li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" onClick={retryRemaining} disabled={isImporting} className="h-8 text-xs gap-1.5 rounded-lg">重试剩余</Button>
              <Button type="button" size="sm" variant="outline" onClick={downloadRemaining} className="h-8 text-xs gap-1.5 rounded-lg">
                <Download className="w-3.5 h-3.5" aria-hidden="true" />下载剩余清单
              </Button>
            </div>
          </div>
        )}
        {/* 落库前回滚快照：只有真实写过个人收藏才有回滚点；已撤销过的不再展示 */}
        {rollbackPoint && !undoDone && (importResult.privateImported > 0 || importResult.privateUpdated > 0) && (
          <div className="space-y-2 rounded-lg border border-border/60 bg-background/40 p-2.5">
            <p className="leading-relaxed">{describeImportRollbackTier(rollbackPoint.tier)}</p>
            {!rollbackRestoreMessage && (
              <Button type="button" size="sm" variant="outline" onClick={restoreImportRollback} className="h-9 text-xs rounded-lg w-full sm:w-auto">
                恢复到导入前（回滚快照）
              </Button>
            )}
            {rollbackRestoreMessage && (
              <p className="leading-relaxed font-semibold">{rollbackRestoreMessage}</p>
            )}
          </div>
        )}
        <div className="flex flex-wrap gap-2 pt-1">
          <Button asChild size="sm" className="h-9 text-xs gap-1.5 rounded-lg w-full sm:w-auto">
            <Link href="/favorites">查看导入结果</Link>
          </Button>
          <Button asChild size="sm" variant="outline" className="h-9 text-xs gap-1.5 rounded-lg w-full sm:w-auto" data-testid="import-summary-extension-cta">
            <Link href="/extension">安装新标签页扩展 →</Link>
          </Button>
          {importUndo && !undoDone && (
            <Button type="button" size="sm" variant="outline" onClick={undoImportFromSummary} className="h-9 text-xs rounded-lg w-full sm:w-auto">
              撤销本次导入
            </Button>
          )}
          {undoDone && undoDoneText && (
            <span className="inline-flex items-center text-xs font-semibold">{undoDoneText}</span>
          )}
          <Button type="button" size="sm" variant="outline" onClick={resetAll} className="h-9 text-xs rounded-lg w-full sm:w-auto">再导一份</Button>
        </div>
        {importUndo && (
          <p className="text-[11px] leading-relaxed opacity-80">{importUndo.label}</p>
        )}
      </div>
  )
}
