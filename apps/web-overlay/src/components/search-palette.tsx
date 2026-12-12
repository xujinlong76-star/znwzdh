'use client'

/**
 * SearchPalette —— 接入中枢混合检索引擎的命令面板（壳）。
 *
 * 状态与副作用在 hooks/use-search-palette-controller.ts，呈现子组件在
 * search/search-palette-presentation.tsx；本壳只负责组合两者。检索状态机
 * 走共享无头引擎 useUnifiedOmnibar（与全局 ⌘K 面板同一份实现）。
 */

import { useSearchPaletteController, type SearchPaletteProps } from '@/hooks/use-search-palette-controller'
import {
  SearchPaletteCommandPanel,
  SearchPaletteDialogs,
  SearchPaletteDiscoveryPanel,
  SearchPaletteEmptyPanel,
  SearchPaletteInputBar,
  SearchPaletteModeHeader,
  SearchPalettePluginSection,
  SearchPaletteResultsPanel,
} from './search/search-palette-presentation'

/**
 * 回兼容 re-export（search-command-panel-1130）：`NavDigitBadge` 与
 * `PaletteFooterHint` 已随工具组 / 底栏搬进 `search/` 子目录，
 * 旧导入路径（`@/components/search-palette`，如 batch1-w6-hotkey-badge
 * 测试）仍从这里取，不改调用方。
 */
export { NavDigitBadge } from './search/InstantIntentCard'
export { PaletteFooterHint } from './search/SearchCommandPanel'
export { PaletteSyntaxHint } from './search/search-palette-presentation'

/**
 * 04 §2.1：bang 引擎解析的唯一定义点已迁入共享路由层
 * （lib/search/omni-command-router.ts），此处保留同名导出兼容既有引用。
 */
export { parseOmniCommand } from '@/lib/search/omni-command-router'

/**
 * 搜索面板：三合一融合搜索（站内检索 / AI 找站 / 找相似），支持键盘选择与回车打开。
 * @param siteConfig 站点配置
 * @param categoryId 分类 id
 * @param placeholder 占位文案
 * @param autoFocus 是否自动聚焦
 * @param initialDiscoveryMode 初始发现模式
 * @param onOpenDiscoveryDialog 打开发现弹窗的回调
 * @returns 搜索面板
 */
export function SearchPalette(props: SearchPaletteProps) {
  const c = useSearchPaletteController(props)
  const { searchRef, isFocused, setIsFocused, inputRef } = c
  const header = <SearchPaletteModeHeader c={c} />
  const pluginSection = <SearchPalettePluginSection c={c} />
  return (
    <div
      ref={searchRef}
      className="relative w-full max-w-2xl min-w-0 mx-auto"
      onKeyDown={(e) => {
        if (!isFocused) return
        if (e.key !== 'Escape' && e.key !== 'Esc' && e.code !== 'Escape' && e.keyCode !== 27) return
        if (document.querySelector('[role="dialog"][data-state="open"]')) return
        e.preventDefault()
        e.stopPropagation()
        setIsFocused(false)
        inputRef.current?.blur()
      }}
    >
      <SearchPaletteDialogs c={c} />
      <SearchPaletteInputBar c={c} />
      <SearchPaletteCommandPanel c={c} header={header} />
      <SearchPaletteDiscoveryPanel c={c} header={header} />
      <SearchPaletteEmptyPanel c={c} header={header} />
      <SearchPaletteResultsPanel c={c} header={header} pluginSection={pluginSection} />
    </div>
  )
}
