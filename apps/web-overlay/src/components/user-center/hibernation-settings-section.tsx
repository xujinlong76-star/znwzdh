'use client'

import { Moon } from 'lucide-react'
import { useHibernationSettings, writeHibernationSettings } from '@/hooks/useHibernationSettings'
import {
  HIBERNATION_THRESHOLD_DAY_OPTIONS,
  type HibernationThresholdDays,
} from '@/lib/favorites-hibernation'
import { SettingsSelect, ToggleRow } from './settings-primitives'

/**
 * 冬眠收藏（本机设置）：只动本机 localStorage，不走服务端用户设置。
 * 从 settings-panel.tsx 拆出以保持巨型文件行数在棘轮基线以下。
 */
export function HibernationSettingsSection({ busy, idPrefix }: { busy: boolean; idPrefix: string }) {
  const hibernation = useHibernationSettings()
  return (
    <div className="mt-4 rounded-xl border border-border/70 bg-background/50 p-4">
      <h3 className="flex items-center gap-2 text-xs font-semibold">
        <Moon className="h-4 w-4 text-muted-foreground" aria-hidden />
        冬眠收藏
      </h3>
      <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
        长期没打开的收藏自动沉到收藏页底部的折叠区，不删除、不移出，随时能唤醒。
        只存这台设备，不会上传到云端；改阈值后，已有收藏的冬眠状态跟着变。
        上面的「恢复默认偏好」只恢复云端偏好，不重置这里的冬眠设置。
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <ToggleRow
          title="冬眠收藏"
          hint={
            hibernation.enabled
              ? '超过阈值没打开的收藏沉到底部折叠区'
              : '已关闭：全部收藏按原来顺序显示，冬眠区不出现'
          }
          enabled={hibernation.enabled}
          busy={busy}
          onToggle={() => writeHibernationSettings({ enabled: !hibernation.enabled })}
        />
        <div className="space-y-1.5">
          <label htmlFor={`${idPrefix}-hibernation-threshold-days`} className="block text-xs font-medium text-foreground">
            冬眠阈值
          </label>
          <SettingsSelect
            id={`${idPrefix}-hibernation-threshold-days`}
            label="冬眠阈值"
            value={hibernation.thresholdDays}
            disabled={busy || !hibernation.enabled}
            onChange={(e) =>
              writeHibernationSettings({ thresholdDays: Number(e.target.value) as HibernationThresholdDays })
            }
          >
            {HIBERNATION_THRESHOLD_DAY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </SettingsSelect>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            超过这个天数本机没记录到打开，就沉到冬眠区（待读箱 / 已读不参与）。
          </p>
        </div>
      </div>
    </div>
  )
}
