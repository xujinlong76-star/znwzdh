'use client'

/**
 * 「设置」页：全局导航 / 0-RTT / 历史保留 / 遥测等偏好的唯一编辑入口，
 * 并承接原 /preferences 的个性化画像与 AI 配置分区（2026-12-11 双设置面
 * 合并：/preferences 配置层重定向到本页，画像与 AI 卡的存储/接口不变）。
 *
 * 数据逻辑在 `hooks/use-me-settings.ts`；本组件只负责四态渲染与反馈。
 * 登录态写云端，匿名态写本机；登录后的首次读取会把本机这一份补交到云端
 * （见 use-me-settings 的 `updatedAt === 0` 分支），本机改动失败时在这里常驻提示并可重试。
 * 画像分区自带身份监听与四态，与设置主体的取数互不依赖，主体取数失败时仍可达。
 */
import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
import { useToast } from '@/components/ui/use-toast'
import { CheckCircle2, Loader2, Settings2 } from 'lucide-react'
import { CenterPageHeader } from '@/components/user-center/center-page-header'
import { AnonymousHintInline } from '@/components/user-center/anonymous-hint'
import { SectionState } from '@/components/user-center/section-state'
import { SettingsPanel } from '@/components/user-center/settings-panel'
import { AiSettingsSection, PreferenceProfileSection } from '@/components/user-center/preference-profile-section'
import { useMeSettings } from '@/hooks/use-me-settings'
import type { UserSettingsPatch } from '@/lib/user-settings'

/**
 * 我的设置视图：导航偏好设置的读写与重试。
 * @returns 我的设置视图
 */
export function MeSettingsView() {
  const { toast } = useToast()
  const controller = useMeSettings()
  const { state, settings, busy, notice, error, saveError } = controller

  // 改一项偏好设置：保存失败提示原因
  const handleChange = async (patch: UserSettingsPatch, successTitle?: string) => {
    const ok = await controller.patch(patch)
    if (ok) {
      toast({ title: successTitle ?? '偏好设置已保存并校验通过' })
      return
    }
    toast({
      title: '设置保存失败',
      description: saveError ?? '这次改动没有保存上，当前显示的仍是原值',
      variant: 'destructive',
    })
  }

  // 重试保存偏好设置：仍失败提示稍后再试
  const handleRetrySave = async () => {
    const ok = await controller.retrySave()
    if (ok) {
      toast({ title: '已重试成功，偏好设置已保存' })
      return
    }
    toast({ title: '仍然没保存上', description: '原因见页面内的失败提示，稍后可再重试', variant: 'destructive' })
  }

  // 恢复默认导航偏好设置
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
    <Container as="main" id="main-content" className="min-h-[100dvh] space-y-5 pb-8 pt-3 sm:space-y-6 sm:pb-10 sm:pt-4">
      <CenterPageHeader
        title="设置"
        icon={Settings2}
        eyebrow="导航与隐私"
        back={{ href: '/me', label: '用户中心' }}
        description="默认搜索引擎、卡片密度、主题外观、0-RTT、快捷键、历史保留与遥测开关都在这里统一管理；个性化画像与 AI 配置也已并入本页下方。"
      />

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

      {/* DS1204-D：状态区预留高度——loading 骨架(3 行)与 SettingsPanel 高度差
          会把同容器内的页脚顶移（390px 实测 CLS 0.325）。 */}
      <div className="min-h-[85vh]">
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
      </div>

      {/* 原 /preferences 两分区（2026-12-11 合并）：画像自带四态，主体取数
          失败/加载中时也照常渲染，用户仍能查看与重置画像、改 AI 配置。 */}
      <PreferenceProfileSection />
      <AiSettingsSection />

      {busy && (
        <p className="flex items-center gap-2 text-[11px] text-muted-foreground" role="status">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          正在保存…
        </p>
      )}

      <Footer />
    </Container>
  )
}
