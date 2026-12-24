'use client'

import { ChevronDown, Monitor, RotateCcw } from 'lucide-react'
import type { KeyboardEvent } from 'react'
import { cn } from '@/lib/utils'
import type { ContentDensity } from '@/components/density-provider'
import type { ViewModeConfig } from '@/lib/modular/card-display-modes'
import type { DensityId, DisplayFields, LayoutId, SurfaceId } from '@/lib/display-mode/types'
import {
  DENSITY_META,
  DENSITY_ORDER,
  FIELD_META,
  LAYOUT_META,
  LAYOUT_ORDER,
  SURFACE_META,
  SURFACE_ORDER,
} from './display-mode-meta'
import { LayoutOptionCard } from './LayoutOptionCard'

const DENSITY_PILLS: Array<{ id: ContentDensity; label: string }> = [
  { id: 'dense', label: '紧凑' },
  { id: 'comfortable', label: '标准' },
  { id: 'spacious', label: '宽松' },
]

export interface DisplayPanelContentProps {
  /** 移动 Sheet 内：hover 预览关闭（触屏无 hover），选项改为单列。 */
  sheet?: boolean
  /** 已提交的骨架 / 质感 / 密度（选中态只认提交值，预览不改选中态）。 */
  currentLayout: LayoutId
  currentSurface: SurfaceId
  currentDensity: DensityId
  /** 已提交的字段偏好（开关只认偏好值，不认 resolver 交集后的有效值——
   *  否则切到 launchpad 时简介开关会显示为关，尽管用户偏好仍是开）。 */
  fields: DisplayFields
  /** 骨架能力缺失导致的置灰（与用户是否关掉该字段无关——关掉≠置灰）。 */
  disabledControls: { desc: boolean; tags: boolean; health: boolean }
  hoveredLayout: LayoutId | null
  hoveredSurface: SurfaceId | null
  mobileFallbackMeta: ViewModeConfig | null
  currentMeta: ViewModeConfig
  /** UI 密度档（dense/comfortable/spacious），由 useDensity 提供。 */
  density: ContentDensity
  isCustomMode: boolean
  fieldsOpen: boolean
  onToggleFieldsOpen: () => void
  focusedLayoutIndex: number
  focusedSurfaceIndex: number
  layoutButtonRef: (index: number) => (el: HTMLButtonElement | null) => void
  surfaceButtonRef: (index: number) => (el: HTMLButtonElement | null) => void
  onPreviewLayout: (layout: LayoutId) => void
  onPreviewSurface: (surface: SurfaceId) => void
  /** 面板整体 mouse-leave：带 80ms 缓冲回退（控制器负责计时）。 */
  onLeavePreview: () => void
  onSelectLayout: (layout: LayoutId) => void
  onSelectSurface: (surface: SurfaceId) => void
  onSelectDensity: (density: DensityId) => void
  onToggleField: (key: 'showDesc' | 'showTags' | 'showHealth', value: boolean) => void
  onResetDefault: () => void
  onLayoutKeyDown: (e: KeyboardEvent<HTMLButtonElement>, index: number) => void
  onSurfaceKeyDown: (e: KeyboardEvent<HTMLButtonElement>, index: number) => void
}

/**
 * 展示面板内容（从 SiteDisplayModeSwitcher 的 renderGalleryBody 拆出）。
 *
 * 结构：骨架 radiogroup（5 个 LayoutOptionCard，card 为默认推荐通栏）
 * + 质感 radiogroup（4 个 surface-opt）+ 间距三 pill（保留既有行为，
 * 点击即提交）+ 字段手风琴（3 个 field-toggle 开关）。
 *
 * 字段手风琴的入口就放在展示面板内（研究报告 I8 的定点：字段开关的
 * store 有 toggleCardElement API，但此前没有 UI 入口；手风琴默认展开，
 * 折叠后开关仍可通过 data-testid 定位）。
 */
