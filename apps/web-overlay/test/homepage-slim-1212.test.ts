import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BRIEF_FRESHNESS_MS,
  isBriefFresh,
  partitionSidebarCategories,
  sanitizeUserCopy,
} from '@/lib/homepage-slim'

const src = (p: string) => readFileSync(join(process.cwd(), 'apps/web-overlay/src', p), 'utf8')

describe('首页收缩方案 C（2026-12-12 William 点选）', () => {
  it('48h 新鲜度熔断：48h 内新鲜、超 48h 隐藏', () => {
    const now = Date.parse('2026-12-12T12:00:00+08:00')
    expect(BRIEF_FRESHNESS_MS).toBe(48 * 3600 * 1000)
    expect(isBriefFresh('2026-12-12', now)).toBe(true)
    expect(isBriefFresh('2026-12-11', now)).toBe(true)
    // 2026-12-08 的简报（实查快讯 4 天未更新）必须熔断隐藏
    expect(isBriefFresh('2026-12-08', now)).toBe(false)
    expect(isBriefFresh('', now)).toBe(false)
    expect(isBriefFresh('not-a-date', now)).toBe(false)
  })

  it('内部 SQL 术语清除：deleted_at IS NULL 等不进用户文案', () => {
    const raw =
      '在架站点 39190 条（deleted_at IS NULL）、分类节点 255 个，status=\'active\' AND enabled=1'
    const clean = sanitizeUserCopy(raw)
    expect(clean).not.toMatch(/deleted_at|IS NULL|status=|enabled=/)
    expect(clean).toContain('在架站点 39190 条')
    expect(sanitizeUserCopy('普通文案')).toBe('普通文案')
  })

  it('侧栏收缩：5-6 高频大类 + 其余进探索/实验室', () => {
    const cats = [
      'AI 工具', '后端与云', '开发者资源', '前端开发', '设计与创意', '效率办公',
      '学习成长', '资讯媒体', '短剧', '影音娱乐',
    ].map((title) => ({ title }))
    const { primary, explore } = partitionSidebarCategories(cats)
    expect(primary.length).toBeGreaterThanOrEqual(5)
    expect(primary.length).toBeLessThanOrEqual(6)
    expect(primary.map((c) => c.title)).toContain('AI 工具')
    expect(explore.map((c) => c.title)).toContain('短剧')
    expect(primary.length + explore.length).toBe(cats.length)
  })

  it('顶栏只留用户中心 + DIY + 更多：热榜/今日/外观不再直达按钮', () => {
    const toolbar = src('components/navigation-toolbar.tsx')
    expect(toolbar).toContain('aria-label="更多"')
    expect(toolbar).not.toContain('title="热榜：全站高频与新品趋势"')
    expect(toolbar).not.toContain('aria-label="打开今日中心小窗"')
    expect(toolbar).toContain('aria-label="用户中心"')
    expect(toolbar).toContain('DIY 排版')
  })

  it('首页去掉插件精选大区块：仅 DIY 编辑态可见', () => {
    const content = src('components/navigation-content.tsx')
    expect(content).not.toContain('{!isEditingLayout && pluginSpotlight ? pluginSpotlight : null}')
    expect(content).toContain('isEditingLayout ? <PluginSpotlightContent')
  })

  it('快讯胶囊：单行可关闭、无过期提示文案、走 48h 熔断', () => {
    const strip = src('components/home-brief-strip.tsx')
    expect(strip).toContain('isBriefFresh')
    expect(strip).not.toContain('不是今日内容')
    expect(strip).not.toContain('尚未更新')
    expect(strip).toContain('关闭今日简报')
  })

  it('页脚精简为 3 列核心入口', () => {
    const footer = src('components/footer.tsx')
    expect(footer).toContain('grid-cols-3')
    const links = footer.match(/<Link href=/g) ?? []
    expect(links.length).toBeLessThanOrEqual(12)
  })

  it('侧栏含探索/实验室二级聚合入口且保留文字标签', () => {
    const sidebar = src('components/sidebar.tsx')
    expect(sidebar).toContain('探索/实验室')
    expect(sidebar).toContain('partitionSidebarCategories')
  })
})
