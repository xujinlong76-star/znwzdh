'use client'

import { useRef, useState } from 'react'
import type { CloudSyncResult, FavoritesApi, LocalFavorite } from '@/hooks/useFavorites'
import { resolveMovedSiteIdById } from '@/lib/favorites-live-resolve'
import { getIdentity } from '@/lib/identity'
import { validateQuicklink } from '@/lib/quicklinks'

interface Options {
  updateLocal: FavoritesApi['updateMeta']
  identityReady: { ready: boolean; identity: string | null; isAnonymous: boolean }
  busy: boolean
  setBusy: (busy: boolean) => void
  sync: () => Promise<CloudSyncResult>
  report: (status: 'success' | 'error', message: string) => void
}

export function useQuicklinkEditor({ updateLocal, identityReady, busy, setBusy, sync, report }: Options) {
  const [editingSiteId, setEditingSiteId] = useState<string | null>(null)
  const [prefix, setPrefix] = useState('')
  const [template, setTemplate] = useState('')
  const [error, setError] = useState<string | null>(null)
  const pending = useRef(false)

  const close = () => {
    setEditingSiteId(null)
    setError(null)
  }

  function open(site: LocalFavorite) {
    setEditingSiteId(site.siteId)
    setPrefix(site.quickPrefix ?? '')
    setTemplate(site.templateUrl ?? '')
    setError(null)
  }

  /** 两字段一起保存；用既有批量同步确认落库并结算脏标记。 */
  async function persist(siteId: string, pair: { quickPrefix: string | null; templateUrl: string | null }) {
    if (busy || pending.current || !identityReady.ready) return
    if (!updateLocal(siteId, pair)) {
      setError('快捷链接未能保存到本机，请重试。')
      return
    }
    close()
    const identity = identityReady.identity
    if (!identity || identityReady.isAnonymous || getIdentity() !== identity) return

    pending.current = true
    setBusy(true)
    let confirmed = false
    try {
      const result = await sync()
      const canonicalId = resolveMovedSiteIdById(siteId)
      confirmed = Boolean(result.ok && result.cloud?.some((item) =>
        item.siteId === canonicalId &&
        (item.quickPrefix ?? null) === pair.quickPrefix &&
        (item.templateUrl ?? null) === pair.templateUrl,
      ))
    } catch {
      // 保留本机改动，沿现有同步入口重试。
    } finally {
      pending.current = false
      setBusy(false)
    }
    if (getIdentity() !== identity) return
    if (confirmed) report('success', '快捷链接已同步到云端')
    else report('error', '快捷链接的变更仅保存在本机，尚未同步到云端；请稍后在收藏页重试同步')
  }

  function save(siteId: string) {
    const checked = validateQuicklink({ prefix, templateUrl: template })
    if (!checked.ok) {
      setError(checked.message)
      return
    }
    void persist(siteId, { quickPrefix: checked.prefix, templateUrl: checked.templateUrl })
  }

  function clear(siteId: string) {
    void persist(siteId, { quickPrefix: null, templateUrl: null })
  }

  return { editingSiteId, prefix, template, error, setPrefix, setTemplate, open, close, save, clear }
}
