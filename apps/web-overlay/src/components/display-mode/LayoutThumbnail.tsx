/**
 * 展示视图分层 · 布局缩略图（Phase 2）。
 *
 * 40×28px 语义 SVG 微型线框 + 4 段 densityScore 示意条。
 * 改写源是 site-display-mode-switcher.tsx 的 ModeSvgWireframe（52×34px，
 * 11 个旧风格各一分支）：按 §3 映射合并为 5 个骨架分支，旧风格不再各画
 * 一份。颜色复用既有语义主题变量（fill-primary / fill-muted 等），
 * --nh-* 只作别名层（见 display-mode.css :root），不立第二真相源。
 *
 * densityScore 条是示意值不是实测值（1–4 格，见 display-mode-meta.ts），
 * 只在缩略图下画成 4 段填充条，不参与布局计算。
 */
import { cn } from '@/lib/utils'
import type { LayoutId, SurfaceId } from '@/lib/display-mode/types'
import { LAYOUT_META } from './display-mode-meta'
import './layout-thumbnail.css'

export interface LayoutThumbnailProps {
  layout: LayoutId
  /** 当前质感：只影响缩略图的表面示意（微光晕 / 磨砂罩 / 终端符）。 */
  surface?: SurfaceId
  active?: boolean
  className?: string
  /** 密度示意格数，默认取 LAYOUT_META（1–4，示意值）。 */
  densityScore?: number
}

