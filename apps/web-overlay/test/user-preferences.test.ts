// 2026-12-07 壳拆分后：守卫读壳+控制器+呈现层合并文本（断言不变，只跟到新家）。
/**
 * 用户偏好接入层（`lib/user-preferences.ts`）与它的真实消费者。
 *
 * 要钉住的原始缺陷（不是假设，是改造前的实际状态）：
 * `UserSettingsModel` 里 openLinksInNewTab / cardDensity / spotlightShortcut /
 * speculativeZeroRttEnabled / daypartSceneEnabled 五项**全仓没有任何行为消费者** ——
 * 只有 settings-panel 写盘、me-view 显示「已开启 / 已关闭」。用户在界面上关掉
 * 「新标签页打开站点」，点卡片照样弹新窗口；把呼出键改成「仅 /」，⌘K 照样生效、
 * 徽标照样写 ⌘K。界面在说假话。
 *
 * 分层：
 *  - 纯逻辑（打开方式、密度映射、呼出键判定、站外引擎 URL、零结果出口）直接调函数；
 *  - 「消费者存在」这类接线事实用源码守卫（重构拆文件会误红，所以只钉语义关键字）；
 *  - 真的点一次开关看界面变不变，留给浏览器实测（真人模式）与 e2e。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import {
  cardDensityOf,
  contentDensityOf,
  isContentDensity,
  readUserPreferences,
  resolveExternalLinkTarget,
  spotlightHotkeyHint,
  spotlightHotkeyMatches,
  spotlightModalHotkeyMatches,
  topSearchHotkeyHint,
  topSearchHotkeyMatches,
} from '../src/lib/user-preferences'
import { planSearchPanel } from '../src/lib/search-panel'
import {
  DEFAULT_USER_SETTINGS,
  externalSearchEngineName,
  externalSearchUrl,
  type CardDensityMode,
  type SearchEngineId,
  type SpotlightShortcutMode,
  type UserSettingsModel,
} from '../src/lib/user-settings'

const HERE = dirname(fileURLToPath(import.meta.url))

/** overlay 与 apps/web 两份布局下都能定位到 overlay 源码（测试跑在镜像里，真相在 overlay） */
function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel + '（候选：' + candidates.join(' | ') + '）')
  return readFileSync(hit, 'utf8')
}

/** 剥掉注释再断言：说明文字里出现的写法不该替代码通过守卫 */
function stripComments(source: string): string {
  let inBlock = false
  return source
    .split(/\r?\n/)
    .map((rawLine) => {
      let line = rawLine
      let out = ''
      for (;;) {
        if (inBlock) {
          const close = line.indexOf('*/')
          if (close === -1) return out
          inBlock = false
          line = line.slice(close + 2)
          continue
        }
        const lineComment = line.indexOf('//')
        const blockOpen = line.indexOf('/*')
        if (lineComment !== -1 && (blockOpen === -1 || lineComment < blockOpen)) {
          return out + line.slice(0, lineComment)
        }
        if (blockOpen !== -1) {
          out += line.slice(0, blockOpen)
          line = line.slice(blockOpen + 2)
          inBlock = true
          continue
        }
        return out + line
      }
    })
    .join('\n')
}

function overlayCode(rel: string): string {
  return stripComments(overlayFile(rel))
}

const model = (patch: Partial<UserSettingsModel>): UserSettingsModel => ({
  ...DEFAULT_USER_SETTINGS,
  ...patch,
})

describe('打开方式：站点配置是默认值，用户开关是最终决定', () => {
  it('这台设备从未保存过偏好 → 跟随后台站点配置（保住站内导航型部署的行为）', () => {
    const fresh = model({ updatedAt: 0, openLinksInNewTab: false })
    expect(resolveExternalLinkTarget(fresh, '_self')).toBe('_self')
    expect(resolveExternalLinkTarget(fresh, '_blank')).toBe('_blank')
    expect(resolveExternalLinkTarget(fresh, undefined)).toBe('_blank')
  })

  it('保存过之后，用户开关说话才算数', () => {
    expect(resolveExternalLinkTarget(model({ updatedAt: 1, openLinksInNewTab: false }), '_blank')).toBe('_self')
    expect(resolveExternalLinkTarget(model({ updatedAt: 1, openLinksInNewTab: true }), '_self')).toBe('_blank')
  })

  it('站点配置里除 _self 外的任何取值（含脏值）都只当 _blank，不原样透传', () => {
    for (const dirty of ['_top', '_parent', '', 'javascript:alert(1)']) {
      expect(resolveExternalLinkTarget(model({ updatedAt: 0 }), dirty)).toBe('_blank')
    }
  })
})

