/**
 * 场景图标去字母兜底（William 红线：不要字母替代图标）· 2026-12-16 续派。
 *
 * scene-switcher.tsx:384 与 scene-manager-dialog.tsx:294 原用
 * `{scene.icon ?? scene.name.slice(0, 1)}`——scene.icon 是用户主动选的 emoji
 * （保留），但无 icon 时用场景名首字当图标属字母替代，违反红线。
 * 本守卫钉住两处兜底都改为中性 Layers 图标（场景=层叠布局语义），
 * 且保留 scene.icon 优先分支与 aria-hidden。
 *
 * 这两组件依赖 Next/DropdownMenu 运行时，本仓 vitest 是 node 环境，
 * 故走语义源码守卫（占结构关系，不钉死样式字面量）。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..', 'web-overlay')
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

const TARGETS = [
  'src/components/scene-switcher.tsx',
  'src/components/scene-manager-dialog.tsx',
]

describe('场景图标：不用场景名首字替代图标', () => {
  for (const rel of TARGETS) {
    it(`${rel} 锚点在位且有图标位`, () => {
      const src = read(rel)
      expect(src).toContain('scene.icon')
      expect(src).toContain('aria-hidden')
    })

    it(`${rel} 不再用场景名首字当兜底图标`, () => {
      const src = read(rel)
      expect(src).not.toContain('scene.name.slice(0, 1)')
      expect(src).not.toContain('scene.name.charAt(0)')
    })

    it(`${rel} 保留用户 emoji 优先 + 中性 Layers 兜底`, () => {
      const src = read(rel)
      expect(src).toMatch(/scene\.icon\s*\?\?\s*<Layers\b/)
    })
  }
})
