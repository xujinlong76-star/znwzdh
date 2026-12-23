/**
 * D-04/D-10：失败必须显形，不许静默吞掉。
 *
 * D-04：管理台登出忽略 signOutCurrent 返回值直接跳转——登出失败时
 * 用户以为已登出、服务端会话可能仍在。修复：失败 toast「登出未完成」
 * 且不跳转。
 * D-10：分类管理页移动子分类的目标列表拉取失败时静默 return，
 * 对话框里目标下拉为空且无任何提示。修复：失败 toast + 对话框内
 * 错误条与重试按钮。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = resolve(HERE, '..', 'src')

function read(rel: string): string {
  return readFileSync(resolve(SRC, rel), 'utf8')
}

describe('D-04 管理台登出失败显形', () => {
  const layout = read('app/admin/AdminLayoutClient.tsx')

  it('检查登出结果，失败不跳转并提示', () => {
    expect(layout).toContain('const result = await signOutCurrent()')
    expect(layout).toContain('登出未完成')
    expect(layout).toMatch(/if \(!result\.ok\)/)
  })
})

describe('D-10 移动子分类目标列表失败显形', () => {
  const page = read('app/admin/navigation/[id]/categories/page.tsx')

  it('拉取失败不再静默 return', () => {
    expect(page).not.toContain("if (!response.ok) return\n      const data = await response.json()")
    expect(page).toContain('setNavListError')
  })

  it('对话框内有错误条与重试', () => {
    expect(page).toContain('navListError')
    expect(page).toContain('重新加载')
  })
})

describe('站点列表自动抓取元信息不丢新 URL（effect 依赖守卫）', () => {
  // 2026-12-23 每小时维护：添加/编辑站点自动抓取 effect 的依赖漏
  // isFetching*Metadata。抓取 A 进行中把 URL 改成 B 时，effect 重跑
  // 被 !isFetching 守卫挡下；抓取结束时依赖无变化、effect 不再重跑，
  // B 永不自动抓取（名称/描述不填充），且无任何提示。依赖补齐后
  // 抓取结束会重跑补抓；同 URL 已抓过由 lastFetched*Url 水位挡重复。
  const page = read('app/admin/sitelist/page.tsx')

  it('添加站点 effect 依赖包含 isFetchingAddMetadata', () => {
    expect(page).toContain('[newSite.url, showAddDialog, isFetchingAddMetadata]')
  })

  it('编辑站点 effect 依赖包含 isFetchingEditMetadata', () => {
    expect(page).toContain('[editSite.url, showEditDialog, editingSite, isFetchingEditMetadata]')
  })
})
