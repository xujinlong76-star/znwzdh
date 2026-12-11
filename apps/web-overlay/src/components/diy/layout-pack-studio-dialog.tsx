'use client'

import { useMemo, useState } from 'react'
import {
  Check,
  Copy,
  Download,
  FileJson,
  FolderPlus,
  Layers,
  Package,
  AlertTriangle,
  Sparkles,
} from 'lucide-react'
import { Button } from '@/registry/new-york/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/registry/new-york/ui/dialog'
import { Input } from '@/registry/new-york/ui/input'
import { toast } from '@/components/ui/use-toast'
import { copyText } from '@/lib/clipboard'
import {
  buildDeclarativeLayoutPackV2,
  decodeLayoutPackInput,
  encodeLayoutPackShareCode,
  saveLocalLayoutPack,
  type DeclarativeLayoutPackV2,
} from '@/lib/modular/declarative-layout-pack'
import type {
  AvailableWorkspaceBlock,
  InlineCustomSiteMeta,
  WorkspaceLayoutV2,
} from '@/lib/modular/workspace-layout-v2'

interface LayoutPackStudioDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  layout: WorkspaceLayoutV2
  categoryTitleMap?: Record<string, string>
  inlineCustomSites?: Record<string, InlineCustomSiteMeta>
  availableBlocks: readonly AvailableWorkspaceBlock[]
  knownSiteIds: ReadonlySet<string>
  siteLookup: ReadonlyMap<string, { title: string; href: string; icon?: string; description?: string }>
  onApplyPack: (pack: DeclarativeLayoutPackV2, mode: 'overwrite' | 'append') => {
    ok: boolean
    ignoredMissingSiteCount: number
  }
}

