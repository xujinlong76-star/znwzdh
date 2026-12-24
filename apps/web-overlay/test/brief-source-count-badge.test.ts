/**
 * 199 A 单 web 侧守卫：精选「N源上榜」徽标只读载荷 sourceCount，
 * >1 才展示（存量快照缺省 1 不展示）；不展示 summary 摘要区
 * （知乎 summary 口径不破，139 裁决）。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const here = dirname(fileURLToPath(import.meta.url))
const read = (rel: string) => readFileSync(join(here, '..', rel), 'utf8')

describe('精选 N源上榜徽标（199 A 单）', () => {
  it('载荷类型带可选 sourceCount（存量快照兼容）', () => {
    expect(read('src/lib/server/brief.ts')).toContain('sourceCount?: number')
  })
  it('徽标仅 sourceCount>1 展示，文案为「N源上榜」', () => {
    const page = read('src/app/brief/page.tsx')
    expect(page).toContain('(item.sourceCount ?? 1) > 1')
    expect(page).toContain('源上榜')
  })
  it('简报页不展示 summary 摘要区', () => {
    expect(read('src/app/brief/page.tsx')).not.toContain('item.summary')
    expect(read('src/lib/server/brief.ts')).not.toContain('summary')
  })
})