describe('卡片密度：偏好枚举与 CSS 的三档同源，映射只在一处', () => {
  it('三档往返还原值', () => {
    for (const mode of ['comfortable', 'compact', 'minimal'] as CardDensityMode[]) {
      expect(cardDensityOf(contentDensityOf(mode))).toBe(mode)
    }
  })

  it('钉住反直觉的那两条：compact→dense（更密）、minimal→spacious（更疏）', () => {
    expect(contentDensityOf('compact')).toBe('dense')
    expect(contentDensityOf('minimal')).toBe('spacious')
    expect(contentDensityOf('comfortable')).toBe('comfortable')
  })

  it('认不出的取值回落到默认档，而不是留下 undefined', () => {
    // @ts-expect-error 故意传脏值（历史 localStorage / 被污染的配置）
    expect(contentDensityOf('cozy')).toBe('comfortable')
    // @ts-expect-error 故意传脏值（历史 localStorage / 被污染的配置）
    expect(cardDensityOf('roomy')).toBe(DEFAULT_USER_SETTINGS.cardDensity)
  })

  it('isContentDensity 只认 CSS 真正有定义的那三档', () => {
    for (const good of ['dense', 'comfortable', 'spacious']) expect(isContentDensity(good)).toBe(true)
    for (const bad of ['cozy', '', undefined, null, 'COMPACT']) expect(isContentDensity(bad)).toBe(false)
  })
})

/** 造一个只有判据需要字段的 KeyboardEvent 替身 */
function keyEvent(init: {
  key: string
  metaKey?: boolean
  ctrlKey?: boolean
  shiftKey?: boolean
  target?: unknown
}): KeyboardEvent {
  return init as unknown as KeyboardEvent
}

const INPUT = { tagName: 'INPUT' }
const TEXTAREA = { tagName: 'TEXTAREA' }
const SELECT = { tagName: 'SELECT' }
const CONTENT_EDITABLE = { tagName: 'DIV', isContentEditable: true }
const BODY = { tagName: 'BODY' }

/**
 * 呼出键：2026-11-20 搜索快捷键分流（William 点名）——Ctrl/⌘+K 不再开超级搜索
 * 弹窗，改为聚焦顶栏搜索框；超级搜索弹窗改由 Ctrl/⌘+Shift+K（或 /）触发。
 * 两个判据互斥：同一按键不会同时聚焦顶栏又开弹窗。斜杠仍不许抢走打字。
 */
