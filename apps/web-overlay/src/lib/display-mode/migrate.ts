// @core-mirror:parity-ignore-start
// 本文件由 scripts/sync-core-mirrors.mjs 自动生成，请勿手工编辑。
// 事实源：packages/core/src/display-mode/migrate.ts
// 同步命令：node scripts/sync-core-mirrors.mjs
// 一致性守门：node scripts/sync-core-mirrors.mjs --check（CI 可加）
// @core-mirror:parity-ignore-end
/**
 * 展示视图分层重构 · 旧版展示配置 → DisplayConfigV2 迁移（阶段一）。
 *
 * 纯函数，零 DOM 依赖（禁 window / localStorage / document）。存储读写
 * （三处旧键 + Cookie 的汇聚、水合、写回新键 navhub:display-mode:v2）
 * 留在 useDisplayMode / home-diy-storage 层，本模块只认已汇聚好的输入值。
 *
 * 接受四种输入（研究报告 §5.2）：
 * 1. V2 对象——透传（幂等，toEqual）；非法枚举只回退异常项、保留合法项。
 * 2. 旧版字符串——真实 kebab id、规格蛇形英文键、中文名三套键；先 trim 再
 *    lower 做大小写/空白归一；另有别名 mini-chip → minimal。
 * 3. 旧版对象 {style, density?, showDesc?, showTags?, showHealth?}，
 *    其中 style 同样认三套键。
 * 4. null / 损坏——默认配置。
 *
 * 两个命名空间严格分开（研究报告 §2.2 密度命名碰撞警告）：
 * - 风格键归一（normalizeStyleKey）：只认 11 种旧风格的三套键 + mini-chip。
 * - 密度归一（normalizeDensity）：只认密度别名。存储层 cardDensity 的
 *   'compact' 映射到 UI dense、'minimal' 映射到 spacious——密度字符串与
 *   风格字符串绝不混在一个归一函数里处理。
 *
 * compact_bar 特殊保护（规格 7）：旧 density 为 standard / normal / 缺省时
 * 仍出 compact；仅当用户显式写了 relaxed / 宽松时才尊重。实现上区分
 * 「缺省」与「显式 relaxed」——不先把缺失 density 填成 standard 再判断。
 * 除 compact_bar 外，显式给出的合法 density 一律尊重（覆盖风格映射的
 * 默认密度）；缺省时用风格映射的默认密度。规格只给 compact_bar 定了
 * 例外，其余风格未定——此处取「显式优先、缺省用映射默认」。
 *
 * 健康字段语义分层：fields.showHealth 是用户偏好（布尔）；resolver 输出
 * 的 healthMode（'badge' | 'dot' | 'none'）是派生渲染态，不存进 V2。
 * 旧版无健康开关（CardElementsMask 只有 showDescription/showTags），
 * 故 showHealth 缺省为 true。
 */
import {
  DEFAULT_DISPLAY_CONFIG,
  type DensityId,
  type DisplayConfigV2,
  type DisplayFields,
  type LayoutId,
  type SurfaceId,
} from './types.ts'

/** 11 种旧风格的真实 kebab id（card-display-modes.ts 的 VIEW_MODE_IDS）。 */
export type LegacyStyleId =
  | 'standard'
  | 'bento'
  | 'glass-dock'
  | 'icon-wall'
  | 'list'
  | 'compact'
  | 'terminal'
  | 'directory'
  | 'minimal'
  | 'magazine'
  | 'rich'

/**
 * 风格键 → 旧风格 id。三套键（真实 kebab id、规格蛇形英文键、中文显示名）
 * 共用一张表，查表前先 trim + lower 归一。
 * 别名：mini-chip → minimal（normalizeCardDisplayMode 的历史别名）。
 */
