// 2026-12-07 壳拆分后：守卫读壳+控制器+呈现层合并文本（断言不变，只跟到新家）。
/**
 * Batch 1 W6 PoC：Alt+数字热键 + 数字徽标 + 底部提示行（04 §4/§7.3）。
 *
 * 验收：D1（Alt+1..0 映射与越界静默）、D2（无 Alt 时数字正常进文本）、
 * D3（前 10 条有徽标、第 11 条起无、底部提示行文案逐字）。
 *
 * 测试策略（与仓库既有模式一致：lib 层真跑、组件层源码守卫 + 轻量渲染）：
 *  - `altDigitTargetIndex` 是纯函数，直接跑；
 *  - `NavDigitBadge` / `PaletteFooterHint` 用 renderToString 真渲染断言；
 *  - 接线（分支位置、打开逻辑、9 处徽标挂载、footer 挂载）用源码守卫锁住，
 *    因为 SearchPalette 整组件在 node 环境挂不起来（hooks + 检索 + 面板状态）。
 *
 * 真机才能验的（记为「需真人/真机验证」，不伪造通过）：
 *  - D1 的端到端：真键盘 Alt+1 打开第 1 条且与 Enter 同结果（含 recordOfflineVisit）；
 *  - D2 的真键盘：输入框里敲 123 正常进文本、Ctrl+1/⌘+1 不触发本站直达；
 *  - macOS 上 Option+数字的 e.key 是特殊字符（¡/™ 等）而非数字，Alt+数字
 *    在 macOS 键盘上可能不触发——方案只写了 e.key 口径，须真机核实后定是否补 e.code；
 *  - D3 的 390px 真实渲染：徽标不挤占标题、底部提示行不断行。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'

import { altDigitTargetIndex } from '@/lib/palette-actions'
import { NavDigitBadge, PaletteFooterHint } from '@/components/search-palette'
import { stripHtmlTags } from '@/lib/html-text'

const HERE = dirname(fileURLToPath(import.meta.url))

/** 定位 overlay 根目录（镜像副本 apps/web/test 不会被误当成源） */
function overlayRoot(): string {
  const candidates = [resolve(HERE, '..'), resolve(HERE, '..', '..', 'web-overlay')]
  const isOverlayDir = (p: string) => {
    const s = p.replace(/\\/g, '/')
    return s.includes('/web-overlay/') || s.endsWith('/web-overlay')
  }
  const hit = candidates.find((p) => isOverlayDir(p) && existsSync(p))
  if (!hit) throw new Error('无法定位 web-overlay 根目录（候选：' + candidates.join(' | ') + '）')
  return hit
}

const ROOT = overlayRoot()
const paletteSrc = (readFileSync(join(ROOT, 'src/components/search-palette.tsx'), 'utf8') + readFileSync(join(ROOT, 'src/hooks/use-search-palette-controller.ts'), 'utf8') + readFileSync(join(ROOT, 'src/components/search/search-palette-presentation.tsx'), 'utf8'))
/**
 * 即输即算收敛后的新家（search-command-panel-1130）：工具组徽标与底部提示
 * 行已随 InstantIntentCard / SearchCommandPanel 搬进 `search/` 子目录，
 * 源码守卫要两处一起读，只读 paletteSrc 会漏数。
 */
const instantSrc = readFileSync(join(ROOT, 'src/components/search/InstantIntentCard.tsx'), 'utf8')
const commandPanelSrc = readFileSync(join(ROOT, 'src/components/search/SearchCommandPanel.tsx'), 'utf8')

/** renderToString 的 HTML 去标签后即 textContent（单遍状态机：单次正则对嵌套标签会拼活，见 html-text.ts）。 */
const textOf = (html: string) => stripHtmlTags(html)

describe('altDigitTargetIndex（D1：映射本身）', () => {
  it('Alt+1..9 → 0..8，Alt+0 → 9', () => {
    for (let d = 1; d <= 9; d++) expect(altDigitTargetIndex(String(d), 10)).toBe(d - 1)
    expect(altDigitTargetIndex('0', 10)).toBe(9)
  })

  it('只有 3 条结果时 Alt+5 静默无操作（null）；空列表时任何数字都 null', () => {
    expect(altDigitTargetIndex('5', 3)).toBeNull()
    expect(altDigitTargetIndex('4', 3)).toBeNull()
    expect(altDigitTargetIndex('1', 0)).toBeNull()
    expect(altDigitTargetIndex('0', 9)).toBeNull()
    expect(altDigitTargetIndex('0', 10)).toBe(9)
  })

  it('非数字键一律 null（不劫持其他按键）', () => {
    for (const key of ['a', 'Enter', ' ', '10', '', 'ArrowDown']) {
      expect(altDigitTargetIndex(key, 10)).toBeNull()
    }
  })
})

