/**
 * 新手预设包：4 套角色预设（AI 探索者 / 研发全栈 / 设计创意 / 效率办公）的
 * 声明式 JSON 包 + 一键套用。
 *
 * 数据流（只用已有的标准，不另起炉灶）：
 * - 预设本体是纯 JSON（`./starter-presets/*.json`，无代码），Schema 见用户
 *   2026-11-30 00:48 规格第 5 节：{id, version, scene, pins[], searchEngines,
 *   bentoGrid, optionalAddons[]}，另加 pinFallbacks / defaultFallback / notes。
 * - Bento 部分落到已有的 `DeclarativeLayoutPackV2` 标准：每个 widget 转成
 *   一个 `custom_group` 区块（id 与 CustomCategory 同名）+ blockOverrides
 *   的 itemOrder（site / folder 节点 + span），md/sm 断点由既有的
 *   `deriveBreakpointFromLg` 派生；另可由 `toDeclarativeLayoutPack` 导出
 *   成标准布局包 JSON，走既有分享 / 导入通道。
 * - 套用是一次 `commitHomeDiyConfig(..., { forceNewHistoryEntry: true })`
 *   原子提交（置顶 + 布局 + 自定义分类同批落盘），一次 Ctrl+Z 即撤销；
 *   搜索引擎走既有的 `registerSearchPackEngines` + 用户偏好
 *   `defaultSearchEngine`；回滚点走 `./preset-safety-bridge`（安全线
 *   未落盘时返回 null，不阻塞套用，见该文件归属声明）。
 * - 站点元数据（title/href/icon）不从运行期目录现取：本模块内嵌一张
 *   由 navigation.json（14/57/392）逐项核对生成的静态表
 *   `PRESET_SITE_META`，测试逐项回比 navigation.json；目录删站时转换层
 *   按既有做法安全过滤并计数（ignoredMissingSiteCount），不编假站。
 */
import {
  clearHomeDiySelectedItems,
  commitHomeDiyConfig,
  getHomeDiySnapshot,
  type CustomCategory,
  type HomeDIYConfig,
} from './home-diy-storage'
import { publishSharedLayoutSync } from './use-home-diy-grid'
import {
  deriveBreakpointFromLg,
  type BlockContentConfig,
  type BlockItemNode,
  type LayoutBlock,
  type WorkspaceLayoutV2,
} from './workspace-layout-v2'
import type { DeclarativeLayoutPackV2 } from './declarative-layout-pack'
import {
  getCustomSearchEngines,
  registerSearchPackEngines,
  saveCustomSearchEngines,
  unregisterSearchPackEngines,
  type InstalledSearchEngine,
} from '../plugins/search-pack-runtime'
import {
  readLocalUserSettings,
  writeLocalUserSettings,
  type SearchEngineId,
} from '../user-settings'
import {
  isWorkspaceSnapshotProviderAvailable,
  restorePresetRollbackPoint,
  takePresetRollbackPoint,
  type PreviewDraft,
  type PreviewSession,
  type WorkspaceState,
} from './preset-safety-bridge'
import { undoHomeDiy } from './home-diy-storage'
import presetAiExplorerJson from './starter-presets/preset-ai-explorer.json'
import presetFullstackDevJson from './starter-presets/preset-fullstack-dev.json'
import presetDesignCreativeJson from './starter-presets/preset-design-creative.json'
import presetOfficeProJson from './starter-presets/preset-office-pro.json'

export type StarterPresetWidgetSize = '1x1' | '2x1' | '2x2'
export type StarterPresetWidgetType = 'matrix' | 'micro-folder' | 'local-ports' | 'list'

export interface StarterPresetWidget {
  id: string
  size: StarterPresetWidgetSize
  type: StarterPresetWidgetType
  title: string
  items: string[]
}

export interface StarterSearchShortcut {
  prefix: string
  name: string
  url: string
  note?: string
}

export interface StarterOptionalAddon {
  id: string
  name: string
  description: string
  enabled: boolean
}

export interface StarterPresetPack {
  id: string
  version: number
  scene: string
  name: string
  tagline: string
  description: string
  pins: string[]
  pinFallbacks: Record<string, string>
  searchEngines: {
    default: string
    defaultFallback: string
    shortcuts: StarterSearchShortcut[]
  }
  bentoGrid: {
    columns: 12
    widgets: StarterPresetWidget[]
  }
  optionalAddons: StarterOptionalAddon[]
  notes?: string[]
}

export interface PresetSiteMeta {
  title: string
  href: string
  icon?: string
}

/**
 * 预设引用站点的元数据表：逐项取自 navigation.json（基底 d8bf8eaf，
 * 14/57/392），测试逐项回比（标题与 href 必须与目录一致）。
 * 注意：不要手改这里——目录改站时由测试报错驱动更新。
 */
