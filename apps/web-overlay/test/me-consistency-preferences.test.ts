import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * 用户中心跨页一致性：偏好与 AI（/preferences）+ 设置（/me/settings）修复线守卫。
 *
 * 落点（审计表 §二-4 前置定性）：/preferences 是画像展示页，真实配置项在
 * /me/settings——R1/R2/R4/R6 与 G1/G6/G8/G9 的主落点是 /me/settings；
 * R3/R5 落 /preferences 的 AI 卡。源码字符串守卫（本仓惯例）：路由依赖
 * 会话与中枢，渲染测试需要整套运行时；这里守住结构与文案不被后续改动删掉。
 */
const HERE = dirname(fileURLToPath(import.meta.url))
function overlayRoot(): string {
  const candidates = [resolve(HERE, '..'), resolve(HERE, '..', '..', 'web-overlay')]
  const isOverlayDir = (p: string) => {
    const s = p.replace(/\\/g, '/')
    return s.includes('/web-overlay/') || s.endsWith('/web-overlay')
  }
  const hit = candidates.find((p) => isOverlayDir(p) && existsSync(p))
  if (!hit) throw new Error('无法定位 web-overlay 根目录')
  return hit
}
const ROOT = overlayRoot()
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

describe('偏好页修复线（2026-11-30，审计 §二-4）', () => {
  const panel = read('src/components/user-center/settings-panel.tsx')
  const view = read('src/components/user-center/me-settings-view.tsx')
  const prefs = read('src/app/preferences/page.tsx')
  const llm = read('src/components/ai/user-llm-config-card.tsx')
  const usage = read('src/components/ai/llm-usage-card.tsx')

  it('R1：设置页左侧约 200px 目录锚点 + 三段分段卡片', () => {
    expect(panel).toContain('id="settings-appearance"')
    expect(panel).toContain('id="settings-home"')
    expect(panel).toContain('id="settings-search-ai"')
    expect(panel).toContain('w-[200px]')
    expect(panel).toContain('外观与交互')
    expect(panel).toContain('首页与打开方式')
    expect(panel).toContain('AI 助手与搜索偏好')
    // 窄屏锚点收成顶部横向 chips，不丢分组入口
    expect(panel).toContain('lg:hidden')
  })

  it('R1：分段卡片单卡 ≤5 项（外观 4 / 桌面 3 / 首页模块 5 / 搜索 4 / 智能 3）', () => {
    expect(panel).toContain('aria-label="外观"')
    expect(panel).toContain('aria-label="桌面体验"')
    expect(panel).toContain('aria-label="首页模块与打开方式"')
    expect(panel).toContain('aria-label="搜索"')
    expect(panel).toContain('aria-label="智能计算与隐私"')
  })

  it('R2：主题色板与微型示意图（只用真实调色板，不编颜色）', () => {
    expect(panel).toContain('色板快捷切换')
    expect(panel).toContain('palettePreview')
    expect(panel).toContain('ThemeMiniPreview')
    // 微型示意不随色板行一起隐藏：没装主题时也用当前 CSS 变量画一枚示意
    expect(panel).toContain('微型示意：')
    expect(panel).toContain('{!loading && !loadFailed && (')
    expect(panel).toContain('密度微型预览')
    expect(panel).toContain('主题偏好微型预览')
    // 原生 select 仍保留（键盘与读屏路径），色板是并列的视觉入口
    expect(panel).toContain('<option value="">系统默认</option>')
    expect(panel).toContain('themes.map((theme) =>')
  })

  it('R3：AI 卡默认推荐与高级自定义分层，高级默认折叠', () => {
    expect(llm).toContain('高级自定义')
    expect(llm).toContain('<details')
    expect(llm).toContain('open={advancedOpen}')
    expect(llm).toContain('useState(false)')
  })

  it('R4/G9：开关副标题为行为结果句式，状态词收口为已启用/未启用', () => {
    expect(panel).not.toContain('已开启')
    expect(panel).not.toContain('已关闭')
    expect(panel).toContain('已启用')
    expect(panel).toContain('未启用')
    expect(panel).toContain('开启后每次搜索都会写入云端搜索历史表')
    expect(panel).toContain('关闭后搜索请求不再写入')
    expect(panel).toContain('开启后点开导航卡片、搜索结果与零结果站外直达会在新标签页打开')
  })

  it('R5：配额与试聊边界用大白话标明（以实查代码为准）', () => {
    expect(usage).toContain('24 小时滚动窗口的用量')
    expect(usage).toContain('到顶后本次 AI')
    expect(llm).toContain('不带历史对话')
    expect(llm).toContain('不联网查资料')
    expect(llm).toContain('不读取收藏、密码、金库等私有数据')
  })

  it('R6：仅首页模块显隐需刷新已打开的首页标签页，保存提示明确告知', () => {
    expect(view).toContain('hiddenHomeModules')
    expect(view).toContain('其他已打开的首页标签页刷新后生效')
  })

  it('G1：两页不再挂 CenterPageHeader 大横幅，只留紧凑标题行', () => {
    expect(prefs).not.toContain('CenterPageHeader')
    expect(view).not.toContain('CenterPageHeader')
    expect(prefs).toContain('我的偏好')
    expect(view).toContain('主题外观')
  })

  it('G6：两页不再用内层 Container（壳层已给 max-w-6xl 容器）', () => {
    expect(prefs).not.toContain('<Container')
    expect(view).not.toContain('<Container')
    expect(view).toContain('max-w-6xl')
  })

  it('G8：自动保存统一「已保存 ✓」，LLM 卡明确草稿态手动保存', () => {
    expect(view).toContain('已保存 ✓')
    expect(view).not.toContain('偏好设置已保存并校验通过')
    expect(llm).toContain('已保存 ✓')
    expect(llm).toContain('草稿：有未保存的更改')
  })
})