describe('呼出键分流：Ctrl/⌘+K 聚焦顶栏，Ctrl/⌘+Shift+K（或 /）开超级搜索', () => {
  const modK = { key: 'k', metaKey: true, target: BODY }
  const ctrlK = { key: 'K', ctrlKey: true, target: BODY }
  const modShiftK = { key: 'k', metaKey: true, shiftKey: true, target: BODY }
  const ctrlShiftK = { key: 'K', ctrlKey: true, shiftKey: true, target: BODY }
  const slash = { key: '/', target: BODY }

  it('Ctrl/⌘+K 聚焦顶栏搜索框（不分偏好档），Ctrl/⌘+Shift+K 不聚焦', () => {
    expect(topSearchHotkeyMatches(keyEvent(modK))).toBe(true)
    expect(topSearchHotkeyMatches(keyEvent(ctrlK))).toBe(true)
    expect(topSearchHotkeyMatches(keyEvent(modShiftK))).toBe(false)
    expect(topSearchHotkeyMatches(keyEvent(ctrlShiftK))).toBe(false)
    expect(topSearchHotkeyMatches(keyEvent(slash))).toBe(false)
    expect(topSearchHotkeyMatches(keyEvent({ key: 'k', target: BODY }))).toBe(false)
  })

  // 裁决 B（SPEC §3.2 / AC-2.2b）：偏好「仅 /」时 mod+K 必须不被顶栏截获。
  // 三条断言与 SPEC §3.2 语义表逐条对应：slash→false、mod+k→true、缺省→true。
  it('slash 档：mod+K 不命中顶栏（不被截获，也不 preventDefault）', () => {
    const mode: SpotlightShortcutMode = 'slash'
    expect(topSearchHotkeyMatches(keyEvent(modK), mode)).toBe(false)
    expect(topSearchHotkeyMatches(keyEvent(ctrlK), mode)).toBe(false)
    // 对照组：同为 slash 档，别的键也不能因此被判命中
    expect(topSearchHotkeyMatches(keyEvent(modShiftK), mode)).toBe(false)
  })

  it('mod+k 档：mod+K 仍命中顶栏', () => {
    const mode: SpotlightShortcutMode = 'mod+k'
    expect(topSearchHotkeyMatches(keyEvent(modK), mode)).toBe(true)
    expect(topSearchHotkeyMatches(keyEvent(ctrlK), mode)).toBe(true)
    expect(topSearchHotkeyMatches(keyEvent(modShiftK), mode)).toBe(false)
  })

  it('缺省（不传 mode）等价于 both：mod+K 仍命中顶栏', () => {
    expect(topSearchHotkeyMatches(keyEvent(modK))).toBe(true)
    expect(topSearchHotkeyMatches(keyEvent(ctrlK))).toBe(true)
    expect(topSearchHotkeyMatches(keyEvent(modShiftK))).toBe(false)
  })

  it('mod+k 档：超级搜索只认 Ctrl/⌘+Shift+K，裸 Ctrl/⌘+K 不再开弹窗', () => {
    const mode: SpotlightShortcutMode = 'mod+k'
    expect(spotlightModalHotkeyMatches(keyEvent(modShiftK), mode)).toBe(true)
    expect(spotlightModalHotkeyMatches(keyEvent(ctrlShiftK), mode)).toBe(true)
    // 旧判据 spotlightHotkeyMatches 与新判据同义（历史入口保留）
    expect(spotlightHotkeyMatches(keyEvent(modShiftK), mode)).toBe(true)
    expect(spotlightHotkeyMatches(keyEvent(modK), mode)).toBe(false)
    expect(spotlightHotkeyMatches(keyEvent(ctrlK), mode)).toBe(false)
    expect(spotlightHotkeyMatches(keyEvent(slash), mode)).toBe(false)
  })

  it('slash 档：只认非输入态的「/」，Ctrl/⌘+Shift+K 不再呼出', () => {
    const mode: SpotlightShortcutMode = 'slash'
    expect(spotlightModalHotkeyMatches(keyEvent(slash), mode)).toBe(true)
    expect(spotlightModalHotkeyMatches(keyEvent(modShiftK), mode)).toBe(false)
  })

  it('both 档：Ctrl/⌘+Shift+K 与 / 都行', () => {
    expect(spotlightModalHotkeyMatches(keyEvent(modShiftK), 'both')).toBe(true)
    expect(spotlightModalHotkeyMatches(keyEvent(slash), 'both')).toBe(true)
  })

  it('输入态里的「/」是正文，任何档都不算呼出', () => {
    for (const mode of ['slash', 'both'] as SpotlightShortcutMode[]) {
      for (const target of [INPUT, TEXTAREA, SELECT, CONTENT_EDITABLE]) {
        expect(spotlightModalHotkeyMatches(keyEvent({ ...slash, target }), mode), `${mode} / ${target.tagName}`).toBe(false)
      }
    }
  })

  it('组合键不受输入态限制（不会和打字冲突）', () => {
    for (const mode of ['mod+k', 'both'] as SpotlightShortcutMode[]) {
      expect(spotlightModalHotkeyMatches(keyEvent({ ...modShiftK, target: INPUT }), mode)).toBe(true)
    }
  })

  it('缺修饰键的裸 k、以及别的关键字都不算', () => {
    expect(spotlightModalHotkeyMatches(keyEvent({ key: 'k', target: BODY }), 'both')).toBe(false)
    expect(spotlightModalHotkeyMatches(keyEvent({ key: '?', target: BODY }), 'both')).toBe(false)
    expect(spotlightModalHotkeyMatches(keyEvent({ key: '', target: BODY }), 'both')).toBe(false)
  })

  it('事件里没有 key 字段（老浏览器 / 伪造事件）时不炸', () => {
    expect(spotlightModalHotkeyMatches(keyEvent({ key: undefined as unknown as string, metaKey: true, target: null }), 'both')).toBe(false)
  })
})

