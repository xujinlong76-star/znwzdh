'use client'

/**
 * 浏览器书签 HTML 导入按钮（T2/T16）。
 *
 * 独立成组件并被 /me/data 按需加载（next/dynamic）：书签导入是低频操作，
 * 解析器与交互文案不该占数据页首屏预算（bundle 只降不升的硬约束）。
 * 收藏只能落「本机收藏」（云端按站点库校验 siteId，任意 URL 的书签没有对应
 * 站点）——登录后随收藏同步通道上云，未收录站点按孤儿行规则靠本地 href 兜底。
 *
 * 写入统一走 guardedImportFavorites（导入旁路收口 PR1）：原始文件纯本地
 * 解析、落库前必打回滚快照、私密链接只计数不外发不进公共收录；成功与
 * 中途失败都给「撤销本次导入」入口，快照 tier 如实标注。
 */
import { useCallback, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { ToastAction } from '@/components/ui/toast'
import { useToast } from '@/components/ui/use-toast'
import { BookmarkPlus, Loader2 } from 'lucide-react'
import { snapshotAndRemoveLocal, useFavorites } from '@/hooks/useFavorites'
import { IMPORT_MAX_FILE_BYTES } from '@/lib/import-dedup-report'
import { guardedImportFavorites, restoreGuardedImport } from '@/lib/guarded-favorites-import'
import type { ImportRollbackPoint } from '@/lib/import-rollback-snapshot'

/**
 * 书签导入按钮直接订阅本机收藏（原来由 /me/data 把 favorites 对象当 prop
 * 传进来——那会逼页面静态 import useFavorites，整条收藏闭包占首屏预算；
 * 本组件已是按需加载的动态 chunk，在这里订阅，闭包随 chunk 一起按需加载）。
 */
export function BookmarkImportButton() {
  const { toast } = useToast()
  const favorites = useFavorites()
  const inputRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)

  const handleHtml = useCallback(
    async (rawHtml: string) => {
      setBusy(true)
      try {
        const { parseNetscapeBookmarks, bookmarkId } = await import('@/lib/bookmarks-import')
        const { items, truncated } = parseNetscapeBookmarks(rawHtml)
        if (items.length === 0) {
          toast({
            title: '书签文件里没有可识别的链接',
            description: '请确认导出的是 Netscape HTML 格式的书签文件。',
            variant: 'destructive',
          })
          return
        }
        const now = Date.now()
        const importJson = favorites.importJson
        const result = await guardedImportFavorites(
          {
            label: '书签 HTML 导入前回滚点',
            items: items.map((bm) => ({
              siteId: bookmarkId(bm.href),
              title: bm.title,
              href: bm.href,
              createdAt: now,
            })),
          },
          { importJson, currentFavorites: favorites.items },
        )
        const undoAction = (point: ImportRollbackPoint, addedSiteIds: string[]) => (
          <ToastAction
            altText="撤销本次导入"
            onClick={() => {
              void (async () => {
                const back = await restoreGuardedImport(point, addedSiteIds, {
                  importJson,
                  removeLocal: snapshotAndRemoveLocal,
                })
                if (back.ok) {
                  toast({
                    title: '已撤销本次导入',
                    description:
                      back.restoredFrom === 'workspace'
                        ? '已通过工作区快照恢复到导入前状态，新增条目已进回收站。'
                        : '已恢复到导入前状态，新增条目已进回收站（30 天内可找回）。',
                  })
                } else if (back.stage === 'folders') {
                  toast({ title: '撤销部分完成', description: back.error, variant: 'destructive' })
                } else {
                  toast({ title: '撤销失败', description: back.error, variant: 'destructive' })
                }
              })()
            }}
          >
            撤销本次导入
          </ToastAction>
        )
        const privateNote =
          result.privateCount > 0
            ? `其中 ${result.privateCount} 条为私密链接，导入过程未外发、未进公共收录；登录后会随你的收藏同步到你的账号。`
            : '登录后这些收藏会随同步进入云端。'
        const tierNote =
          result.point?.tier === 'memory'
            ? '回滚快照仅保留在当前页面内，仅本次页面内可撤销，关闭或刷新页面后无法恢复。'
            : ''
        if (!result.ok) {
          toast({
            title: '书签导入失败',
            description:
              (result.point
                ? `已写入 ${result.imported} 条后中断：${result.reason}。可撤销已写入部分。`
                : result.reason) + privateNote + tierNote,
            variant: 'destructive',
            ...(result.point ? { action: undoAction(result.point, result.addedSiteIds) } : {}),
          })
          return
        }
        const skipped = result.alreadyExisted
        toast({
          title: `已把 ${result.imported} 条书签加入本机收藏`,
          description:
            (result.updated > 0 ? `${result.updated} 条已存在，已按导入内容更新；` : '') +
            (skipped > 0 ? `${skipped} 条与现有收藏重复，自动跳过；` : '') +
            (truncated ? `文件过大只处理了前 ${items.length} 条；` : '') +
            privateNote +
            tierNote,
          ...(result.point ? { action: undoAction(result.point, result.addedSiteIds) } : {}),
        })
      } finally {
        setBusy(false)
      }
    },
    [favorites, toast],
  )

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept=".html,.htm,text/html"
        aria-label="选择浏览器书签 HTML 文件"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0]
          if (!file) return
          if (file.size > IMPORT_MAX_FILE_BYTES) {
            toast({
              title: '书签文件过大',
              description: '文件超过 10MB 上限，已拒绝导入且未读取文件内容。请拆分书签文件后重试。',
              variant: 'destructive',
            })
            e.target.value = ''
            return
          }
          const reader = new FileReader()
          reader.onload = () => {
            if (typeof reader.result === 'string') void handleHtml(reader.result)
          }
          reader.readAsText(file)
          e.target.value = ''
        }}
      />
      <Button
        size="sm"
        variant="outline"
        className="w-full text-xs sm:w-auto"
        disabled={busy}
        onClick={() => inputRef.current?.click()}
      >
        {busy ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : <BookmarkPlus className="mr-2 h-3.5 w-3.5" />}
        从浏览器书签 HTML 导入（本机）
      </Button>
    </>
  )
}
