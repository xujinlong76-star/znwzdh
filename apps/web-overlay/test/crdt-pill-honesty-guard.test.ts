// DIY 止假 PR1 守卫：同步药丸展示的每个计数必须有真实生产者，
// 承诺词不得出现在无生产者支撑的界面文案里，DIY 跨设备手动明示常驻。
//
// 背景（线32/76/134 实证）：dispatchOp 全仓唯一真生产者是
// hooks/use-handoff-cloud-sync.ts 的 UPSERT/DELETE_VIDEO_PROGRESS
// （视频接力）；药丸曾展示 pinnedCategoryIds/customCategories/
// categoryOrder 三排版计数，其 op 零生产者恒 0，却宣称「已完全收敛」。
// 本守卫在基线 898b606c 上 G1/G2/G3 必红（真实旧错），PR1 转绿。
//
// 放行口（R7 不删断言）：A 全接线立项并接通某字段生产者后，凭生产者
// 证据 + William 点选记录，在 FIELD_OPS 对应字段旁注释放行原因；
// G1 本身按生产者实查判定，接线后自动转绿，无需改断言。
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
/** overlay 与 apps/web 两份布局下都指向包根 */
const ROOT = resolve(HERE, '..')
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8')

const PILL = 'src/components/crdt/crdt-sync-status-pill.tsx'
const ME_DATA = 'src/app/me/data/page.tsx'
const BACKUP_DIALOG = 'src/components/home-diy-backup-dialog.tsx'

/** reducedState 字段 -> 喂给它的 op 类型（与 lib/crdt-sync.ts 归约口径一致） */
const FIELD_OPS: Record<string, string[]> = {
  pinnedCategoryIds: ['SET_CATEGORY_PIN'],
  categoryOrder: ['REORDER_CATEGORIES'],
  pinnedSiteIdsByCategory: ['PIN_SITE_IN_CATEGORY', 'UNPIN_SITE_IN_CATEGORY'],
  customCategories: ['UPSERT_CUSTOM_CATEGORY', 'DELETE_CUSTOM_CATEGORY'],
  videoProgress: ['UPSERT_VIDEO_PROGRESS', 'DELETE_VIDEO_PROGRESS'],
}

/** 递归收集 src 下生产代码（排除 hook 定义处与药丸展示处） */
function productionSources(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) {
      productionSources(full, acc)
    } else if (/\.(ts|tsx)$/.test(name)) {
      const rel = full.slice(resolve(ROOT, 'src').length + 1)
      if (rel === 'hooks/use-crdt-roaming.ts') continue
      if (rel === 'components/crdt/crdt-sync-status-pill.tsx') continue
      acc.push(readFileSync(full, 'utf8'))
    }
  }
  return acc
}

describe('DIY 止假 PR1：药丸计数有生产者、文案不承诺、手动明示常驻', () => {
  it('G1 药丸展示的每个 reducedState 字段都有 dispatchOp 生产者', () => {
    const pill = read(PILL)
    const fields = [...pill.matchAll(/reducedState\.(\w+)/g)].map((m) => m[1])
    expect(fields.length).toBeGreaterThan(0)
    const sources = productionSources(resolve(ROOT, 'src')).join('\n')
    for (const field of new Set(fields)) {
      const ops = FIELD_OPS[field]
      expect(ops, `未知 reducedState 字段 ${field}：先在 FIELD_OPS 登记其 op`).toBeDefined()
      const hasProducer = ops.some((op) =>
        new RegExp(`dispatchOp\\(\\s*['"]${op}['"]`).test(sources),
      )
      expect(
        hasProducer,
        `药丸展示 ${field} 但其 op（${ops.join('/')}）零生产者，计数恒 0 属假展示`,
      ).toBe(true)
    }
    // 真生产者字段必须在展示面：视频接力条数
    expect(pill).toContain('reducedState.videoProgress')
  })

  it('G2 药丸与 me/data 无无生产者承诺词，且药丸改口径为视频接力', () => {
    const banned = [
      '排版同步',
      '多端协同漫游',
      '已完全收敛',
      '实时协同就绪',
      '多端协同中',
      '零冲突',
      '协同排版',
    ]
    for (const rel of [PILL, ME_DATA]) {
      const src = read(rel)
      for (const phrase of banned) {
        expect(src, `${rel} 仍含承诺词「${phrase}」`).not.toContain(phrase)
      }
    }
    const pill = read(PILL)
    expect(pill).toContain('视频接力同步')
    // 未登录态只说登录后接力，不显就绪/收敛类状态
    expect(pill).toContain('登录后跨设备接力')
  })

  it('G3 DIY 备份弹窗常驻手动明示：本机保存、手动推拉、不会自动同步', () => {
    const src = read(BACKUP_DIALOG)
    expect(src).toContain('排版保存在本机')
    expect(src).toContain('手动推送/拉取')
    expect(src).toContain('不会自动同步')
  })
})
