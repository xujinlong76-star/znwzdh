import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { sanitizeBrandText } from '../src/lib/brand'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.resolve(HERE, '..', 'src')
const read = (p: string) => fs.readFileSync(path.join(SRC, p), 'utf8')

describe('全测修复 fix/fulltest-1223', () => {
  it('hreflang 显式 link 双向三条，首页与 /en 都挂', () => {
    const comp = read('lib/seo/hreflang-links.tsx')
    expect(comp).toContain('hrefLang="zh-CN"')
    expect(comp).toContain('hrefLang="en"')
    expect(comp).toContain('hrefLang="x-default"')
    expect(read('app/page.tsx')).toContain('<HreflangLinks />')
    expect(read('app/en/page.tsx')).toContain('<HreflangLinks />')
  })
  it('/en 标注英文语言', () => {
    const en = read('app/en/page.tsx')
    expect(en).toContain('lang="en"')
    expect(en).toContain("document.documentElement.lang='en'")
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
  it('详情元数据取数重试，/favorites 有 SSR h1', () => {
    expect(read('app/site/[id]/page.tsx')).toContain('hubGetWithRetry<HubSite>')
    expect(read('app/favorites/layout.tsx')).toContain('<h1 className="sr-only">我的收藏</h1>')
  })
  it('changelog 状态如实：web 已上线标已上线，api 待 both 不冒充', () => {
    const data = read('app/changelog/changelog-data.ts')
    const line = (pr: string) => data.split('\n').find((l) => l.includes(`PR ${pr}`)) ?? ''
    expect(line('#1383')).toContain('已上线')
    expect(line('#1388')).toContain('已合并未部署')
    expect(line('#1370')).toContain('已合并未部署')
  })
})