export const PRESET_SITE_META: Readonly<Record<string, PresetSiteMeta>> = {
  "nav-da02af4f6414": { title: "ChatGPT", href: "https://chatgpt.com" },
  "nav-2685c645b208": { title: "豆包", href: "https://www.doubao.com", icon: "https://www.doubao.com/favicon.ico" },
  "nav-2e3ace2e86ee": { title: "ClipDrop Remove Background", href: "https://clipdrop.co/remove-background", icon: "/brand-icons/clipdrop-3.png" },
  "nav-6f5f8bed5bfb": { title: "Pixlr Remove BG", href: "https://pixlr.com/remove-background", icon: "https://pixlr.com/favicon.ico" },
  "nav-8d9c4526117c": { title: "通义听悟", href: "https://tingwu.aliyun.com/", icon: "/brand-icons/tingwu-aliyun.png" },
  "nav-b6079f993ed2": { title: "Claude", href: "https://claude.ai" },
  "nav-9336ef9971b1": { title: "DeepSeek", href: "https://chat.deepseek.com", icon: "https://chat.deepseek.com/favicon.ico" },
  "nav-a55e0bb23d0b": { title: "Perplexity", href: "https://www.perplexity.ai/", icon: "https://www.perplexity.ai/favicon.ico" },
  "nav-0bc5477b0ff7": { title: "Gemini", href: "https://gemini.google.com", icon: "https://gemini.google.com/favicon.ico" },
  "nav-9564f66ddc16": { title: "Hugging Face", href: "https://huggingface.co", icon: "https://huggingface.co/favicon.ico" },
  "nav-bf794ea816c3": { title: "Midjourney", href: "https://midjourney.com", icon: "https://midjourney.com/favicon.ico" },
  "nav-c30b0b7ed721": { title: "DALL-E 3", href: "https://openai.com/index/dall-e-3/", icon: "https://openai.com/favicon.ico" },
  "nav-ddfd26e7aee2": { title: "Runway", href: "https://runway.com", icon: "https://runway.com/favicon.ico" },
  "nav-56a9382beb8c": { title: "可灵AI", href: "https://www.klingai.com/app/", icon: "https://www.klingai.com/favicon.ico" },
  "nav-05184cfbc178": { title: "Coze", href: "https://www.coze.cn", icon: "https://www.coze.cn/favicon.ico" },
  "nav-714d7353be11": { title: "Dify", href: "https://dify.ai", icon: "https://dify.ai/favicon.ico" },
  "nav-a9aaf6a90a40": { title: "n8n", href: "https://n8n.io", icon: "https://n8n.io/favicon.ico" },
  "nav-94e2b6dc31b5": { title: "Cursor", href: "https://cursor.com", icon: "https://cursor.com/favicon.ico" },
  "nav-ec57d26d0bcb": { title: "GitHub Copilot", href: "https://github.com/features/copilot", icon: "https://github.com/favicon.ico" },
  "nav-4537a5e836ce": { title: "Cline", href: "https://github.com/cline/cline", icon: "https://github.com/favicon.ico" },
  "nav-cec162baa7e6": { title: "Trae", href: "https://www.trae.cn", icon: "https://www.trae.cn/favicon.ico" },
  "nav-ae0df63eb94c": { title: "Ollama", href: "https://ollama.com", icon: "https://ollama.com/favicon.ico" },
  "nav-1fac4a7503a0": { title: "魔搭 ModelScope", href: "https://modelscope.cn", icon: "https://modelscope.cn/favicon.ico" },
  "nav-0ab4df3bab56": { title: "Hugging Face Papers", href: "https://huggingface.co/papers/trending", icon: "https://paperswithcode.com/favicon.ico" },
  "nav-bd7aa388347c": { title: "arXiv", href: "https://arxiv.org", icon: "https://arxiv.org/favicon.ico" },
  "nav-c731fcdf3886": { title: "36氪", href: "https://www.36kr.com", icon: "https://www.36kr.com/favicon.ico" },
  "nav-c5e4b03ce4a1": { title: "少数派", href: "https://sspai.com", icon: "https://sspai.com/favicon.ico" },
  "nav-6b7a84a89e85": { title: "GitHub", href: "https://github.com", icon: "https://github.com/favicon.ico" },
  "nav-d3df48a5371e": { title: "MDN Web Docs", href: "https://developer.mozilla.org", icon: "https://developer.mozilla.org/favicon.ico" },
  "nav-e1b397fc3214": { title: "Vercel", href: "https://vercel.com" },
  "nav-507f520c3bf3": { title: "Stack Overflow", href: "https://stackoverflow.com", icon: "https://stackoverflow.com/favicon.ico" },
  "nav-36fec9ad3e59": { title: "Cloudflare", href: "https://www.cloudflare.com/" },
  "nav-da4fc876df85": { title: "W3Schools", href: "https://www.w3schools.com", icon: "https://www.w3schools.com/favicon.ico" },
  "nav-8477ee9ea720": { title: "菜鸟教程", href: "https://www.runoob.com", icon: "https://runoob.com/favicon.ico" },
  "nav-a61ae5a351d4": { title: "Python 官方文档", href: "https://docs.python.org/3/", icon: "https://docs.python.org/favicon.ico" },
  "nav-0040b04719f7": { title: "Docker Hub", href: "https://hub.docker.com", icon: "https://hub.docker.com/favicon.ico" },
  "nav-55baf56ce162": { title: "腾讯云", href: "https://cloud.tencent.com/", icon: "https://cloud.tencent.com/favicon.ico" },
  "nav-33126b9d8bd3": { title: "npm", href: "https://www.npmjs.com/", icon: "https://npmjs.com/favicon.ico" },
  "nav-a867c19af98c": { title: "npmmirror", href: "https://npmmirror.com", icon: "https://registry.npmmirror.com/favicon.ico" },
  "nav-0c2be6ab8fb0": { title: "TinyPNG", href: "https://tinypng.com" },
  "nav-94404995d9c7": { title: "GitHub Trending", href: "https://github.com/trending", icon: "https://github.com/favicon.ico" },
  "nav-dc8979d4afcd": { title: "掘金", href: "https://juejin.cn", icon: "https://juejin.cn/favicon.ico" },
  "nav-d07e68208f1e": { title: "InfoQ", href: "https://www.infoq.cn", icon: "https://www.infoq.cn/favicon.ico" },
  "nav-b220d784d62a": { title: "Figma", href: "https://www.figma.com/" },
  "nav-954482b2c674": { title: "Pinterest", href: "https://www.pinterest.com", icon: "https://www.pinterest.com/favicon.ico" },
  "nav-93efc6a224fa": { title: "Dribbble", href: "https://dribbble.com", icon: "https://dribbble.com/favicon.ico" },
  "nav-186e99992a26": { title: "Unsplash", href: "https://unsplash.com" },
  "nav-66656a411883": { title: "Behance", href: "https://www.behance.net", icon: "https://www.behance.net/favicon.ico" },
  "nav-b65ebed2b9ad": { title: "即梦AI", href: "https://jimeng.jianying.com", icon: "https://jimeng.jianying.com/favicon.ico" },
  "nav-d5235454e4b3": { title: "Awwwards", href: "https://www.awwwards.com", icon: "https://www.awwwards.com/favicon.ico" },
  "nav-ba05aba02c2c": { title: "Canva", href: "https://www.canva.com", icon: "https://www.canva.com/favicon.ico" },
  "nav-5377e0424a7f": { title: "Photopea", href: "https://www.photopea.com" },
  "nav-c4aa035078dc": { title: "Pixso", href: "https://pixso.cn", icon: "https://pixso.cn/favicon.ico" },
  "nav-b9b2d2b2e7f8": { title: "Iconify", href: "https://iconify.design", icon: "https://iconify.design/favicon.ico" },
  "nav-92a457b294f1": { title: "Google Fonts", href: "https://fonts.google.com" },
  "nav-be6ae4abe9ef": { title: "Font Awesome", href: "https://fontawesome.com", icon: "https://fontawesome.com/favicon.ico" },
  "nav-060035543d7b57c0": { title: "Iconfont", href: "https://www.iconfont.cn", icon: "https://www.iconfont.cn/favicon.ico" },
  "nav-28db7169d6e6": { title: "Coolors", href: "https://coolors.co", icon: "https://coolors.co/favicon.ico" },
  "nav-98ba57cc6a01": { title: "Adobe Color", href: "https://color.adobe.com", icon: "https://color.adobe.com/favicon.ico" },
  "nav-719582542a72": { title: "Color Hunt", href: "https://colorhunt.co", icon: "https://colorhunt.co/img/colorhunt-favicon.svg?2" },
  "nav-3974490e2cda": { title: "Happy Hues", href: "https://www.happyhues.co" },
  "nav-73fd5e66eea6": { title: "Adobe Firefly", href: "https://www.adobe.com/products/firefly.html", icon: "https://www.adobe.com/favicon.ico" },
  "nav-c78272fc0703": { title: "Squoosh", href: "https://squoosh.app", icon: "https://squoosh.app/favicon.ico" },
  "nav-8a13a0d53f1b": { title: "Kimi", href: "https://www.kimi.com", icon: "https://www.kimi.com/favicon.ico" },
  "nav-b26a8d3266d8": { title: "飞书", href: "https://www.feishu.cn", icon: "https://www.feishu.cn/favicon.ico" },
  "nav-537fa070679f": { title: "WPS 灵犀", href: "https://lingxi.kdocs.cn/" },
  "nav-4bbc476c6a05": { title: "腾讯文档", href: "https://docs.qq.com", icon: "https://docs.qq.com/favicon.ico" },
  "nav-fc4808a9bd0d": { title: "Excalidraw", href: "https://excalidraw.com", icon: "https://excalidraw.com/favicon.ico" },
  "nav-8a80d9483c93": { title: "Notion", href: "https://www.notion.com", icon: "https://www.notion.com/favicon.ico" },
  "nav-44471e5904f3": { title: "语雀", href: "https://www.yuque.com", icon: "https://www.yuque.com/favicon.ico" },
  "nav-74ad124ca53c": { title: "Obsidian", href: "https://obsidian.md", icon: "https://obsidian.md/favicon.ico" },
  "nav-50edd79acc4e": { title: "思源笔记", href: "https://b3log.org/siyuan", icon: "https://b3log.org/favicon.ico" },
  "nav-a1115612fa68": { title: "金山文档", href: "https://www.kdocs.cn", icon: "https://www.kdocs.cn/favicon.ico" },
  "nav-954d60ae7ad3": { title: "石墨文档", href: "https://shimo.im", icon: "https://shimo.im/favicon.ico" },
  "nav-59d422f6f2b9": { title: "秘塔写作猫", href: "https://xiezuocat.com", icon: "https://xiezuocat.com/favicon.ico" },
  "nav-9af59dc14453": { title: "XMind", href: "https://xmind.cn/", icon: "https://www.xmind.cn/favicon.ico" },
  "nav-8f13b112f07a": { title: "MindManager", href: "https://www.mindmanager.com/", icon: "https://www.mindmanager.com/favicon.ico" },
  "nav-89b5df73125e": { title: "Boardmix", href: "https://boardmix.cn/", icon: "https://boardmix.cn/favicon.ico" },
  "nav-536ff253de93": { title: "GitMind", href: "https://gitmind.com/", icon: "https://gitmind.com/favicon.ico" },
  "nav-501cf67096a2": { title: "ProcessOn", href: "https://www.processon.com/", icon: "https://www.processon.com/favicon.ico" },
  "nav-c79fd62efe2a": { title: "tldraw", href: "https://www.tldraw.com", icon: "https://www.tldraw.com/favicon.ico" },
  "nav-d519870cfd13": { title: "Draw.io", href: "https://app.diagrams.net", icon: "https://app.diagrams.net/favicon.ico" },
}

