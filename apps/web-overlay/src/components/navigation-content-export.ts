import { batchExportSitesToMarkdown } from '@/lib/batch-operations'
import { copyText } from '@/lib/clipboard'
import { toast } from '@/components/ui/use-toast'
import type { NavigationSubItem } from '@/types/navigation'

/** 首页多选批量导出辅助（自 navigation-content.tsx 拆分，行数棘轮治理）。 */
export async function copySelectedSitesMarkdown(selectedSites: NavigationSubItem[]): Promise<void> {
  const count = selectedSites.length
  if (count === 0) {
    toast({ title: '请先选中站点', description: '按 E 之前，先用 Tab + 空格选中至少一张卡片。' })
    return
  }
  try {
    const md = batchExportSitesToMarkdown(selectedSites, {
      categoryTitle: `58q8批量导读书签 (${count}项)`,
    })
    const result = await copyText(md)
    if (!result.ok) throw new Error(result.reason)
    toast({
      title: '📋 Markdown 已复制',
      description: `已成功将 ${count} 个站点的 Markdown 清单写入系统剪贴板。`,
    })
  } catch {
    toast({
      title: '复制失败',
      description: '请检查浏览器剪贴板写入权限。',
      variant: 'destructive',
    })
  }
}

export function downloadSelectedSitesMarkdown(selectedSites: NavigationSubItem[]): void {
  const count = selectedSites.length
  if (count === 0) {
    toast({ title: '请先选中站点', description: '按 Shift+E 之前，先用 Tab + 空格选中至少一张卡片。' })
    return
  }
  const md = batchExportSitesToMarkdown(selectedSites, {
    categoryTitle: `58q8批量导读书签 (${count}项)`,
  })
  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `navhub-export-${new Date().toISOString().slice(0, 10)}.md`
  a.click()
  URL.revokeObjectURL(url)
  toast({
    title: '📥 Markdown 文件已下载',
    description: `已保存 ${count} 个站点到本地文件。`,
  })
}
