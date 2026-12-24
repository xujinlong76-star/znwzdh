import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件: ' + rel)
  return readFileSync(hit, 'utf8')
}

// B2 包络统一后插件写接口回 {ok:true,...}（PluginInstallResponse.ok），
// 判 res.success 恒为 undefined：回滚明明成功却报失败、撤销条永远走
// 失败分支（2026-12-09 门槛① E2E 复现，trace 实证服务端 rolledBackTo
// 已生效而 UI 无成功 toast）。本守卫钉住判式口径，防同型回归。
const CONSUMERS = [
  'src/components/plugins/plugin-version-timeline.tsx',
  'src/components/plugins/plugin-card.tsx',
  'src/components/plugins/plugin-install-modal.tsx',
  'src/components/plugins/plugin-review-section.tsx',
  'src/app/marketplace/installed/page.tsx',
]

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

describe('插件写接口 ok 包络判式', () => {
  it.each(CONSUMERS)('%s 不判 .success', (rel) => {
    const src = stripComments(overlaySource(rel))
    expect(src).not.toMatch(/\b(?:res|back|installedRes)\.success\b/)
  })

  it('navhub-api/plugins.ts 的插件写接口返回类型按 ok 对齐', () => {
    const src = overlaySource('src/lib/navhub-api/plugins.ts')
    expect(src).not.toMatch(/Promise<\{ success: boolean; (?:plugin|slug|reportCount|deleted)/)
  })
})
