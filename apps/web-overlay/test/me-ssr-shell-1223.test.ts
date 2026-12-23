import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (r: string) => readFileSync(join(ROOT, r), 'utf8')
// /me 五页 SSR 空壳守卫：首帧须有可见标题/加载文案，不能只有 sr-only 或无字骨架
describe('me五页SSR非空壳', () => {
  it('SectionState loading 文案可见（非 sr-only）', () => {
    const s = read('src/components/user-center/section-state.tsx')
    expect(s).not.toContain('<span className="sr-only">{loadingLabel}</span>')
    expect(s).toContain('data-ssr-loading-label')
  })
  it('settings 懒加载骨架带可见标题与说明', () => {
    const s = read('src/app/me/settings/me-settings-view-lazy.tsx')
    expect(s).toContain('设置')
    expect(s).toContain('正在加载设置')
    expect(s).not.toContain('aria-label="正在加载设置">\n        <div className="h-8')
  })
  it('history/account/plugins/feedback 首帧含页头', () => {
    expect(read('src/app/me/history/page.tsx')).toContain('CenterPageHeader')
    expect(read('src/app/me/account/account-view.tsx')).toContain('title="账号与身份"')
    expect(read('src/app/me/plugins/me-plugins-view.tsx')).toContain('title="插件中心"')
    expect(read('src/components/user-center/submission-feedback-view.tsx')).toContain('收录反馈')
  })
})
