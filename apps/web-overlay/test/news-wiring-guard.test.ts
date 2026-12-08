// news-wiring-guard.test.ts
// TDD-first guard tests for 快讯栏目前端接线 (news column frontend wiring)
// 断言占语义结构，不钉类名字面量；slice 前先断锚点存在。
// 运行环境：node，无 jsdom/@testing-library；vitest 可能因 esbuild spawn EPERM 拦，
// 如无法运行，报告中如实标注待总管复跑。

import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// 本文件在 apps/web-overlay/test/（源）或 apps/web/test/（镜像）下运行，
// __dirname 的上一级就是当前 app 根目录；../../ 才是仓库根。
const APP_ROOT = resolve(__dirname, '..')
const REPO_ROOT = resolve(APP_ROOT, '..', '..')

// 辅助：读源文件内容。读不到必须让测试红并打印路径，禁止静默返回空串。
function readSource(relPath: string): string {
  const path = resolve(APP_ROOT, relPath)
  try {
    return readFileSync(path, 'utf8')
  } catch (err) {
    throw new Error(`读取被守卫源文件失败: ${path} (${(err as Error).message})`)
  }
}

// 辅助：读仓库根下的文件（如 scripts/ 下的镜像脚本）。
function readRepoSource(relPath: string): string {
  const path = resolve(REPO_ROOT, relPath)
  try {
    return readFileSync(path, 'utf8')
  } catch (err) {
    throw new Error(`读取仓库根文件失败: ${path} (${(err as Error).message})`)
  }
}

// 辅助：截取 JSX 起始标签，按花括号深度与引号状态找真正的 `>` 收尾，
// 避免属性值里嵌套的子元素（如 pluginSpotlight={<HomePluginSpotlight .../>}）被误判为标签结束。
function openingTagOf(src: string, tagName: string): string {
  const start = src.indexOf(`<${tagName}`)
  expect(start, `锚点 <${tagName} 不存在`).toBeGreaterThan(-1)
  let depth = 0
  let quote: string | null = null
  for (let i = start; i < src.length; i += 1) {
    const ch = src[i]
    if (quote) {
      if (ch === '\\') {
        i += 1
      } else if (ch === quote) {
        quote = null
      }
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
      continue
    }
    if (ch === '{') {
      depth += 1
      continue
    }
    if (ch === '}') {
      depth = Math.max(0, depth - 1)
      continue
    }
    if (ch === '>' && depth === 0) {
      return src.slice(start, i + 1)
    }
  }
  throw new Error(`<${tagName} 起始标签未闭合`)
}