describe('NavDigitBadge（D3：徽标）', () => {
  it('第 1..10 条显示 1..9、0', () => {
    expect(textOf(renderToString(createElement(NavDigitBadge, { index: 0 })))).toBe('1')
    expect(textOf(renderToString(createElement(NavDigitBadge, { index: 8 })))).toBe('9')
    expect(textOf(renderToString(createElement(NavDigitBadge, { index: 9 })))).toBe('0')
  })

  it('第 11 条起不显示（index 10 与 -1 都渲染为空）', () => {
    expect(renderToString(createElement(NavDigitBadge, { index: 10 }))).toBe('')
    expect(renderToString(createElement(NavDigitBadge, { index: -1 }))).toBe('')
  })

  it('徽标是视觉辅助：aria-hidden="true"，复用行内 kbd 样式', () => {
    const html = renderToString(createElement(NavDigitBadge, { index: 0 }))
    expect(html).toContain('aria-hidden="true"')
    expect(html).toContain('<kbd')
    expect(html).toContain('font-mono')
  })

  it('源码守卫：9 组结果行（建议/快捷链接/DIY/场景/收藏/操作/工具/插件/站点）各挂一个徽标', () => {
    // 2026-11-30 search-command-panel-1130：工具组收敛进 InstantIntentCard，
    // 它的徽标随文件搬走，9 组之和须两处一起数（8 在 palette + 1 在 InstantIntentCard）；
    // 徽标组件本身的守卫逻辑（index 越界 return null、9 显示 0）也随之搬走。
    const countIn = (src: string) => src.match(/<NavDigitBadge index=/g)?.length ?? 0
    expect(countIn(paletteSrc) + countIn(instantSrc)).toBe(9)
    expect(countIn(paletteSrc)).toBe(8)
    expect(countIn(instantSrc)).toBe(1)
    expect(instantSrc).toContain("if (index < 0 || index > 9) return null")
    expect(instantSrc).toContain("const digit = index === 9 ? '0' : String(index + 1)")
  })
})

describe('PaletteFooterHint（D3：底部提示行文案逐字）', () => {
  // 2026-11-30 search-command-panel-1130（R7 按新行为改写）：派单 P0-4 要求
  // 提示行补上 Tab / Space 说明，派单底部提示条定稿为
  // `↑↓ 选择 · Enter 打开 · Tab 切模式 · > 跑命令 · Esc 关闭`；
  // 本实现另按 P0-4 加了 `Space 速览 ·` 一段；`Alt+1–0 直达` 不再占
  // 提示行篇幅（Alt+数字直达功能本身未动，接线守卫见下），en dash 随之消失。
  it('文案一字不差：↑↓ 选择 · Enter 打开 · Tab 切模式 · Space 速览 · > 跑命令 · Esc 关闭', () => {
    // renderToString 把 `>` 转成 `&gt;`，stripHtmlTags 不解码，先归一化再比。
    const text = textOf(renderToString(createElement(PaletteFooterHint))).replaceAll('&gt;', '>')
    expect(text).toBe('↑↓ 选择 · Enter 打开 · Tab 切模式 · Space 速览 · > 跑命令 · Esc 关闭')
  })

  it('标点是全角 ·（U+00B7），不是半角点与连字符', () => {
    const text = textOf(renderToString(createElement(PaletteFooterHint))).replaceAll('&gt;', '>')
    // 五个 · 分隔出六段
    expect(text.split('·')).toHaveLength(6)
    expect(text).not.toContain(' - ')
    expect(text).not.toContain('Alt+1-0')
  })

  it('源码守卫：底部提示行在 SearchCommandPanel 内只此一处；新段 Tab / Space / > 各在 JSX 里', () => {
    expect(commandPanelSrc.match(/<PaletteFooterHint commandMode/g)?.length).toBe(1)
    // 提示行是 chip('键') + {' '}文案拼出来的，断言 JSX 片段而非整句
    //（整句只在上方注释里，注释不能当守卫）。
    expect(commandPanelSrc).toContain("{chip('Tab')}")
    expect(commandPanelSrc).toContain('切模式')
    expect(commandPanelSrc).toContain("{chip('Space')}")
    expect(commandPanelSrc).toContain('速览')
    expect(commandPanelSrc).toContain("{chip('>')}")
    expect(commandPanelSrc).toContain('跑命令')
  })
})

