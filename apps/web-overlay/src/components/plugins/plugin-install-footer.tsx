'use client'

import Link from 'next/link'
import { AlertTriangle, Download, Trash2 } from 'lucide-react'
import { DialogFooter } from '@/components/ui/dialog'
import type { PluginInstallConflict } from '@/lib/navhub-api/plugins'

/** 插件安装弹窗冲突确认与底部操作栏（自 plugin-install-modal.tsx 拆分，行数棘轮治理）。 */
export function PluginInstallConflictsBox({
  conflicts,
  loading,
  onConfirmOverride,
  onCancel,
}: {
  conflicts: PluginInstallConflict[]
  loading: boolean
  onConfirmOverride: () => void
  onCancel: () => void
}) {
  return (
    <div className="rounded-xl border border-pinned/40 bg-pinned/5 p-4 space-y-2">
      <div className="flex items-center gap-2 text-pinned-foreground font-medium text-xs">
        <AlertTriangle className="w-4 h-4" />
        <span>检测到与已安装插件的冲突，请确认后再安装</span>
      </div>
      <ul className="text-xs text-muted-foreground space-y-1 list-disc list-inside">
        {conflicts.map((c, i) => (
          <li key={i}>{c.message}</li>
        ))}
      </ul>
      <p className="text-[11px] text-muted-foreground leading-relaxed">
        继续安装会按新插件的声明生效（例如搜索引擎前缀会被顶掉）。你也可以先去「已安装」页卸载对方插件，再回来安装。
      </p>
      <div className="flex items-center gap-2 pt-1">
        <button
          type="button"
          disabled={loading}
          onClick={onConfirmOverride}
          className="min-h-11 px-4 py-2 text-xs font-medium rounded-lg bg-primary text-primary-foreground hover:opacity-90 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
        >
          仍要安装
        </button>
        <button
          type="button"
          disabled={loading}
          onClick={onCancel}
          className="min-h-11 px-4 py-2 text-xs font-medium text-muted-foreground hover:text-foreground rounded-lg border border-border/60 hover:bg-muted/60 transition-colors"
        >
          返回修改
        </button>
      </div>
    </div>
  )
}

export function PluginInstallFooter({
  mode,
  loading,
  isUpdate,
  elapsedMs,
  disableConfirm,
  onClose,
  onConfirm,
}: {
  mode: 'install' | 'uninstall' | 'upgrade'
  loading: boolean
  isUpdate: boolean
  elapsedMs: number
  disableConfirm: boolean
  onClose: () => void
  onConfirm: () => void
}) {
  return (
    <DialogFooter className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pt-2">
      {mode === 'uninstall' ? (
        <Link
          href="/marketplace/installed"
          onClick={onClose}
          className="text-xs text-muted-foreground hover:text-primary underline underline-offset-2 inline-flex items-center gap-1"
        >
          <span>前往已安装管家 →</span>
        </Link>
      ) : (
        <div />
      )}
      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          disabled={loading}
          className="min-h-11 px-4 py-2 text-xs font-medium text-muted-foreground hover:text-foreground rounded-lg border border-border/60 hover:bg-muted/60 transition-colors"
        >
          取消
        </button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={disableConfirm}
          className={`min-h-11 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg transition-all disabled:opacity-50 disabled:cursor-not-allowed ${
            mode === 'uninstall'
              ? 'bg-destructive text-destructive-foreground hover:opacity-90'
              : 'bg-primary text-primary-foreground hover:opacity-90'
          }`}
        >
          {loading ? (
            <span>
              处理中…
              {elapsedMs >= 200 ? ` ${(elapsedMs / 1000).toFixed(1)}s` : ''}
            </span>
          ) : mode === 'uninstall' ? (
            <>
              <Trash2 className="w-3.5 h-3.5" />
              <span>确认卸载</span>
            </>
          ) : (
            <>
              <Download className="w-3.5 h-3.5" />
              <span>{isUpdate ? '立即平滑升级' : '立即安装'}</span>
            </>
          )}
        </button>
      </div>
    </DialogFooter>
  )
}