export function DisplayPanelContent({
  sheet = false,
  currentLayout,
  currentSurface,
  currentDensity,
  fields,
  disabledControls,
  hoveredLayout,
  hoveredSurface,
  mobileFallbackMeta,
  currentMeta,
  density,
  isCustomMode,
  fieldsOpen,
  onToggleFieldsOpen,
  focusedLayoutIndex,
  focusedSurfaceIndex,
  layoutButtonRef,
  surfaceButtonRef,
  onPreviewLayout,
  onPreviewSurface,
  onLeavePreview,
  onSelectLayout,
  onSelectSurface,
  onSelectDensity,
  onToggleField,
  onResetDefault,
  onLayoutKeyDown,
  onSurfaceKeyDown,
}: DisplayPanelContentProps) {
  const featuredLayout = LAYOUT_ORDER[0]!
  const restLayouts = LAYOUT_ORDER.slice(1)
  const indexByLayout = new Map(LAYOUT_ORDER.map((id, idx) => [id, idx]))
  const indexBySurface = new Map(SURFACE_ORDER.map((id, idx) => [id, idx]))

  return (
    <div className="space-y-2.5" onMouseLeave={sheet ? undefined : onLeavePreview}>
      {/* 头部标题与实时预览状态 */}
      {!sheet && (
        <div className="flex items-center justify-between gap-2 px-0.5">
          <div className="flex items-center gap-1.5">
            <span className="text-xs font-bold tracking-tight text-foreground">网址展示模式</span>
            <span className="rounded-full bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-primary">
              5 种骨架
            </span>
          </div>
          <span className="text-[11px] text-muted-foreground">
            {hoveredLayout
              ? `预览：${LAYOUT_META[hoveredLayout].name}`
              : hoveredSurface
                ? `预览质感：${SURFACE_META[hoveredSurface].name}`
                : '方向键切换 · Enter 确认'}
          </span>
        </div>
      )}

      {/* 手机端自动降级提示条（仅当 <640px 且用户选择了桌面专属模式时出现） */}
      {mobileFallbackMeta && (
        <div className="flex items-center gap-1.5 rounded-lg border border-primary/25 bg-primary/[0.06] px-2.5 py-1.5 text-[11px] text-muted-foreground">
          <Monitor className="h-3.5 w-3.5 shrink-0 text-primary" />
          <span>
            当前手机屏自动适配为「{mobileFallbackMeta.name}」，切回桌面端自动恢复「{currentMeta.name}」。
          </span>
        </div>
      )}

      {/* 骨架：WAI-ARIA radiogroup，card 默认推荐通栏，其余 2 列网格 */}
      <div role="radiogroup" aria-label="选择网址展示骨架" className="space-y-2.5">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <span className="text-[11px] font-semibold text-foreground">骨架</span>
          <span className="truncate text-[10px] text-muted-foreground">5 种形态 · 方向键切换 · Enter 确认</span>
        </div>
        <div className={cn(sheet ? 'grid grid-cols-1 gap-2' : 'grid grid-cols-1 sm:grid-cols-2 gap-1.5')}>
          <LayoutOptionCard
            layout={featuredLayout}
            surface={currentSurface}
            selected={currentLayout === featuredLayout}
            isRovingTabStop={focusedLayoutIndex === 0}
            index={0}
            featured
            sheet={sheet}
            buttonRef={layoutButtonRef(0)}
            onPreview={onPreviewLayout}
            onSelect={onSelectLayout}
            onKeyDown={onLayoutKeyDown}
          />
        </div>
        <div className={cn(sheet ? 'grid grid-cols-1 gap-2' : 'grid grid-cols-1 sm:grid-cols-2 gap-1.5')}>
          {restLayouts.map((layout) => {
            const index = indexByLayout.get(layout) ?? 0
            return (
              <LayoutOptionCard
                key={layout}
                layout={layout}
                surface={currentSurface}
                selected={currentLayout === layout}
                isRovingTabStop={focusedLayoutIndex === index}
                index={index}
                sheet={sheet}
                buttonRef={layoutButtonRef(index)}
                onPreview={onPreviewLayout}
                onSelect={onSelectLayout}
                onKeyDown={onLayoutKeyDown}
              />
            )
          })}
        </div>
      </div>

      {/* 质感：第二 radiogroup，方向键在其内漫游 */}
      <div role="radiogroup" aria-label="选择展示质感" className="space-y-1.5">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <span className="text-[11px] font-semibold text-foreground">质感</span>
          <span className="truncate text-[10px] text-muted-foreground">4 种表面处理</span>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          {SURFACE_ORDER.map((surface) => {
            const meta = SURFACE_META[surface]
            const index = indexBySurface.get(surface) ?? 0
            const selected = currentSurface === surface
            return (
              <button
                key={surface}
                ref={surfaceButtonRef(index)}
                type="button"
                role="radio"
                aria-checked={selected}
                tabIndex={focusedSurfaceIndex === index ? 0 : -1}
                data-testid={`surface-opt-${surface}`}
                onMouseEnter={() => {
                  if (!sheet) onPreviewSurface(surface)
                }}
                onFocus={() => {
                  if (!sheet) onPreviewSurface(surface)
                }}
                onKeyDown={(e) => onSurfaceKeyDown(e, index)}
                onClick={() => onSelectSurface(surface)}
                className={cn(
                  'flex min-w-0 items-center gap-2 rounded-xl border px-2.5 py-2 text-left transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60',
                  selected
                    ? 'border-primary/60 bg-primary/[0.07] ring-1 ring-inset ring-primary/25 shadow-2xs'
                    : 'border-border/70 bg-card/75 hover:border-primary/40 hover:bg-accent/50',
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'flex h-6 w-6 shrink-0 items-center justify-center rounded-md border text-[10px] font-mono font-bold',
                    surface === 'glow' &&
                      'border-primary/40 bg-gradient-to-br from-primary/30 via-primary/10 to-transparent text-primary',
                    surface === 'frosted' && 'border-border bg-card/60 text-muted-foreground backdrop-blur-sm',
                    surface === 'terminal' && 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
                    surface === 'minimal' && 'border-border bg-muted/50 text-muted-foreground',
                  )}
                >
                  {surface === 'terminal' ? '>_' : surface === 'glow' ? '✦' : surface === 'frosted' ? '▨' : '—'}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-semibold text-foreground">{meta.name}</span>
                  <span className="block truncate text-[10px] text-muted-foreground">{meta.description}</span>
                </span>
              </button>
            )
          })}
        </div>
      </div>

      {/* 底部快捷联动：间距密度 + 恢复默认（保留既有三 pill 行为，点击即提交） */}
      <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2">
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] font-medium text-muted-foreground">间距</span>
          <div
            role="group"
            aria-label="快捷切换排版间距"
            className="inline-flex items-center rounded-lg border border-border/60 bg-muted/40 p-0.5"
          >
            {DENSITY_PILLS.map((pill) => {
              const active =
                (currentDensity === 'compact' && pill.id === 'dense') ||
                (currentDensity === 'standard' && pill.id === 'comfortable') ||
                (currentDensity === 'relaxed' && pill.id === 'spacious')
              return (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => {
                    const next =
                      pill.id === 'dense' ? 'compact' : pill.id === 'spacious' ? 'relaxed' : 'standard'
                    onSelectDensity(next)
                  }}
                  aria-pressed={active}
                  className={cn(
                    'rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer',
                    active
                      ? 'bg-background text-foreground shadow-2xs'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {pill.label}
                </button>
              )
            })}
          </div>
        </div>

        {isCustomMode && (
          <button
            type="button"
            onClick={onResetDefault}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground cursor-pointer"
          >
            <RotateCcw className="h-3 w-3" />
            <span>恢复默认</span>
          </button>
        )}
      </div>

      {/* 字段手风琴：简介 / 标签 / 健康开关（I8 定点入口：此前 store 有 API 无 UI 入口）。 */}
      <div data-testid="fields-accordion" className="rounded-xl border border-border/60">
        <button
          type="button"
          aria-expanded={fieldsOpen}
          aria-controls="display-fields-region"
          onClick={onToggleFieldsOpen}
          className="flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left cursor-pointer"
        >
          <span className="flex items-center gap-1.5">
            <span className="text-[11px] font-semibold text-foreground">字段开关</span>
            <span className="truncate text-[10px] text-muted-foreground">简介 · 标签 · 健康状态</span>
          </span>
          <ChevronDown
            className={cn('h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform', fieldsOpen && 'rotate-180')}
          />
        </button>
        {fieldsOpen && (
          <div id="display-fields-region" className="space-y-1 border-t border-border/60 px-2.5 py-2">
            {FIELD_META.map((field) => {
              const checked = fields[field.key]
              const disabled =
                field.key === 'showDesc'
                  ? disabledControls.desc
                  : field.key === 'showTags'
                    ? disabledControls.tags
                    : disabledControls.health
              return (
                <div key={field.key} className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className={cn('text-xs font-medium', disabled ? 'text-muted-foreground' : 'text-foreground')}>
                      {field.name}
                    </div>
                    <div className="truncate text-[10px] text-muted-foreground">
                      {disabled ? '当前骨架不支持该字段' : field.description}
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={checked}
                    aria-label={`${field.name}开关`}
                    disabled={disabled}
                    data-testid={field.testId}
                    title={disabled ? '当前骨架不支持该字段' : field.description}
                    onClick={() => onToggleField(field.key, !checked)}
                    className={cn(
                      'relative h-5 w-9 shrink-0 rounded-full transition-colors',
                      checked ? 'bg-primary' : 'bg-muted',
                      disabled ? 'cursor-not-allowed opacity-40' : 'cursor-pointer',
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        'absolute top-0.5 h-4 w-4 rounded-full bg-background shadow transition-all',
                        checked ? 'left-[18px]' : 'left-0.5',
                      )}
                    />
                  </button>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* 密度档位文案（供调试与读屏：当前 V2 密度与 UI 档的对应关系）。 */}
      <p className="sr-only">
        当前间距：{DENSITY_META[currentDensity].name}（{density}）
      </p>
    </div>
  )
}
