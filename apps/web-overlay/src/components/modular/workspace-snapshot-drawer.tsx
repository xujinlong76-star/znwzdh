/**
 * B 线：时光机抽屉——工作台快照的列表 / 锁定 / 恢复 / 删除入口。
 *
 * 挂在 /custom 画布工具条（「时光机」按钮），理由：恢复必须在不编辑时
 * 也能到达（用户往往是改坏了才想起来恢复），工具条是看板级操作的
 * 集合处（导出/导入/重置都在此），抽屉与编辑态无关。
 *
 * 文案口径（报告 §8）：回滚的是「本机工作台布局」，不是插件版本；
 * 撤销条（10 秒）与 Ctrl+Z（会话内内存栈）与快照（跨会话版本）是
 * 三套机制，抽屉里只讲快照，不混用「历史撤销」的说法。
 */
'use client'

import { useState } from 'react'
import { History, Lock, LockOpen, RotateCcw, Save, Trash2, X } from 'lucide-react'
import type { WorkspaceSnapshot, WorkspaceSnapshotSource } from '@/lib/modular/workspace-snapshots'
import { Button } from '@/registry/new-york/ui/button'

export const SNAPSHOT_SOURCE_LABELS: Record<WorkspaceSnapshotSource, string> = {
  manual: '手动保存',
  'install-auto': '安装前自动备份',
  'restore-auto': '恢复前自动备份',
}

function formatSnapshotTime(createdAt: number): string {
  return new Date(createdAt).toLocaleString(undefined, { timeZone: 'Asia/Shanghai' })
}

export interface WorkspaceSnapshotDrawerProps {
  open: boolean
  onClose: () => void
  snapshots: WorkspaceSnapshot[]
  pinnedCount: number
  maxPinned: number
  onSaveManual: (name: string) => void
  onTogglePin: (id: string) => void
  onRestore: (id: string) => void
  onDelete: (id: string) => void
  restoringId?: string | null
}

export function WorkspaceSnapshotDrawer({
  open,
  onClose,
  snapshots,
  pinnedCount,
  maxPinned,
  onSaveManual,
  onTogglePin,
  onRestore,
  onDelete,
  restoringId,
}: WorkspaceSnapshotDrawerProps) {
  const [manualName, setManualName] = useState('')

  if (!open) return null

  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-label="时光机：工作台快照">
      <button
        type="button"
        aria-label="关闭时光机"
        onClick={onClose}
        className="absolute inset-0 bg-black/40"
      />
      <aside className="absolute inset-y-0 right-0 w-full max-w-md bg-background border-l border-border shadow-2xl flex flex-col">
        <div className="flex items-start justify-between gap-2 p-4 border-b border-border/60">
          <div>
            <h2 className="text-sm font-bold flex items-center gap-2">
              <History className="w-4 h-4 text-primary" />
              时光机
            </h2>
            <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
              回滚的是<strong className="text-foreground">本机工作台布局</strong>，不是插件版本。
              恢复前会自动备份当前布局，最多保存 20 个版本；锁定的版本永不被自动清理挤掉（最多 {maxPinned} 条，已锁定 {pinnedCount} 条）。
            </p>
          </div>
          <Button size="sm" variant="ghost" className="h-11 w-11 p-0 shrink-0" onClick={onClose} aria-label="关闭时光机">
            <X className="w-4 h-4" />
          </Button>
        </div>

        <div className="p-4 border-b border-border/60 space-y-2">
          <label className="text-xs font-medium" htmlFor="snapshot-manual-name">
            手动保存当前布局为一个版本
          </label>
          <div className="flex items-center gap-2">
            <input
              id="snapshot-manual-name"
              type="text"
              value={manualName}
              onChange={(e) => setManualName(e.target.value)}
              placeholder="版本名字（不填自动生成）"
              className="h-11 flex-1 min-w-0 px-2.5 text-xs rounded-lg border border-border bg-background outline-none focus:ring-1 focus:ring-primary"
            />
            <Button
              size="sm"
              className="min-h-11 px-3 text-xs rounded-xl gap-1.5"
              onClick={() => {
                onSaveManual(manualName)
                setManualName('')
              }}
            >
              <Save className="w-3.5 h-3.5" />
              保存版本
            </Button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-2">
          {snapshots.length === 0 ? (
            <p className="text-xs text-muted-foreground text-center py-8 leading-relaxed">
              还没有任何快照。安装预设、套用模板、覆盖导入前会自动备份，
              也可以在上方手动保存当前布局。
            </p>
          ) : (
            snapshots.map((snap) => {
              const widgetCount = snap.state.boards.reduce((n, b) => n + b.widgets.length, 0)
              const isRestoring = restoringId === snap.id
              return (
                <article
                  key={snap.id}
                  className="rounded-xl border border-border/70 p-3 space-y-2 bg-card/60"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-medium truncate">{snap.name}</div>
                      <div className="text-[11px] text-muted-foreground mt-0.5">
                        {formatSnapshotTime(snap.createdAt)} · {snap.state.boards.length} 个看板 ·{' '}
                        {widgetCount} 个模块
                        {snap.pluginSlug ? ` · 插件 ${snap.pluginSlug}` : ''}
                      </div>
                    </div>
                    <span className="shrink-0 text-[10px] px-2 py-0.5 rounded-full bg-muted text-muted-foreground border border-border/60">
                      {SNAPSHOT_SOURCE_LABELS[snap.source]}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <Button
                      size="sm"
                      variant="outline"
                      className="min-h-9 px-2.5 text-xs rounded-lg gap-1"
                      disabled={isRestoring}
                      onClick={() => onRestore(snap.id)}
                    >
                      <RotateCcw className="w-3 h-3" />
                      {isRestoring ? '恢复中…' : '恢复到这个版本'}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="min-h-9 px-2.5 text-xs rounded-lg gap-1"
                      aria-pressed={Boolean(snap.pinned)}
                      aria-label={snap.pinned ? `解锁版本：${snap.name}` : `锁定版本：${snap.name}`}
                      title={snap.pinned ? '已锁定，不会被自动清理挤掉；点一下解锁' : '锁定后不会被自动清理挤掉'}
                      onClick={() => onTogglePin(snap.id)}
                    >
                      {snap.pinned ? <Lock className="w-3 h-3" /> : <LockOpen className="w-3 h-3" />}
                      {snap.pinned ? '已锁定' : '锁定'}
                    </Button>
                    {snap.source === 'manual' && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="min-h-9 px-2.5 text-xs rounded-lg gap-1 text-muted-foreground hover:text-destructive-text"
                        aria-label={`删除版本：${snap.name}`}
                        onClick={() => onDelete(snap.id)}
                      >
                        <Trash2 className="w-3 h-3" />
                        删除
                      </Button>
                    )}
                  </div>
                </article>
              )
            })
          )}
        </div>
      </aside>
    </div>
  )
}