/** local-ports 占位卡片：不是收录站，指向本机开发服务（可编辑、可删除）。 */
export const LOCAL_PORT_META: Readonly<Record<string, PresetSiteMeta>> = {
  'local-3000': { title: '本地服务 :3000', href: 'http://localhost:3000' },
  'local-5173': { title: '本地服务 :5173', href: 'http://localhost:5173' },
}

export const LOCAL_PORT_IDS: ReadonlySet<string> = new Set(Object.keys(LOCAL_PORT_META))

export const STARTER_PRESETS: readonly StarterPresetPack[] = [
  presetAiExplorerJson as unknown as StarterPresetPack,
  presetFullstackDevJson as unknown as StarterPresetPack,
  presetDesignCreativeJson as unknown as StarterPresetPack,
  presetOfficeProJson as unknown as StarterPresetPack,
]


/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 容器 id 为原型名时顺序/覆盖会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

export function getStarterPresetById(id: string): StarterPresetPack | null {
  return STARTER_PRESETS.find((p) => p.id === id) ?? null
}

export const APPLIED_STARTER_PRESET_KEY = 'navhub_applied_starter_preset_v1'
/** 套用前的搜索引擎状态（默认引擎 + 已注册自定义引擎），供基线回滚恢复。 */
export const STARTER_PRESET_PRE_APPLY_KEY = 'navhub_starter_preset_pre_apply_v1'

/** 与 lib/user-settings.ts 的 SearchEngineId / SEARCH_ENGINE_OPTIONS 同步（测试逐项比对）。 */
export const SUPPORTED_DEFAULT_SEARCH_ENGINE_IDS: ReadonlySet<string> = new Set([
  'internal',
  'google',
  'baidu',
  'bing',
  'sogou',
  'duckduckgo',
  'github',
  'perplexity',
])

/** Bento widget 尺寸 → 12 列画布区块几何（行高由内容自测 refine，初值取可读值）。 */
export const WIDGET_GEOMETRY: Readonly<Record<StarterPresetWidgetSize, { w: number; h: number }>> = {
  '1x1': { w: 3, h: 3 },
  '2x1': { w: 6, h: 4 },
  '2x2': { w: 6, h: 6 },
}

export function starterPresetBlockId(preset: StarterPresetPack, widget: StarterPresetWidget): string {
  return `${preset.id}--${widget.id}`
}

export function presetSearchPluginSlug(preset: StarterPresetPack): string {
  return `starter-preset-${preset.scene}`
}

export function resolvePresetSiteMeta(siteId: string): PresetSiteMeta | null {
  return (Object.hasOwn(PRESET_SITE_META, siteId) ? PRESET_SITE_META[siteId] : undefined) ?? (Object.hasOwn(LOCAL_PORT_META, siteId) ? LOCAL_PORT_META[siteId] : undefined) ?? null
}

