import { Button } from '@/registry/new-york/ui/button'
import { AlertCircle, Download, FileUp, Layers, Loader2, Sparkles, X } from 'lucide-react'
import { triggerFileDownload } from '@/lib/favorites-export-import'
import { IMPORT_MAX_ITEMS, IMPORT_MAX_PASTE_CHARS } from '@/lib/import-dedup-report'
import { SOCIAL_FAILURES_FILENAME } from './bookmark-importer-meta'
import { SOCIAL_PLATFORM_BY_ID } from '@/lib/social-saves-import'
import type { StagingItem } from '@/lib/import-workbench'
import type { SocialFailure, SocialPlatformId } from '@/lib/social-saves-import'
import type {
  FileError,
  InputTab,
  ParseMeta,
  WizardStep,
} from './bookmark-importer-meta'

export interface BookmarkInputCardProps {
  error: string | null
  fileErrors: FileError[]
  fileInputRef: React.RefObject<HTMLInputElement | null>
  ingest: (text: string, filename: string, replace: boolean) => boolean
  inputTab: InputTab
  isParsing: boolean
  isDragging: boolean
  items: StagingItem[]
  loadSample: () => void
  onDrop: (e: React.DragEvent<HTMLDivElement>) => void
  parseMeta: ParseMeta | null
  pasteText: string
  readFiles: (files: FileList | File[]) => Promise<void>
  resetAll: () => void
  resumeNotice: string | null
  selectedFileNames: string[]
  setError: React.Dispatch<React.SetStateAction<string | null>>
  setInputTab: React.Dispatch<React.SetStateAction<InputTab>>
  setIsDragging: React.Dispatch<React.SetStateAction<boolean>>
  setPasteText: React.Dispatch<React.SetStateAction<string>>
  setStep: React.Dispatch<React.SetStateAction<WizardStep>>
  shortcut: { keys: string; hint: string }
  socialFailures: SocialFailure[]
  socialPlatform: SocialPlatformId | 'auto'
  sourceKind: 'browser' | 'social'
}

/**
 * Step 1 输入卡（文件 / 粘贴 / 示例；从 BookmarkImporter 拆出，
 * 调用方在 step===1 时渲染）。
 */
