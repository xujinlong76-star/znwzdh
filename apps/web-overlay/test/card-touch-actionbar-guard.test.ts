/**
 * 触屏卡片操作栏挂载守卫（2026-12-01 进化轮）。
 *
 * 背景：
 * - 标准卡（默认）操作栏只在 engaged 后才挂载（`actionBar={... ? undefined : ...}`），
 *   而 engaged 只由 onPointerEnter / onFocus 置位；触屏上首次点按既触发
 *   pointerenter 接合、又命中整卡外链直接跳走，操作栏实际不可达——置顶 /
 *   速览 / 钉入速览坞在手机上等于不存在。
 * - 富卡操作栏无 engaged 门，一直挂载；globals.css 另有未分层兜底
 *   `@media (hover: none), (any-pointer: coarse) { .nav-card-actionbar {
 *   opacity: 1; pointer-events: auto; } }`，挂载后触屏可见——所以缺的不是
 *   Tailwind 的 pointer-coarse: 类（补了也是 no-op），缺的是“触屏上挂载”。
 *
 * 本文件是源码级守卫（仓库 vitest 是 node 环境、无 jsdom，做不了真实触屏
 * 点按实测；浏览器里的点按复核见轮次笔记）。断言：
 * 1) 标准卡挂载门含触屏分支，且口径与 globals.css 兜底逐字一致；
 * 2) 富卡挂载门仍无 engaged（不回退）；
 * 3) 桌面语义（hover 显隐、pointerenter/onFocus 接合）原样保留；
 * 4) 2026-12-01 追加：三变体 Tooltip 包裹门均不含 engaged——标准卡旧门
 *    `!engaged || ...` 会在首次点按置位 engaged 时把根元素从 SiteCard 换成
 *    Tooltip，React 卸载重挂吞掉落在 down→up 之间的 click（触屏首 tap 几乎
 *    必中），速览对话框 20 秒内不出现；修后根类型在首次交互前后不变。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** overlay 与 apps/web 两份布局下都指向包根（与 card-keyboard-access-guard 同款） */
const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')

function read(rel: string): string {
  return readFileSync(resolve(ROOT, 'src', rel), 'utf-8')
}

describe('触屏卡片操作栏挂载守卫', () => {
  const card = () => read('components/navigation-card.tsx')

  it('标准卡操作栏：触屏无需先 hover/focus 即可挂载（与 CSS 兜底同口径）', () => {
    const src = card()
    // 触屏判定只声明一次，且与 globals.css 兜底用同一媒体查询列表
    const coarseDecl = src.match(/const isCoarsePointer = useMediaQueryMatch\('([^']+)'\)/g) || []
    expect(coarseDecl.length).toBe(1)
    expect(coarseDecl[0]).toContain('(hover: none), (any-pointer: coarse)')
    // 标准卡挂载门：编辑态仍不挂；非编辑态下 engaged 或触屏任一成立即挂
    expect(src).toContain('isEditingLayout || (!engaged && !isCoarsePointer) ? undefined : (')
    // 旧门（触屏永远等接合）不得残留
    expect(src).not.toContain('isEditingLayout || !engaged ? undefined : (')
    // useMediaQueryMatch 来自水合安全的 Hook（SSR 与首帧返回 false，挂载后对齐）
    expect(src).toContain("import { useMediaQueryMatch } from '@/components/initial-view-mode-context'")
  })

  it('富卡操作栏：仍无 engaged 门（不回退为先接合才挂载）', () => {
    const src = card()
    // 富卡栏是 absolute bottom-0 通栏；其挂载门只看编辑态
    const richBar = src.indexOf('nav-card-actionbar absolute bottom-0')
    expect(richBar).toBeGreaterThan(0)
    const gateWindow = src.slice(Math.max(0, richBar - 220), richBar)
    expect(gateWindow).toContain('isEditingLayout ? undefined : (')
    expect(gateWindow).not.toContain('!engaged')
    expect(gateWindow).not.toContain('isCoarsePointer')
  })

  it('桌面语义不变：hover 显隐与 pointerenter/onFocus 接合原样保留', () => {
    const src = card()
    // 两处操作栏仍由 group-hover 控制桌面显隐（CSS 兜底只在触屏生效）
    const hoverBars = src.match(/group-hover\/card:opacity-100 group-hover\/card:pointer-events-auto/g) || []
    expect(hoverBars.length).toBe(2)
    // 桌面接合路径仍在：pointerenter 与 focus 置位 engaged
    expect(src).toContain('onPointerEnter: engaged ? undefined : () => setEngaged(true),')
    expect(src).toContain('onFocus: engaged ? undefined : () => setEngaged(true),')
    // Tooltip 包裹不再跟 engaged（2026-12-01 根因修复）：engaged 由本次点按
    // 自身置位，若翻转改变根元素类型，React 卸载重挂会吞掉首击；包裹门只看
    // 编辑态与 tooltipsHidden，与富卡/紧凑卡同口径
    expect(src).not.toContain('if (!engaged || isEditingLayout || tooltipsHidden) {')
  })

  it('三变体 Tooltip 包裹口径一致：根类型在首次交互前后不变（防首击被吞）', () => {
    const src = card()
    // 紧凑卡 / 富卡单行门、标准卡多行门，均为 isEditingLayout || tooltipsHidden
    const oneLineGates = src.match(/if \(isEditingLayout \|\| tooltipsHidden\) return (compactCard|richCard)/g) || []
    expect(oneLineGates.length).toBe(2)
    expect(src).toContain('if (isEditingLayout || tooltipsHidden) {\n    return standardSiteCard')
    // 任一包裹门里不得出现 engaged，避免首交互换根
    expect(src).not.toContain('!engaged || isEditingLayout')
    expect(src).not.toContain('!engaged || tooltipsHidden')
  })

  it('CSS 兜底与源码口径锁步：globals.css 仍有同一媒体查询的操作栏兜底', () => {
    const css = read('styles/globals.css')
    const m = /@media\s+([^{]+)\{[^}]*\.nav-card-actionbar\s*\{([^}]*)\}/g.exec(css)
    expect(m, '找不到 .nav-card-actionbar 的 @media 兜底块').not.toBeNull()
    const features = (m?.[1] ?? '').split(',').map((x) => x.trim().replace(/\s+/g, ' '))
    expect(features).toContain('(hover: none)')
    expect(features).toContain('(any-pointer: coarse)')
    expect(/\bopacity\s*:\s*1\s*;/.test(m?.[2] ?? '')).toBe(true)
    expect(/\bpointer-events\s*:\s*auto\s*;/.test(m?.[2] ?? '')).toBe(true)
  })
})
