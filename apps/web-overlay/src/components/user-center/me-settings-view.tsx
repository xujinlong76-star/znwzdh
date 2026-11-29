'use client'

/**
 * 「设置」页：全局导航 / 0-RTT / 历史保留 / 遥测等偏好的唯一编辑入口。
 *
 * 数据逻辑在 `hooks/use-me-settings.ts`；本组件只负责四态渲染与反馈。
 * 登录态写云端，匿名态写本机；登录后的首次读取会把本机这一份补交到云端
 * （见 use-me-settings 的 `updatedAt === 0` 分支），本机改动失败时在这里常驻提示并可重试。
 */
import { Footer } from '@/components/footer'
import { useToast } from '@/components/ui/use-toast'
import { CheckCircle2, Loader2 } from 'lucide-react'
import { AnonymousHintInline } from '@/components/user-center/anonymous-hint'
import { SectionState } from '@/components/user-center/section-state'
import { SettingsPanel } from '@/components/user-center/settings-panel'
import { useMeSettings } from '@/hooks/use-me-settings'
import type { UserSettingsPatch } from '@/lib/user-settings'

export function MeSettingsView() {
  const { toast } = useToast()
  const controller = useMeSettings()
  const { state, settings, busy, notice, error, saveError } = controller

  const handleChange = async (patch: UserSettingsPatch, successTitle?: string) => {
    const ok = await controller.patch(patch)
    if (ok) {
      // G8：自动保存统一轻提示「已保存 ✓」，具体改动放描述里。
      // R6：仅首页模块显隐需刷新已打开的首页标签页（首页只在挂载时读一次掩码，
      // navigation-content.tsx 的 personalHidden 无监听），其余项即时生效。
      const needsHomeRefresh = 'hiddenHomeModules' in patch
      toast({
        title: '已保存 ✓',
        description: needsHomeRefresh
          ? `${successTitle ?? '首页模块显示已更新'}；其他已打开的首页标签页刷新后生效。`
          : successTitle,
      })
      return
    }
    toast({
      title: '设置保存失败',
      description: saveError ?? '这次改动没有保存上，当前显示的仍是原值',
      variant: 'destructive',
    })
  }

  const handleRetrySave = async () => {
    const ok = await controller.retrySave()
    if (ok) {
      toast({ title: '已保存 ✓', description: '重试成功' })
      return
    }
    toast({ title: '仍然没保存上', description: '原因见页面内的失败提示，稍后可再重试', variant: 'destructive' })
  }

  const handleRestore = async () => {
    const ok = await controller.restoreDefaults()
    if (ok) {
      toast({ title: '已恢复默认导航偏好设置' })
      return
    }
    toast({
      title: '恢复失败',
      description: saveError ?? '这次改动没有保存上，当前显示的仍是原值',
      variant: 'destructive',
    })
  }

  return (
    <div id="main-content" className="mx-auto w-full max-w-6xl space-y-5 px-4 py-4">
      {/* G6：/me/settings 未接入 UserCenterShell，页内自带 max-w-6xl 容器，与壳层页同口径 */}
      {/* G1：壳层已接顶栏，页内不再挂大标题横幅，只留紧凑标题行 */}
      <div className="space-y-1">
        <h1 className="text-base font-semibold">设置</h1>
        <p className="text-xs text-muted-foreground">
          默认搜索引擎、卡片密度、主题外观、0-RTT、快捷键、历史保留与遥测开关都在这里统一管理。
        </p>
      </div>

      {notice && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-xs text-emerald-700 dark:text-emerald-300"
        >
          <span className="flex items-center gap-1.5 font-medium">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden />
            {notice}
          </span>
          <button
            type="button"
            onClick={controller.dismissNotice}
            className="text-[11px] underline underline-offset-2 opacity-80 hover:opacity-100"
          >
            知道了
          </button>
        </div>
      )}

      {saveError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-xl border border-destructive/30 bg-destructive/5 px-3.5 py-2 text-xs text-destructive-text"
        >
          <span>{saveError}</span>
          <button
            type="button"
            onClick={() => void handleRetrySave()}
            className="shrink-0 text-[11px] font-medium underline underline-offset-2"
          >
            重试保存
          </button>
        </div>
      )}

      {state === 'loading' && (
        <SectionState variant="loading" rows={3} loadingLabel="正在加载偏好设置" />
      )}

      {state === 'error' && (
        <SectionState
          variant="error"
          title="设置暂时取不到"
          description={error ?? '云端暂时不可用，这不代表设置被清空——恢复后原样回来。'}
          onRetry={() => void controller.reload()}
        />
      )}

      {state === 'anonymous' && (
        <AnonymousHintInline>
          当前为本机匿名身份：设置只保存在这个浏览器。登录后会自动把本机偏好同步到云端。
        </AnonymousHintInline>
      )}

      {(state === 'ready' || state === 'anonymous') && (
        <SettingsPanel
          value={settings}
          busy={busy}
          idPrefix="me-settings"
          onChange={(patch, title) => void handleChange(patch, title)}
          onRestoreDefaults={() => void handleRestore()}
        />
      )}

      {busy && (
        <p className="flex items-center gap-2 text-[11px] text-muted-foreground" role="status">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          正在保存…
        </p>
      )}

      <Footer />
    </div>
  )
}
