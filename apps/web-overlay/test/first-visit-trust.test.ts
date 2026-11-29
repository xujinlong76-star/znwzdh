/**
 * SPEC-首访信任-2026-11-27（v2）· F2 回归守卫（W34）。
 *
 * 为什么单独成文：F2 的判据在 2026-11-28 曾被并发覆盖回旧语义（`!(onboardingDismissed
 * && homepageClaimed)`，即 HEAD 的实现），随后又被恢复——但当时**没有任何测试会在
 * 它被改回去时变红**。本文件就是那道守卫。
 *
 * 守的 SPEC 条款（§3.4 F2 / AC-1.4）：
 *   引导键 `navhub:onboarding:v1` **单独**决定徽章显隐；设首页键
 *   `navhub.growth.homepageBannerDismissed.v1` 只管首页横幅，不参与徽章判据。
 *   且 localStorage 读失败时必须 fail-open（照常显示），不得倒退成静默隐藏。
 *
 * 口径：全部断「行为不变量」而非整段字面量——找的是 F2 那个 useEffect 块，
 * 在块内断语义；块外只断「旧标识符没有回潮」。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { homeCategoryEmptyCopy, homeCategoryEmptyKind } from '../src/lib/empty-states'

const HERE = dirname(fileURLToPath(import.meta.url))

/** overlay 与 apps/web 两份布局下都能定位到 overlay 源码（测试跑在镜像里，真相在 overlay） */
function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel + '（候选：' + candidates.join(' | ') + '）')
  return readFileSync(hit, 'utf8')
}

/**
 * 剥注释但保留换行。
 *
 * 必需：F2 的注释里**正当地**写着旧实现 `!(onboardingDismissed && homepageClaimed)`
 * 作为反例说明。不剥注释会把「解释缺陷」误判成「缺陷仍在」。
 */
function stripComments(source: string): string {
  const noBlock = source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
  return noBlock
    .split(/\r?\n/)
    .map((line) => (line.trim().startsWith('//') ? ' '.repeat(line.length) : line))
    .join('\n')
}

const CAPSULE = 'src/components/home-capsule-row.tsx'
const raw = overlayFile(CAPSULE)
const src = stripComments(raw)

/** 取 F2 那个 useEffect 块：从含 setGuidePending 的 useEffect 起，到它的 `}, [])` 止 */
function guideEffectBlock(code: string): string {
  const start = code.indexOf('useEffect(() => {')
  let from = -1
  let cursor = start
  while (cursor !== -1) {
    const end = code.indexOf('}, [])', cursor)
    if (end === -1) break
    const block = code.slice(cursor, end + '}, [])'.length)
    if (block.includes('setGuidePending')) {
      from = cursor
      return block
    }
    cursor = code.indexOf('useEffect(() => {', end)
  }
  if (from === -1) throw new Error('未找到含 setGuidePending 的 useEffect 块')
  return ''
}

const BLOCK = guideEffectBlock(src)