describe('onSearchKeyDown 的 Alt+数字分支（D1/D2 接线守卫）', () => {
  it('分支在 ArrowDown/ArrowUp 之后、Enter 之前', () => {
    const arrowAt = paletteSrc.indexOf("e.key === 'ArrowUp'")
    // W6b 补丁 3：Alt 分支先经 altDigitFromKeyOrCode(e.key, e.code) 取数字
    // （macOS e.code 回退），再调 altDigitTargetIndex(digit, …)
    const altAt = paletteSrc.indexOf('altDigitFromKeyOrCode(e.key, e.code)')
    // 2026-11-30 search-command-panel-1130：`>` 命令态的 Enter 分支在
    // Alt 分支之前（命令态先分流），这里要的结果态 Enter 须从 altAt
    // 之后找，否则第一次命中是命令态的 Enter。
    const enterAt = paletteSrc.indexOf("if (e.key === 'Enter') {", altAt)
    expect(arrowAt).toBeGreaterThan(-1)
    expect(altAt).toBeGreaterThan(arrowAt)
    expect(enterAt).toBeGreaterThan(altAt)
  })

  it('触发条件：altKey 且 meta/ctrl 不同时按下（D2：裸数字与浏览器组合键不触发）', () => {
    expect(paletteSrc).toContain('if (e.altKey && !e.metaKey && !e.ctrlKey) {')
  })

  it('命中后与 Enter 打开同一行：先滚进可视区再点真实元素（与 Enter 分支同款）', () => {
    const altAt = paletteSrc.indexOf('altDigitFromKeyOrCode(e.key, e.code)')
    // 同上：结果态 Enter 在 altAt 之后找（命令态 Enter 在前，不取它）。
    const enterAt = paletteSrc.indexOf("if (e.key === 'Enter') {", altAt)
    const segment = paletteSrc.slice(altAt, enterAt)
    expect(segment).toContain('const el = findOptionElement(target)')
    expect(segment).toContain("el.scrollIntoView({ block: 'nearest' })")
    expect(segment).toContain('el.click()')
  })

  it('超出长度静默无操作：Alt+数字越界时 return，不落到其他分支', () => {
    // W6b 补丁 3：越界守卫改用 digit（key/code 取 OR 后的数字字符），
    // macOS 上 e.key 是 ¡/™ 时越界同样静默，不落到 Enter 分支
    expect(paletteSrc).toContain('if (digit !== null) return')
    expect(paletteSrc).toContain('altDigitFromKeyOrCode(e.key, e.code)')
  })

  it('IME 三件套已落地（L6 整合轮：W7 的活已做，不再是“不碰”）', () => {
    // 2026-11-21 L6：onSearchKeyDown 顶部加 isComposing 守卫、Input 加
    // compositionstart/end、检索 effect 组词期不发请求——本用例原断言
    // “全文件无 isComposing”是 W6 时 W7 未开工的前提，现已失效，翻转为
    // 守卫在场断言（细则见 batch1-l6-bangs-pinyin-ime.test.ts）。
    expect(paletteSrc).toContain('if (e.nativeEvent.isComposing || e.keyCode === 229) return')
    expect(paletteSrc).toContain('onCompositionStart')
    expect(paletteSrc).toContain('onCompositionEnd')
  })

  it('C3：服务端 hits 仍原样进导航列表（MRU 只加本地行分，不动 RRF 排名）', () => {
    // main a3c51bc8（W6 基线之后）：站点行改走客户端重排后的 displayHits
    //（失效剔除、精确置顶、真空态），不再是 hits.filter 直出；MRU 仍只
    // 进 matchPaletteFavorites 的 mruNormBySiteId，不碰服务端 hits 顺序。
    expect(paletteSrc).toContain('siteIds: displayHits.map((h) => `site-${h.siteId}`)')
    expect(paletteSrc).toContain('mruNormBySiteId,')
  })
})
