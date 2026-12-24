/**
 * 详情页分面胶囊与来源标签（纯函数，可单测）。
 *
 * 分面键/值受控词表与 core CONTROLLED_FACETS 同口径照抄；pricing 的
 * unknown=未标注不入表，与 lib/site-decision 的 PRICING_LABELS 先例一致。
 * 未知键/未知值一律隐藏不渲染——原始枚举（scene: dev）直出是内部泄漏
 * （2026-12-12 手机端复测）。
 */
export const FACET_LABELS: Record<string, string> = {
  pricing: '付费模式',
  platform: '运行平台',
  form: '形态架构',
  language: '界面语言',
  scene: '应用场景',
}

export const FACET_VALUE_LABELS: Record<string, Record<string, string>> = {
  pricing: { free: '完全免费', freemium: '免费增值', paid: '商业付费', open_source: '开源免费' },
  platform: {
    web: 'Web 网页端',
    ios: 'iOS / iPadOS',
    android: 'Android',
    macos: 'macOS',
    windows: 'Windows',
    linux: 'Linux',
    extension: '浏览器插件',
  },
  form: {
    saas: '在线 SaaS',
    self_hosted: '自托管 / 私有部署',
    cli: '命令行工具',
    api: '开发者 API / SDK',
    desktop: '独立桌面软件',
    library: '代码库 / 框架',
  },
  language: { zh: '中文友好', en: '英文', multilingual: '多国语言' },
  scene: {
    dev: '开发编程',
    design: '设计创意',
    ai: 'AI 与智能',
    content: '内容创作',
    productivity: '效率办公',
    ops: '运维与云原生',
  },
}

export interface FacetChip {
  key: string
  facetKey: string
  label: string
  valueLabel: string
}

/** 只渲染受控词表内的键与值，未知一律隐藏（原始枚举不直出）。 */
export function buildFacetChips(
  facets: Record<string, string[]> | null | undefined,
): FacetChip[] {
  return Object.entries(facets ?? {}).flatMap(([fKey, vals]) => {
    // hasOwn 钉死：fKey 是库内自由键，裸索引对 constructor/toString 等
    // 原型名会读到继承值（truthy 函数）误判为受控词表内键。
    const label = Object.hasOwn(FACET_LABELS, fKey) ? FACET_LABELS[fKey] : undefined
    if (!label) return []
    const valueLabels = Object.hasOwn(FACET_VALUE_LABELS, fKey)
      ? FACET_VALUE_LABELS[fKey]
      : undefined
    return vals.flatMap((v) => {
      const vKey = v.trim().toLowerCase()
      const valueLabel =
        valueLabels && Object.hasOwn(valueLabels, vKey) ? valueLabels[vKey] : undefined
      return valueLabel ? [{ key: `${fKey}_${v}`, facetKey: fKey, label, valueLabel }] : []
    })
  })
}

/**
 * 条目来源：库里是 `seed` / `submit` / 其它自由值（如历史导入的
 * `navsphere`）。只显示有确定含义的两个，未知来源整行隐藏——
 * 原始自由值直出是内部泄漏（2026-12-12 复测「来源 navsphere」）。
 */
export function siteSourceLabel(source: string | null | undefined): string | null {
  return source === 'seed' ? '官方整理收录' : source === 'submit' ? '用户投稿' : null
}
