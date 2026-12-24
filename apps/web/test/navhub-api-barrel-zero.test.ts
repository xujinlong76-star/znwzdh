import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

// navhub-api 二阶段补迁守卫：src 内不得再从 barrel '@/lib/navhub-api'（或相对 './navhub-api'）
// 导入，一律直引域模块（navhub-api/core、/plugins、/governance 等）。
// 历史背景：批 A–E 迁走大部分引用方后登记 40 个 SKIP 文件，2026-12-10 补迁清零；
// 本守卫防止 barrel 引用回潮（plugins↔governance 环已解，barrel 只保留再导出面兼容外部）。
const BARREL_RE = /from\s+['"](@\/lib\/navhub-api|\.{1,2}\/navhub-api)['"]/

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.(ts|tsx)$/.test(name)) out.push(p)
  }
  return out
}

describe('navhub-api barrel 零引用守卫', () => {
  it('apps/web/src 与 apps/web-overlay/src 无 barrel 直引', () => {
    const roots = ['apps/web/src', 'apps/web-overlay/src']
    const offenders: string[] = []
    for (const root of roots) {
      for (const file of walk(root)) {
        if (file.endsWith('lib/navhub-api.ts')) continue
        if (BARREL_RE.test(readFileSync(file, 'utf8'))) offenders.push(file)
      }
    }
    expect(offenders).toEqual([])
  }, 180_000)

  it('plugins 与 governance 互不直引（环已解）', () => {
    const plugins = readFileSync('apps/web-overlay/src/lib/navhub-api/plugins.ts', 'utf8')
    const governance = readFileSync('apps/web-overlay/src/lib/navhub-api/governance.ts', 'utf8')
    expect(plugins).not.toMatch(/from\s+['"]\.\/governance['"]/)
    expect(governance).not.toMatch(/from\s+['"]\.\/plugins['"]/)
  })
})
