// @core-mirror:parity-ignore-start
// 本文件由 scripts/sync-core-mirrors.mjs 自动生成，请勿手工编辑。
// 事实源：packages/core/src/display-mode/resolver.ts
// 同步命令：node scripts/sync-core-mirrors.mjs
// 一致性守门：node scripts/sync-core-mirrors.mjs --check（CI 可加）
// @core-mirror:parity-ignore-end
/**
 * 展示视图分层重构 · 有效视图解析（阶段一）。
 *
 * 纯函数，零 DOM 依赖（禁 window / localStorage / document）。
 * 绝不篡改入参 state：只读 state、每次返回全新对象（测试用
 * structuredClone 快照比对钉住）。
 *
 * 合并优先级：previewPatch > categoryOverride > global > DEFAULT；
 * categoryOverride / previewPatch 只覆写声明字段（fields 逐字段合并，
 * 不是整对象替换）。
 *
 * 窄容器（<640px）规则：
 * - list：隐标签（showTags false、maxTags 0）、健康降 dot；简介保留
 *   （showDesc 仍 true、descLines 仍 1）。
 * - card / editorial：保留标签、健康降 dot。
 * - launchpad / directory：本就 dot，不变。
 * - 用户已关 showHealth 时仍保持 none，不被强行置为 dot。
 *
 * list 的 <640px 自动降级为 card（继承 mobileFallbackId）不在此函数里：
 * 那是 UI 层的视口行为（窄视口下组件改用 standard 形态渲染），且不改
 * 保存值；resolver 只做窄容器内的字段级退让，layout 原样返回。
 * 若把降级写进 resolver，list 窄容器会变成 card（标签保留），与上面
 * 「list 窄容器隐标签」的契约直接冲突——两层行为不要混在一起。
 *
 * I1 结论（研究报告 §9 缺口，2026-11-30 实查 navigation-card.tsx 全文）：
 * - compact 分支（:785-993）无标签渲染：该分支不传 tags，且 SiteCard
 *   本身没有 tags 入参（site-card.tsx 全文无 tags）；2026-11-30 追加
 *   （William 定性：渲染层给 compact 补简介，不降 resolver）：compact
 *   分支现向 SiteCard 传 description，SiteCard compact 变体在单行内联
 *   渲染简介（truncate 单行，与 list descLines 1 对齐）；「简介只在
 *   hover Tooltip 里」是旧行为，现可见 DOM 也有简介节点（.nav-site-desc）。
 *   可见的只有标题 + 简介 + 健康徽章。
 * - rich 分支（:994-1272）有标签渲染：:1118 `item.tags?.slice(0, 2)`，
 *   受 effectiveCardElements.showTags 门控。
 * 因此 list×minimal/compact（compact 旧风格）的 maxTags 0 与现状一致，
 *   而 editorial×glow/relaxed（rich 旧风格）的 maxTags 3 是新设计值。
 */
import {
  DEFAULT_DISPLAY_CONFIG,
  type DensityId,
  type DisplayConfigPatch,
  type DisplayConfigV2,
  type DisplayStoreState,
  type LayoutId,
  type ResolvedView,
} from './types.ts'

export interface ResolveEffectiveViewOptions {
  /** 窄容器（<640px）。显式给出时优先于 containerWidthPx。 */
  narrow?: boolean
  /** 容器宽度（px）；<640 即窄容器。 */
  containerWidthPx?: number
}

/** 每骨架的标签上限与健康渲染形态（简介行数另算，card 依赖 density）。 */
const LAYOUT_CAPABILITIES: Readonly<
  Record<LayoutId, { maxTags: number; health: 'badge' | 'dot' }>
> = {
  card: { maxTags: 2, health: 'badge' },
  launchpad: { maxTags: 0, health: 'dot' },
  list: { maxTags: 2, health: 'badge' },
  directory: { maxTags: 0, health: 'dot' },
  editorial: { maxTags: 3, health: 'badge' },
}

function applyPatch(base: DisplayConfigV2, patch: DisplayConfigPatch | null | undefined): DisplayConfigV2 {
  if (!patch) return base
  return {
    version: 2,
    layout: patch.layout ?? base.layout,
    surface: patch.surface ?? base.surface,
    density: patch.density ?? base.density,
    fields: {
      showDesc: patch.fields?.showDesc ?? base.fields.showDesc,
      showTags: patch.fields?.showTags ?? base.fields.showTags,
      showHealth: patch.fields?.showHealth ?? base.fields.showHealth,
    },
  }
}

function cloneConfig(config: DisplayConfigV2): DisplayConfigV2 {
  return { ...config, fields: { ...config.fields } }
}

/**
 * 由合并后的配置算出有效视图。state 只读；categoryId 为空时不取分类覆盖；
 * options.narrow / options.containerWidthPx 决定是否走窄容器规则。
 */
export function resolveEffectiveView(
  state: DisplayStoreState,
  categoryId?: string | null,
  options?: ResolveEffectiveViewOptions,
): ResolvedView {
  const narrow =
    options?.narrow ?? (options?.containerWidthPx !== undefined ? options.containerWidthPx < 640 : false)
  let merged = applyPatch(cloneConfig(DEFAULT_DISPLAY_CONFIG), state.global)
  if (categoryId) {
    merged = applyPatch(merged, state.categoryOverrides[categoryId])
  }
  merged = applyPatch(merged, state.previewPatch)

  const caps = LAYOUT_CAPABILITIES[merged.layout]
  const descLines =
    merged.layout === 'card'
      ? merged.density === 'compact'
        ? 1
        : 2
      : merged.layout === 'list'
        ? 1
        : merged.layout === 'editorial'
          ? 3
          : 0
  let maxTags = caps.maxTags
  let healthMode: ResolvedView['healthMode'] = caps.health
  const showDesc = merged.fields.showDesc && descLines > 0
  let showTags = merged.fields.showTags && maxTags > 0
  if (narrow) {
    if (merged.layout === 'list') {
      showTags = false
      maxTags = 0
    }
    if (healthMode === 'badge') healthMode = 'dot'
  }
  if (!merged.fields.showHealth) healthMode = 'none'

  return {
    layout: merged.layout,
    surface: merged.surface,
    density: merged.density,
    showDesc,
    descLines,
    showTags,
    maxTags,
    healthMode,
    disabledControls: {
      desc: descLines === 0,
      tags: maxTags === 0,
      // 健康在所有骨架上都有渲染形态（badge 或 dot），永不因骨架置灰。
      health: false,
    },
  }
}
