'use client'

/**
 * 展示切换器（Phase 2 瘦身后：只剩对外壳）。
 *
 * 783 行的整块实现已拆进 ./display-mode/：
 * - DisplayModeController：open 状态 / 预览定时器（120ms 进、80ms 缓冲回退）/
 *   两组 radiogroup 键盘模型 / 确认与 Esc 回退 / 滚动锚点（唯一持有者）；
 * - TriggerButton：顶栏触发按钮（新旧 testid 共存见该文件注释）；
 * - AdaptiveContainer：桌面 Popover / 移动 Bottom Sheet（46vh 定高）；
 * - DisplayPanelContent：骨架 + 质感 + 间距 + 字段手风琴；
 * - LayoutThumbnail / LayoutOptionCard：5 骨架缩略图与选项卡。
 *
 * 本文件只保留对外 API（variant/className/defaultOpen），不许再长回
 * 第二套预览定时器/焦点逻辑。旧的 ModeSvgWireframe（11 个旧风格分支）
 * 已由 LayoutThumbnail 的 5 骨架分支替代，不再导出。
 */
import { DisplayModeController } from './display-mode/DisplayModeController'

export interface SiteDisplayModeSwitcherProps {
  /** `toolbar` = 顶栏弹出式视觉画廊面板（桌面 Popover / 移动端 Bottom Sheet）；`inline` = 外观设置小窗内直接平铺 */
  variant?: 'toolbar' | 'inline'
  className?: string
  defaultOpen?: boolean
}

export function SiteDisplayModeSwitcher({
  variant = 'toolbar',
  className,
  defaultOpen = false,
}: SiteDisplayModeSwitcherProps) {
  return <DisplayModeController variant={variant} className={className} defaultOpen={defaultOpen} />
}
