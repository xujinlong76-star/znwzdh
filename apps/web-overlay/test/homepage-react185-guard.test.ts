/**
 * 首页 React #185（Maximum update depth exceeded）回归守卫（2026-12-07）。
 *
 * 根因链（生产构建冷加载首页 10/10 复现，CDP 断点实锤）：
 * 1. NavigationCategorySection 的 gridColumnRef 是普通内联箭头函数，注释
 *    误称「React Compiler 自动 memo 化」——本组件虽带 "use memo"，但
 *    生产 bundle 实测该回调未被 memo 化（chunk 内无 Compiler 缓存痕迹，
 *    本组件应已 bailout），ref 身份每渲染都变。React 19 下 ref 身份
 *    变化 = 每次提交都 cleanup + 重新调用 ref；ref 里 setGridEl 在提交期
 *    派发同步更新 → 嵌套计数超 50 → #185。
 * 2. HorizontalScrollFade 的 effect 依赖 children，父级每渲染都重跑
 *    checkBounds；旧写法即使值不变也派发 updater setState，在 passive
 *    flush 里再叠一轮同步更新，给嵌套计数添柴。
 *
 * 修复：gridColumnRef 恢复 useCallback([]) 恒定身份；checkBounds 用 ref
 * 镜像当前值、只在真变化时派发。
 *
 * 本守卫按仓内源码守卫惯例钉住这两处形态（行为层由生产构建 Playwright
 * 10 连跑验收，见 verify-logs/react185-homepage-1207/）。回退任一修复，
 * 本文件必红。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))

/** 同时支持从 apps/web-overlay/test 与 apps/web/test（镜像副本）运行 */
function overlayFile(rel: string): string {
  const candidates = [
    resolve(HERE, '..', rel),
    resolve(HERE, '..', '..', 'web-overlay', rel),
  ]
  const hit = candidates.find((p) => existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

const SECTION = overlayFile('src/components/navigation-category-section.tsx')
const HSF = overlayFile('src/components/horizontal-scroll-fade.tsx')

describe('React #185 守卫：gridColumnRef 恒定身份', () => {
  it('gridColumnRef 用 useCallback 包裹（裸箭头每渲染换身份 = 提交期 setState 环）', () => {
    expect(SECTION).toContain('const gridColumnRef = useCallback(')
    expect(SECTION).not.toContain('const gridColumnRef = (el')
  })

  it('gridColumnRef 仍锚定首个连通网格并返回列数观测 cleanup（行为不变）', () => {
    const start = SECTION.indexOf('const gridColumnRef = useCallback(')
    const body = SECTION.slice(start, start + 400)
    expect(body).toContain('setGridEl((prev) => (prev && prev.isConnected ? prev : el))')
    expect(body).toContain('return observeGridColumns(el)')
    expect(body).toContain('}, [])')
  })

  it('注释不再声称 Compiler 会 memo 化该 ref（annotation 模式不编译本组件）', () => {
    expect(SECTION).not.toContain('由 Compiler 自动等价 memo 化')
  })
})

describe('React #185 守卫：checkBounds 值不变不派发', () => {
  it('checkBounds 用 ref 镜像守卫派发（无条件 updater 派发会在 passive flush 叠嵌套更新）', () => {
    expect(HSF).toContain('if (canScrollLeftRef.current !== left)')
    expect(HSF).toContain('if (canScrollRightRef.current !== right)')
    expect(HSF).not.toContain('setCanScrollLeft((prev)')
    expect(HSF).not.toContain('setCanScrollRight((prev)')
  })

  it('checkBounds 仍按同一阈值量测（行为不变）', () => {
    expect(HSF).toContain('const left = el.scrollLeft > 4')
    expect(HSF).toContain('const right = el.scrollLeft < el.scrollWidth - el.clientWidth - 4')
  })
})
