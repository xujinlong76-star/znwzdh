/**
 * 移动端与无障碍线 D（2026-12-16）守卫。
 *
 * 真实旧错（本地栈 390×844 Playwright 实测，证据
 * ~/workspace/verify-logs/mobile-a11y-1216/）：
 *  1. Shift+/ 打开的是 Spotlight 搜索而非快捷键指南。部分键盘布局 /
 *     自动化环境里 Shift+/ 的 e.key 是 '/'（shiftKey=true），而
 *     spotlightModalHotkeyMatches 的 slash 判定未排除 shiftKey，
 *     于是「按 ? 呼出快捷键指南」的承诺被搜索抢走。
 *  2. 首页分类头复制链接 / 生态图谱 / 快速筛选三个图标按钮实测
 *     28×28px 且无 ::before/::after 扩区，低于 44px 触控下限
 *     （同排折叠钮已有 before:-inset-2 扩到 44，这三个漏了）；
 *     排序胶囊高 24px 同样无扩区。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { spotlightModalHotkeyMatches } from '../src/lib/user-preferences'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

function keyEvent(init: Record<string, unknown>): KeyboardEvent {
  return {
    key: '',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    target: { tagName: 'BODY' },
    ...init,
  } as unknown as KeyboardEvent
}

describe('Shift+/ 不得被 Spotlight 抢走（? 是快捷键指南的键）', () => {
  it('key=/ 且 shiftKey=true 时任何档都不呼出超级搜索', () => {
    for (const mode of ['slash', 'both', 'mod+k'] as const) {
      expect(
        spotlightModalHotkeyMatches(keyEvent({ key: '/', shiftKey: true }), mode),
        mode,
      ).toBe(false)
    }
  })

  it('裸 / 照常呼出（对照组，修法不能误伤）', () => {
    expect(spotlightModalHotkeyMatches(keyEvent({ key: '/' }), 'slash')).toBe(true)
    expect(spotlightModalHotkeyMatches(keyEvent({ key: '/' }), 'both')).toBe(true)
  })

  it('同型 slash 处理都排除 Shift 且分类聚焦态不再抢裸 /（单源归 Spotlight）', () => {
    const nav = overlayFile('src/components/navigation-content.tsx')
    expect(nav).toContain('topSearchHotkeyMatches(e, shortcutMode)')
    expect(nav).not.toContain("e.key === '/' && !e.shiftKey")
    const health = overlayFile('src/components/plugins/plugin-url-health/use-url-health-data.ts')
    expect(health).toContain("e.key === '/' && !e.shiftKey")
  })
})

describe('分类头小图标按钮触控扩区 ≥44px', () => {
  const src = overlayFile('src/components/navigation-category-section.tsx')

  it('复制链接 / 生态图谱 / 快速筛选三钮带 before:-inset-2 扩区', () => {
    // 28px 视觉 + 四边各扩 8px = 44px，与同排折叠钮同范式
    const expanded = src.split('before:-inset-2').length - 1
    // 折叠钮 1 处 + 本轮三钮 3 处
    expect(expanded).toBeGreaterThanOrEqual(4)
    for (const label of ['复制「${category.title}」分类的直达链接', '查看「${category.title}」的技术生态图谱', '在「${category.title}」内快速筛选']) {
      const at = src.indexOf(label)
      expect(at, label).toBeGreaterThan(-1)
      const window = src.slice(Math.max(0, at - 600), at)
      expect(window, label + ' 前 600 字符内应有扩区').toContain('before:-inset-2')
    }
  })

  it('排序胶囊（高 24px）带纵向扩区 before:-inset-y-2.5', () => {
    const at = src.indexOf('分类内排序方式：')
    expect(at).toBeGreaterThan(-1)
    const window = src.slice(at, at + 700)
    expect(window).toContain('before:-inset-y-2.5')
  })
})