/* ------------------------------------------------------------------ *
 * 校验：结构 + 引用完整性（测试逐套跑；运行期转换层再做防御性过滤）
 * ------------------------------------------------------------------ */

export type StarterPresetValidationResult =
  | { ok: true; pack: StarterPresetPack }
  | { ok: false; errors: string[] }

const WIDGET_SIZES: ReadonlySet<string> = new Set(['1x1', '2x1', '2x2'])
const WIDGET_TYPES: ReadonlySet<string> = new Set(['matrix', 'micro-folder', 'local-ports', 'list'])

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

export function validateStarterPresetPack(
  raw: unknown,
  knownSiteIds?: ReadonlySet<string>,
): StarterPresetValidationResult {
  const errors: string[] = []
  if (!isRecord(raw)) return { ok: false, errors: ['预设包必须是合法的 JSON 对象'] }
  const pack = raw as unknown as StarterPresetPack

  if (typeof pack.id !== 'string' || !pack.id.startsWith('preset-')) {
    errors.push('预设 id 必须以 preset- 开头')
  }
  if (pack.version !== 1) errors.push(`不支持的预设版本（期望 version: 1，收到 ${String(pack.version)}）`)
  if (typeof pack.scene !== 'string' || !pack.scene.trim()) errors.push('缺少 scene')
  if (typeof pack.name !== 'string' || !pack.name.trim()) errors.push('缺少预设名称（name）')
  if (typeof pack.tagline !== 'string' || !pack.tagline.trim()) errors.push('缺少预设一句话介绍（tagline）')

  if (!Array.isArray(pack.pins) || pack.pins.length !== 6) {
    errors.push(`极速置顶必须恰为 6 个（收到 ${Array.isArray(pack.pins) ? pack.pins.length : '非数组'} 个）`)
  } else {
    if (new Set(pack.pins).size !== pack.pins.length) errors.push('极速置顶里有重复站点')
    for (const pin of pack.pins) {
      if (typeof pin !== 'string' || !pin) errors.push(`置顶位含非法站点 id：${String(pin)}`)
      else if (knownSiteIds && !knownSiteIds.has(pin)) errors.push(`置顶站点不在 navigation.json 里：${pin}`)
      else if (LOCAL_PORT_IDS.has(pin)) errors.push(`置顶位不能是本地占位：${pin}`)
    }
  }

  if (isRecord(pack.pinFallbacks)) {
    for (const [from, to] of Object.entries(pack.pinFallbacks)) {
      if (typeof to !== 'string' || !to) {
        errors.push(`互备 fallback ${from} 的目标非法`)
      } else if (knownSiteIds && !knownSiteIds.has(to)) {
        errors.push(`互备 fallback 目标不在 navigation.json 里：${from} → ${to}`)
      } else if (!pack.pins.includes(from)) {
        errors.push(`互备 fallback 的源 ${from} 不在置顶里`)
      }
    }
  }

  if (!isRecord(pack.searchEngines)) {
    errors.push('缺少 searchEngines')
  } else {
    const se = pack.searchEngines
    if (typeof se.default !== 'string' || !se.default.trim()) errors.push('缺少默认搜索引擎（searchEngines.default）')
    if (typeof se.defaultFallback !== 'string' || !se.defaultFallback.trim()) {
      errors.push('缺少默认搜索引擎互备（searchEngines.defaultFallback）')
    }
    if (!Array.isArray(se.shortcuts) || se.shortcuts.length === 0) {
      errors.push('至少要有一个搜索直达前缀（searchEngines.shortcuts）')
    } else {
      const prefixes = new Set<string>()
      for (const sc of se.shortcuts) {
        if (!isRecord(sc)) {
          errors.push('搜索直达前缀条目格式非法')
          continue
        }
        const prefix = typeof sc.prefix === 'string' ? sc.prefix.trim() : ''
        if (!prefix || prefix.startsWith('!') || !/^[a-z0-9_-]+$/i.test(prefix)) {
          errors.push(`搜索前缀必须是不带 ! 的裸前缀：${String(sc.prefix)}`)
        } else if (prefixes.has(prefix.toLowerCase())) {
          errors.push(`搜索前缀重复：${prefix}`)
        } else {
          prefixes.add(prefix.toLowerCase())
        }
        const url = typeof sc.url === 'string' ? sc.url.trim() : ''
        if (!url.includes('{q}')) {
          errors.push(`搜索直达 ${prefix || sc.prefix} 的 URL 模板必须含 {q} 占位`)
        } else if (url !== '/search?q={q}' && !/^https?:\/\//.test(url)) {
          errors.push(`搜索直达 ${prefix || sc.prefix} 的 URL 必须是 http(s) 或站内 /search：${url}`)
        }
        if (typeof sc.name !== 'string' || !sc.name.trim()) errors.push(`搜索直达 ${prefix} 缺少名称`)
      }
    }
  }

  if (!isRecord(pack.bentoGrid) || pack.bentoGrid.columns !== 12) {
    errors.push('bentoGrid.columns 必须为 12')
  } else if (!Array.isArray(pack.bentoGrid.widgets) || pack.bentoGrid.widgets.length === 0) {
    errors.push('bentoGrid.widgets 不能为空')
  } else {
    const widgetIds = new Set<string>()
    for (const w of pack.bentoGrid.widgets) {
      if (!isRecord(w)) {
        errors.push('Bento widget 格式非法')
        continue
      }
      const widget = w as unknown as StarterPresetWidget
      if (typeof widget.id !== 'string' || !widget.id.trim()) errors.push('Bento widget 缺少 id')
      else if (widgetIds.has(widget.id)) errors.push(`Bento widget id 重复：${widget.id}`)
      else widgetIds.add(widget.id)
      if (!WIDGET_SIZES.has(widget.size)) errors.push(`Bento widget ${widget.id} 的 size 非法：${String(widget.size)}`)
      if (!WIDGET_TYPES.has(widget.type)) errors.push(`Bento widget ${widget.id} 的 type 非法：${String(widget.type)}`)
      if (typeof widget.title !== 'string' || !widget.title.trim()) errors.push(`Bento widget ${widget.id} 缺少标题`)
      if (!Array.isArray(widget.items) || widget.items.length === 0) {
        errors.push(`Bento widget ${widget.id} 的 items 不能为空`)
        continue
      }
      if (widget.type === 'micro-folder' && widget.items.length > 4) {
        errors.push(`微文件夹 ${widget.id} 最多 4 站（收到 ${widget.items.length} 站）`)
      }
      if (widget.type === 'local-ports') {
        for (const item of widget.items) {
          if (!LOCAL_PORT_IDS.has(item)) errors.push(`local-ports widget ${widget.id} 只能含本地占位 id：${String(item)}`)
        }
      } else if (knownSiteIds) {
        for (const item of widget.items) {
          if (typeof item !== 'string' || !knownSiteIds.has(item)) {
            errors.push(`Bento widget ${widget.id} 的站点不在 navigation.json 里：${String(item)}`)
          }
        }
      }
      if (new Set(widget.items).size !== widget.items.length) {
        errors.push(`Bento widget ${widget.id} 的 items 里有重复站点`)
      }
    }
  }

  if (!Array.isArray(pack.optionalAddons)) {
    errors.push('optionalAddons 必须为数组')
  } else {
    for (const addon of pack.optionalAddons) {
      if (!isRecord(addon)) {
        errors.push('可选扩展条目格式非法')
        continue
      }
      if (addon.enabled === true) errors.push(`可选扩展 ${(addon as { id?: unknown }).id} 默认必须关闭（enabled: false）`)
    }
  }

  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, pack }
}

