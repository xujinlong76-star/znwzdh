'use client'

import { useEffect, useState } from 'react'
import { fetchPluginDetail, type HubPluginItem } from '@/lib/navhub-api/plugins'
import { marketplaceInstallDetail, type MarketplaceCard } from '@/lib/plugins/marketplace-card'
import type { stageWorkspacePreset } from '@/lib/plugins/preset-staging'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { AccessibleDialogContent } from '@/components/ui/accessible-dialog'
import { PluginInstallModal } from './plugin-install-modal'

interface MarketplaceInstallDialogProps {
  card: MarketplaceCard
  mode: 'install' | 'uninstall' | 'upgrade'
  identity?: string
  onOpenChange: (open: boolean) => void
  onSuccess?: () => void
  onApplyPreset?: (preset: Parameters<typeof stageWorkspacePreset>[2], mode: 'append' | 'replace') => void
}

type DetailState = { status: 'loading' | 'failed' } | { status: 'ready'; plugin: HubPluginItem }

/** Mounted only after a deliberate card action; changing the target unmounts and aborts the old read. */
export function MarketplaceInstallDialog({
  card, mode, identity, onOpenChange, onSuccess, onApplyPreset,
}: MarketplaceInstallDialogProps) {
  const { slug, kind } = card
  const [attempt, setAttempt] = useState(0)
  const [detail, setDetail] = useState<DetailState>({ status: 'loading' })

  useEffect(() => {
    const controller = new AbortController()
    void fetchPluginDetail(slug, identity, undefined, controller.signal).then((response) => {
      if (controller.signal.aborted) return
      const plugin = marketplaceInstallDetail({ slug, kind }, response)
      setDetail(plugin ? { status: 'ready', plugin } : { status: 'failed' })
    }).catch(() => {
      if (!controller.signal.aborted) setDetail({ status: 'failed' })
    })
    return () => controller.abort()
  }, [slug, kind, identity, attempt])

  if (detail.status === 'ready') {
    return (
      <PluginInstallModal
        plugin={detail.plugin}
        mode={mode}
        identity={identity}
        open
        onOpenChange={onOpenChange}
        onSuccess={onSuccess}
        onApplyPreset={onApplyPreset}
      />
    )
  }

  const failed = detail.status === 'failed'
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <AccessibleDialogContent
        title={`加载「${card.name}」的插件详情`}
        description="获取完整清单后才能预览或确认操作。"
      >
        <p role={failed ? 'alert' : 'status'}>
          {failed ? '插件详情加载失败，未执行任何操作。' : `正在加载「${card.name}」的插件详情…`}
        </p>
        {failed && (
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" onClick={() => {
              setDetail({ status: 'loading' })
              setAttempt((previous) => previous + 1)
            }}>重试</Button>
            <a className="text-sm text-primary underline" href={mode === 'uninstall'
              ? '/marketplace/installed'
              : `/marketplace/${encodeURIComponent(slug)}`}>
              {mode === 'uninstall' ? '前往已安装插件' : '前往插件详情'}
            </a>
          </div>
        )}
      </AccessibleDialogContent>
    </Dialog>
  )
}