// ---- 1. 页面数据接线（page.tsx → /api/news fetch + news prop） ----
describe('AC-C1 页面数据接线', () => {
  it('page.tsx 存在 `/api/news` 端点调用', () => {
    const src = readSource('src/app/page.tsx')
    // 锚点：hubGet 调用路径包含 /api/news
    const hasFetch = /hubGet<[^>]*>\(\s*['"]\/api\/news/.test(src)
    expect(hasFetch).toBe(true)
    // 进一步：快讯与首页同一批并行取数（loadHomeNews → homeNews），不是另开串行请求
    const loadIdx = src.indexOf('loadHomeNews()')
    const newsIdx = src.indexOf('homeNews')
    expect(loadIdx).toBeGreaterThan(-1)
    expect(newsIdx).toBeGreaterThan(loadIdx)
  })

  it('page.tsx 将 news prop 传递给 NavigationContent', () => {
    const src = readSource('src/app/page.tsx')
    // 语义：在 NavigationContent 起始标签内（属性区）把 homeNews 绑到 news
    // 不能用 /[^>]*/ 跨标签：pluginSpotlight={<HomePluginSpotlight .../>} 中间含 '>'
    const tag = openingTagOf(src, 'NavigationContent')
    const navCall = /\bnews\s*=\s*\{\s*homeNews\s*\}/.test(tag)
    expect(navCall).toBe(true)
  })
})

// ---- 2. 组件间接线（navigation-content.tsx） ----
describe('AC-C1 组件间接线', () => {
  it('NewsPanel import 存在', () => {
    const src = readSource('src/components/navigation-content.tsx')
    // 锚点：具名导入绑定 NewsPanel，模块路径以 news/news-panel 收尾
    // 不钉 '@/' 或相对写法：源树与镜像树的别名形态不同
    const hasImport = /import\s*\{[^}]*\bNewsPanel\b[^}]*\}\s*from\s*['"][^'"]*\/news\/news-panel['"]/.test(src)
    expect(hasImport).toBe(true)
  })

  it('NewsPanel 调用点存在且位于卡片流之前', () => {
    const src = readSource('src/components/navigation-content.tsx')
    // 锚点：<NewsPanel .../>
    const panelIdx = src.indexOf('<NewsPanel')
    // 锚点：卡片流渲染入口的调用点（定义体在前，调用点在后，不能拿 <HomeCapsuleRow 的字面位置比）
    const toolsCallIdx = src.indexOf('{renderHomeQuickToolsRow()}', Math.max(panelIdx, 0))
    // 锚点：卡片流实现内确有此组件
    const cardDefIdx = src.indexOf('const renderHomeQuickToolsRow')
    const cardIdx = src.indexOf('<HomeCapsuleRow', Math.max(cardDefIdx, 0))
    // 断锚点存在
    expect(panelIdx).toBeGreaterThan(-1)
    expect(toolsCallIdx).toBeGreaterThan(panelIdx)
    expect(cardDefIdx).toBeGreaterThan(-1)
    expect(cardIdx).toBeGreaterThan(cardDefIdx)
    // 语义结构：面板在紧随其后的卡片流调用点之前
    expect(panelIdx).toBeLessThan(toolsCallIdx)
  })

  it('news prop 条件渲染 NewsPanel', () => {
    const src = readSource('src/components/navigation-content.tsx')
    // 锚点：props 解构里有 news
    expect(/^\s*news,\s*$/m.test(src)).toBe(true)
    const renderIdx = src.indexOf('<NewsPanel')
    expect(renderIdx).toBeGreaterThan(-1)
    // 语义：`{news ? (` 为面板的就近守卫
    const guardIdx = src.lastIndexOf('{news ?', renderIdx)
    expect(guardIdx).toBeGreaterThan(-1)
    // 语义：外层在「非单分类聚焦」且「非工作台态」时渲染
    const focusIdx = src.lastIndexOf('!isCategoryFocused', renderIdx)
    const workbenchIdx = src.lastIndexOf("viewMode !== 'workbench'", renderIdx)
    expect(focusIdx).toBeGreaterThan(-1)
    expect(workbenchIdx).toBeGreaterThan(-1)
    expect(focusIdx).toBeLessThan(guardIdx)
    expect(workbenchIdx).toBeLessThan(guardIdx)
  })
})