/* ------------------------------------------------------------------ *
 * 转换：预设 JSON → WorkspaceLayoutV2 + CustomCategory + blockOverrides
 * ------------------------------------------------------------------ */

export interface ConvertedStarterPresetLayout {
  layout: WorkspaceLayoutV2
  customCategories: CustomCategory[]
  blockOverrides: Record<string, BlockContentConfig>
  appliedPinIds: string[]
  appliedBlockIds: string[]
  ignoredMissingSiteIds: string[]
  droppedWidgetIds: string[]
  ignoredMissingSiteCount: number
}

function layoutWidgetBlocks(widgets: readonly StarterPresetWidget[]): Array<{
  widget: StarterPresetWidget
  x: number
  y: number
  w: number
  h: number
}> {
  const placed: Array<{ widget: StarterPresetWidget; x: number; y: number; w: number; h: number }> = []
  let cursorX = 0
  let cursorY = 0
  let rowH = 0
  for (const widget of widgets) {
    const { w, h } = WIDGET_GEOMETRY[widget.size]
    if (cursorX + w > 12) {
      cursorY += rowH
      cursorX = 0
      rowH = 0
    }
    placed.push({ widget, x: cursorX, y: cursorY, w, h })
    cursorX += w
    rowH = Math.max(rowH, h)
  }
  return placed
}

export function convertStarterPresetToLayout(
  preset: StarterPresetPack,
  options: { createdAt?: number } = {},
): ConvertedStarterPresetLayout {
  const createdAt = options.createdAt ?? Date.now()
  const ignoredMissingSiteIds: string[] = []
  const droppedWidgetIds: string[] = []
  const appliedPinIds: string[] = []

  for (const pin of preset.pins) {
    if (resolvePresetSiteMeta(pin)) appliedPinIds.push(pin)
    else ignoredMissingSiteIds.push(pin)
  }

  const customCategories: CustomCategory[] = []
  const blockOverrides: Record<string, BlockContentConfig> = {}
  const blocks: LayoutBlock[] = []
  const appliedBlockIds: string[] = []
  const inlineCustomSites: Record<string, { title: string; url: string; icon?: string; desc?: string }> = {}

  for (const placed of layoutWidgetBlocks(preset.bentoGrid.widgets)) {
    const { widget, x, y, w, h } = placed
    const blockId = starterPresetBlockId(preset, widget)
    const itemOrder: BlockItemNode[] = []
    const flatSiteIds: string[] = []
    const categoryItems: CustomCategory['items'] = []

    if (widget.type === 'micro-folder') {
      const folderSiteIds: string[] = []
      for (const siteId of widget.items) {
        const meta = resolvePresetSiteMeta(siteId)
        if (!meta) {
          ignoredMissingSiteIds.push(siteId)
          continue
        }
        folderSiteIds.push(siteId)
        flatSiteIds.push(siteId)
        categoryItems.push({ id: siteId, title: meta.title, href: meta.href, ...(meta.icon ? { icon: meta.icon } : {}) })
      }
      if (folderSiteIds.length >= 2) {
        itemOrder.push({
          kind: 'folder',
          id: `folder_${blockId}`,
          title: widget.title,
          span: '1x1',
          siteIds: folderSiteIds,
        })
      } else if (folderSiteIds.length === 1) {
        // 文件夹只剩 1 站时按既有规则自动解散为普通卡片（见 resolveBlockItemNodes）
        itemOrder.push({ kind: 'site', id: folderSiteIds[0], siteId: folderSiteIds[0], span: '1x1' })
      }
    } else {
      for (const siteId of widget.items) {
        const meta = resolvePresetSiteMeta(siteId)
        if (!meta) {
          ignoredMissingSiteIds.push(siteId)
          continue
        }
        itemOrder.push({ kind: 'site', id: siteId, siteId, span: '1x1' })
        flatSiteIds.push(siteId)
        categoryItems.push({ id: siteId, title: meta.title, href: meta.href, ...(meta.icon ? { icon: meta.icon } : {}) })
        if (LOCAL_PORT_IDS.has(siteId)) {
          setOwnRecordValue(inlineCustomSites, siteId, { title: meta.title, url: meta.href })
        }
      }
    }

    if (itemOrder.length === 0) {
      droppedWidgetIds.push(widget.id)
      continue
    }

    customCategories.push({
      id: blockId,
      title: widget.title,
      icon: widget.type === 'micro-folder' ? 'FolderHeart' : 'LayoutGrid',
      items: categoryItems,
      createdAt,
    })
    setOwnRecordValue(blockOverrides, blockId, { itemOrder, siteOrder: flatSiteIds })
    blocks.push({
      id: blockId,
      type: 'custom_group',
      refId: blockId,
      x,
      y,
      w,
      h,
      minW: Math.min(3, w),
      maxW: 12,
      minH: 3,
      heightMode: 'auto',
    })
    appliedBlockIds.push(blockId)
  }

  const lg = blocks
  const layout: WorkspaceLayoutV2 = {
    version: 2,
    id: preset.id,
    name: preset.name,
    gridConfig: { columns: 12, rowHeight: 40, gap: [16, 16], compactType: null },
    breakpoints: {
      lg,
      md: deriveBreakpointFromLg(lg, 'md'),
      sm: deriveBreakpointFromLg(lg, 'sm'),
    },
    blockOverrides,
    trash: [],
    ...(Object.keys(inlineCustomSites).length > 0 ? { inlineCustomSites } : {}),
  }

  return {
    layout,
    customCategories,
    blockOverrides,
    appliedPinIds,
    appliedBlockIds,
    ignoredMissingSiteIds,
    droppedWidgetIds,
    ignoredMissingSiteCount: ignoredMissingSiteIds.length,
  }
}

