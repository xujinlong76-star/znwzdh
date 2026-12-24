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

interface SiteDisplayModeSwitcherProps {
  /** `toolbar` = 顶栏弹出式视觉画廊面板（桌面 Popover / 移动端 Bottom Sheet）；`inline` = 外观设置小窗内直接平铺 */
  variant?: 'toolbar' | 'inline'
  className?: string
  defaultOpen?: boolean
  /** 面板开合回调（顶栏据此在面板关闭后收起「更多」菜单） */
  onOpenChange?: (open: boolean) => void
}

/**
 * 站点展示模式切换器：工具栏 / 菜单两种形态，切换网格、玻璃坞、杂志等展示模式。
 * @param variant 形态（默认 toolbar）
 * @param className 追加类名
 * @param defaultOpen 默认是否展开
 * @param onOpenChange 面板开合回调
 * @returns 展示模式切换器
 */
export function SiteDisplayModeSwitcher({
  variant = 'toolbar',
  className,
  defaultOpen = false,
  onOpenChange,
}: SiteDisplayModeSwitcherProps) {
  return (
    <DisplayModeController
      variant={variant}
      className={className}
      defaultOpen={defaultOpen}
      onOpenChange={onOpenChange}
    />
  )
}
