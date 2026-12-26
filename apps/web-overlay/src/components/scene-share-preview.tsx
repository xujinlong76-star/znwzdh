'use client'

/**
 * 场景分享链接预览（/?scene-share=…）：首页根组件无条件挂载，
 * portal 到 body 渲染——桌面/半屏/手机全视口可见。
 *
 * 2026-12-26 返修：旧实现把预览挂在 SceneSwitcher 内，而它只挂在
 * 半屏坞（640–1024px 才显示、其余 display:none）与外观向导（打开
 * 才挂载）里，桌面/手机打开分享链接时预览藏在隐藏容器内、参数还
 * 被隐藏实例先行摘掉，功能等于不存在。现与 SceneSwitcher 解耦：
 * 只有本组件读/摘分享参数；payload 先存模块级 pending 再摘参数，
 * 组件卸载重挂（如首页重渲染）仍能恢复预览，用户装入/关闭后才清。
 */
import React from 'react'
import { createPortal } from 'react-dom'
import { Download, X } from 'lucide-react'
import { Button } from '@/registry/new-york/ui/button'
import { useToast } from '@/components/ui/use-toast'
import {
  SCENE_SHARE_PARAM,
  decodeSceneShare,
  installSharedScene,
} from '@/lib/modular/scene-share'
import {
  broadcastUserScenesChanged,
  browserUserSceneStorage,
  loadUserScenes,
  saveUserScenes,
  type UserScene,
} from '@/lib/modular/user-scenes'

type SharedPreview =
  | { kind: 'scene'; scene: UserScene; notes: string[] }
  | { kind: 'error'; reason: string }

/** 已摘参数但用户尚未处理（装入/关闭）的分享 payload，跨重挂保留 */
let pendingSharePayload: string | null = null

/**
 * 分享场景预览横幅：只预览不自动装入，装不装由用户点；
 * 损坏/超长 payload 显示诚实报错。无分享参数时渲染 null。
 */
export function SceneSharePreview() {
  const { toast } = useToast()
  const [preview, setPreview] = React.useState<SharedPreview | null>(null)
  const installRef = React.useRef<HTMLButtonElement>(null)

  React.useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const payload = params.get(SCENE_SHARE_PARAM)
    if (payload !== null) {
      // 先存 pending 再摘参数：刷新不重复弹，重挂不丢预览
      pendingSharePayload = payload
      params.delete(SCENE_SHARE_PARAM)
      const rest = params.toString()
      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}${rest ? `?${rest}` : ''}${window.location.hash}`,
      )
    }
    if (pendingSharePayload === null) return
    const decoded = decodeSceneShare(pendingSharePayload)
    setPreview(
      decoded.ok
        ? { kind: 'scene', scene: decoded.scene, notes: decoded.notes }
        : { kind: 'error', reason: decoded.reason },
    )
  }, [])

  // 预览出现时把焦点移到装入/关闭按钮，键盘用户可达；Esc 关闭
  React.useEffect(() => {
    if (!preview) return
    installRef.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismiss()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // dismiss 只清模块 pending 与本地状态，引用稳定语义
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview])

  const dismiss = () => {
    pendingSharePayload = null
    setPreview(null)
  }

  // 一键装入：点击时读最新 doc 只追加，不自动切换；超限/写失败诚实报错
  const handleInstall = () => {
    if (!preview || preview.kind !== 'scene') return
    const storage = browserUserSceneStorage()
    if (!storage) {
      toast({
        title: '装入分享场景失败',
        description: '本地存储不可用，场景没有保存下来。',
        variant: 'destructive',
      })
      return
    }
    const installed = installSharedScene(loadUserScenes(storage).doc, preview.scene)
    if (!installed.ok || !installed.doc || !installed.scene) {
      toast({
        title: '装入分享场景失败',
        description: installed.reason ?? '请稍后再试。',
        variant: 'destructive',
      })
      return
    }
    if (!saveUserScenes(storage, installed.doc)) {
      toast({
        title: '装入分享场景失败',
        description: '本地存储写入失败，场景没有保存下来。',
        variant: 'destructive',
      })
      return
    }
    broadcastUserScenesChanged()
    dismiss()
    toast({
      title: `已装入场景「${installed.scene.name}」`,
      description: installed.duplicateName
        ? '已有同名场景，请注意区分。在「场景」下拉里点它即可切换。'
        : '在「场景」下拉里点它即可切换；装入不会改变你当前的页面。',
    })
  }

  if (!preview) return null

  const customCategoryCount =
    preview.kind === 'scene' ? preview.scene.layout.customCategories.length : 0
  const hasCustomWallpaper =
    preview.kind === 'scene' && Boolean(preview.scene.layout.customWallpaperUrl?.trim())

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="分享场景预览"
      className="fixed inset-x-4 bottom-4 z-50 mx-auto max-w-md rounded-xl border border-border bg-background p-4 shadow-lg"
    >
      {preview.kind === 'error' ? (
        <>
          <p className="text-sm font-medium">这个分享链接装不了</p>
          <p className="mt-1 text-sm text-muted-foreground">{preview.reason}</p>
          <div className="mt-3 flex justify-end">
            <Button size="sm" variant="outline" ref={installRef} onClick={dismiss}>
              <X className="mr-1 h-3.5 w-3.5" />
              关闭
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="text-sm font-medium">
            有人分享了一个场景：{preview.scene.icon ? `${preview.scene.icon} ` : ''}
            {preview.scene.name}
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            置顶 {preview.scene.pinnedSiteIds.length} 个站点 ·{' '}
            {preview.scene.theme.skinName ?? '系统默认皮肤'}
            {preview.scene.theme.mode === 'dark'
              ? ' · 深色'
              : preview.scene.theme.mode === 'light'
                ? ' · 浅色'
                : ''}
            {customCategoryCount > 0
              ? ` · 含 ${customCategoryCount} 个自定义分类（可能带外部链接）`
              : ''}
            {hasCustomWallpaper ? ' · 含自定义壁纸' : ''}
            。装入只存到本机场景列表，不会改变你当前的页面，也不需要登录。
          </p>
          {preview.notes.length > 0 && (
            <p className="mt-1 text-xs text-muted-foreground">{preview.notes.join('；')}</p>
          )}
          <div className="mt-3 flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={dismiss}>
              不装了
            </Button>
            <Button size="sm" ref={installRef} onClick={handleInstall}>
              <Download className="mr-1 h-3.5 w-3.5" />
              一键装入我的场景
            </Button>
          </div>
        </>
      )}
    </div>,
    document.body,
  )
}