/** 把预设转成标准 DeclarativeLayoutPackV2（分享 / 导入通道复用既有标准）。 */
export function toDeclarativeLayoutPack(
  preset: StarterPresetPack,
  options: { createdAt?: number } = {},
): DeclarativeLayoutPackV2 {
  const converted = convertStarterPresetToLayout(preset, options)
  const { trash: _trash, ...layoutWithoutTrash } = converted.layout
  let folderCount = 0
  let bentoCardCount = 0
  for (const ov of Object.values(converted.blockOverrides)) {
    for (const node of ov.itemOrder || []) {
      if (node.kind === 'folder') folderCount += 1
      else if (node.span === '2x1' || node.span === '2x2') bentoCardCount += 1
    }
  }
  return {
    packSchemaVersion: 2,
    meta: {
      id: preset.id,
      name: preset.name,
      description: preset.description,
      author: '山羊胡导航 · 新手预设包',
      tags: ['新手预设', preset.scene, 'Bento'],
      createdAt: new Date(options.createdAt ?? Date.now()).toISOString(),
      stats: {
        blockCount: converted.appliedBlockIds.length,
        folderCount,
        bentoCardCount,
      },
    },
    layout: layoutWithoutTrash,
    ...(converted.layout.inlineCustomSites ? { inlineCustomSites: converted.layout.inlineCustomSites } : {}),
  }
}

/* ------------------------------------------------------------------ *
 * 纯构造：由旧配置算出套用后的新配置（可单测；提交层只是薄壳）
 * ------------------------------------------------------------------ */

export interface BuiltStarterPresetConfig {
  config: HomeDIYConfig
  appliedPinIds: string[]
  appliedBlockIds: string[]
  ignoredMissingSiteIds: string[]
  droppedWidgetIds: string[]
  ignoredMissingSiteCount: number
}

export function buildNextHomeDiyConfig(
  prev: HomeDIYConfig,
  preset: StarterPresetPack,
  options: { createdAt?: number } = {},
): BuiltStarterPresetConfig {
  const converted = convertStarterPresetToLayout(preset, options)
  const nextOrderMap = { ...(prev.siteOrderByCategory || {}) }
  for (const [blockId, ov] of Object.entries(converted.blockOverrides)) {
    if (ov.siteOrder) setOwnRecordValue(nextOrderMap, blockId, ov.siteOrder)
  }
  // 覆盖语义：清掉旧预设包留下的自定义分类（preset-*），用户自建的分类原样保留。
  const keptCustomCategories = (prev.customCategories || []).filter((c) => !c.id.startsWith('preset-'))
  return {
    config: {
      ...prev,
      categoryOrder: converted.appliedBlockIds,
      siteOrderByCategory: nextOrderMap,
      customCategories: [...keptCustomCategories, ...converted.customCategories],
      speedDialEnabled: true,
      speedDialPinnedIds: converted.appliedPinIds,
      workspaceLayoutV2: {
        ...converted.layout,
        trash: prev.workspaceLayoutV2?.trash ?? [],
      },
      updatedAt: Date.now(),
    },
    appliedPinIds: converted.appliedPinIds,
    appliedBlockIds: converted.appliedBlockIds,
    ignoredMissingSiteIds: converted.ignoredMissingSiteIds,
    droppedWidgetIds: converted.droppedWidgetIds,
    ignoredMissingSiteCount: converted.ignoredMissingSiteCount,
  }
}

/* ------------------------------------------------------------------ *
 * 搜索引擎：默认引擎映射 + 直达前缀注册
 * ------------------------------------------------------------------ */

/**
 * 默认引擎映射（诚实口径，不谎称已切换）：
 * - default 本就是 SearchEngineId → 直接设它；
 * - default 不是（如 pinterest / metaso）且 defaultFallback 是非 internal 的
 *   SearchEngineId（如 bing）→ 设互备引擎，同时把 default 注册为 ! 直达前缀；
 * - 两者都落不到可设引擎（如 pinterest + internal）→ 不动用户现有默认，
 *   只注册 ! 直达前缀。
 */
export function resolvePresetDefaultSearchEngine(preset: StarterPresetPack): {
  engineToSet: SearchEngineId | null
  appliedDefault: string
  note: string
} {
  const { default: def, defaultFallback } = preset.searchEngines
  if (SUPPORTED_DEFAULT_SEARCH_ENGINE_IDS.has(def)) {
    return { engineToSet: def as SearchEngineId, appliedDefault: def, note: `默认搜索引擎已设为 ${def}` }
  }
  if (defaultFallback !== 'internal' && SUPPORTED_DEFAULT_SEARCH_ENGINE_IDS.has(defaultFallback)) {
    return {
      engineToSet: defaultFallback as SearchEngineId,
      appliedDefault: defaultFallback,
      note: `${def} 不在站内默认引擎之列，已按互备设为 ${defaultFallback}，同时注册 !${shortcutPrefixForDefault(preset)} 直达 ${def}`,
    }
  }
  return {
    engineToSet: null,
    appliedDefault: 'internal',
    note: `${def} 不在站内默认引擎之列，默认引擎保持不变，已注册 !${shortcutPrefixForDefault(preset)} 直达 ${def}`,
  }
}

function shortcutPrefixForDefault(preset: StarterPresetPack): string {
  const byName = preset.searchEngines.shortcuts.find(
    (s) => s.name.toLowerCase() === preset.searchEngines.default.toLowerCase(),
  )
  if (byName) return byName.prefix
  const fallbackMap: Record<string, string> = { pinterest: 'pin', metaso: 'mt' }
  return fallbackMap[preset.searchEngines.default] ?? preset.searchEngines.default
}

/**
 * 把预设的直达前缀转成运行时引擎：补 `!` 前缀（运行时只认 `!gh` 这类写法），
 * 站内检索 `nav` 的相对地址按当前域名补全为绝对地址。
 */