// ---- 3. 契约支撑（navigation-content-support.tsx） ----
describe('NavigationContentProps 契约', () => {
  it('news? prop 定义包含 rawItems/degraded', () => {
    const src = readSource('src/components/navigation-content-support.tsx')
    // 锚点：可选 news 对象（news?: { ... }）
    const hasProp = /news\?\s*:\s*\{/.test(src)
    expect(hasProp).toBe(true)
    // 锚点：rawItems 字段
    const rawIdx = src.indexOf('rawItems')
    // 锚点：degraded 字段
    const degIdx = src.indexOf('degraded')
    expect(rawIdx).toBeGreaterThan(-1)
    expect(degIdx).toBeGreaterThan(-1)
  })

  it('NewsItemDto 类型存在', () => {
    const src = readSource('src/types/news.ts')
    // 锚点：NewsItemDto 定义
    const hasType = /export type NewsItemDto/.test(src)
    expect(hasType).toBe(true)
  })
})

// ---- 4. 行为 AC-C2/C5/C6（数据模型层） ----
describe('AC-C2/C5/C6 行为语义', () => {
  it('newsSourceLabel 锚点存在', () => {
    const src = readSource('src/components/news/news-feed.ts')
    expect(src).toContain('newsSourceLabel')
  })
  it('newsSiteHref 锚点存在', () => {
    const src = readSource('src/components/news/news-feed.ts')
    expect(src).toContain('newsSiteHref')
  })
  it('formatRelativeTime 锚点存在', () => {
    const src = readSource('src/lib/format-relative-time.ts')
    expect(src).toContain('ABSOLUTE_TIME_ZONE')
    expect(src).toContain('Asia/Shanghai')
  })
})

// ---- 5. 行为 AC-C3/C4（状态机层） ----
describe('AC-C3/C4 状态机语义', () => {
  it('空态文案锚点存在', () => {
    const src = readSource('src/components/news/news-stream.tsx')
    expect(src).toContain('暂无快讯')
  })

  it('降级文案锚点存在', () => {
    const src = readSource('src/components/news/news-stream.tsx')
    expect(src).toContain('暂时不可用')
  })

  it('降级分支结构：data-news-state 绑定 state.status', () => {
    const src = readSource('src/components/news/news-stream.tsx')
    // 锚点：状态机联合类型含 degraded
    const degradedTypeIdx = src.indexOf("status: 'degraded'")
    // 锚点：容器把 data-news-state 绑到状态机
    const stateAttrIdx = src.indexOf('data-news-state={state.status}')
    // 锚点：degraded 分支渲染
    const degradedBranchIdx = src.indexOf("state.status === 'degraded'")
    expect(degradedTypeIdx).toBeGreaterThan(-1)
    expect(stateAttrIdx).toBeGreaterThan(-1)
    expect(degradedBranchIdx).toBeGreaterThan(-1)
    expect(degradedTypeIdx).toBeLessThan(degradedBranchIdx)
  })

  it('空态分支结构：ready 且 items.length===0', () => {
    const src = readSource('src/components/news/news-stream.tsx')
    // 锚点：ready 联合类型
    const readyIdx = src.indexOf("status: 'ready'")
    // 锚点：同一条件里同时判 ready 与空数组
    const emptyCond = src.indexOf("state.status === 'ready' && state.items.length === 0")
    expect(readyIdx).toBeGreaterThan(-1)
    expect(emptyCond).toBeGreaterThan(-1)
    // 相对顺序：ready 类型先于空态分支
    expect(readyIdx).toBeLessThan(emptyCond)
  })
})

// ---- 6. 主结构不变性（AC-C1 辅助断言） ----
describe('主结构锚点存在与数量不变', () => {
  it('搜索框锚点存在', () => {
    const src = readSource('src/components/navigation-content.tsx')
    // 搜索框可能在 Toolbar 或直接 div；找 SearchBar 或 search 相关
    const searchAnchor = /SearchBar|search|\[aria-label.*[搜搜]/.test(src)
    expect(searchAnchor).toBe(true)
  })

  it('分类侧边栏锚点存在', () => {
    const src = readSource('src/components/navigation-content.tsx')
    // 分类侧边栏可能 NavigationSidebar 或 sidebarNavigationData
    const sidebarAnchor = /NavigationSidebar|sidebarNavigationData/.test(src)
    expect(sidebarAnchor).toBe(true)
  })

  it('卡片流锚点存在（HomeCapsuleRow）', () => {
    const src = readSource('src/components/navigation-content.tsx')
    expect(src).toContain('<HomeCapsuleRow')
  })

  it('主结构数量：分类侧边栏与卡片流各 1 个渲染点', () => {
    const src = readSource('src/components/navigation-content.tsx')
    // 只数 JSX 渲染点，不数 import 绑定
    const sideRenders = src.match(/<NavigationSidebar/g) || []
    const sideImports = src.match(/import\s*\{[^}]*\bNavigationSidebar\b[^}]*\}\s*from/g) || []
    const cardMatches = src.match(/<HomeCapsuleRow/g) || []
    // 每种锚点出现次数为 1
    expect(sideRenders.length).toBe(1)
    expect(sideImports.length).toBe(1)
    expect(cardMatches.length).toBe(1)
  })
})

// ---- 7. 行为 AC-C6 时间格式化（纯函数层） ----
describe('AC-C6 时间显示语义', () => {
  it('formatAbsoluteTime 使用 Asia/Shanghai', () => {
    const src = readSource('src/lib/format-relative-time.ts')
    // 锚点：ABSOLUTE_TIME_ZONE = "Asia/Shanghai"
    expect(src).toContain('"Asia/Shanghai"')
  })

  it('formatRelativeTime 锚点存在', () => {
    const src = readSource('src/lib/format-relative-time.ts')
    expect(src).toContain('formatRelativeTime')
  })
})

// ---- 8. 完整性：测试文件同步镜像 ----
describe('镜像同步完整性', () => {
  it('mirror 脚本将文件同步到 apps/web/test', () => {
    const src = readRepoSource('scripts/generate-web-mirror.mjs')
    // 锚点：apps/web 作为目标目录
    expect(src).toContain('apps/web')
    // 锚点：合并式拷贝，不删目标文件
    expect(src).toContain('合并式')
  })
})

// 补充：已实现行为测试（可选，不依赖 react）
// 由于仓库无 jsdom，纯函数行为测试可直接运行：
// import { newsSourceLabel, newsSiteHref, formatRelativeTime } from '../src/components/news/news-feed'
// 以上行为已由 news-column-skeleton.test.ts 覆盖，不重复实现。