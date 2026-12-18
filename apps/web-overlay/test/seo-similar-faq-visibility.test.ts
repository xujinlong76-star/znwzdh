import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 守卫：/similar/[domain] 不得输出 FAQPage JSON-LD（战略轮次54，#844）。
 *
 * 依据（2026-12-18 深研，一手优先）：
 * - Google 结构化数据支持列表已无 FAQ 富结果，标记零收益；
 * - Google 可见性铁律：不得为用户不可见的信息添加结构化数据。
 *   本页问答文本未在 DOM 渲染（仅客户端相似列表），旧 faqLd 属不可见标记。
 * - 站点决策卡（site-decision-kit）FAQ 有可见「决策问答」渲染，不在本守卫范围。
 * ItemList 与可见列表同源，保留并在此锁定不被误删。
 */
const HERE = path.dirname(fileURLToPath(import.meta.url))
const PAGE = path.resolve(
  HERE,
  '..',
  'src',
  'app',
  'similar',
  '[domain]',
  'page.tsx',
)

describe('/similar/[domain] 结构化数据可见性', () => {
  const src = fs.readFileSync(PAGE, 'utf8')

  it('不输出 FAQPage（问答不可见 + 富结果已下线）', () => {
    expect(src).not.toContain('FAQPage')
    expect(src).not.toContain('faqLd')
  })

  it('保留与可见列表同源的 ItemList', () => {
    expect(src).toContain("'ItemList'")
    expect(src).toContain('itemListLd')
  })
})
