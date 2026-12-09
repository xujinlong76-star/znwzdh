/**
 * 导航内容的「双份一致性」守门（FE-11）。
 *
 * overlay 自研导航内容组件在 apps/web-overlay/src/components/navigation-content.tsx，
 * 部署镜像在 apps/web/src/components/navigation-content.tsx。两侧必须字节级一致——
 * 改了一侧忘镜像，下一次 vendor/部署即无声漂移，这里会直接红。
 * 仿 plugin-manifest-parity.test.ts 与 health-state-parity.test.ts；此前 navigation-content
 * 只有 apps/web-overlay/scripts/audit-navigation-content.mjs 一个审计脚本（且它审计的是
 * navigation.json 的内容数据，不是本文件的双份一致性），无 parity 测试。
 *
 * 注意：CI 里 vendor-web.mjs 先把 overlay 全量拷进 apps/web 再跑 vitest，
 * 因此本测试在 CI 中比对的是 overlay 文件与 vendor 刚生成的镜像；它锁住的是
 * “两份已提交文件一致”这一不变量（本地未 vendor 时即能发现单边改动），
 * 与 check:generated 的镜像链校验互补。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = new URL('../../../', import.meta.url)
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, ROOT)), 'utf8')

describe('导航内容双份一致性（overlay ↔ web）', () => {
  const overlay = read('apps/web-overlay/src/components/navigation-content.tsx')
  const web = read('apps/web/src/components/navigation-content.tsx')

  it('overlay 与 apps/web 镜像全文件一致（丢镜像 = 丢部署）', () => {
    expect(web.replace(/\r\n/g, '\n')).toBe(overlay.replace(/\r\n/g, '\n'))
  })

  it('两份都是真实的导航内容组件（非空壳/截断副本）', () => {
    for (const source of [overlay, web]) {
      expect(source.length).toBeGreaterThan(100_000)
      expect(source).toContain('export function NavigationContent')
    }
  })
})
