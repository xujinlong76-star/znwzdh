/**
 * 展示视图分层 · 面板元数据（Phase 2）。
 *
 * 5 骨架 / 4 质感 / 3 密度档 / 3 字段开关的中文文案唯一出处。
 * densityScore 是规格 4 的 1–4 格示意条（不是实测值，见研究报告 §3.4：
 * 实测一屏站数排序 minimal 45 > directory 27 > … 与 densityScore 排序
 * 并不对应），只在缩略图里画成 4 段示意条，不参与任何布局计算。
 */
import type { DensityId, LayoutId, SurfaceId } from '@/lib/display-mode/types'

export interface LayoutMeta {
  id: LayoutId
  name: string
  description: string
  /** 密度示意文案（与 densityScore 同源，都是示意值）。 */
  densityHint: string
  /** 密度示意条 1–4 格（示意值，非实测）。 */
  densityScore: number
}

export const LAYOUT_ORDER: readonly LayoutId[] = ['card', 'launchpad', 'list', 'directory', 'editorial']

export const LAYOUT_META: Readonly<Record<LayoutId, LayoutMeta>> = {
  card: {
    id: 'card',
    name: '图文卡片',
    description: '图文均衡 · 简介标签俱全',
    densityHint: '均衡',
    densityScore: 2,
  },
  launchpad: {
    id: 'launchpad',
    name: '启动台',
    description: '纯图标方阵 · 一眼直达',
    densityHint: '高密度',
    densityScore: 3,
  },
  list: {
    id: 'list',
    name: '清单',
    description: '表格明细行 · 信息密度高',
    densityHint: '明细流',
    densityScore: 3,
  },
  directory: {
    id: 'directory',
    name: '目录',
    description: '去框化文本行 · 极简索引',
    densityHint: '极高密',
    densityScore: 4,
  },
  editorial: {
    id: 'editorial',
    name: '社论',
    description: '舒朗导读 · 杂志排版',
    densityHint: '舒朗导读',
    densityScore: 1,
  },
}

export interface SurfaceMeta {
  id: SurfaceId
  name: string
  description: string
}

export const SURFACE_ORDER: readonly SurfaceId[] = ['minimal', 'glow', 'frosted', 'terminal']

export const SURFACE_META: Readonly<Record<SurfaceId, SurfaceMeta>> = {
  minimal: { id: 'minimal', name: '极简', description: '无附加质感 · 干净利落' },
  glow: { id: 'glow', name: '微光', description: '品牌微光晕染 · 柔和层次' },
  frosted: { id: 'frosted', name: '磨砂', description: '毛玻璃晶格 · 空间浮雕' },
  terminal: { id: 'terminal', name: '终端', description: '等宽命令行 · 极客索引' },
}

export interface DensityMeta {
  id: DensityId
  name: string
}

export const DENSITY_ORDER: readonly DensityId[] = ['compact', 'standard', 'relaxed']

export const DENSITY_META: Readonly<Record<DensityId, DensityMeta>> = {
  compact: { id: 'compact', name: '紧凑' },
  standard: { id: 'standard', name: '标准' },
  relaxed: { id: 'relaxed', name: '宽松' },
}

export interface FieldMeta {
  key: 'showDesc' | 'showTags' | 'showHealth'
  testId: 'field-toggle-desc' | 'field-toggle-tags' | 'field-toggle-health'
  name: string
  description: string
}

export const FIELD_META: readonly FieldMeta[] = [
  {
    key: 'showDesc',
    testId: 'field-toggle-desc',
    name: '简介',
    description: '显示站点简介文本',
  },
  {
    key: 'showTags',
    testId: 'field-toggle-tags',
    name: '标签',
    description: '显示卡片底部的 #标签栏',
  },
  {
    key: 'showHealth',
    testId: 'field-toggle-health',
    name: '健康状态',
    description: '显示站点巡检健康徽标或圆点',
  },
]