describe('界面那枚按键提示与真实呼出键逐字一致', () => {
  // 2026-11-20 搜索快捷键分流：超级搜索的呼出键改为 Ctrl/⌘+Shift+K，
  // 徽标必须跟着改，否则界面又在说假话
  it('mac 用连写 ⌘⇧K，Windows / Linux 必须写成 Ctrl+Shift+K', () => {
    expect(spotlightHotkeyHint('mod+k', '⌘')).toBe('⌘⇧K')
    expect(spotlightHotkeyHint('mod+k', 'Ctrl')).toBe('Ctrl+Shift+K')
    expect(spotlightHotkeyHint('both', 'Ctrl')).toBe('Ctrl+Shift+K 或 /')
  })

  it('选了「仅 /」就只写 /，不许再显示 ⌘⇧K', () => {
    expect(spotlightHotkeyHint('slash', '⌘')).toBe('/')
    expect(spotlightHotkeyHint('slash', 'Ctrl')).toBe('/')
  })

  it('顶栏搜索框的聚焦键提示仍是 ⌘K / Ctrl+K', () => {
    expect(topSearchHotkeyHint('⌘')).toBe('⌘K')
    expect(topSearchHotkeyHint('Ctrl')).toBe('Ctrl+K')
  })
})

describe('站外引擎：设置里的每个选项都能真的跳出去', () => {
  const externals: SearchEngineId[] = ['google', 'baidu', 'bing', 'sogou', 'duckduckgo', 'github', 'perplexity']

  it('选「站内聚合」时不给站外出口（不把用户的选择当没发生）', () => {
    expect(externalSearchUrl('internal', 'react')).toBeNull()
    expect(externalSearchEngineName('internal')).toBeNull()
  })

  it('七个站外引擎都有 https 地址，且带编码后的查询词', () => {
    for (const engine of externals) {
      const url = externalSearchUrl(engine, 'rust 异步')
      expect(url, engine).not.toBeNull()
      expect(url!.startsWith('https://'), engine).toBe(true)
      expect(url!, engine).toContain(encodeURIComponent('rust 异步').slice(0, 8))
      expect(externalSearchEngineName(engine), engine).toBeTruthy()
    }
  })

  it('空 / 纯空白查询不给出口（否则会跳出一个空搜索结果页）', () => {
    for (const engine of externals) {
      expect(externalSearchUrl(engine, '   ')).toBeNull()
    }
    expect(externalSearchUrl('google', '')).toBeNull()
  })

  it('查询词里的 URL 语义字符被编码，不能拼出可劫持的额外参数', () => {
    const url = externalSearchUrl('google', 'a&b#c')!
    expect(url).not.toContain('&b')
    expect(url).not.toContain('#c')
    expect(url).toContain('a%26b%23c')
  })

  it('认不出的引擎 id 不抛异常，按站内处理', () => {
    // @ts-expect-error 故意传脏值（被污染的 localStorage）
    expect(externalSearchUrl('yandex', 'q')).toBeNull()
    // @ts-expect-error 故意传脏值（新版本写入的引擎 id 被旧页面读到）
    expect(externalSearchEngineName('yandex')).toBeNull()
  })
})

const panelBase = { loading: false, degraded: false, hitCount: 0, query: 'react vue', hasWidgetResult: false }