const STYLE_KEY_TO_ID: Readonly<Record<string, LegacyStyleId>> = {
  standard: 'standard',
  standard_card: 'standard',
  '标准卡片': 'standard',
  bento: 'bento',
  dynamic_tile: 'bento',
  '灵动磁贴': 'bento',
  'glass-dock': 'glass-dock',
  frosted_grid: 'glass-dock',
  '磨砂晶格': 'glass-dock',
  'icon-wall': 'icon-wall',
  icon_launchpad: 'icon-wall',
  '图标启动台': 'icon-wall',
  list: 'list',
  geek_list: 'list',
  '极客清单': 'list',
  compact: 'compact',
  compact_bar: 'compact',
  '紧凑条形': 'compact',
  terminal: 'terminal',
  terminal_index: 'terminal',
  '终端索引': 'terminal',
  directory: 'directory',
  bookmark_dir: 'directory',
  '书签目录': 'directory',
  minimal: 'minimal',
  speed_capsule: 'minimal',
  '极速胶囊': 'minimal',
  'mini-chip': 'minimal',
  magazine: 'magazine',
  '杂志社论': 'magazine',
  rich: 'rich',
  gallery: 'rich',
  '视觉画廊': 'rich',
}

/**
 * 最终映射（规格 6/7 定稿，研究报告 §3）：
 * standard→card×minimal/standard；bento→card×glow/standard；
 * icon-wall→launchpad×minimal/standard；glass-dock→launchpad×frosted/standard；
 * list→list×minimal/standard；compact→list×minimal/compact；
 * terminal→list×terminal/compact；directory→directory×minimal/standard；
 * minimal→directory×glow/compact；magazine→editorial×terminal/relaxed；
 * rich→editorial×glow/relaxed。
 *
 * 行为变化：directory 迁移后丢简介/域名行（非无损，见 types.ts）；
 * minimal 从药丸流变 directory×glow/compact；magazine 简介 2→3 行
 * （行数是 resolver 的事，此处只定 editorial 骨架）。
 * list 的 <640px 自动降级为 card 是 UI 层视口行为，不改保存值，不进本表。
 */
const LEGACY_STYLE_TARGET: Readonly<
  Record<LegacyStyleId, { layout: LayoutId; surface: SurfaceId; density: DensityId }>
> = {
  standard: { layout: 'card', surface: 'minimal', density: 'standard' },
  bento: { layout: 'card', surface: 'glow', density: 'standard' },
  'icon-wall': { layout: 'launchpad', surface: 'minimal', density: 'standard' },
  'glass-dock': { layout: 'launchpad', surface: 'frosted', density: 'standard' },
  list: { layout: 'list', surface: 'minimal', density: 'standard' },
  compact: { layout: 'list', surface: 'minimal', density: 'compact' },
  terminal: { layout: 'list', surface: 'terminal', density: 'compact' },
  directory: { layout: 'directory', surface: 'minimal', density: 'standard' },
  minimal: { layout: 'directory', surface: 'glow', density: 'compact' },
  magazine: { layout: 'editorial', surface: 'terminal', density: 'relaxed' },
  rich: { layout: 'editorial', surface: 'glow', density: 'relaxed' },
}

/**
 * 密度别名（密度命名空间，与风格键分开）。规格 7 别名：
 * compact/紧凑→compact；standard/normal/标准→standard；
 * relaxed/loose/LOOSE/宽松→relaxed（LOOSE 靠 lower 归一）。
 * 另收旧存储值（研究报告 §5.1，经 contentDensityOf 的口径）：
 * comfortable→standard；dense→compact；spacious→relaxed；
 * minimal（作密度值时）→relaxed：存储层 cardDensity 'minimal' 映射到
 * UI spacious。注意 'minimal' 作风格键时是极速胶囊——两个命名空间
 * 各自查表，绝不共用归一函数。
 */
const DENSITY_ALIASES: Readonly<Record<string, DensityId>> = {
  compact: 'compact',
  '紧凑': 'compact',
  dense: 'compact',
  standard: 'standard',
  normal: 'standard',
  '标准': 'standard',
  comfortable: 'standard',
  relaxed: 'relaxed',
  loose: 'relaxed',
  '宽松': 'relaxed',
  spacious: 'relaxed',
  minimal: 'relaxed',
}

const LAYOUT_IDS: readonly string[] = ['card', 'launchpad', 'list', 'directory', 'editorial']
const SURFACE_IDS: readonly string[] = ['minimal', 'glow', 'frosted', 'terminal']

function cloneDefault(): DisplayConfigV2 {
  return {
    ...DEFAULT_DISPLAY_CONFIG,
    fields: { ...DEFAULT_DISPLAY_CONFIG.fields },
  }
}

function cloneFields(fields: DisplayFields): DisplayFields {
  return { ...fields }
}