export function BookmarkInputCard({
  error,
  fileErrors,
  fileInputRef,
  ingest,
  inputTab,
  isParsing,
  isDragging,
  items,
  loadSample,
  onDrop,
  parseMeta,
  pasteText,
  readFiles,
  resetAll,
  resumeNotice,
  selectedFileNames,
  setError,
  setInputTab,
  setIsDragging,
  setPasteText,
  setStep,
  shortcut,
  socialFailures,
  socialPlatform,
  sourceKind,
}: BookmarkInputCardProps) {
  return (
    <>
      {/* 多格式输入：文件 + 直接粘贴，隐藏原生 input 用 sr-only + label 关联 */}
      <div className="flex items-center justify-between gap-3 border-b border-border/60 pb-3">
        <div role="tablist" aria-label="输入方式" className="inline-flex rounded-lg bg-muted/60 p-0.5">
          {([['file', '文件上传'], ['paste', '直接粘贴文本 / URL']] as const).map(([key, label]) => (
            <button key={key} type="button" role="tab" aria-selected={inputTab === key}
              onClick={() => setInputTab(key)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                inputTab === key ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
              }`}>{label}</button>
          ))}
        </div>
        {items.length > 0 && (
          <button type="button" onClick={resetAll} aria-label="清空当前解析结果"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded px-1">
            <X className="w-3.5 h-3.5" aria-hidden="true" />清空
          </button>
        )}
      </div>

      {inputTab === 'file' ? (
        <div
          onDragOver={(e) => { e.preventDefault(); setIsDragging(true) }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={onDrop}
          className={`rounded-2xl border-2 border-dashed p-4 sm:p-6 transition-all ${isDragging ? 'border-primary bg-primary/10' : 'border-border/80 bg-muted/20'}`}
        >
          <input
            ref={fileInputRef}
            id="bookmark-file-input"
            type="file"
            accept={sourceKind === 'social' ? '.html,.htm,.md,.json,.txt,.csv,.js' : '.html,.htm,.md,.json,.txt'}
            multiple
            aria-labelledby="dropzone-title"
            onChange={(e) => { if (e.target.files?.length) void readFiles(e.target.files) }}
            className="sr-only peer"
          />
          <label htmlFor="bookmark-file-input" id="dropzone-title"
            className="flex flex-col items-center gap-2 text-center cursor-pointer rounded-xl p-2 peer-focus-visible:ring-2 peer-focus-visible:ring-primary">
            <span className="w-11 h-11 rounded-xl bg-indigo-500/10 dark:bg-indigo-500/20 border border-indigo-500/20 flex items-center justify-center text-indigo-700 dark:text-indigo-400">
              <FileUp className="w-5 h-5" aria-hidden="true" />
            </span>
            <span className="text-sm font-semibold text-foreground">{sourceKind === 'social' ? '点击选择或拖拽社交导出文件至此' : '点击选择或拖拽书签文件至此'}</span>
            <span className="text-xs text-muted-foreground">{sourceKind === 'social' ? '支持 .html / .md / .json / .txt / .csv / .js（X 归档 .js、Reddit/GitHub 的 .csv），可一次拖入多个文件累加解析' : '支持 .html / .md / .json / .txt（OneTab），可一次拖入多个文件累加解析'}</span>
            {selectedFileNames.length > 0 && (
              <span className="text-xs text-muted-foreground">已选文件：{selectedFileNames.join('、')}</span>
            )}
          </label>
          <div className="mt-3 pt-3 border-t border-border/50 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
            {sourceKind === 'social' ? (
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                {socialPlatform === 'auto' ? '先选平台（或留空自动识别），再拖入该平台的导出文件。' : SOCIAL_PLATFORM_BY_ID[socialPlatform].howTo}
              </p>
            ) : (
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                <kbd className="px-1.5 py-0.5 rounded bg-muted border font-mono text-xs">{shortcut.keys}</kbd>{' '}
                {shortcut.hint}
              </p>
            )}
            {sourceKind === 'browser' && (
              <Button type="button" size="sm" variant="outline" onClick={loadSample}
                className="h-8 text-xs gap-1.5 rounded-lg shrink-0 border-primary/40 text-primary hover:bg-primary/10">
                <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />加载示例书签体验解析
              </Button>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-2.5">
          <label htmlFor="bookmark-paste" className="text-xs font-semibold text-foreground">
            {sourceKind === 'social' ? '粘贴社交收藏文本 / URL 列表' : '粘贴书签文本 / URL 列表'}
          </label>
          <textarea
            id="bookmark-paste"
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            rows={7}
            placeholder={sourceKind === 'social'
              ? '支持：\nhttps://www.tiktok.com/@someone/video/123\nhttps://github.com/vercel/next.js\n或直接粘贴 JSON 数组 / CSV 导出内容'
              : '支持：\nhttps://example.com | 站点标题\n- [标题](https://example.com)\n或者直接粘贴 bookmarks.html 内容'}
            className="w-full rounded-xl border border-border/70 bg-background/60 p-3 text-xs font-mono outline-none focus:ring-2 focus:ring-primary resize-y"
          />
          {pasteText.length > IMPORT_MAX_PASTE_CHARS && (
            <p className="text-[11px] text-red-600 dark:text-red-400">粘贴内容超过 10 MB 上限，请改用文件导入。</p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" onClick={() => {
              if (pasteText.length > IMPORT_MAX_PASTE_CHARS) { setError('粘贴内容超过 10 MB 上限，请改用文件导入。'); return }
              if (ingest(pasteText, '粘贴内容', true)) setStep(2)
            }} disabled={!pasteText.trim() || pasteText.length > IMPORT_MAX_PASTE_CHARS}
              className="h-8 text-xs gap-1.5 rounded-lg"><Layers className="w-3.5 h-3.5" aria-hidden="true" />解析粘贴内容</Button>
            {sourceKind === 'browser' && (
              <Button type="button" size="sm" variant="outline" onClick={loadSample}
                className="h-8 text-xs gap-1.5 rounded-lg"><Sparkles className="w-3.5 h-3.5" aria-hidden="true" />加载示例书签</Button>
            )}
          </div>
        </div>
      )}

      {isParsing && (
        <div className="flex items-center justify-center gap-2 py-3 text-xs text-muted-foreground" role="status">
          <Loader2 className="w-4 h-4 animate-spin text-primary" aria-hidden="true" />正在本地解析、脱敏与去重...
        </div>
      )}

      {error && (
        <div role="alert" className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/20 text-red-700 dark:text-red-400 text-xs flex items-center gap-2.5">
          <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" /><span>{error}</span>
        </div>
      )}

      {resumeNotice && (
        <div role="status" className="p-3 rounded-xl bg-sky-500/10 border border-sky-500/25 text-sky-700 dark:text-sky-400 text-xs">
          {resumeNotice}
        </div>
      )}

      {/* 多文件其中一个失败：成功文件保留，失败文件逐个点名 */}
      {fileErrors.length > 0 && (
        <div role="status" className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-amber-700 dark:text-amber-300 text-xs space-y-1">
          {fileErrors.map((f, i) => (
            <p key={`${f.name}-${i}`}>「{f.name}」：{f.reason}</p>
          ))}
        </div>
      )}

      {/* 社交导入失败行：逐行点名（行号 + 原因 + 原文），可下载后修改重试；
          成功解析的条目不受影响，继续走去重与导入流程 */}
      {socialFailures.length > 0 && (
        <div role="status" className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-amber-700 dark:text-amber-300 text-xs space-y-2">
          <p className="font-semibold">有 {socialFailures.length} 行未能解析成收藏（已解析成功的条目不受影响）：</p>
          <ul className="space-y-1 max-h-40 overflow-y-auto">
            {socialFailures.slice(0, 20).map((f, i) => (
              <li key={`${f.line}-${i}`}>第 {f.line} 行：{f.reason}{f.excerpt ? `（${f.excerpt}）` : ''}</li>
            ))}
            {socialFailures.length > 20 && <li>……其余 {socialFailures.length - 20} 行见下载文件。</li>}
          </ul>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button" size="sm" variant="outline"
              onClick={() => triggerFileDownload(
                socialFailures.map((f) => `第 ${f.line} 行：${f.reason}${f.excerpt ? `（${f.excerpt}）` : ''}`).join('\n'),
                SOCIAL_FAILURES_FILENAME,
                'text/plain;charset=utf-8',
              )}
              className="min-h-[44px] text-xs gap-1.5 rounded-lg"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />下载失败行（{SOCIAL_FAILURES_FILENAME}）
            </Button>
            <span className="self-center">改好后重新选择文件或粘贴导入即可重试。</span>
          </div>
        </div>
      )}

      {/* 超限诚实文案：totalMatched 是真实命中总数，拿不到就写“可能还有更多” */}
      {parseMeta?.truncated && (
        <div role="status" className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-amber-700 dark:text-amber-300 text-xs">
          {parseMeta.totalMatched !== undefined
            ? `文件共约 ${parseMeta.totalMatched} 条链接，仅处理前 ${IMPORT_MAX_ITEMS} 条，剩余未解析。`
            : `已达 ${IMPORT_MAX_ITEMS} 条上限，文件可能还有更多。`}
        </div>
      )}
    </>
  )
}
