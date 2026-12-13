// 首页横幅必须在顶部：根 layout 里 <HomepageBanner /> 的渲染位置
// 在 {children} 之前。
//
// 背景：横幅组件在 2026-11-18 04:22 轮之前是普通流式 div（无
// fixed/sticky），文件头自称「首页顶部『设为首页』引导条」，但它曾挂在
// ThemeProvider 末尾——Providers / children / MobileNav / OfflineBanner /
// Toaster 之后，实际渲染在文档底部、页脚之后，用户基本看不到，等于功能
// 缺失（2026-11-15 第 72 轮核实）。改法：移到 <Providers>{children}
// </Providers> 之前（仍在 ThemeProvider 内，主题上下文不变）。
//
// 2026-11-18 04:22 轮方案 A（CLS 修法）：横幅曾改为 fixed 悬浮条
// （`fixed inset-x-0 top-0 z-50`）脱离文档流，避免水合插入下推正文。
//
// 2026-12-01（W185）：该横幅已彻底退场——先用向导小窗（AppearanceGuideDialog）
// 承接「设为首页」引导，随后 W175 删掉客户端动态包装 homepage-banner-lazy，
// 失去唯一 import 的 homepage-banner.tsx 成为完全孤儿，随 W185 一并删除。
// 因此原「组件根节点必须 fixed」「展开态封顶」两条源码断言失去对象，已移除；
// 保留的锁死点是它**不得回来**：
//  - layout 里不再出现 <HomepageBanner /> 渲染点；
//  - layout 不再 import homepage-banner-lazy，也不再 import homepage-banner。
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
/** overlay 与 apps/web 两份布局下都指向包根 */
const ROOT = resolve(HERE, '..')
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8')

const LAYOUT = 'src/app/layout.tsx'
const BANNER_TAG = '<HomepageBanner />'
const GUIDE_DIALOG = 'src/components/home-windows/appearance-guide-dialog.tsx'
// D-07（2026-12-11）：home-micro-strip 已删，轻量徽章由 home-capsule-row 承接，
// 已领取退场判据落在向导小窗 appearance-guide-dialog。
const CAPSULE_ROW = 'src/components/home-capsule-row.tsx'

describe('首页「设为首页」引导已收拢进向导小窗（不再 fixed top-0 遮挡正文）', () => {
  it('layout 不再顶部固定渲染遮挡正文的 <HomepageBanner />', () => {
    const src = read(LAYOUT)
    expect(src).not.toContain(BANNER_TAG)
    expect(src).not.toContain("from '@/components/growth/homepage-banner-lazy'")
    expect(src).not.toContain("from '@/components/growth/homepage-banner'")
  })

  it('AppearanceGuideDialog 懒加载小窗承接设为首页引导（成长系统已删，只留完成标记键）', () => {
    const src = read(GUIDE_DIALOG)
    expect(src).toContain('HOMEPAGE_BANNER_DISMISSED_KEY')
    expect(src).toContain("'navhub.growth.homepageBannerDismissed.v1'")
    expect(src).not.toContain('HOMEPAGE_CLAIM_XP')
    expect(src).not.toContain('claimHomepageAction')
    expect(src).not.toContain("from '@/lib/growth-lazy'")
    expect(src).not.toContain("from '@/lib/growth'")
  })

  it('HomeCapsuleRow 保留轻量非阻断徽章直达向导小窗，已领取退场判据在向导小窗（D-07 自 HomeMicroStrip 改靶）', () => {
    const capsule = read(CAPSULE_ROW)
    expect(capsule).toContain('向导与设首页')
    const dialog = read(GUIDE_DIALOG)
    expect(dialog).toContain('HOMEPAGE_BANNER_DISMISSED_KEY')
  })

  it('layout 主题与 Providers 结构仍保持完整', () => {
    const src = read(LAYOUT)
    expect(src).toContain('skip-to-content')
    expect(src).toContain('<AnnouncementBar')
    expect(src).toContain('<Providers')
    expect(src).toContain('<ThemeProvider')
  })
})

describe('首页横幅已删除：不得回退成 layout 全局渲染', () => {
  it('横幅组件文件已不存在，防后人从旧快照复活', () => {
    expect(existsSync(resolve(ROOT, 'src/components/growth/homepage-banner.tsx'))).toBe(false)
    expect(existsSync(resolve(ROOT, 'src/components/growth/homepage-banner-lazy.tsx'))).toBe(false)
  })
})