describe('F2 / AC-1.4：徽章显隐只由引导键单独决定', () => {
  it('① 判据是 `setGuidePending(!onboardingDismissed)`（引导键取反）', () => {
    // SPEC §3.4 F2：`setGuidePending(!onboardingDismissed)`——单独一把键。
    // 这是 F2 的核心语义，任何改写都必须保持「引导键为 done 才隐藏」这一条。
    expect(BLOCK).toContain('setGuidePending(!onboardingDismissed)')
  })

  it('② 不得回到旧语义 `!(onboardingDismissed && homepageClaimed)`', () => {
    // 旧实现是两键取 AND，且语义相反：已设首页但没关引导的人看不到徽章。
    // 这条是 W34 的直接动因——2026-11-28 就曾被并发覆盖回这个形态。
    expect(BLOCK).not.toMatch(/setGuidePending\(!\s*\(\s*onboardingDismissed\s*&&/)
    // 用「判据里出现 &&」兜底：引导键判据不该与任何第二条件组合
    const pendingLine = BLOCK.split(/\r?\n/).find((l) => l.includes('setGuidePending('))
    expect(pendingLine, '必须存在 setGuidePending(...) 调用').toBeTruthy()
    expect(pendingLine, 'setGuidePending 的实参里不得出现 && 复合判据').not.toContain('&&')
  })

  it('③ 判据段里不出现 homepageClaimed（设首页键不参与徽章）', () => {
    // SPEC §3.4 F2：设首页键只管首页横幅，不参与徽章判据。
    // 在 F2 的 useEffect 块内断——而不是全文计数，避免误伤别处的正当引用。
    expect(BLOCK).not.toContain('homepageClaimed')
    expect(BLOCK).not.toContain('HOMEPAGE_BANNER_DISMISSED_KEY')
  })

  it('④ fail-open 保留：catch 里 `setGuidePending(true)`（读失败照常显示徽章）', () => {
    // SPEC §3.4 F2 明确要求「保持 localStorage 读失败时 setGuidePending(true) 的
    // fail-open 兜底，不得倒退成静默隐藏」。隐私模式 / 配额满时读会抛，必须显示。
    const catchAt = BLOCK.indexOf('catch')
    expect(catchAt, 'F2 块内必须有 catch').toBeGreaterThan(-1)
    const catchBlock = BLOCK.slice(catchAt)
    expect(catchBlock).toContain('setGuidePending(true)')
    // 反向：catch 里不许把它设成 false（那就是静默隐藏）
    expect(catchBlock).not.toContain('setGuidePending(false)')
  })

  it('⑤ 全文（剥注释）不再引入 homepageClaimed / 设首页键参与判据', () => {
    // 上一条只管 F2 块内；这条管「别处又冒出同名判据」的回潮。
    // 剥注释后计数为 0 才成立——注释里作为反例的说明不算。
    expect(src).not.toContain('homepageClaimed')
    expect(src).not.toContain('HOMEPAGE_BANNER_DISMISSED_KEY')
    // 引导键必须来自唯一源 lib/onboarding.ts，不得各写一份字面量
    expect(src).toContain("from '@/lib/onboarding'")
    expect(src).not.toContain("'navhub:onboarding:v1'")
  })
})

// ---------------------------------------------------------------------------
// AC-3.1a · 降级态下空态文案不得作为唯一解释（SPEC §4 文案红律）
// ---------------------------------------------------------------------------

describe('AC-3.1a · homeCategoryEmptyKind 真值表（降级优先于空态）', () => {
  it('降级 + 分类为空 + 未隐藏 → none（只留降级条，空态不解释成「没数据」）', () => {
    // SPEC §4：降级 + 空分类同时发生时，只保留降级条。
    // 降级时「没有分类」是数据没来，不是用户隐藏，也不是真空库——三者必须可区分。
    expect(
      homeCategoryEmptyKind({ degradedCatalog: true, sortedCategoriesLength: 0, allCategoriesHidden: false }),
    ).toBe('none')
  })

  it('降级 + 分类为空 + 偏偏全隐藏 → 仍是 none（降级优先，不许说「你隐藏了分类」）', () => {
    // 这一格是关键：allCategoriesHidden=true 也不能翻盘。
    // 降级时隐藏账本本身可能就是坏的（分类都没加载出来，何谈「全被你藏了」）。
    expect(
      homeCategoryEmptyKind({ degradedCatalog: true, sortedCategoriesLength: 0, allCategoriesHidden: true }),
    ).toBe('none')
  })

  it('非降级 + 空 + 全隐藏 → hidden-all（「当前所有分类已被隐藏」+ 恢复钮）', () => {
    expect(
      homeCategoryEmptyKind({ degradedCatalog: false, sortedCategoriesLength: 0, allCategoriesHidden: true }),
    ).toBe('hidden-all')
  })

  it('非降级 + 空 + 未全隐藏 → empty-all（「…或工作台下暂无匹配站点」+ 查看全部）', () => {
    expect(
      homeCategoryEmptyKind({ degradedCatalog: false, sortedCategoriesLength: 0, allCategoriesHidden: false }),
    ).toBe('empty-all')
  })

  it('有分类 → none（哪怕同时处于降级态）', () => {
    // 非空分类的降级态：降级条在上、内容在下（SPEC §4）。
    // 此时绝不能渲染空态——那会把「有内容」说成「空」。
    expect(
      homeCategoryEmptyKind({ degradedCatalog: false, sortedCategoriesLength: 3, allCategoriesHidden: false }),
    ).toBe('none')
    expect(
      homeCategoryEmptyKind({ degradedCatalog: true, sortedCategoriesLength: 3, allCategoriesHidden: false }),
    ).toBe('none')
  })

  it('文案：none 无文案；两种空态文案逐字等于源码内联实现', () => {
    // 文案取自 navigation-content.tsx:2199-2201 的内联三目，逐字一致。
    // 不相等就说明有人改了其中一边而没改另一边。
    expect(homeCategoryEmptyCopy('none')).toBeNull()
    expect(homeCategoryEmptyCopy('hidden-all')).toBe('当前所有分类已被隐藏')
    expect(homeCategoryEmptyCopy('empty-all')).toBe(
      '当前所有分类已被隐藏或工作台下暂无匹配站点',
    )
  })
})

describe('AC-3.1a · 纯函数与 navigation-content 内联实现必须同源（防单边漂移）', () => {
  const FILE = 'src/components/navigation-content.tsx'
  const nav = stripComments(overlayFile(FILE))

  it('空态块的进入条件含 `!degradedCatalog`（与纯函数的「降级优先」一致）', () => {
    // 纯函数说「降级 ⇒ none」，源码就必须在空态块上带 `!degradedCatalog`。
    // 只改纯函数不改源码（或反之）本条会红——这是两边唯一的绑定。
    expect(nav).toContain('{!degradedCatalog && sortedCategories.length === 0 && (')
  })

  it('降级块排在空态块之前（先解释降级，再谈有没有分类）', () => {
    const degradeAt = nav.indexOf('{degradedCatalog && (')
    const emptyAt = nav.indexOf('{!degradedCatalog && sortedCategories.length === 0 && (')
    expect(degradeAt).toBeGreaterThan(-1)
    expect(emptyAt).toBeGreaterThan(-1)
    expect(degradeAt).toBeLessThan(emptyAt)
  })

  it('两句话文案与纯函数返回的字符串逐字一致', () => {
    const hiddenAll = homeCategoryEmptyCopy('hidden-all')
    const emptyAll = homeCategoryEmptyCopy('empty-all')
    expect(nav, `源码不得缺少「${hiddenAll}」`).toContain(`'${hiddenAll}'`)
    expect(nav, `源码不得缺少「${emptyAll}」`).toContain(`'${emptyAll}'`)
  })

  it('allCategoriesHidden 的判定含编辑态排除（编辑态下隐藏分类本就显示）', () => {
    // navigation-content.tsx:636-642：编辑态 / 临时绕过掩码时直接 false。
    // 否则编辑态会误报「你隐藏了分类」，把「恢复隐藏分类」当成解法。
    const at = nav.indexOf('const allCategoriesHidden = useMemo(() => {')
    expect(at).toBeGreaterThan(-1)
    const block = nav.slice(at, at + 500)
    expect(block).toContain('if (isEditingLayout || bypassMaskTemporarily) return false')
  })
})

// ---------------------------------------------------------------------------
// W37 · AC-1.6 / AC-1.6b / AC-3.2 / AC-3.3（源码守卫）
// ---------------------------------------------------------------------------

describe('AC-1.6 · DIY 掩码隐藏 mod:onboarding-card → 徽章不渲染', () => {
  const NAV = stripComments(overlayFile('src/components/navigation-content.tsx'))
  const MASK = stripComments(overlayFile('src/lib/modular/feature-mask-store.ts'))

  it('徽章门控同时读 isModuleHidden(\'mod:onboarding-card\')', () => {
    // navigation-content.tsx:1669
    //   showGuideBadge={!isModuleHidden('mod:onboarding-card') && sectionOn('onboarding')}
    // 两个条件缺一不可：DIY 掩码（本 AC）与后台开关（AC-1.6b）。
    expect(NAV).toContain("showGuideBadge={!isModuleHidden('mod:onboarding-card')")
  })

  it('isModuleHidden 的入参确实是 mod:onboarding-card，不是别的模块 id', () => {
    // 反面：把 id 改错（如 mod:onboarding）时，isModuleHidden 恒 false，
    // 掩码就永远关不掉徽章，而上面那条 contains 仍会绿。这里锁死字面量。
    const line = NAV.split(/\r?\n/).find((l) => l.includes('showGuideBadge='))
    expect(line, '必须存在 showGuideBadge= 行').toBeTruthy()
    expect(line).toContain("isModuleHidden('mod:onboarding-card')")
    // 反向：不得出现别的 onboarding 相关模块 id 冒充
    expect(line).not.toMatch(/isModuleHidden\('mod:onboarding'(?!-card)/)
  })

  it('mod:onboarding-card 必须在 L1_MODULE_CATALOG 里（否则掩码面板没有这一项）', () => {
    // feature-mask-store.ts:89-94。掩码要能隐藏它，前提是它被登记为 L1 模块；
    // 没登记 → 用户在掩码面板里根本找不到这个开关，AC-1.6 无法成立。
    const at = MASK.indexOf('L1_MODULE_CATALOG')
    expect(at, '必须存在 L1_MODULE_CATALOG').toBeGreaterThan(-1)
    const catalog = MASK.slice(at, at + 6000)
    expect(catalog).toContain("id: 'mod:onboarding-card'")
    expect(catalog, '必须标为 L1_MODULE 层级').toContain("level: 'L1_MODULE'")
  })
})

describe('AC-1.6b（源码级）· F1 两个读取方都在，且门控在调用方', () => {
  const NAV = stripComments(overlayFile('src/components/navigation-content.tsx'))
  const DIALOG = stripComments(overlayFile('src/components/home-windows/appearance-guide-dialog.tsx'))

  it('① 徽章：showGuideBadge 行含 sectionOn(\'onboarding\')', () => {
    const line = NAV.split(/\r?\n/).find((l) => l.includes('showGuideBadge='))
    expect(line, '必须存在 showGuideBadge= 行').toBeTruthy()
    expect(line).toContain("sectionOn('onboarding')")
  })

  it('② 引导卡：dialog 有三处 showOnboardingCard（声明 / 默认 true / 条件渲染）', () => {
    // appearance-guide-dialog.tsx:58 声明、:65 默认值、条件渲染（TabsContent value="guide" 内）。
    // 三处缺任何一处都会让「后台关了但引导卡照常渲染」这个欺骗性控件复活。
    expect(DIALOG, '缺少 prop 声明').toMatch(/showOnboardingCard\?: boolean/)
    expect(DIALOG, '缺少默认值 true（向后兼容）').toMatch(/showOnboardingCard = true/)
    // 条件渲染这条断「不变量」而非整串字面量：卡片允许带 props
    // （W39 给 `onRequestSearch` 注入焦点移交回调后，`<OnboardingCard />` 变成
    //  `<OnboardingCard onRequestSearch={…} />`）。守的仍然是这两件事：
    //  ① 必须是 `showOnboardingCard ? … : null` 的条件表达式（开关真的起作用）；
    //  ② 关掉时渲染 null，而不是「照常渲染但隐藏」。
    expect(DIALOG, '缺少条件渲染門控').toMatch(
      /\{showOnboardingCard \? <OnboardingCard(?:\s[^>]*?)?\s*\/> : null\}/,
    )
  })

  it('② 挂载点透传：navigation-content 把 sectionOn(\'onboarding\') 交给 dialog', () => {
    // navigation-content.tsx:2566 `showOnboardingCard={sectionOn('onboarding')}`
    // 少了这行透传，dialog 的默认 true 会一直生效，后台开关形同虚设。
    const at = NAV.indexOf('<AppearanceGuideDialog')
    expect(at, '找不到 <AppearanceGuideDialog 挂载点').toBeGreaterThan(-1)
    const block = NAV.slice(at, at + 500)
    expect(block).toContain("showOnboardingCard={sectionOn('onboarding')}")
  })

  it('② 门控在调用方：dialog 自己不直接读 features.onboarding', () => {
    // SPEC §3.3 契约：开关的读取方是 navigation-content 的 sectionOn，dialog 只收 prop。
    // 若 dialog 自己开始读 features，就会和调用方形成双真相源。
    expect(DIALOG).not.toContain('features.onboarding')
    expect(DIALOG).not.toContain('homeControl')
    expect(DIALOG).not.toContain('sectionOn')
  })
})

describe('AC-3.2 + AC-3.3 · 空态两分支文案与动作（且都不得在降级态出现）', () => {
  const NAV = stripComments(overlayFile('src/components/navigation-content.tsx'))
  /** 空态块：从 `{!degradedCatalog && sortedCategories.length === 0 && (` 起截一段 */
  const at = NAV.indexOf('{!degradedCatalog && sortedCategories.length === 0 && (')
  const BLOCK = at > -1 ? NAV.slice(at, at + 900) : ''

  it('前置门控：空态块由 `!degradedCatalog &&` 把关（降级时不得出现）', () => {
    // SPEC §4：降级 + 空分类同时发生 → 只保留降级条。
    // 这条是 AC-3.2/3.3 共同的先决条件，也是 AC-3.1a 的渲染层落点。
    expect(at, '找不到空态块 `{!degradedCatalog && sortedCategories.length === 0 && (`').toBeGreaterThan(-1)
  })

  it('AC-3.2：隐藏全部分类 → 「当前所有分类已被隐藏」+「恢复全部隐藏分类」', () => {
    expect(BLOCK).toContain("'当前所有分类已被隐藏'")
    expect(BLOCK).toContain('恢复全部隐藏分类')
    // 必须由 allCategoriesHidden 三目选择，不能写死——否则「隐藏了」和「没匹配」
    // 两种情况会显示同一句话（文案红律：三者必须可区分）。
    expect(BLOCK).toMatch(/allCategoriesHidden\s*\n?\s*\?\s*'当前所有分类已被隐藏'/)
  })

  it('AC-3.3：未全隐藏但无匹配 → 「…或工作台下暂无匹配站点」+「查看全部站点」', () => {
    expect(BLOCK).toContain("'当前所有分类已被隐藏或工作台下暂无匹配站点'")
    expect(BLOCK).toContain('查看全部站点')
    // 两个按钮互斥：allCategoriesHidden ? 恢复 : 查看全部
    expect(BLOCK).toMatch(/\{allCategoriesHidden \? \(/)
  })

  it('文案逐字不可被改写（改一个字就红）', () => {
    // 这两句是产品文案冻结项（SPEC §4）。分散在上一组里已被 contains 覆盖，
    // 这里额外锁死标点与「或」的连接方式，防止有人用同义改写绕过。
    expect(BLOCK).toContain('当前所有分类已被隐藏或工作台下暂无匹配站点')
    expect(BLOCK).not.toContain('暂无匹配站点。') // 句号变体不是契约文案
  })
})
