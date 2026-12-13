'use client'

/**
 * 文件夹卡片合围高亮壳（2026-12-11 ARCH-07 拆分：自 navigation-category-section.tsx 抽出，
 * 行为逐字节等价，只为把原文件压回 2090 行冻结上限内）。
 */
import dynamic from 'next/dynamic'
import { useIsDiyMergeTarget } from '@/components/diy/diy-drag-context'
import type { FolderItemNode } from '@/lib/modular/workspace-layout-v2'
import type { NavigationSubItem } from '@/types/navigation'

const BentoFolderCard = dynamic(
  () => import('@/components/diy/bento-folder-card').then((m) => m.BentoFolderCard),
  { ssr: false, loading: () => null },
)

export function FolderCardWithMergeHighlight({
  folder,
  containerId,
  sites,
  isEditingLayout,
  onRename,
  onExtractSite,
  onTrashFolder,
  linkTarget,
  externalRel,
}: {
  folder: FolderItemNode
  containerId: string
  sites: NavigationSubItem[]
  isEditingLayout: boolean
  onRename: (folderId: string, nextTitle: string) => void
  onExtractSite: (folderId: string, siteId: string) => void
  onTrashFolder: (folderId: string) => void
  linkTarget: '_blank' | '_self'
  externalRel: string
}) {
  "use memo"
  const isMergeTarget = useIsDiyMergeTarget(isEditingLayout ? folder.id : undefined)
  return (
    <BentoFolderCard
      folder={folder}
      containerId={containerId}
      sites={sites}
      isEditingLayout={isEditingLayout}
      isMergeTarget={isMergeTarget}
      onRename={onRename}
      onExtractSite={onExtractSite}
      onTrashFolder={onTrashFolder}
      linkTarget={linkTarget}
      externalRel={externalRel}
    />
  )
}
