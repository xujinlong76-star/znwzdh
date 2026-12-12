/**
 * 首屏数字直达：角标与接线（源码级守卫）。
 *
 * 渲染本身是 React 组件（vitest 环境是 node、无 DOM），这里按仓库惯例
 * （search-keyboard.test.ts）用源码断言锁住接线，行为级判定在
 * number-dial.test.ts（纯函数）与 quick-dial-slots.test.ts（清洗）里覆盖：
 *   1. 角标组件：aria-hidden、pointer-events-none、sm 以下隐藏、无 digit 不渲染。
 *   2. 三种卡片形态（compact / standard / rich）各有一处渲染点，
 *      坞芯片有一处；位置在图标右下角，不碰右上操作药丸与左上置顶徽标。
 *   3. 主锚点 aria-keyshortcuts 按有无快拨位动态拼接。
 *   4. 映射由 navigation-content 一个 useMemo 算出并透传，坞与卡片不重算；
 *      挂载前一律不传（SSR 无角标）。
 *   5. 视图切换已迁到 Alt+1/2/3，裸 1/2/3 不再切视图；指南与设置矩阵文案一致。
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

describe('NumberDialBadge 本体', () => {
  const src = overlaySource('src/components/number-dial-badge.tsx')

  it('aria-hidden + pointer-events-none + sm 以下隐藏', () => {
    expect(src).toContain('aria-hidden="true"')
    expect(src).toContain('pointer-events-none')
    expect(src).toContain('hidden h-4 w-4')
    expect(src).toContain('sm:inline-flex')
  })

  it('digit 为空时不渲染', () => {
    expect(src).toContain("if (digit === undefined || digit === null || digit === '') return null")
  })

  it('16×16 kbd 芯片', () => {
    expect(src).toContain('<kbd')
    expect(src).toContain('h-4 w-4')
  })
})

describe('卡片三形态 + 坞芯片渲染点', () => {
  const card = overlaySource('src/components/navigation-card.tsx')
  // D-07：speed-dial-dock 已删，坞芯片由 HomeQuickDock 承接（角标 inline 流内模式）
  const dock = overlaySource('src/components/home-quick-dock.tsx')

  it('三形态各有一处 NumberDialBadge（紧凑图标角、标准与丰富卡片右上角）', () => {
    // 订正（2026-11-20 首屏瘦身）：标准卡与富卡的角标由图标/缩略图角标移至
    // 卡片右上角极简 <kbd>（各一处），紧凑行仍在图标角标（行布局无「右上角」）。
    // 总数由 5 处（紧凑 1 + 标准 2 + 富卡 2）变为 3 处（每形态各 1 处）。
    expect(card).toContain('import { NumberDialBadge }')
    const hits = card.split('<NumberDialBadge').length - 1
    expect(hits).toBe(3)
  })

  it('坞芯片有一处 NumberDialBadge，数字只取透传映射（无映射不渲染，不回退本列表下标）', () => {
    expect(dock).toContain('import { NumberDialBadge }')
    // D-07 改靶：HomeQuickDock 映射形态为 dialDigitById?.get(s.id)，角标走 inline 流内模式
    expect(dock).toContain('dialDigitById?.get(s.id)')
    expect(dock).toContain('<NumberDialBadge digit={item.digit} inline />')
    expect(dock).not.toContain('?? index + 1')
    expect(dock).not.toContain('dialDigitById?.get(s.id) ??')
  })

  it('角标定位：紧凑行在图标右下角，标准与富卡在卡片右上角星标左侧（top-2 right-11）', () => {
    // 订正（2026-11-20 首屏瘦身）：标准/富卡角标由图标右下角移至卡片右上角
    // 极简 <kbd>；紧凑行与坞芯片仍在图标右下角（行布局与胶囊无「右上角」概念）。
    // 再订正（2026-11-21 卡片悬浮修复 dee0c333）：星标改为常驻右上角（top-2 right-2），
    // 角标再放同位会被星标盖住，改放星标左侧（right-11）；断言按新行为改写，非删除。
    expect(card).toContain('className="-bottom-1 -right-1"')
    expect(card).toContain('className="top-2 right-11')
    expect(card).not.toContain('className="bottom-1 right-1"')
    // D-07 改靶：坞芯片角标为 inline 流内模式，不再绝对定位在图标右下
    expect(dock).toContain('<NumberDialBadge digit={item.digit} inline />')
    expect(dock).not.toContain('-bottom-1 -right-1')
  })

  it('角标父级是 relative 的图标盒，不碰右上操作药丸（z-20）与左上置顶徽标', () => {
    // 机制化（W350：W345③ 同族第三例）：旧断言钉三个具体类串（w-5/w-9/w-7），
    // 图标盒尺寸随响应式重构变动即假红。改断言**结构关系**而非类字面量：
    //  ①图标盒父级带 relative 定位（角标 absolute 相对它）；
    //  ②角标固定在右下（-bottom-1 -right-1），不落在左上置顶徽标区；
    //  ③操作药丸层级 z-20 仍在坞芯片上（高于角标默认层），角标不抢层级。
    // 每个 iconWrapClassName（图标盒父级）都必须带 relative——拆任一处即红
    const iconWraps = [...card.matchAll(/iconWrapClassName="([^"]*)"/g)].map((m) => m[1]!)
    expect(iconWraps.length, '至少有一处图标盒父级').toBeGreaterThan(0)
    for (const wrap of iconWraps) {
      expect(wrap, '图标盒父级必须有 relative 定位（角标 absolute 的参照）').toMatch(/\brelative\b/)
    }
    // 角标落点：紧凑行在图标右下（-bottom-1 -right-1），标准/富卡在星标左侧（right-11），
    // 两处都避开左上置顶徽标（right-2 星标 / 左上区），且不含 left- 定位。
    expect(card).toMatch(/-bottom-1 -right-1/)
    expect(card).toMatch(/top-2 right-11/)
    expect(card).not.toMatch(/NumberDialBadge[^>]*(?:left-\d|-left-\d)/) // 角标不落在左侧徽标区
    // D-07 改靶：坞芯片是 relative 的 inline-flex 胶囊，角标 inline 流内、不抢层级
    expect(dock).toMatch(/group relative inline-flex min-h-11/)
  })

  it('主锚点 aria-keyshortcuts 按有无快拨位动态拼接', () => {
    // S2–S4 迁移（2026-11-26）：三档覆盖层全部经 SiteCard overlayProps 传
    //（对象字面量形态），JSX 属性形态归零——按新形态断言。
    expect((card.match(/'aria-keyshortcuts': dialKeyshortcuts,/g) ?? []).length).toBe(3)
    expect(card).toContain("...(dialDigit ? [String(dialDigit)] : [])")
    expect(card).toContain("`Ctrl+Shift+${quickDialDigit}`")
  })

  it('卡片 ⋯ 菜单拿到 siteId 与标题索引（绑定覆盖时报被顶掉的站名）', () => {
    // 卡片分层（Wave 2 §2.2）：⋯ 菜单渲染迁到编辑层 site-card-edit-tier
    //（标准/紧凑两处渲染点），守卫跟到新家；浏览层 navigation-card 仍把
    // siteTitleById 透传进控制器，标题索引的来源链不断。
    const editTier = overlaySource('src/components/site-card-edit-tier.tsx')
    expect(editTier).toContain('siteId={item.id}')
    expect(editTier).toContain('siteTitleById={siteTitleById}')
    expect(card).toContain('siteTitleById,')
  })
})

describe('映射唯一口径：navigation-content 算一次，处处透传', () => {
  const content = overlaySource('src/components/navigation-content.tsx')
  const section = overlaySource('src/components/navigation-category-section.tsx')
  // D-07：speed-dial-dock 已删，坞由 HomeQuickDock 承接（只收 speedSites 透传，不再自算）
  const dock = overlaySource('src/components/home-quick-dock.tsx')
  const order = overlaySource('src/lib/speed-dial-order.ts')

  it('上限是 9（SPEED_DIAL_LIMIT），映射共用 computeSpeedDialSites（坞不再重算）', () => {
    expect(order).toContain('export const SPEED_DIAL_LIMIT = 9')
    expect(order).toContain('export function computeSpeedDialSites')
    expect(content).toContain('computeSpeedDialSites({')
    // D-07 改靶：旧坞自调 computeSpeedDialSites 重算；HomeQuickDock 只收透传 speedSites
    expect(dock).not.toContain('computeSpeedDialSites({')
    expect(dock).toContain('speedSites')
    expect(dock).not.toContain('WORKSPACE_KEYWORDS[activeWorkspace]')
  })

  it('navigation-content 一个 useMemo 算映射，透传给分类区与坞；挂载前不传', () => {
    expect(content).toContain('buildDialMap(dialSites)')
    expect(content).toContain('dialDigitById={mounted ? dialMap.digitById : undefined}')
    expect(content).toContain('siteTitleById={siteTitleById}')
    expect(content).toContain('useNumberDial({')
    expect(content).toContain('enabled: mounted && numberDialEnabled')
    expect(section).toContain('dialDigit={dialDigitById?.get(item.id)}')
    expect(section).toContain('quickDialDigit={quickDigitBySiteId.get(item.id)}')
  })

  it('键盘提示追加数字直达说明（修饰键文案是 Ctrl+Shift，不是 Alt）', () => {
    expect(content).toContain('按数字键 1 到 9 直接打开速览坞对应站点；Shift+数字在新标签页打开；Ctrl+Shift+数字打开自定义快拨位。')
  })
})

describe('视图切换迁到 Alt+1/2/3，裸数字全给开站', () => {
  const dialog = overlaySource('src/components/keyboard-shortcuts-dialog.tsx')

  it('指南里 1/2/3 写成 Alt+1/2/3，处理分支用 e.code + altKey', () => {
    expect(dialog).toContain("{ key: 'Alt+1', desc: '切换为极客混合流 (Hybrid)' }")
    expect(dialog).toContain("{ key: 'Alt+2', desc: '切换为经典全景流 (Classic)' }")
    expect(dialog).toContain("{ key: 'Alt+3', desc: '切换为沉浸工作台 (Workbench)' }")
    expect(dialog).toContain("e.code === 'Digit1'")
    expect(dialog).toContain("e.code === 'Digit2'")
    expect(dialog).toContain("e.code === 'Digit3'")
    expect(dialog).not.toContain("if (e.key === '1')")
  })

  it('指南新增数字直达行（1–9 / Shift+1–9 / Ctrl+Shift+1–0）', () => {
    expect(dialog).toContain("key: '1–9'")
    expect(dialog).toContain("key: 'Shift+1–9'")
    expect(dialog).toContain("key: 'Ctrl+Shift+1–0'")
  })
})

describe('设置面板：数字快拨区与过期文案修复', () => {
  const panel = overlaySource('src/components/user-center/settings-panel.tsx')

  it('过期文案「进入工作台 DIY 排版 E」已改成 Ctrl/Cmd+E', () => {
    expect(panel).toContain('Ctrl/Cmd+E')
    expect(panel).not.toContain('>E</kbd>')
  })

  it('#shortcuts 矩阵新增数字快拨卡片（三行：1–9 / Shift+1–9 / Ctrl+Shift+1–0）', () => {
    expect(panel).toContain('数字快拨')
    expect(panel).toContain('直接打开速览坞对应站点')
    expect(panel).toContain('在新标签页打开速览坞站点')
    expect(panel).toContain('打开自定义快拨位站点')
    expect(panel).toContain('>1–9</kbd>')
    expect(panel).toContain('>Shift+1–9</kbd>')
    expect(panel).toContain('>Ctrl+Shift+1–0</kbd>')
  })

  it('矩阵下方有数字快拨总览区：总开关 + 十行绑定 + 清除', () => {
    expect(panel).toContain('QuickDialSettingsSection')
    expect(panel).toContain('numberDialEnabled')
    expect(panel).toContain('setQuickDialSlot(digit, null)')
    expect(panel).toContain('站点已失效')
    expect(panel).toContain('未绑定')
  })
})

describe('DIY 配置接线：setQuickDialSlot 与白名单', () => {
  const hook = overlaySource('src/lib/modular/use-home-diy.ts')
  const menu = overlaySource('src/components/diy/diy-card-menu.tsx')

  it('useHomeDIY 透出 quickDialSlots 与 setQuickDialSlot（persistConfig + updatedAt）', () => {
    expect(hook).toContain('quickDialSlots: config.quickDialSlots || {}')
    expect(hook).toContain('const setQuickDialSlot = useCallback((digit: QuickDialDigit, siteId: string | null)')
    expect(hook).toContain('setQuickDialSlot,')
  })

  it('卡片菜单有「绑定到快拨位」子组：十项 Ctrl+Shift+数字，已绑打勾', () => {
    expect(menu).toContain('绑定到快拨位')
    expect(menu).toContain('QUICK_DIAL_DIGITS.map((digit)')
    expect(menu).toContain('Ctrl+Shift+{digit}')
    expect(menu).toContain('handleBindQuickDial(digit)')
  })
})