export function buildPresetSearchEngines(preset: StarterPresetPack, origin: string): InstalledSearchEngine[] {
  const slug = presetSearchPluginSlug(preset)
  const engines: InstalledSearchEngine[] = []
  for (const sc of preset.searchEngines.shortcuts) {
    const searchUrl = sc.url.startsWith('/') ? `${origin.replace(/\/$/, '')}${sc.url}` : sc.url
    engines.push({
      id: `${preset.id}::${sc.prefix}`,
      name: sc.name,
      prefix: `!${sc.prefix}`,
      searchUrl,
      pluginSlug: slug,
    })
  }
  // 默认引擎本身若不在 SearchEngineId 里，也要保证它有一个 ! 直达前缀。
  const def = preset.searchEngines.default
  if (!SUPPORTED_DEFAULT_SEARCH_ENGINE_IDS.has(def)) {
    const prefix = shortcutPrefixForDefault(preset)
    if (!engines.some((e) => e.prefix === `!${prefix}`)) {
      const urlMap: Record<string, string> = {
        pinterest: 'https://www.pinterest.com/search/pins/?q={q}',
        metaso: 'https://metaso.cn/?q={q}',
      }
      const searchUrl = urlMap[def]
      if (searchUrl) {
        engines.push({
          id: `${preset.id}::${prefix}`,
          name: def,
          prefix: `!${prefix}`,
          searchUrl,
          pluginSlug: slug,
        })
      }
    }
  }
  return engines
}

export interface PresetPreApplySearchState {
  customEngines: InstalledSearchEngine[]
  defaultSearchEngine: SearchEngineId
  /**
   * 套用前的整份 HomeDIYConfig（深拷贝）。
   * DIY 撤销栈只在内存里（hydrate 时重建为空栈），刷新/重进页面后
   * undoHomeDiy() 必然返回 null；回滚此时靠这份备份把布局与置顶恢复回去。
   * 只是本功能单槽位的套用前备份，不碰安全线的 WorkspaceSnapshot。
   */
  homeDiyConfig?: HomeDIYConfig
}

export function readPresetPreApplySearchState(): PresetPreApplySearchState {
  return {
    customEngines: getCustomSearchEngines(),
    defaultSearchEngine: readLocalUserSettings().defaultSearchEngine,
    // HomeDIYConfig 本就是 JSON 落盘的纯数据，JSON 深拷贝即精确快照。
    homeDiyConfig: JSON.parse(JSON.stringify(getHomeDiySnapshot().config)) as HomeDIYConfig,
  }
}

function readStoredPreApplySearchState(): PresetPreApplySearchState | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(STARTER_PRESET_PRE_APPLY_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<PresetPreApplySearchState>
    if (!Array.isArray(parsed.customEngines) || typeof parsed.defaultSearchEngine !== 'string') return null
    return {
      customEngines: parsed.customEngines,
      defaultSearchEngine: parsed.defaultSearchEngine as SearchEngineId,
      homeDiyConfig:
        parsed.homeDiyConfig && typeof parsed.homeDiyConfig === 'object'
          ? (parsed.homeDiyConfig as HomeDIYConfig)
          : undefined,
    }
  } catch {
    return null
  }
}

/* ------------------------------------------------------------------ *
 * 预览草稿（安全线 computePreviewDraft 的调用侧实现：纯函数，不写盘）
 * ------------------------------------------------------------------ */

export function computePreviewDraft(current: WorkspaceState, preset: StarterPresetPack): PreviewDraft {
  const converted = convertStarterPresetToLayout(preset)
  const { engineToSet } = resolvePresetDefaultSearchEngine(preset)
  return {
    presetId: preset.id,
    pins: {
      before: current.homeDiyConfig.speedDialPinnedIds || [],
      after: converted.appliedPinIds,
    },
    blocks: converted.appliedBlockIds.map((blockId) => {
      const block = converted.layout.breakpoints.lg.find((b) => b.id === blockId)
      const category = converted.customCategories.find((c) => c.id === blockId)
      return {
        id: blockId,
        title: category?.title ?? blockId,
        w: block?.w ?? 0,
        h: block?.h ?? 0,
        itemCount: category?.items.length ?? 0,
      }
    }),
    searchEngines: {
      before: current.searchEngines.length,
      after: buildPresetSearchEngines(preset, current.origin),
    },
    defaultSearchEngine: {
      before: current.defaultSearchEngine,
      after: engineToSet,
    },
    ignoredMissingSiteCount: converted.ignoredMissingSiteCount,
    droppedWidgetIds: converted.droppedWidgetIds,
    optionalAddons: preset.optionalAddons,
  }
}

export function createPreviewSession(current: WorkspaceState, preset: StarterPresetPack): PreviewSession {
  return {
    id: `preview_${preset.id}_${Date.now().toString(36)}`,
    presetId: preset.id,
    draft: computePreviewDraft(current, preset),
    createdAt: Date.now(),
  }
}

export function buildCurrentWorkspaceState(origin: string): WorkspaceState {
  const snapshot = getHomeDiySnapshot()
  const settings = readLocalUserSettings()
  return {
    homeDiyConfig: snapshot.config,
    appliedPresetId:
      typeof window === 'undefined'
        ? null
        : window.localStorage.getItem(APPLIED_STARTER_PRESET_KEY),
    searchEngines: getCustomSearchEngines(),
    defaultSearchEngine: settings.defaultSearchEngine,
    origin,
  }
}

/* ------------------------------------------------------------------ *
 * 一键套用与回滚（薄壳：提交走既有 commit + 既有搜索注册 + 安全线桥接）
 * ------------------------------------------------------------------ */

export interface ApplyStarterPresetResult {
  ok: boolean
  presetId: string
  appliedPinIds: string[]
  appliedBlockIds: string[]
  ignoredMissingSiteCount: number
  droppedWidgetIds: string[]
  /** 安全线快照 id；null = 安全线未就绪，回滚走基线 Ctrl+Z。 */
  snapshotId: string | null
  snapshotBacked: boolean
  defaultSearchEngineApplied: SearchEngineId | null
  defaultSearchEngineNote: string
  searchEnginesRegistered: number
}