/** 先 trim 再 lower：'  COMPACT_BAR  ' 与 '  Compact_Bar  ' 都须归一命中。 */
function normalizeKey(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  return value.trim().toLowerCase()
}

/** 风格命名空间：三套键 + mini-chip 别名 → 旧风格 id；认不出返回 undefined。 */
function resolveLegacyStyle(value: unknown): LegacyStyleId | undefined {
  const key = normalizeKey(value)
  if (key === undefined) return undefined
  return STYLE_KEY_TO_ID[key]
}

/**
 * 该旧风格是否自带 compact 密度（isInherentCompact，规格 7 §四）。
 * 边界：大写 COMPACT_BAR、'  Compact_Bar  '、中文键 '紧凑条形' 均须为 true；
 * 只做 trim + lower，不做其它猜测；非字符串一律 false。
 */
export function isInherentCompact(value: unknown): boolean {
  return resolveLegacyStyle(value) === 'compact'
}

/** 密度命名空间：别名 → DensityId；非字符串或未知值返回 undefined（缺省）。 */
function normalizeDensity(value: unknown): DensityId | undefined {
  const key = normalizeKey(value)
  if (key === undefined) return undefined
  return DENSITY_ALIASES[key]
}

function isLayoutId(value: unknown): value is LayoutId {
  return typeof value === 'string' && LAYOUT_IDS.includes(value)
}

function isSurfaceId(value: unknown): value is SurfaceId {
  return typeof value === 'string' && SURFACE_IDS.includes(value)
}

/** 字段逐项归一：布尔值保留，非布尔/缺省一律补 true（规格 7 脏值回退）。 */
function normalizeFields(value: unknown): DisplayFields {
  const obj =
    value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  return {
    showDesc: typeof obj.showDesc === 'boolean' ? obj.showDesc : true,
    showTags: typeof obj.showTags === 'boolean' ? obj.showTags : true,
    showHealth: typeof obj.showHealth === 'boolean' ? obj.showHealth : true,
  }
}

/**
 * 由旧风格 + 显式 density + 字段拼出 V2。
 * explicitDensity 为 undefined 表示缺省（用风格映射的默认密度）；
 * compact_bar 特殊保护：显式 density 只有 relaxed 时才被尊重，
 * standard / normal / 紧凑等一律仍出 compact。
 */
function configFromLegacyStyle(
  style: LegacyStyleId,
  explicitDensity: DensityId | undefined,
  fields: DisplayFields,
): DisplayConfigV2 {
  const target = LEGACY_STYLE_TARGET[style]
  let density = target.density
  if (explicitDensity !== undefined) {
    if (style === 'compact' && explicitDensity !== 'relaxed') {
      density = 'compact'
    } else {
      density = explicitDensity
    }
  }
  return { version: 2, layout: target.layout, surface: target.surface, density, fields: cloneFields(fields) }
}

/**
 * 旧版展示配置 → DisplayConfigV2。接受字符串 / 旧版对象 / V2 对象 /
 * null 与损坏输入；非法枚举只回退异常项、保留合法项。
 */
export function migrateDisplayConfig(input: unknown): DisplayConfigV2 {
  if (typeof input === 'string') {
    const style = resolveLegacyStyle(input)
    if (style === undefined) return cloneDefault()
    return configFromLegacyStyle(style, undefined, normalizeFields(undefined))
  }
  if (input !== null && typeof input === 'object') {
    const obj = input as Record<string, unknown>
    if ('style' in obj) {
      const style = resolveLegacyStyle(obj.style)
      const density = normalizeDensity(obj.density)
      const fields = normalizeFields({
        showDesc: obj.showDesc,
        showTags: obj.showTags,
        showHealth: obj.showHealth,
      })
      if (style === undefined) {
        return {
          version: 2,
          layout: 'card',
          surface: 'minimal',
          density: density ?? 'standard',
          fields,
        }
      }
      return configFromLegacyStyle(style, density, fields)
    }
    return {
      version: 2,
      layout: isLayoutId(obj.layout) ? obj.layout : 'card',
      surface: isSurfaceId(obj.surface) ? obj.surface : 'minimal',
      density: normalizeDensity(obj.density) ?? 'standard',
      fields: normalizeFields(obj.fields),
    }
  }
  return cloneDefault()
}
