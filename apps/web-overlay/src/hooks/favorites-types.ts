/** 收藏夹本地记录类型（自 hooks/useFavorites.ts 拆分，行数棘轮治理）。 */
export interface LocalFavorite {
  siteId: string
  title: string
  href: string
  icon?: string
  description?: string
  note?: string
  tags?: string[]
  folderId?: string | null
  createdAt: number
  updatedAt?: number
  lastOpenedAt?: number
  quickPrefix?: string
  templateUrl?: string
  triageStatus?: 'inbox' | 'read' | 'permanent'
  triageAt?: number
}
