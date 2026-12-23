import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * /submit 网站投稿页收录口径守卫（#844）。
 *
 * 页面可索引、SSR 有真实投稿规范正文，承接「网站投稿/工具收录」词簇：
 * - title 与 H1 同口径、description 写清真实审核流程，不承诺收录；
 * - canonical 固定 /submit，?title=/?url= 预填变体不另开索引面；
 * - 可见面包屑走 Breadcrumbs 同源组件（可见 DOM + BreadcrumbList
 *   JSON-LD 同源），不再手写无结构化数据的旧面包屑。
 * 这是「读源码才能发现」的静默回归：口径写回旧文案运行时不报错。
 */
describe('/submit 收录口径', () => {
  const page = readFileSync(
    fileURLToPath(new URL('../src/app/submit/page.tsx', import.meta.url)),
    'utf8',
  )

  it('title/description 与 H1 及真实审核流程对齐，canonical 不变', () => {
    expect(page).toContain("const SUBMIT_TITLE = '网站投稿收录'")
    expect(page).toContain('管理员审核通过后收录进站，未通过不公开展示')
    expect(page).toContain("alternates: { canonical: '/submit' }")
    expect(page).not.toContain('投稿优质网站，分享好资源')
  })

  it('面包屑走 Breadcrumbs 同源组件，无手写旧口径', () => {
    expect(page).toContain("import { Breadcrumbs } from '@/components/breadcrumbs'")
    expect(page).toContain("{ label: '网站投稿收录', path: '/submit' }")
    // 旧口径只许出现在解释为何删除的注释里；剥注释后正文不得再有
    const codeOnly = page.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    expect(codeOnly).not.toContain('社区收录提案')
  })

  it('保持可索引：不下发 noindex', () => {
    expect(page).not.toContain('index: false')
  })
})