describe('零结果出口：站外直达只在用户选了外部引擎时出现', () => {
  it('没传引擎（其它调用点）时：真零结果先给两个站内真出口，站外动作绝不出现', () => {
    // A11（刻意改动，search-panel.ts 注释有据）：真零结果把「AI 找站 / 投稿收录」
    // 两个站内真出口排最前——它们走站内中枢，不依赖外部引擎开关。
    // 第 5 项新增的两个站内真出口（存为待找 / 新建收藏）排在其后、浏览类之前：
    // 它们同样是站内动作，不带 external 标记，与「站外动作绝不出现」的本意不冲突。
    // 2026-11-20 搜索假空态修复（William 点名）：「换关键词」（clear）排到最前，
    // 与 AI 找站并列为两个出口；期望顺序须与 search-panel.ts 的 plan 构造顺序一致。
    expect(planSearchPanel(panelBase).actions.map((a) => a.kind)).toEqual([
      'clear',
      'ai-find',
      'submit-site',
      'save-wanted',
      'save-favorite',
      'browse-tags',
      'browse-hot',
    ])
    // 门控断言（本 describe 的核心命题，不许丢）：没传引擎时 externalAction
    // 返回 null，站外直达绝不出现，也没有任何动作带 external 标记。
    const noEngine = planSearchPanel(panelBase)
    expect(noEngine.actions.some((a) => a.kind === 'external-search')).toBe(false)
    expect(noEngine.actions.some((a) => a.external)).toBe(false)
    // 降级态不给 A11 两条：连「有没有」都没问成功，AI 找站同样走中枢、一样没谱，
    // 这一支与改造前完全一致。
    expect(planSearchPanel({ ...panelBase, degraded: true }).actions.map((a) => a.kind)).toEqual([
      'retry',
      'browse-tags',
      'browse-hot',
    ])
  })

  it('选了 google：真零结果给出「用 Google 搜索…」，并标成站外动作', () => {
    const plan = planSearchPanel({ ...panelBase, searchEngine: 'google' })
    const external = plan.actions.find((a) => a.kind === 'external-search')
    expect(external).toBeDefined()
    expect(external!.external).toBe(true)
    expect(external!.href).toContain('google.com/search')
    expect(external!.label).toContain('Google')
    expect(external!.label).toContain('react vue')
  })

  it('降级态更需要出口：重试之后紧跟站外直达', () => {
    const plan = planSearchPanel({ ...panelBase, degraded: true, searchEngine: 'github' })
    expect(plan.actions.map((a) => a.kind)).toEqual([
      'retry',
      'external-search',
      'browse-tags',
      'browse-hot',
    ])
  })

  it('选内引擎 / 空查询都不追加站外动作', () => {
    expect(
      planSearchPanel({ ...panelBase, searchEngine: 'internal' }).actions.some((a) => a.kind === 'external-search'),
    ).toBe(false)
    expect(
      planSearchPanel({ ...panelBase, query: '  ', searchEngine: 'google' }).actions.some(
        (a) => a.kind === 'external-search',
      ),
    ).toBe(false)
  })

  it('站外动作一律带 external 标记（渲染成 <a target>，绝不交给 <Link> 做客户端路由）', () => {
    for (const engine of ['google', 'baidu', 'bing', 'sogou', 'duckduckgo', 'github', 'perplexity'] as SearchEngineId[]) {
      for (const action of planSearchPanel({ ...panelBase, searchEngine: engine }).actions) {
        if (action.external) expect(action.kind).toBe('external-search')
        else if (action.href) expect(action.href.startsWith('/'), action.label).toBe(true)
      }
    }
  })
})

describe('水合安全：服务端只看得见默认值', () => {
  it('没有 window 时 readUserPreferences 返回默认档且不抛', () => {
    expect(typeof window).toBe('undefined')
    expect(readUserPreferences()).toEqual(DEFAULT_USER_SETTINGS)
  })

  it('默认档本身是一套自洽的值（密度回环、内引擎、both 呼出）', () => {
    expect(cardDensityOf(contentDensityOf(DEFAULT_USER_SETTINGS.cardDensity))).toBe(
      DEFAULT_USER_SETTINGS.cardDensity,
    )
    expect(DEFAULT_USER_SETTINGS.defaultSearchEngine).toBe('internal')
    expect(DEFAULT_USER_SETTINGS.spotlightShortcut).toBe('both')
    expect(resolveExternalLinkTarget(DEFAULT_USER_SETTINGS)).toBe('_blank')
  })
})

