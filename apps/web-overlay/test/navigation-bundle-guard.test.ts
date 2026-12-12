import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
/** overlay 与 apps/web 两份布局下都指向包根 */
const ROOT = resolve(HERE, '..')
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8')

describe('/admin/navigation 的添加表单必须按需加载', () => {
  it('同路径包装器不静态引入 react-hook-form/zod', () => {
    const wrapper = read('src/app/admin/navigation/components/AddNavigationForm.tsx')
    expect(wrapper).toContain('dynamic(')
    expect(wrapper).toContain('import("./AddNavigationForm.impl")')
    expect(wrapper).not.toMatch(/from\s+["']react-hook-form["']/)
    expect(wrapper).not.toMatch(/from\s+["']zod["']/)
  })

  it('真正的表单实现保留表单库与图标选择器', () => {
    const impl = read('src/app/admin/navigation/components/AddNavigationForm.impl.tsx')
    expect(impl).toContain('from "react-hook-form"')
    expect(impl).toContain("from './IconSelector'")
  })
})

describe('/admin/navigation 的拖拽列表必须按需加载', () => {
  it('页面不静态引入 dnd 与 NavigationCard', () => {
    const page = read('src/app/admin/navigation/page.tsx')
    expect(page).toContain('from "./components/NavigationList"')
    // §4.2 后页面不静态引入 @dnd-kit（拖拽库只在懒加载实现里）
    expect(page).not.toMatch(/from\s*["']@dnd-kit\//)
    expect(page).not.toMatch(/from\s*["']\.\/components\/NavigationCard["']/)
  })

  it('包装器动态加载实现，实现保留 dnd 与卡片', () => {
    const wrapper = read('src/app/admin/navigation/components/NavigationList.tsx')
    expect(wrapper).toContain('dynamic(')
    expect(wrapper).toMatch(/import\(["']\.\/NavigationList\.impl["']\)/)
    expect(wrapper).not.toMatch(/from\s*["']@dnd-kit\//)

    const impl = read('src/app/admin/navigation/components/NavigationList.impl.tsx')
    // §4.2：实现走 AdminSortableList（@dnd-kit 单栈），断言按新行为改写、意图不变
    expect(impl).toContain("from './AdminSortableList'")
    expect(impl).toContain("from './NavigationCard'")
  })
})
