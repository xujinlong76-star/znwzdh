/**
 * 版权年份守卫（58q8 巡检 2026-12-10：页脚 ©2025 滞留旧年）。
 *
 * 服务端 'use cache' 年份在跨年/旧构建缓存下会过期；年份展示必须经
 * useCurrentYear 在挂载后校正为访客本机年份。守卫钉住三处消费点
 * （页脚/登录/注册）都走该 hook，且 hook 本体确有 effect 校正。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

describe('版权年份不滞留旧年', () => {
  it('useCurrentYear 挂载后校正为本机年份', () => {
    const hook = overlaySource('src/lib/use-current-year.ts')
    expect(hook).toContain('useEffect')
    expect(hook).toContain('new Date().getFullYear()')
  })

  it.each([
    'src/components/footer.tsx',
    'src/app/auth/signin/page.tsx',
    'src/app/auth/signup/page.tsx',
  ])('%s 经 useCurrentYear 取年份', (rel) => {
    const src = overlaySource(rel)
    expect(src).toContain("from '@/lib/use-current-year'")
    expect(src).toContain('useCurrentYear(')
    expect(src).not.toContain('const currentYear = site?.currentYear')
    expect(src).not.toContain('const currentYear = useSiteViewModel()?.currentYear')
  })
})
