'use client'

/**
 * 统一空态（P1-4 设计系统样板组件之一）。
 *
 * 此站点各列表页的空态写法长期不统一：有的只有一行灰字（死路），
 * 有的图标颜色硬编码（`text-emerald-500`，暗色下发脏），有的缺主行动。
 * 约定统一为「图标 + 一句解释 + 一个主行动」三件套：
 *
 *   - **图标**：语义化，告诉用户「这里本该有什么」；
 *   - **解释**：一句话说清为什么空、数据去哪了（不是用户的操作失误）；
 *   - **行动**：永远给一个下一步按钮，让空态是「路口」不是「墙」。
 *
 * 样式全部走 token（`text-primary` / `bg-muted` / `border-border` …），
 * 不出现硬编码色值，暗色模式自动跟随。
 */
import { isValidElement, type ComponentType, type ReactNode } from 'react'
import { cn } from '@/lib/utils'

interface EmptyStateProps {
  /**
   * 语义图标：两种传法。
   *   - 客户端调用方：传 lucide 组件（如 Flame），由本组件统一套尺寸与主色；
   *   - 服务端调用方：必须传已渲染好的图标元素（如 <Flame className="…" />），
   *     不能把组件函数直接传给客户端组件——RSC 边界无法序列化函数，
   *     预渲染会报「Functions cannot be passed directly to Client Components」
   *     （/brief 曾因此让 isr-build 整步失败）。元素传法时尺寸与主色由调用方自带。
   */
  icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean }> | ReactNode
  /** 标题：短句，说明「这里本该有什么」 */
  title: string
  /** 解释：为什么空、数据在哪（可选但强烈建议给） */
  description?: ReactNode
  /** 主行动：一个按钮 / 链接（可选） */
  action?: ReactNode
  /** 图标主色：默认 primary；需要中性或成功语义时可指定 */
  iconTone?: 'primary' | 'muted' | 'success' | 'warning'
  className?: string
}

const ICON_TONE: Record<NonNullable<EmptyStateProps['iconTone']>, string> = {
  primary: 'text-primary',
  muted: 'text-muted-foreground',
  success: 'text-emerald-700 dark:text-emerald-400',
  warning: 'text-amber-700 dark:text-amber-400',
}

/**
 * 是不是「可直接实例化的组件」。
 *
 * lucide 图标是 forwardRef 对象（typeof === 'object'，带 $$typeof/render），
 * 不是函数——只判 typeof === 'function' 会把图标当成 ReactNode 原样渲染，
 * 预渲染直接报「Objects are not valid as a React child」，
 * /hot 在中枢不可达、两榜皆空时必然撞上（next build 失败根因）。
 * nav-icon.tsx 的 isIconLike 同款判定。
 */
function isComponentType(
  value: unknown,
): value is ComponentType<{ className?: string; 'aria-hidden'?: boolean }> {
  if (typeof value === 'function') return true
  if (typeof value !== 'object' || value === null || !('$$typeof' in value)) return false
  // 已渲染的元素（$$typeof 为 react.element）不是组件类型：把它当组件实例化
  // 会逐字报「Element type is invalid … got: object」。元素由 isValidElement
  // 分支处理；这里只排除它，不让误判兜底把元素当组件（2026-11-23 /brief 定位：
  // 服务端创建的图标元素传过 RSC 边界后走到了这条误判路）。
  if ((value as { $$typeof?: symbol }).$$typeof === Symbol.for('react.element')) return false
  return true
}

/**
 * 空态：图标、标题、描述与操作按钮。
 * @param icon 图标
 * @param title 标题
 * @param description 描述
 * @param action 操作按钮
 * @param iconTone 图标主色（默认 primary）
 * @param className 追加类名
 * @returns 空态
 */
export function EmptyState({
  icon,
  title,
  description,
  action,
  iconTone = 'primary',
  className,
}: EmptyStateProps) {
  "use memo"
  // 组件传法由本组件套尺寸与主色；元素传法（服务端调用方）直接渲染，尺寸与主色已由调用方带好；
  // 其余节点（字符串等）原样渲染。
  const Icon = icon
  const iconNode = isValidElement(Icon) ? (
    Icon
  ) : isComponentType(Icon) ? (
    <Icon className={cn('w-6 h-6', ICON_TONE[iconTone])} aria-hidden />
  ) : (
    Icon
  )
  return (
    <div
      className={cn(
        'rounded-2xl border border-dashed border-border/80 p-10 sm:p-12 text-center max-w-lg mx-auto space-y-3 bg-card/40 my-6',
        className,
      )}
    >
      <div className="w-12 h-12 rounded-xl bg-muted/60 flex items-center justify-center mx-auto border border-border/40">
        {iconNode}
      </div>
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      {description ? (
        <p className="text-xs text-muted-foreground leading-relaxed">{description}</p>
      ) : null}
      {action ? <div className="pt-2">{action}</div> : null}
    </div>
  )
}
