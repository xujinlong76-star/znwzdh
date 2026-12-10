// @core-mirror:parity-ignore-start
// 本文件由 scripts/sync-core-mirrors.mjs 自动生成，请勿手工编辑。
// 事实源：packages/core/src/display-mode/types.ts
// 同步命令：node scripts/sync-core-mirrors.mjs
// 一致性守门：node scripts/sync-core-mirrors.mjs --check（CI 可加）
// @core-mirror:parity-ignore-end
/**
 * 展示视图分层重构 · 核心纯逻辑类型（阶段一）。
 *
 * 落点：packages/core/src/display-mode/（研究报告 §4.2 首选落点）。
 * 不要新建 packages/shared/：须补 package.json / tsconfig / workspace 注册 /
 * vitest include / coverage include / @navhub/shared 别名六处接线，报告已否决。
 *
 * 约束（与 card-display-modes.ts 同款）：纯 TypeScript，零 React / zod 依赖，
 * 零 DOM 依赖——模块内禁止 window / localStorage / document。存储读写留在
 * useDisplayMode / home-diy-storage 层，本模块只做纯函数变换。
 *
 * 字段键名定稿：DisplayFields 用 showDesc / showTags / showHealth（规格 6/7）。
 * 规格 3 的 {desc, tags, health} 简写已废弃，不要两套键并存。
 *
 * 行为变化（须向用户明示，见研究报告 §3/§5.3）：
 * - directory 迁移后丢简介/域名行：directory 骨架的 descLines/maxTags 均为 0，
 *   现状 directory 渲染「简介或域名」（navigation-card-variants.tsx:624-625），
 *   迁移不是无损的；域名 ≠ 简介，规格未定义域名字段归属，本阶段不补域名行。
 * - magazine 简介 2 → 3 行：editorial 骨架 descLines 为 3，现状 magazine 为
 *   line-clamp-2（navigation-card-variants.tsx:1077），是新设计值。
 * - minimal 从「药丸流」变为 directory 骨架 × glow 质感 × compact 密度。
 * - list 在 <640px 仍自动降级为 card（继承 mobileFallbackId），不改保存值；
 *   该降级是 UI 层的视口行为，不由 resolver 改写 layout（见 resolver.ts）。
 */

/** 骨架：决定站点列表的形态结构（5 种）。 */
export type LayoutId = 'card' | 'launchpad' | 'list' | 'directory' | 'editorial'

/** 质感：决定骨架的视觉处理（4 种）。 */
export type SurfaceId = 'minimal' | 'glow' | 'frosted' | 'terminal'

/** 密度：决定间距疏密（3 档）。 */
export type DensityId = 'compact' | 'standard' | 'relaxed'

/** 健康渲染态：派生值，不存进 V2（见 migrate.ts 注释）。 */
export type HealthRenderMode = 'badge' | 'dot' | 'none'

export interface DisplayFields {
  /** 用户偏好：是否显示简介。 */
  showDesc: boolean
  /** 用户偏好：是否显示标签。 */
  showTags: boolean
  /** 用户偏好：是否显示健康状态。渲染态 healthMode 由 resolver 派生。 */
  showHealth: boolean
}

export interface DisplayConfigV2 {
  version: 2
  layout: LayoutId
  surface: SurfaceId
  density: DensityId
  fields: DisplayFields
}

/**
 * 局部覆写补丁：只覆写声明字段。fields 本身也是逐字段合并，
 * 不是整对象替换（categoryOverride 只覆写声明字段，见 resolver.ts）。
 * version 不进补丁：补丁永远是 V2 语义，写死 version: 2。
 */
export type DisplayConfigPatch = Partial<Omit<DisplayConfigV2, 'fields' | 'version'>> & {
  fields?: Partial<DisplayFields>
}

export interface DisplayStoreState {
  global: DisplayConfigV2
  /** 每分类一个补丁，只存与 global 不同的字段。 */
  categoryOverrides: Record<string, DisplayConfigPatch>
  /** 预览补丁：只活在内存里，永不落盘（见 resolver.ts 与迁移注释）。 */
  previewPatch: DisplayConfigPatch | null
}

export const DEFAULT_DISPLAY_CONFIG: DisplayConfigV2 = {
  version: 2,
  layout: 'card',
  surface: 'minimal',
  density: 'standard',
  fields: { showDesc: true, showTags: true, showHealth: true },
}

/**
 * resolver 输出（研究报告 §6 定稿形状）。
 *
 * - descLines：card 2（density compact 时 1）、list 1、editorial 3、
 *   launchpad / directory 0。
 * - maxTags：card 2、list 2、editorial 3、launchpad / directory 0。
 * - healthMode：card / list / editorial badge；launchpad / directory dot；
 *   showHealth=false → none。
 * - disabledControls：某字段的开关是否因骨架能力缺失而应置灰（与用户是否
 *   关掉该字段无关——关掉≠置灰）。health 在所有骨架上都有渲染形态
 *   （badge 或 dot），故 health 恒为 false（永不因骨架置灰）。
 */
export interface ResolvedView {
  layout: LayoutId
  surface: SurfaceId
  density: DensityId
  showDesc: boolean
  descLines: number
  showTags: boolean
  maxTags: number
  healthMode: HealthRenderMode
  disabledControls: { desc: boolean; tags: boolean; health: boolean }
}