/** 按 12 列网格比例实时绘制迷你 Bento 线框缩略预览图（固定舒适行高 + 自动滚动，彻底避免 12+ 区块被压成 3px 细线裁切文字） */
function MiniBentoWireframePreview({
  layout,
  categoryTitleMap,
}: {
  layout: Omit<WorkspaceLayoutV2, 'trash'>
  categoryTitleMap?: Record<string, string>
}) {
  const blocks = layout.breakpoints.lg.slice(0, 20)
  // 按真实 y 分组为视觉行（同 y 视为并排同行）
  const rows: Array<typeof blocks> = []
  const sorted = [...blocks].sort((a, b) => (a.y !== b.y ? a.y - b.y : a.x - b.x))
  for (const b of sorted) {
    const last = rows[rows.length - 1]
    if (last && last[0] && last[0].y === b.y) {
      last.push(b)
    } else {
      rows.push([b])
    }
  }

  return (
    <div
      data-testid="pack-wireframe-preview"
      className="relative max-h-40 w-full overflow-y-auto rounded-xl border border-border/70 bg-muted/35 p-2 custom-scrollbar"
    >
      {blocks.length === 0 ? (
        <div className="flex h-20 items-center justify-center text-[11px] text-muted-foreground">
          当前为默认通栏流式画布（12 列）
        </div>
      ) : (
        <div className="space-y-1.5">
          {rows.map((row, rowIdx) => (
            <div key={rowIdx} className="grid grid-cols-12 gap-1.5">
              {row.map((b) => {
                const label = (categoryTitleMap && Object.hasOwn(categoryTitleMap, b.id) ? categoryTitleMap[b.id] : undefined) || b.id
                return (
                  <div
                    key={b.id}
                    style={{
                      gridColumn: `${b.x + 1} / span ${b.w}`,
                    }}
                    className="flex h-6 items-center justify-between gap-1 rounded-md border border-primary/35 bg-primary/12 px-2 text-[10px] font-mono text-primary"
                    title={`${label} (${b.w}/12列)`}
                  >
                    <span className="truncate font-sans font-medium">{label}</span>
                    <span className="shrink-0 opacity-80">{b.w}/12</span>
                  </div>
                )
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * Phase 3 模块 D：「打包与分享布局」工作室弹窗（单页直出导出 + 校验导入双区）。
 * - 导出区：迷你 Bento 线框图、`pack-save-local-btn`（保存至插件精选）、`pack-export-btn`（下载 `.json`）、复制 JSON / 压缩分享码；
 * - 导入区：`pack-import-textarea` + `pack-import-overwrite` / `pack-import-append`，点击即触发严格 Schema + XSS 安全校验，非法即在 `pack-import-error` 拦截提示。
 */
export function LayoutPackStudioDialog({
  open,
  onOpenChange,
  layout,
  categoryTitleMap,
  inlineCustomSites,
  onApplyPack,
}: LayoutPackStudioDialogProps) {
  const [packName, setPackName] = useState('我的极速 Bento 工作台')
  const [packDesc, setPackDesc] = useState('含自定义 12 列画布、异形焦点卡与微型文件夹组合')
  const [packTags, setPackTags] = useState('Bento, 高效工作台')
  const [shareCode, setShareCode] = useState('')
  const [copiedCode, setCopiedCode] = useState(false)

  // 导入态
  const [importInput, setImportInput] = useState('')
  const [importErrors, setImportErrors] = useState<string[]>([])
  const [importing, setImporting] = useState(false)

  const currentPack = useMemo(
    () =>
      buildDeclarativeLayoutPackV2({
        layout,
        name: packName,
        description: packDesc,
        tags: packTags.split(/[,，\s]+/).filter(Boolean),
        inlineCustomSites,
      }),
    [layout, packName, packDesc, packTags, inlineCustomSites],
  )

  // 把当前布局包导出为 JSON 文件下载
  const handleDownloadJson = () => {
    const json = JSON.stringify(currentPack, null, 2)
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${currentPack.meta.id}.layout-pack-v2.json`
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
    toast({
      title: '📦 已导出声明式布局插件包 (.json)',
      description: `包含 ${currentPack.meta.stats.blockCount} 个区块、${currentPack.meta.stats.folderCount} 个文件夹、${currentPack.meta.stats.bentoCardCount} 张异形卡`,
    })
  }

  // 复制当前布局包 JSON 到剪贴板
  const handleCopyJson = async () => {
    const json = JSON.stringify(currentPack, null, 2)
    const res = await copyText(json)
    if (res.ok) {
      toast({ title: '已复制插件包 JSON 到剪贴板' })
    }
  }

  // 生成紧凑分享码并复制，1.8 秒后恢复按钮状态
  const handleCopyShareCode = async () => {
    const code = await encodeLayoutPackShareCode(currentPack)
    setShareCode(code)
    const res = await copyText(code)
    if (res.ok) {
      setCopiedCode(true)
      window.setTimeout(() => setCopiedCode(false), 1800)
      toast({
        title: '🔗 已复制紧凑分享码',
        description: '可直接发给好友或在下方导入区一键还原。',
      })
    }
  }

  // 把当前布局包保存到本地「插件精选」，失败时提示存储不足或被禁
  const handleSaveToLocalMarket = () => {
    const res = saveLocalLayoutPack(currentPack)
    if (res.ok) {
      toast({
        title: `✨ 已保存「${currentPack.meta.name}」至插件精选`,
        description: '现已在首页与插件市场「插件精选」中标注为「我的创作 / 本地包」，可随时一键启用。',
      })
    } else {
      toast({
        title: '保存失败',
        description: '本地存储空间不足或当前浏览器禁止写入。',
        variant: 'destructive',
      })
    }
  }

  // 解码输入的布局包并应用：解码失败列出错误，成功后提示可 Ctrl+Z 回退
  const handleImportAndApply = async (mode: 'overwrite' | 'append') => {
    setImporting(true)
    setImportErrors([])
    try {
      const res = await decodeLayoutPackInput(importInput)
      if (!res.ok) {
        setImportErrors(res.errors)
        return
      }
      const applied = onApplyPack(res.pack, mode)
      if (applied.ok) {
        toast({
          title: mode === 'overwrite' ? '✅ 已覆盖应用插件包' : '✅ 已追加合并到画布底部',
          description:
            applied.ignoredMissingSiteCount > 0
              ? `按 Ctrl+Z 可立即回退；已安全过滤 ${applied.ignoredMissingSiteCount} 个本地缺失的站点引用。`
              : '按 Ctrl+Z 可一键回退至导入前状态。',
        })
        onOpenChange(false)
      }
    } finally {
      setImporting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="layout-pack-studio-dialog"
        className="max-w-[620px] w-[calc(100vw-1.5rem)] max-h-[88vh] flex flex-col gap-3 p-4 sm:p-5 overflow-hidden"
      >
        <DialogHeader className="shrink-0 pr-6 text-left">
          <DialogTitle className="flex items-center gap-2 text-base font-bold">
            <Package className="h-4 w-4 text-primary" />
            <span>打包与分享布局插件包</span>
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            导出纯净声明式 JSON / 紧凑分享码、发布至本地「插件精选」，或安全校验后以「覆盖 / 追加」双模式导入。
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto pr-1 space-y-4">
          {/* ==================== 1. 导出与发布区 ==================== */}
          <section className="space-y-2.5 rounded-xl border border-border/70 bg-card/50 p-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold text-foreground">一、打包导出当前自由画布</h3>
              <div className="flex items-center gap-2 font-mono text-[11px] text-muted-foreground">
                <span>{currentPack.meta.stats.blockCount} 区块</span>
                <span>· {currentPack.meta.stats.folderCount} 文件夹</span>
                <span>· {currentPack.meta.stats.bentoCardCount} 异形卡</span>
              </div>
            </div>

            <MiniBentoWireframePreview layout={currentPack.layout} categoryTitleMap={categoryTitleMap} />

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div>
                <label htmlFor="layout-pack-name" className="mb-1 block text-[11px] font-medium text-foreground">插件包名称</label>
                <Input
                  id="layout-pack-name"
                  data-testid="pack-name-input"
                  value={packName}
                  onChange={(e) => setPackName(e.target.value)}
                  maxLength={60}
                  placeholder="例如：前端全栈极速工作台"
                  className="h-8 text-xs"
                />
              </div>
              <div>
                <label htmlFor="layout-pack-tags" className="mb-1 block text-[11px] font-medium text-foreground">标签（逗号分隔）</label>
                <Input
                  id="layout-pack-tags"
                  value={packTags}
                  onChange={(e) => setPackTags(e.target.value)}
                  maxLength={100}
                  placeholder="Bento, 前端, 效率"
                  className="h-8 text-xs"
                />
              </div>
            </div>

            <div>
              <label htmlFor="layout-pack-description" className="mb-1 block text-[11px] font-medium text-foreground">简介说明</label>
              <Input
                id="layout-pack-description"
                data-testid="pack-desc-input"
                value={packDesc}
                onChange={(e) => setPackDesc(e.target.value)}
                maxLength={200}
                placeholder="简述适合人群与排版亮点"
                className="h-8 text-xs"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <Button
                type="button"
                size="sm"
                data-testid="pack-save-local-btn"
                onClick={handleSaveToLocalMarket}
                className="h-8 gap-1.5 text-xs"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>保存至我的本地插件预设</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="pack-export-btn"
                onClick={handleDownloadJson}
                className="h-8 gap-1.5 text-xs"
              >
                <Download className="h-3.5 w-3.5" />
                <span>导出 .json</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="pack-btn-copy-json"
                onClick={() => void handleCopyJson()}
                className="h-8 gap-1.5 text-xs"
              >
                <FileJson className="h-3.5 w-3.5" />
                <span>复制 JSON</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="pack-btn-copy-code"
                onClick={() => void handleCopyShareCode()}
                className="h-8 gap-1.5 text-xs"
              >
                {copiedCode ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
                <span>复制分享码</span>
              </Button>
            </div>

            <details className="rounded-lg border border-border/50 bg-muted/20 p-2 text-xs">
              <summary className="cursor-pointer text-[11px] font-medium text-muted-foreground hover:text-foreground">
                查看清洗后的声明式插件包 JSON（已自动剥离回收站记录）
              </summary>
              <pre
                data-testid="pack-exported-json"
                className="mt-1.5 max-h-32 overflow-auto rounded-md bg-background/90 p-2 font-mono text-[10px] leading-relaxed text-foreground"
              >
                {JSON.stringify(currentPack, null, 2)}
              </pre>
            </details>

            {shareCode && (
              <div className="rounded-lg border border-border/60 bg-muted/30 p-1.5 text-[10px] font-mono break-all text-muted-foreground">
                {shareCode.slice(0, 160)}
                {shareCode.length > 160 ? '…' : ''}
              </div>
            )}
          </section>

          {/* ==================== 2. 校验与双模式导入区 ==================== */}
          <section className="space-y-2.5 rounded-xl border border-border/70 bg-card/50 p-3">
            <h3 className="text-xs font-bold text-foreground">二、导入插件包 JSON 或分享码（严格安全校验）</h3>
            <label htmlFor="layout-pack-import" className="mb-1 block text-[11px] font-medium text-foreground">导入内容</label>
            <textarea
              id="layout-pack-import"
              data-testid="pack-import-textarea"
              value={importInput}
              onChange={(e) => {
                setImportInput(e.target.value)
                if (importErrors.length > 0) setImportErrors([])
              }}
              rows={4}
              placeholder='粘贴声明式布局插件包 JSON 或紧凑分享码（NHP2: / NHP2Z:）...'
              className="w-full rounded-xl border border-border-strong bg-background p-2.5 font-mono text-[11px] text-foreground outline-none focus:ring-2 focus:ring-primary/40"
            />

            {importErrors.length > 0 && (
              <div
                role="alert"
                data-testid="pack-import-error"
                className="rounded-xl border border-destructive/40 bg-destructive/15 p-2.5 text-xs text-destructive-text space-y-1"
              >
                <div className="flex items-center gap-1.5 font-bold">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>安全与结构校验未通过（已拦截导入）</span>
                </div>
                <ul className="list-disc pl-5 space-y-0.5">
                  {importErrors.map((err, i) => (
                    <li key={i}>{err}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                data-testid="pack-import-overwrite"
                disabled={importing || !importInput.trim()}
                onClick={() => void handleImportAndApply('overwrite')}
                className="h-8 gap-1.5 text-xs"
              >
                <Layers className="h-3.5 w-3.5" />
                <span>覆盖当前画布</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="pack-import-append"
                disabled={importing || !importInput.trim()}
                onClick={() => void handleImportAndApply('append')}
                className="h-8 gap-1.5 text-xs border-primary/40 text-primary hover:bg-primary/10"
              >
                <FolderPlus className="h-3.5 w-3.5" />
                <span>追加合并到画布底部</span>
              </Button>
            </div>
          </section>
        </div>
      </DialogContent>
    </Dialog>
  )
}
