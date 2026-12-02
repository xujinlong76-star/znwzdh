import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * 抽屉焦点圈养守卫（2026-12-03 06:22 轮，P1-1）。
 *
 * 锁住三处「改回去就会复发」的结构事实：
 *  1. 空间切换器触发器从首屏起就包在静态 DropdownMenuTrigger 里，
 *     chunk 到达只挂载菜单内容，不替换触发器节点（旧写法
 *     `if (!MenuComp) return triggerButton` 是焦点掉 body 的根因）；
 *  2. 菜单内容组件只渲染 DropdownMenuContent，不再自带 DropdownMenu 外壳
 *     与 trigger prop（外壳已上移，重复包一层会再换节点）；
 *  3. 抽屉圈养器放行容器外的 Radix 浮层作用域（菜单/弹窗开着时 Tab 不被
 *     yank 回抽屉首元素）；子分类展开钮宽 24px（WCAG 2.2 AA 下限）。
 *
 * 只扫描源码，不启动浏览器；行为证据由 e2e/drawer-focus-trap.spec.ts 实测。
 */
const HERE = dirname(fileURLToPath(import.meta.url))

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/'))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

describe('抽屉焦点：空间切换器触发器节点稳定', () => {
  const src = overlaySource('src/components/workspace/workspace-switcher.tsx')

  it('触发器静态包在 DropdownMenuTrigger asChild 里，外壳常驻', () => {
    expect(src).toContain("import { DropdownMenu, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'")
    expect(src).toContain('<DropdownMenu open={menuOpen} onOpenChange={handleOpenChange}>')
    expect(src).toContain('<DropdownMenuTrigger asChild>{triggerButton}</DropdownMenuTrigger>')
  })

  it('chunk 未到不裸返回触发器（旧换节点写法已删）', () => {
    expect(src).not.toContain('if (!MenuComp) return triggerButton')
    expect(src).not.toContain('trigger={triggerButton}')
  })

  it('chunk 未到就点触发器记 pendingOpen，不静默吞点击', () => {
    expect(src).toContain('pendingOpenRef')
    expect(src).toContain('aria-busy={menuLoading || undefined}')
  })

  it('触发器标记保持守卫要求（徽章不裁切、标题可截断）', () => {
    expect(src).toContain('shrink-0 whitespace-nowrap')
    expect(src).toContain('truncate font-medium')
    expect(src).toContain('min-w-0 flex-1 overflow-hidden')
  })
})

describe('抽屉焦点：菜单内容只渲染内容', () => {
  const src = overlaySource('src/components/workspace/workspace-switcher-menu.tsx')

  it('不再自带 DropdownMenu 外壳与 trigger prop', () => {
    expect(src).not.toContain('DropdownMenuTrigger')
    expect(src).not.toContain('<DropdownMenu open=')
    expect(src).not.toContain('trigger: ReactNode')
    expect(src).toContain('<DropdownMenuContent align="start"')
  })
})

describe('抽屉焦点：圈养器放行 Radix 浮层', () => {
  const src = overlaySource('src/components/ui/overlay.tsx')

  it('Tab 分支跳过容器外的 Radix 作用域', () => {
    expect(src).toContain('data-radix-popper-content-wrapper')
    expect(src).toContain('inForeignRadixScope')
  })
})

describe('抽屉焦点：子分类展开钮 24px', () => {
  const src = overlaySource('src/components/sidebar.tsx')

  it('展开/折叠钮宽 w-6（24px，WCAG 2.2 AA 下限）', () => {
    expect(src).toContain('h-7 w-6 shrink-0 px-0 mr-0.5')
    expect(src).not.toContain('h-7 w-5 shrink-0 px-0 mr-0.5')
  })
})