describe('接线守卫：这五项偏好各自都有真实消费者', () => {
  it('openLinksInNewTab → 卡片 / 内联搜索 / 检索面板 / 超级控制台都取同一个 target', () => {
    expect(overlayCode('src/lib/user-preferences.ts')).toContain('prefs.openLinksInNewTab')
    for (const rel of [
      'src/components/navigation-card.tsx',
      'src/components/search-bar.tsx',
      'src/hooks/use-search-palette-controller.ts',
      'src/hooks/use-spotlight-controller.ts',
    ]) {
      expect(overlayCode(rel), rel).toContain('useExternalLinkTarget')
    }
  })

  it('cardDensity → DensityProvider 写同一份偏好，并驱动 [data-density]；旧独立键不再被读', () => {
    const provider = overlayCode('src/components/density-provider.tsx')
    expect(provider).toContain('updateUserPreferences({ cardDensity: cardDensityOf(next) })')
    // 属性写的是「存储里的真实档位」而不是 hook 值：水合首帧 useContentDensity 只能拿到
    // getServerSnapshot（还是默认档），照写会把 <head> 预绘画对的布局打回默认再改回来，
    // 整片网格两次重排。判据必须与预绘脚本同源，不一致那一拍跳过。
    expect(provider).toContain('const stored = contentDensityOf(readUserPreferences().cardDensity)')
    expect(provider).toContain('if (stored !== density) return')
    expect(provider).toContain("setAttribute('data-density', stored)")
    expect(provider).not.toContain("setAttribute('data-density', density)")
    expect(provider).not.toContain('navhub_content_density')
  })

  it('spotlightShortcut → 呼出与徽标都走同一判据', () => {
    // 2026-11-20 搜索快捷键分流：呼出键拆成两判据——spotlightModalHotkeyMatches
    // （Ctrl/⌘+Shift+K 或 /，开超级搜索）与 topSearchHotkeyMatches（Ctrl/⌘+K，
    // 聚焦顶栏）。网守与弹窗都要接这两个判据，旧的 spotlightHotkeyMatches
    // 已改为前者的同义入口，不再直接出现在调用方。
    const gateway = overlayCode('src/components/search/global-spotlight-gateway.tsx')
    expect(gateway).toContain('spotlightModalHotkeyMatches')
    expect(gateway).toContain('topSearchHotkeyMatches')
    // 冷启动第一次 ⌘K：顶栏搜索框还是懒占位（ssr:false），网守必须派发
    // navhub:focus-search 让面板挂载，不能因为查不到 input 就静默 return。
    expect(gateway).toContain("window.dispatchEvent(new CustomEvent('navhub:focus-search'))")
    // 2026-11-26 订正：光派发事件不够——该事件在全仓的唯一监听者就是面板自身，
    // 面板未挂载时无人收听。网守必须同时等 input 出现再聚焦
    //（focusSearchInputWhenReady），否则冷启动那一拍仍是空操作。
    expect(gateway).toContain('focusSearchInputWhenReady')
    expect(gateway).toContain('MutationObserver')
    const modal = (overlayCode('src/components/search/spotlight-modal.tsx') + overlayCode('src/hooks/use-spotlight-controller.ts') + overlayCode('src/components/search/spotlight-presentation.tsx'))
    expect(modal).toContain('spotlightModalHotkeyMatches')
    expect(modal).toContain('topSearchHotkeyMatches')
    expect(modal).toContain('useSpotlightShortcutMode')
    expect((overlayCode('src/components/search-palette.tsx') + overlayCode('src/hooks/use-search-palette-controller.ts') + overlayCode('src/components/search/search-palette-presentation.tsx'))).toContain('spotlightHotkeyHint')
  })

  it('冷启动聚焦兜底上限是 5000ms（AC-2.1 · SPEC B-4）', () => {
    // SPEC AC-2.1 契约写「5s 内 input[data-search-input] 可见并成为 activeElement」，
    // 但唯一覆盖它的 e2e/search.spec.ts:71 是 toBeVisible({ timeout: 10_000 })，没人锁
    // 5s 这个数字。总管裁决：e2e 不许收到 5s（真 chunk 加载慢机会假红）、契约不许
    // 放宽到 10s（等于放弃护栏）——正解是在源码层钉死 5000。
    // overlayCode 已剥注释，注释里的「最多等 5 秒」不会替代码通过守卫。
    const gateway = overlayCode('src/components/search/global-spotlight-gateway.tsx')
    // 正向正则锚：数字必须紧贴 cleanup 后的逗号。cleanup 同时断开观察者
    // 并清掉重发定时器（round9 修复：等待期每 250ms 重发 focus-search，
    // 防首发事件落在懒挂载监听者注册之前被丢弃）。
    // 不用 toContain——把数字改成 6000 或把函数改名，toContain 子串仍会假绿。
    expect(gateway).toMatch(/setTimeout\(cleanup, 5000\)/)
    // 反向锁：同一结构里换成 6000 / 3000 / 10000 都要红。2026-12-10
    // 加强：上一轮把窗口改成 10_000 时旧反向锁 \d+ 在下划线处断开、
    // 被字面量下划线绕过（只靠正向锚变红）；新锁把 [\d_]+ 一并吃下，
    // 10_000 这种写法也要红。
    expect(gateway).not.toMatch(/setTimeout\(cleanup, (?!5000\))[\d_]+\)/)
    // Observer 真有 disconnect 且重发定时器真被清（删 cleanup 任一行都要红）
    expect(gateway).toContain('observer.disconnect()')
    expect(gateway).toContain('clearInterval(redispatch)')
    expect(gateway).toMatch(/setInterval\([\s\S]*?navhub:focus-search[\s\S]*?, 250\)/)
    // 窗口内加固锚（2026-12-10 #581）：5000 上限不放宽，加固靠窗口内
    // 多次重试聚焦——focus() 后必须验 activeElement 真落点（对未可见
    // 元素 focus() 静默无效时不许误报成功），落点后 input 被重渲染换
    // 节点、焦点回落 body 时必须重新聚焦新节点（landedInput 节点身份
    // 比对），且成功后不许立即 cleanup 停掉观察者。删任一锚都要红；
    // 变异证伪：去掉 activeElement 验真、去掉 landedInput 恢复、或把
    // 窗口改回 10_000，本条均红（2026-12-10 实测）。
    expect(gateway).toContain('document.activeElement !== input')
    expect(gateway).toContain('input !== landedInput')
    expect(gateway).toContain('active !== document.body')
    expect(gateway).not.toContain('if (tryFocus()) cleanup()')
  })

  it('speculativeZeroRttEnabled → 检索面板与工作台终端都听它', () => {
    expect((overlayCode('src/components/search-palette.tsx') + overlayCode('src/hooks/use-search-palette-controller.ts') + overlayCode('src/components/search/search-palette-presentation.tsx'))).toContain(
      'useOmnibarIntentExtensions(query, preferences.speculativeZeroRttEnabled)',
    )
    const widget = overlayCode('src/components/modular/modules/speculative-terminal-widget.tsx')
    expect(widget).toContain("useUserPreference('speculativeZeroRttEnabled')")
    expect(widget).toContain('if (zeroRttEnabled)')
  })

  it('daypartSceneEnabled → 筛选行确实按开关换文案；默认引擎接进零结果出口', () => {
    const filter = overlayCode('src/components/workspace-filter.tsx')
    expect(filter).toContain("useUserPreference('daypartSceneEnabled')")
    expect(filter).toContain('时段场景推荐已关闭')
    expect((overlayCode('src/components/search-palette.tsx') + overlayCode('src/hooks/use-search-palette-controller.ts') + overlayCode('src/components/search/search-palette-presentation.tsx'))).toContain(
      'searchEngine: preferences.defaultSearchEngine',
    )
  })

  it('呼出键只有一个主人：内联搜索框不再自己抢 ⌘K（同一次按键既开弹窗又抢焦点）', () => {
    for (const rel of ['src/components/search-palette.tsx', 'src/components/search-bar.tsx']) {
      const src = overlayCode(rel)
      expect(src, rel).not.toMatch(/key\s*===?\s*'k'/)
      expect(src, rel).not.toMatch(/toLowerCase\(\)\s*===\s*'k'/)
    }
    expect(overlayCode('src/components/search-bar.tsx')).not.toContain('metaKey')
  })

  it('超级控制台打开站点也过安全闸，并写离线「最近访问」快照', () => {
    const modal = (overlayCode('src/components/search/spotlight-modal.tsx') + overlayCode('src/hooks/use-spotlight-controller.ts') + overlayCode('src/components/search/spotlight-presentation.tsx'))
    expect(modal).toContain('isSafeHttpUrl(url)')
    expect(modal).toContain('recordOfflineVisit({')
    expect(modal).not.toContain("window.open(safeHref(site.url")
  })
})

describe('设置页文案不许承诺没实现的行为', () => {
  const panel = overlayCode('src/components/user-center/settings-panel.tsx')
  const options = overlayCode('src/lib/user-settings.ts')

  it('时段推荐写的是「只建议、不会自动换整屏」', () => {
    expect(panel).toContain('只建议')
    expect(panel).not.toContain('智能切换高频工作台场景流')
  })

  it('密度档位名称与真实效果一致（minimal 是更多留白，不是「极简」）', () => {
    expect(options).toContain("宽松沉浸")
    expect(options).toContain("紧凑密排")
    expect(options).not.toMatch(/value: 'minimal', label: '极简'/)
  })

  it('默认引擎的说明会随取值变化，而不是一句万能话术', () => {
    expect(panel).toContain("value.defaultSearchEngine === 'internal'")
  })
})
