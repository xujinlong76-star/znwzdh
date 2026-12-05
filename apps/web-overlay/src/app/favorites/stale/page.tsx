'use client'

/**
 * 「好久没打开」视图（/favorites/stale）。
 *
 * 今日重温的另一半：/brief 的岛只推 3 条轻提醒，这里是完整的分拣台——
 * 全部超过 90 天没有记录到的打开的收藏，按最久没打开排前面，每条都能
 * 一键重开 / 归档 / 删除；归档过的列在下面，可恢复。
 *
 * 口径（与 lib/resurface 一致）：登录用户按本机 + 云端合并后的记录算「没打开」
 * （另一台设备上打开的也计入）；匿名用户仍是「没打开」= 本机没记录到打开，
 * 另一台设备或另一个浏览器里打开的，本机看不到，所以这里可能比你实际打开的
 * 要多——文案按登录态分流写，不把任何一条说成「你肯定没看过」。
 * 归档只保存在本机；删除是真删（走收藏 remove 的同一条路，云端也会删）。
 */

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { Container } from '@/components/ui/container'
import { EmptyState } from '@/components/ui/empty-state'
import { Footer } from '@/components/footer'
import { Button } from '@/components/ui/button'
import { useFavorites } from '@/hooks/useFavorites'
import { useIdentityReady } from '@/hooks/useIdentityReady'
import { useMergedVisits } from '@/lib/resurface-visits'
import { selectStaleFavorites, type ResurfacedFavorite } from '@/lib/resurface'
import {
  archiveItems,
  readArchivedFavorites,
  unarchiveItems,
  writeArchivedFavorites,
  type ArchivedFavoriteItem,
} from '@/lib/favorites-archive'
import { ResurfaceRow } from '@/components/resurface-row'
import { UserCenterNav } from '@/components/user-center/user-center-nav'
import { Archive, History, Undo2 } from 'lucide-react'

/**
 * 好久没打开页：长期未访问的收藏与归档柜。
 * 访问记录本机 + 云端合并。
 */