export function applyStarterPresetPack(preset: StarterPresetPack): ApplyStarterPresetResult {
  const origin = typeof window === 'undefined' ? '' : window.location.origin
  const preApply = readPresetPreApplySearchState()
  // 1) 先取回滚点（安全线快照；未就绪返回 null，不阻塞套用）。
  const stateBefore = buildCurrentWorkspaceState(origin)
  const snapshotId = takePresetRollbackPoint(`套用新手预设「${preset.name}」前`, stateBefore)
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(STARTER_PRESET_PRE_APPLY_KEY, JSON.stringify(preApply))
    }
  } catch {
    // 套用前搜索引擎备份写不进存储：布局仍可套用，回滚时搜索引擎只退到
    // 注册前（按 slug 卸载），不静默谎报已备份。
  }

  // 2) 布局 + 置顶：一次原子提交（forceNewHistoryEntry），一次 Ctrl+Z 即撤销。
  let built: BuiltStarterPresetConfig | null = null
  const result = commitHomeDiyConfig(
    (prev) => {
      built = buildNextHomeDiyConfig(prev, preset)
      return built.config
    },
    { forceNewHistoryEntry: true },
  )
  if (!result.ok || !built) {
    return {
      ok: false,
      presetId: preset.id,
      appliedPinIds: [],
      appliedBlockIds: [],
      ignoredMissingSiteCount: 0,
      droppedWidgetIds: [],
      snapshotId,
      snapshotBacked: false,
      defaultSearchEngineApplied: null,
      defaultSearchEngineNote: '布局提交失败，未改动搜索引擎。',
      searchEnginesRegistered: 0,
    }
  }
  clearHomeDiySelectedItems()
  publishSharedLayoutSync({ config: result.config, clocks: result.clocks })

  // 3) 搜索引擎：注册直达前缀 + 映射默认引擎。
  const engines = buildPresetSearchEngines(preset, origin)
  registerSearchPackEngines(presetSearchPluginSlug(preset), engines)
  const { engineToSet, note } = resolvePresetDefaultSearchEngine(preset)
  if (engineToSet) writeLocalUserSettings({ defaultSearchEngine: engineToSet })

  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(APPLIED_STARTER_PRESET_KEY, preset.id)
    }
  } catch {
    // 已套用标记写不进存储不影响套用本身
  }

  const builtResult: BuiltStarterPresetConfig = built
  return {
    ok: true,
    presetId: preset.id,
    appliedPinIds: builtResult.appliedPinIds,
    appliedBlockIds: builtResult.appliedBlockIds,
    ignoredMissingSiteCount: builtResult.ignoredMissingSiteCount,
    droppedWidgetIds: builtResult.droppedWidgetIds,
    snapshotId,
    snapshotBacked: snapshotId !== null,
    defaultSearchEngineApplied: engineToSet,
    defaultSearchEngineNote: note,
    searchEnginesRegistered: engines.length,
  }
}

export interface RollbackStarterPresetResult {
  ok: boolean
  /** snapshot=安全线快照；history=内存撤销栈；backup=套用前备份（刷新后）；none=无路可退 */
  method: 'snapshot' | 'history' | 'backup' | 'none'
  detail: string
}

/**
 * 一键回滚到套用前状态：
 * - 安全线快照 id 在手时优先走快照恢复；
 * - 否则走基线：一次 undoHomeDiy() 恢复布局与置顶；
 * - 刷新/重进后内存撤销栈已空（undoHomeDiy() 返回 null）时，走套用前备份：
 *   把备份里的整份 HomeDIYConfig 重新提交回去（仍是一次 forceNewHistoryEntry），
 *   再按套用前备份恢复搜索引擎（卸载本预设注册的引擎 + 恢复默认引擎）。
 */
export function rollbackStarterPresetApply(
  preset: StarterPresetPack,
  snapshotId: string | null,
): RollbackStarterPresetResult {
  if (snapshotId) {
    const restored = restorePresetRollbackPoint(snapshotId)
    if (restored) {
      clearAppliedStarterPresetId()
      return { ok: true, method: 'snapshot', detail: `已按安全线快照 ${snapshotId} 恢复到套用前状态。` }
    }
    // 快照恢复失败时继续走基线，不谎报已恢复。
  }

  const preApply = readStoredPreApplySearchState()
  let undone = undoHomeDiy()
  let method: 'history' | 'backup' = 'history'
  if (!undone && preApply?.homeDiyConfig) {
    // 刷新/重进后内存撤销栈已空：按套用前备份把整份配置提交回去。
    // 仍是一次 forceNewHistoryEntry，之后仍可 Ctrl+Z 撤销这次恢复。
    // 先收进局部常量：闭包里取不到 preApply.homeDiyConfig 的收窄类型。
    const backupConfig: HomeDIYConfig = preApply.homeDiyConfig
    const restored = commitHomeDiyConfig(
      () => ({ ...backupConfig, updatedAt: Date.now() }),
      { forceNewHistoryEntry: true },
    )
    if (restored?.ok) {
      undone = restored
      method = 'backup'
      clearHomeDiySelectedItems()
      publishSharedLayoutSync({ config: restored.config, clocks: restored.clocks })
    }
  }
  if (preApply) {
    unregisterSearchPackEngines(presetSearchPluginSlug(preset))
    saveCustomSearchEngines(preApply.customEngines)
    writeLocalUserSettings({ defaultSearchEngine: preApply.defaultSearchEngine })
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.removeItem(STARTER_PRESET_PRE_APPLY_KEY)
      }
    } catch {
      // 忽略清理失败
    }
  } else {
    // 没有套用前备份：至少卸载本预设注册的引擎，不留脏注册。
    unregisterSearchPackEngines(presetSearchPluginSlug(preset))
  }
  if (undone) {
    // 撤销后若回到另一套预设的布局（如连套两套后撤销最近一套），
    // 已套用标记跟随恢复后的布局走，而不是一律清掉。
    const restoredPresetId = getHomeDiySnapshot().config.workspaceLayoutV2?.id
    if (restoredPresetId && getStarterPresetById(restoredPresetId)) {
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem(APPLIED_STARTER_PRESET_KEY, restoredPresetId)
        }
      } catch {
        // 忽略标记写失败
      }
    } else {
      clearAppliedStarterPresetId()
    }
    return {
      ok: true,
      method,
      detail:
        method === 'backup'
          ? '页面曾重新加载、内存撤销栈已空，已按套用前备份恢复布局与置顶，搜索引擎按套用前备份恢复。'
          : isWorkspaceSnapshotProviderAvailable()
            ? '快照恢复未成功，已改走基线撤销（Ctrl+Z 历史 + 搜索引擎备份）回到套用前状态。'
            : '已回滚到套用前状态（一次撤销恢复布局与置顶，搜索引擎按套用前备份恢复）。',
    }
  }
  return { ok: false, method: 'none', detail: '没有可撤销的历史记录，回滚未生效。' }
}

export function getAppliedStarterPresetId(): string | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage.getItem(APPLIED_STARTER_PRESET_KEY)
  } catch {
    return null
  }
}

export function clearAppliedStarterPresetId(): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(APPLIED_STARTER_PRESET_KEY)
  } catch {
    // 忽略清理失败
  }
}
