'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { ChevronDown, ChevronUp, LayoutGrid, RotateCcw, Sparkles, Undo2 } from 'lucide-react'
import {
  STARTER_PRESETS,
  applyStarterPresetPack,
  buildCurrentWorkspaceState,
  convertStarterPresetToLayout,
  createPreviewSession,
  getAppliedStarterPresetId,
  resolvePresetSiteMeta,
  resolvePresetDefaultSearchEngine,
  rollbackStarterPresetApply,
  type StarterPresetPack,
} from '@/lib/modular/starter-preset-packs'
import { useToast } from '@/components/ui/use-toast'
import { ToastAction } from '@/components/ui/toast'
import { onStorageChange } from '@/lib/browser-storage'

/** 按 12 列网格比例绘制迷你 Bento 线框缩略预览（与布局包工作室同款画法）。 */
function PresetWireframe({ preset }: { preset: StarterPresetPack }) {
  const blocks = useMemo(
    () => convertStarterPresetToLayout(preset).layout.breakpoints.lg,
    [preset],
  )
  const rows: Array<typeof blocks> = []
  const sorted = [...blocks].sort((a, b) => (a.y !== b.y ? a.y - b.y : a.x - b.x))
  for (const b of sorted) {
    const last = rows[rows.length - 1]
    if (last && last[0] && last[0].y === b.y) last.push(b)
    else rows.push([b])
  }
  return (
    <div
      data-testid={`starter-preset-wireframe-${preset.id}`}
      className="rounded-lg border border-border/60 bg-muted/30 p-2"
      aria-label={`${preset.name}的 Bento 排版预览`}
    >
      <div className="space-y-1">
        {rows.map((row, rowIdx) => (
          <div key={rowIdx} className="grid grid-cols-12 gap-1">
            {row.map((b) => (
              <div
                key={b.id}
                style={{ gridColumn: `${b.x + 1} / span ${b.w}` }}
                className="flex h-5 items-center justify-between gap-1 overflow-hidden rounded border border-primary/30 bg-primary/10 px-1.5 text-[10px] font-medium text-primary"
                title={`${b.id}（${b.w}/12列）`}
              >
                <span className="truncate">
                  {preset.bentoGrid.widgets.find((w) => b.id.endsWith(`--${w.id}`))?.title ?? b.id}
                </span>
                <span className="shrink-0 opacity-80">{b.w}/12</span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

function PresetDetail({ preset }: { preset: StarterPresetPack }) {
  const [session, setSession] = useState<ReturnType<typeof createPreviewSession> | null>(null)
  useEffect(() => {
    if (typeof window === 'undefined') return
    setSession(createPreviewSession(buildCurrentWorkspaceState(window.location.origin), preset))
  }, [preset])
  if (!session) return null
  const draft = session.draft
  return (
    <div data-testid={`starter-preset-detail-${preset.id}`} className="space-y-2 border-t border-border/60 pt-2 text-xs">
      <div>
        <p className="mb-1 font-bold text-foreground">极速置顶（数字键 1–6，7–9 留空给你）</p>
        <div className="flex flex-wrap gap-1">
          {draft.pins.after.map((siteId, i) => (
            <span key={siteId} className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-foreground">
              {i + 1}. {resolvePresetSiteMeta(siteId)?.title ?? siteId}
            </span>
          ))}
        </div>
      </div>
      <div>
        <p className="mb-1 font-bold text-foreground">Bento 区块（{draft.blocks.length} 个，底部留白可继续添加）</p>
        <ul className="list-disc space-y-0.5 pl-4 text-muted-foreground">
          {draft.blocks.map((b) => (
            <li key={b.id}>
              {b.title}（{b.w}/12 列，{b.itemCount} 站）
            </li>
          ))}
        </ul>
      </div>
      <div>
        <p className="mb-1 font-bold text-foreground">搜索引擎</p>
        <p className="text-muted-foreground">
          默认：{draft.defaultSearchEngine.after ?? '保持你现在的默认不变'}
          {draft.defaultSearchEngine.after === null ? '（该预设的默认引擎不在站内可选之列，只注册直达前缀）' : ''}
          ；直达前缀：
          {draft.searchEngines.after.map((e) => ` ${e.prefix}`).join('、')}
        </p>
      </div>
      {draft.ignoredMissingSiteCount > 0 && (
        <p role="alert" className="text-destructive-text">
          注意：有 {draft.ignoredMissingSiteCount} 个引用站点在当前目录里找不到，套用时会被安全过滤、不占位。
        </p>
      )}
      {preset.optionalAddons.length > 0 && (
        <div>
          <p className="mb-1 font-bold text-foreground">可选扩展（默认关闭，套用时不安装）</p>
          <ul className="list-disc space-y-0.5 pl-4 text-muted-foreground">
            {preset.optionalAddons.map((a) => (
              <li key={a.id}>
                {a.name}：{a.description}
              </li>
            ))}
          </ul>
        </div>
      )}
      {(preset.notes?.length ?? 0) > 0 && (
        <div>
          <p className="mb-1 font-bold text-foreground">与规格的出入（实话实说）</p>
          <ul className="list-disc space-y-0.5 pl-4 text-muted-foreground">
            {preset.notes!.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

/**
 * DIY 工作台首访新手预设包 picker：常驻 4 套角色预设卡（预览 + 一键套用）。
 * 套用后置顶 / Bento / 搜索引擎按预设生效；回滚分两层——安全线快照
 * （就绪时）与基线 Ctrl+Z（始终可用），toast 里直接给「撤销套用」。
 */
export function StarterPresetPicker() {
  const { toast } = useToast()
  const [collapsed, setCollapsed] = useState(false)
  const [appliedId, setAppliedId] = useState<string | null>(null)
  const [lastSnapshotId, setLastSnapshotId] = useState<string | null>(null)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [applyingId, setApplyingId] = useState<string | null>(null)

  useEffect(() => {
    setAppliedId(getAppliedStarterPresetId())
    const sync = () => setAppliedId(getAppliedStarterPresetId())
    const offStorageChange = onStorageChange(sync)
    return offStorageChange
  }, [])

  const handleApply = (preset: StarterPresetPack) => {
    setApplyingId(preset.id)
    try {
      const res = applyStarterPresetPack(preset)
      if (!res.ok) {
        toast({ title: `套用「${preset.name}」失败`, description: '布局提交未成功，未改动任何内容。', variant: 'destructive' })
        return
      }
      setAppliedId(preset.id)
      setLastSnapshotId(res.snapshotId)
      const rollbackNote = res.snapshotBacked
        ? '已取安全线快照回滚点，可一键回滚。'
        : '按 Ctrl+Z 可立即撤销回退。'
      toast({
        title: `已套用「${preset.name}」`,
        description: `${res.appliedPinIds.length} 个置顶、${res.appliedBlockIds.length} 个 Bento 区块、${res.searchEnginesRegistered} 个搜索直达已生效。${res.defaultSearchEngineNote} ${rollbackNote}`,
        action: (
          <ToastAction
            altText="撤销套用"
            onClick={() => {
              const back = rollbackStarterPresetApply(preset, res.snapshotId)
              if (back.ok) {
                setAppliedId(null)
                setLastSnapshotId(null)
                toast({ title: `已撤销「${preset.name}」`, description: back.detail })
              } else {
                toast({ title: '撤销未生效', description: back.detail, variant: 'destructive' })
              }
            }}
          >
            撤销套用
          </ToastAction>
        ),
      })
    } finally {
      setApplyingId(null)
    }
  }

  const handleRollback = (preset: StarterPresetPack) => {
    const back = rollbackStarterPresetApply(preset, lastSnapshotId)
    if (back.ok) {
      setAppliedId(null)
      setLastSnapshotId(null)
      toast({ title: `已撤销「${preset.name}」`, description: back.detail })
    } else {
      toast({ title: '撤销未生效', description: back.detail, variant: 'destructive' })
    }
  }

  if (collapsed) {
    return (
      <section
        aria-label="新手预设包"
        data-testid="starter-preset-picker"
        className="rounded-2xl border border-border/80 bg-card/60 px-4 py-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="flex items-center gap-2 text-sm font-bold text-foreground">
            <Sparkles className="h-4 w-4 text-primary" />
            <span>新手预设包（4 套角色工作台，一键套用）</span>
          </p>
          <button
            type="button"
            onClick={() => setCollapsed(false)}
            className="inline-flex items-center gap-1 rounded-full border border-border/70 px-2.5 py-1 text-xs font-medium text-foreground hover:bg-muted cursor-pointer"
          >
            <ChevronDown className="h-3.5 w-3.5" />
            <span>展开看看</span>
          </button>
        </div>
      </section>
    )
  }

  return (
    <section
      aria-label="新手预设包"
      data-testid="starter-preset-picker"
      className="rounded-2xl border border-border/80 bg-card/60 p-4 sm:p-5"
    >
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h2 className="flex items-center gap-2 text-base font-extrabold tracking-tight text-foreground">
            <Sparkles className="h-4 w-4 text-primary" />
            <span>新手预设包：一键搭好你的工作台</span>
          </h2>
          <p className="max-w-2xl text-xs leading-relaxed text-muted-foreground">
            挑一套角色，置顶（数字键 1–6）、Bento 排版与搜索直达一次配齐；数字键 7–9 与 Bento 底部留白都留给你自己加。
            套用前自动留回滚点，不喜欢随时一键撤销。全部是声明式 JSON，无可执行代码。
          </p>
        </div>
        <button
          type="button"
          onClick={() => setCollapsed(true)}
          className="inline-flex items-center gap-1 rounded-full border border-border/70 px-2.5 py-1 text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-muted cursor-pointer"
          aria-label="收起新手预设包"
        >
          <ChevronUp className="h-3.5 w-3.5" />
          <span>收起</span>
        </button>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {STARTER_PRESETS.map((preset) => {
          const isApplied = appliedId === preset.id
          const { engineToSet } = resolvePresetDefaultSearchEngine(preset)
          const pinTitles = preset.pins.map(
            (siteId) => resolvePresetSiteMeta(siteId)?.title ?? siteId,
          )
          return (
            <article
              key={preset.id}
              data-testid="starter-preset-card"
              data-preset-id={preset.id}
              className="flex flex-col gap-2.5 rounded-xl border border-border/70 bg-background/80 p-3.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-extrabold text-foreground">{preset.name}</h3>
                  <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{preset.tagline}</p>
                </div>
                {isApplied && (
                  <span className="shrink-0 rounded-full bg-primary/12 px-2 py-0.5 text-[11px] font-bold text-primary">
                    当前已套用
                  </span>
                )}
              </div>

              <PresetWireframe preset={preset} />

              <p className="text-xs leading-relaxed text-muted-foreground">
                <span className="font-bold text-foreground">置顶：</span>
                {pinTitles.join(' · ')}
              </p>
              <p className="text-xs leading-relaxed text-muted-foreground">
                <span className="font-bold text-foreground">搜索：</span>
                默认{engineToSet ?? '保持不变'}；直达
                {preset.searchEngines.shortcuts.map((s) => ` !${s.prefix}`).join('、')}
              </p>

              {expandedId === preset.id && <PresetDetail preset={preset} />}

              <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  data-testid={`starter-preset-apply-${preset.id}`}
                  disabled={applyingId === preset.id}
                  onClick={() => handleApply(preset)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground hover:opacity-90 disabled:opacity-60 cursor-pointer"
                >
                  <LayoutGrid className="h-3.5 w-3.5" />
                  <span>{applyingId === preset.id ? '套用中…' : isApplied ? '再次套用' : '一键套用'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setExpandedId(expandedId === preset.id ? null : preset.id)}
                  className="inline-flex items-center gap-1 rounded-lg border border-border/70 px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-muted cursor-pointer"
                  aria-expanded={expandedId === preset.id}
                >
                  {expandedId === preset.id ? '收起详情' : '查看内容'}
                </button>
                {isApplied && (
                  <button
                    type="button"
                    data-testid={`starter-preset-rollback-${preset.id}`}
                    onClick={() => handleRollback(preset)}
                    className="inline-flex items-center gap-1 rounded-lg border border-border/70 px-2.5 py-1.5 text-xs font-medium text-foreground hover:bg-muted cursor-pointer"
                  >
                    <Undo2 className="h-3.5 w-3.5" />
                    <span>撤销套用</span>
                  </button>
                )}
                <Link
                  href="/"
                  className="ml-auto inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>去首页看看效果</span>
                </Link>
              </div>
            </article>
          )
        })}
      </div>

      <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">
        说明：每套预设的置顶、区块与搜索直达均取自站内已收录站点与真实检索地址；目录里没有的（如 DeepL、PDF/词典工具）
        不硬凑，缺失项在「查看内容」里如实写明。套用会覆盖当前首页 Bento 排版与置顶（分类本身不动，可随时从 4,800+ 站点里再加）。
      </p>
    </section>
  )
}