export default function StaleFavoritesPage() {
  const favorites = useFavorites()
  // 登录态（与接力卡云端同步同款判定）：只有登录用户才取云端 visits；
  // 匿名用户不发任何云端请求，行为与接线前一致。
  const identityReady = useIdentityReady()
  const isLoggedIn =
    identityReady.ready && !identityReady.isAnonymous && !!identityReady.identity
  // 本机 + 云端合并后的最近访问（云端取不到时回落本机-only，见 lib/resurface-visits）。
  const { visits, loaded: visitsLoaded } = useMergedVisits(isLoggedIn)
  const [archived, setArchived] = useState<ArchivedFavoriteItem[]>(() =>
    typeof window === 'undefined' ? [] : readArchivedFavorites(),
  )
  const [notice, setNotice] = useState<string | null>(null)

  const stale = useMemo(
    () => (favorites.ready && visitsLoaded ? selectStaleFavorites(favorites.items, visits, Date.now()) : []),
    [favorites, visits, visitsLoaded],
  )

  // 重新打开收藏并记一次打开
  const handleReopen = (siteId: string) => {
    favorites.recordOpened(siteId)
  }

  // 把收藏归档，本地写失败时提示
  const handleArchive = (item: ResurfacedFavorite) => {
    const next = archiveItems(archived, item, Date.now())
    if (!writeArchivedFavorites(next)) {
      setNotice('归档失败：本机存储写不进去，收藏还在原处')
      return
    }
    setArchived(next)
    favorites.remove(item.siteId)
    setNotice(`已归档「${item.title}」，可在回收站恢复`)
  }

  // 删除不确认：favorites.remove() 已推撤销条 + 写回收站快照，
  // 8 秒内可撤销，30 天内可在回收站恢复（旧文案说删了就回不来是错的，
  // 服务端只是墓碑，已改掉）。
  const handleDelete = (item: ResurfacedFavorite) => {
    favorites.remove(item.siteId)
    setNotice(`已删除「${item.title}」，8 秒内可撤销，也可在回收站恢复`)
  }

  // 从归档柜把收藏恢复回来（经导入链路）
  const handleRestore = (item: ArchivedFavoriteItem) => {
    const result = favorites.importJson(
      JSON.stringify({
        version: 1,
        items: [
          {
            siteId: item.siteId,
            title: item.title,
            href: item.href,
            icon: item.icon,
            description: item.description,
            note: item.note,
            tags: item.tags,
            folderId: item.folderId,
            createdAt: item.createdAt,
          },
        ],
      }),
    )
    if (!result.ok || (result.imported === 0 && result.updated === 0 && result.alreadyExisted === 0)) {
      setNotice(`恢复失败：${result.error ?? '这条收藏没能重新加入'}`)
      return
    }
    const { items } = unarchiveItems(archived, item.siteId)
    if (!writeArchivedFavorites(items)) {
      setNotice(`「${item.title}」已恢复到收藏，但归档柜没能同步清掉（本机存储写不进去）`)
      return
    }
    setArchived(items)
    setNotice(`已把「${item.title}」恢复到收藏`)
  }

  const loaded = favorites.ready && visitsLoaded

  return (
    <Container as="main" id="main-content">
      <div className="py-4 sm:py-8 space-y-5 sm:space-y-6">
        <UserCenterNav />
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-extrabold tracking-tight">
            <History className="h-6 w-6 text-amber-500" aria-hidden />
            好久没打开
          </h1>
          <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
            {isLoggedIn
              ? '超过 90 天没有在任何设备上打开过的收藏，按最久没打开的排在前面。按你的账号记录算，另一台设备上打开的也计入。点开就能重开，不想要的归档（可恢复）或删除。'
              : '超过 90 天没有在本机打开过的收藏，按最久没打开的排在前面。只按本机记录算——另一台设备上打开的不计入，所以这里可能比你实际打开的要多。点开就能重开，不想要的归档（可恢复）或删除。'}
          </p>
        </div>

        {notice ? (
          <p className="rounded-lg border bg-muted/40 p-3 text-xs text-muted-foreground">{notice}</p>
        ) : null}

        {!loaded ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-20 animate-pulse rounded-xl border bg-card/50" />
            ))}
          </div>
        ) : stale.length === 0 && archived.length === 0 ? (
          <EmptyState
            icon={History}
            iconTone="success"
            title="没有好久没打开的收藏"
            description="要么收藏都还新鲜，要么你最近都翻过它们。攒下新收藏、放上 90 天没打开，它就会出现在这里等你重温。"
            action={
              <Button asChild size="sm" variant="outline" className="text-xs">
                <Link href="/favorites">回我的收藏</Link>
              </Button>
            }
          />
        ) : (
          <>
            {stale.length > 0 ? (
              <section aria-label="好久没打开的收藏">
                <p className="mb-3 text-xs text-muted-foreground">共 {stale.length} 个收藏超过 90 天没打开</p>
                <ul className="space-y-2">
                  {stale.map((item) => (
                    <ResurfaceRow
                      key={item.siteId}
                      item={item}
                      isLoggedIn={isLoggedIn}
                      onReopen={handleReopen}
                      onArchive={handleArchive}
                      onDelete={handleDelete}
                    />
                  ))}
                </ul>
              </section>
            ) : (
              <p className="text-sm text-muted-foreground">没有好久没打开的收藏——最近都翻过，很好。</p>
            )}

            {archived.length > 0 ? (
              <section aria-label="已归档的收藏">
                <h2 className="mb-3 flex items-center gap-2 text-base font-semibold">
                  <Archive className="h-5 w-5 text-muted-foreground" aria-hidden />
                  已归档（{archived.length}）
                </h2>
                <p className="mb-3 text-xs text-muted-foreground">归档只保存在本机，恢复后会重新回到收藏。</p>
                <ul className="space-y-2">
                  {archived.map((item) => (
                    <li key={item.siteId} className="flex items-center gap-3 rounded-xl border bg-card p-3">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold">{item.title}</p>
                        <p className="mt-0.5 truncate text-xs text-muted-foreground">
                          归档于 {new Date(item.archivedAt).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' })}
                        </p>
                      </div>
                      <Button size="sm" variant="outline" className="h-8 shrink-0 text-xs" onClick={() => handleRestore(item)}>
                        <Undo2 className="mr-1 h-3.5 w-3.5" aria-hidden />
                        恢复
                      </Button>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </>
        )}
      </div>
      <Footer />
    </Container>
  )
}
