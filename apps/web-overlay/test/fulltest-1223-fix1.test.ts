import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { sanitizeBrandText } from '../src/lib/brand'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.resolve(HERE, '..', 'src')
const read = (p: string) => fs.readFileSync(path.join(SRC, p), 'utf8')

describe('全测修复 fix/fulltest-1223', () => {
  it('hreflang 单一源：只走 metadata alternates.languages，无显式组件重复', () => {
    // 2026-12-24 公网实证：metadata 与显式 HreflangLinks 各渲染一套共 6 条。
    // 守卫改断言单一源（旧断言要求显式组件存在，正是重复来源，按新行为改写）。
    for (const f of ['app/page.tsx', 'app/en/page.tsx']) {
      const src = read(f)
      expect(src).not.toContain('HreflangLinks')
      expect(src).toContain("languages: { 'zh-CN': '/', en: '/en', 'x-default': '/' }")
    }
    expect(fs.existsSync(path.join(SRC, 'lib/seo/hreflang-links.tsx'))).toBe(false)
  })
  it('/en og:locale 为 en_US（经 pageShareMetadata locale 参数）', () => {
    expect(read('app/en/page.tsx')).toContain("locale: 'en_US'")
    const meta = read('lib/seo/metadata.ts')
    expect(meta).toContain("locale?: string")
    expect(meta).toContain("locale: input.locale ?? 'zh_CN'")
  })
  it('/en 标注英文语言', () => {
    const en = read('app/en/page.tsx')
    expect(en).toContain('lang="en"')
    // html lang 改由根布局预绘脚本按 pathname 执行（哈希登记 CSP 白名单，
    // 页内未登记内联脚本会被 enforce 档拦截，2026-12-24 部署回读收尾）
    expect(en).not.toContain("document.documentElement.lang='en'")
    expect(read('app/layout.tsx')).toContain('HTML_LANG_PREPAINT_SCRIPT')
    expect(read('lib/html-lang-prepaint.ts')).toContain("document.documentElement.lang='en'")
  })
  it('插件作者品牌收敛（旧名转 58q8）', () => {
    expect(sanitizeBrandText('\u5c71\u7f8a\u80e1\u5b98\u65b9')).toBe('58q8\u5b98\u65b9')
    expect(read('components/plugins/plugin-card.tsx')).toContain('sanitizeBrandText(plugin.author)')
  })
  it('注册/登录页无 Google 假入口文案（providers 无 Google 时不得宣称）', () => {
    for (const f of ['app/auth/signup/page.tsx', 'app/auth/signin/page.tsx']) {
      expect(read(f)).not.toMatch(/Google\s*(账号|登录|注册)|使用 Google/)
    }
  })
  it('详情元数据取数重试，/favorites 恰一个可见 h1（无 layout 冗余 sr-only）', () => {
    expect(read('app/site/[id]/page.tsx')).toContain('hubGetWithRetry<HubSite>')
    // 2026-12-27 公网复测：各子页可见 h1 本就 SSR，layout 补的 sr-only h1
    // 使 /favorites 及 shelved/stale/trash 全成双 h1；守卫改断言单一源
    // （旧断言要求 sr-only h1 存在，正是双 h1 来源，按新行为改写不删）。
    expect(read('app/favorites/layout.tsx')).not.toContain('<h1')
    for (const f of [
      'app/favorites/page.tsx',
      'app/favorites/shelved/page.tsx',
      'app/favorites/stale/page.tsx',
      'app/favorites/trash/page.tsx',
    ]) {
      expect((read(f).match(/<h1[\s>]/g) ?? []).length, f).toBe(1)
    }
  })
  it('changelog 状态如实：both 部署 #340 后 api 项改已上线', () => {
    const data = read('app/changelog/changelog-data.ts')
    const line = (pr: string) => data.split('\n').find((l) => l.includes(`PR ${pr}`)) ?? ''
    expect(line('#1383')).toContain('已上线')
    // 2026-12-24 Deploy #340（head 7ded3c97）both 上线并公网回读，
    // 原「已合并未部署」按新事实改已上线（守卫随状态改写，理由在此）
    expect(line('#1388')).toContain('已上线')
    expect(line('#1388')).toContain('Deploy #340')
    expect(line('#1370')).toContain('已上线')
    expect(line('#1370')).toContain('Deploy #340')
  })
})
