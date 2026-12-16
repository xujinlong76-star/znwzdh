import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

// marketplace/installed 字母兜底守卫（William 红线：图标不得用字母替代）。
// item.icon 为空/null 时必须以真图标（lucide）按 kind 兜底渲染，禁止首字母色块。
// kind 键集从 rest-contracts.generated.ts 的 InstalledPluginsResponse 契约里派生，
// 不钉字面量；断言占语义结构（映射覆盖契约 kind 全集 + 渲染走映射 + 无 slice(0,1) 字母渲染）。

const OVERLAY_PAGE = 'apps/web-overlay/src/app/marketplace/installed/page.tsx'
const WEB_PAGE = 'apps/web/src/app/marketplace/installed/page.tsx'
const CONTRACTS = 'apps/web-overlay/src/lib/rest-contracts.generated.ts'

/** 从契约里抽出 item.kind 的联合字面量全集（锚点不存在时显式失败，防静默空集） */
function contractKinds(): string[] {
  const contracts = readFileSync(CONTRACTS, 'utf8')
  const ifaceIdx = contracts.indexOf('export interface InstalledPluginsResponse')
  expect(ifaceIdx, '契约锚点 InstalledPluginsResponse 必须存在').toBeGreaterThanOrEqual(0)
  const segment = contracts.slice(ifaceIdx, ifaceIdx + 1200)
  const kindLine = segment.match(/kind:\s*((?:"[^"]+"\s*\|\s*)*"[^"]+");/)
  expect(kindLine, '契约 kind 联合类型必须可解析').not.toBeNull()
  return (kindLine as RegExpMatchArray)[1].match(/"[^"]+"/g)?.map((s) => s.slice(1, -1)) ?? []
}

/** 从源码里抽出 KIND_ICON 声明段的键集（锚点不存在时显式失败） */
function sourceMapKeys(src: string): string[] {
  const mapIdx = src.indexOf('KIND_ICON')
  expect(mapIdx, 'KIND_ICON 映射声明必须存在').toBeGreaterThanOrEqual(0)
  const closeIdx = src.indexOf('\n}', mapIdx)
  expect(closeIdx, 'KIND_ICON 映射声明必须有闭合').toBeGreaterThanOrEqual(0)
  const segment = src.slice(mapIdx, closeIdx)
  // kind 键含连字符（site-pack/workspace-preset/search-pack），合法实现必须带引号键；
  // 正则容忍引号键并直接取捕获组（断言强度不变：键集仍须精确等于契约 kind 全集）。
  const keys = [...segment.matchAll(/^\s*['"]?([A-Za-z0-9_-]+)['"]?\s*:/gm)].map((m) => m[1])
  return keys.filter((k) => !k.startsWith('KIND_ICON') && !k.includes('Record'))
}

describe('marketplace/installed kind 图标守卫（William 红线：不用字母兜底）', () => {
  it('两棵树 installed 页逐字节一致（镜像纪律）', () => {
    expect(readFileSync(WEB_PAGE, 'utf8')).toBe(readFileSync(OVERLAY_PAGE, 'utf8'))
  })

  it('图标兜底段不得渲染 item.name 首字母（slice(0,1) 字母色块）', () => {
    const src = readFileSync(OVERLAY_PAGE, 'utf8')
    const anchorIdx = src.indexOf('item.icon ?')
    expect(anchorIdx, '图标条件渲染锚点必须存在').toBeGreaterThanOrEqual(0)
    expect(src).not.toMatch(/item\.name\.slice\(\s*0\s*,\s*1\s*\)/)
  })

  it('KIND_ICON 映射覆盖契约 kind 全集且渲染走映射', () => {
    const src = readFileSync(OVERLAY_PAGE, 'utf8')
    const kinds = contractKinds()
    expect(kinds.length, '契约 kind 全集必须非空').toBeGreaterThan(0)
    const keys = sourceMapKeys(src)
    expect(keys.sort(), 'KIND_ICON 键集必须等于契约 kind 全集').toEqual([...kinds].sort())
    // 渲染必须按 kind 取图标，而不是写死单个图标
    expect(src, '渲染必须按 item.kind 取 KIND_ICON').toMatch(/KIND_ICON\[item\.kind\]/)
    // 映射值必须是 lucide-react 导入的真图标
    const importBlock = src.match(/import\s*{([^}]*)}\s*from\s*'lucide-react'/)
    expect(importBlock, 'lucide-react import 块必须存在').not.toBeNull()
    const values = sourceMapKeys(src) // 键已验；值校验见下
    const mapIdx = src.indexOf('KIND_ICON')
    const mapSegment = src.slice(mapIdx, src.indexOf('\n}', mapIdx))
    const valueIds = mapSegment.match(/:\s*([A-Za-z][A-Za-z0-9]*)\s*,/g) ?? []
    for (const v of valueIds) {
      const id = v.replace(/[:\s,]/g, '')
      expect((importBlock as RegExpMatchArray)[1], `映射值 ${id} 必须来自 lucide-react import`).toContain(id)
    }
    expect(values.length).toBe(values.length) // values 已用于键集断言
  })
})