export function LayoutThumbnail({
  layout,
  surface = 'minimal',
  active = false,
  className,
  densityScore,
}: LayoutThumbnailProps) {
  const score = densityScore ?? LAYOUT_META[layout].densityScore
  // 与旧 ModeSvgWireframe 同款语义配色：激活态走 primary，静息态走
  // foreground/muted；group-hover/opt 由外层 LayoutOptionCard 的 group/opt 提供。
  const frameBg = active ? 'fill-primary/10 stroke-primary/45' : 'fill-muted/55 stroke-border'
  const surfaceFill = active ? 'fill-background stroke-primary/35' : 'fill-card stroke-border/80'
  const strong = active ? 'fill-primary' : 'fill-foreground/45 group-hover/opt:fill-primary/80'
  const soft = active ? 'fill-primary/35' : 'fill-muted-foreground/30 group-hover/opt:fill-primary/30'
  const divider = active ? 'stroke-primary/30' : 'stroke-border'

  return (
    <span className={cn('layout-thumbnail', className)}>
      <svg
        width="40"
        height="28"
        viewBox="0 0 40 28"
        fill="none"
        aria-hidden="true"
        data-layout-thumbnail={layout}
        className="layout-thumbnail-svg"
      >
        <rect x="0.5" y="0.5" width="39" height="27" rx="5" className={frameBg} strokeWidth="1" />

        {layout === 'card' && (
          <>
            {[2.5, 14.5, 26.5].map((x) => (
              <g key={x}>
                <rect x={x} y="3" width="11" height="22" rx="2" className={surfaceFill} strokeWidth="0.75" />
                <rect x={x + 1.5} y="5" width="3" height="3" rx="0.8" className={strong} />
                <rect x={x + 5.2} y="5.8" width="4" height="1.5" rx="0.75" className={strong} />
                <rect x={x + 1.5} y="10" width="8" height="1.2" rx="0.6" className={soft} />
                <rect x={x + 1.5} y="12.4" width="6" height="1.2" rx="0.6" className={soft} />
                <rect x={x + 1.5} y="18.5" width="3" height="1.8" rx="0.9" className={soft} />
                <rect x={x + 5.2} y="18.5" width="3.5" height="1.8" rx="0.9" className={soft} />
              </g>
            ))}
          </>
        )}

        {layout === 'launchpad' && (
          <>
            {[3, 12, 21, 30].map((x) =>
              [3.5, 15.5].map((y) => (
                <g key={`${x}-${y}`}>
                  <rect x={x} y={y} width="7" height="7" rx="2" className={strong} />
                  <rect x={x + 0.5} y={y + 8.5} width="6" height="1.3" rx="0.65" className={soft} />
                </g>
              )),
            )}
          </>
        )}

        {layout === 'list' && (
          <>
            {[3.5, 11.5, 19.5].map((y) => (
              <g key={y}>
                <rect x="2" y={y} width="36" height="6.5" rx="1.8" className={surfaceFill} strokeWidth="0.75" />
                <rect x="4" y={y + 1.6} width="3.2" height="3.2" rx="0.8" className={strong} />
                <rect x="8.6" y={y + 2.4} width="8" height="1.6" rx="0.8" className={strong} />
                <rect x="18.5" y={y + 2.6} width="12" height="1.3" rx="0.65" className={soft} />
                <circle cx="34.5" cy={y + 3.2} r="1.1" className={soft} />
              </g>
            ))}
          </>
        )}

        {layout === 'directory' && (
          <>
            {[2.5, 21].map((x) =>
              [4, 12, 20].map((y) => (
                <g key={`${x}-${y}`}>
                  <circle cx={x + 1.5} cy={y + 1} r="1.1" className={strong} />
                  <rect x={x + 4} y={y + 0.2} width="10" height="1.5" rx="0.75" className={strong} />
                  <rect x={x + 4} y={y + 2.8} width="7.5" height="1.1" rx="0.55" className={soft} />
                  <line x1={x} y1={y + 5.6} x2={x + 16} y2={y + 5.6} className={divider} strokeWidth="0.6" />
                </g>
              )),
            )}
          </>
        )}

        {layout === 'editorial' && (
          <>
            {[2.5, 21].map((x) => (
              <g key={x}>
                <rect x={x} y="3" width="16.5" height="22" rx="2.2" className={surfaceFill} strokeWidth="0.75" />
                <rect x={x + 0.4} y="3.4" width="2" height="21.2" rx="1" className={strong} />
                <rect x={x + 4.5} y="5" width="3" height="3" rx="0.8" className={strong} />
                <rect x={x + 8.5} y="5.7" width="6" height="1.6" rx="0.8" className={strong} />
                <rect x={x + 4.5} y="10.5" width="10" height="1.2" rx="0.6" className={soft} />
                <rect x={x + 4.5} y="13" width="8.5" height="1.2" rx="0.6" className={soft} />
                <rect x={x + 4.5} y="15.5" width="9" height="1.2" rx="0.6" className={soft} />
                <rect x={x + 4.5} y="19.5" width="4" height="1.8" rx="0.9" className={soft} />
                {/* 复制粘贴修复（52bdf491d 自 directory 分支带入未定义 y）：editorial
                    卡片 rect 为 y=3 height=22（卡内 y 3–25），cy=23.4 即 3+20.4，
                    落点卡内右下（r=1 时 22.4–24.4 不出界），与 cx={x + 13.5} 对称。 */}
                <circle cx={x + 13.5} cy={23.4} r="1" className={soft} />
              </g>
            ))}
          </>
        )}

        {/* 质感示意（只画在缩略图上，不改骨架结构） */}
        {surface === 'glow' && (
          <ellipse cx="20" cy="8" rx="14" ry="5" className="fill-primary/20" />
        )}
        {surface === 'frosted' && (
          <rect x="1" y="1" width="38" height="26" rx="5" className="fill-card/40" />
        )}
        {surface === 'terminal' && (
          <text
            x="32.5"
            y="26.5"
            fontSize="6"
            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
            fontWeight="700"
            className="fill-emerald-700 dark:fill-emerald-400"
          >
            {'>_'}
          </text>
        )}
      </svg>

      {/* densityScore 示意条：4 段，填充数 = densityScore（示意值，非实测）。 */}
      <span
        className="layout-thumbnail-density"
        aria-hidden="true"
        title={`密度示意 ${score}/4（示意值，非实测）`}
      >
        {[1, 2, 3, 4].map((i) => (
          <span
            key={i}
            className={cn(
              'layout-thumbnail-density-seg',
              i <= score ? 'layout-thumbnail-density-seg-filled' : 'layout-thumbnail-density-seg-empty',
            )}
          />
        ))}
      </span>
    </span>
  )
}
