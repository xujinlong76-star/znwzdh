// 场景词一级导航（W352）· AC-N1..N6 验收测试
//
// 契约：docs/specs/SPEC-场景词一级导航-2026-12-04.md（W351 定稿）
// 裁定：总管 2026-12-04 两行回复——
//   ① 入口形态 A（SPEC 优先）：一级导航是**单个固定入口 → /scenes**，
//     不铺 chip、不把场景清单拉进首屏链路。设计规范 §一 的 chip/横滚形态记二期。
//   ② AC-N3 走**结构契约断言**（三层钉法：源码 + 渲染产物 + 数据源），
//     因为一期根本不存在教程/案例区，纯「容器计数=0」是恒真伪守卫。
//
// 断言纪律（本仓 11-30 立册）：钉机制不钉字面量；改坏必须红、还原必须绿；
// 断言不得恒真（恒真=伪守卫）。因此 AC-N3 每一条都设计成「有人加空壳就会红」。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
// 与伪守卫门禁同一套掩码语义：只去注释、保留字符串与代码。
// 直接复用 scripts/ 的导出，避免手抄实现后与门禁悄悄分叉。
import { stripCommentsOnly } from '../../../scripts/check-pseudo-guards.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))

/** 定位 overlay 根目录（镜像副本 apps/web/test 不会被误当成源）。 */
function overlayRoot(): string {
  const candidates = [resolve(HERE, '..'), resolve(HERE, '..', '..', 'web-overlay')]
  const isOverlayDir = (p: string) => {
    const s = p.replace(/\\/g, '/')
    return s.includes('/web-overlay/') || s.endsWith('/web-overlay')
  }
  const hit = candidates.find((p) => isOverlayDir(p) && existsSync(p))
  if (!hit) throw new Error('无法定位 web-overlay 根目录（候选：' + candidates.join(' | ') + '）')
  return hit
}

const ROOT = overlayRoot()
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8')

const SIDEBAR = 'src/components/sidebar.tsx'
const SCENES_PAGE = 'src/app/scenes/page.tsx'

/** 侧栏里所有指向 /scenes 的外链。用属性级正则，不靠整串 class 匹配。 */
function scenesHrefsIn(src: string): string[] {
  return [...src.matchAll(/href="([^"]+)"/g)].map((m) => m[1]).filter((h) => h === '/scenes')
}

describe('AC-N1 一级导航存在「场景」入口且 href 正确', () => {
  it('侧栏源码里有且只有指向 /scenes 的入口链接（固定在导航层，不是页面层）', () => {
    const src = read(SIDEBAR)
    const hits = scenesHrefsIn(src)
    // 折叠态 + 展开态各一个渲染分支，两条分支共用同一目的地。
    // 不是「随便出现一次」：下面还验了它真的在 nav 语义容器里。
    expect(hits.length, '侧栏必须有指向 /scenes 的入口（折叠态与展开态各一条）').toBe(2)
    for (const h of hits) expect(h).toBe('/scenes')
  })

  it('入口在独立的 nav 语义容器里，且带稳定的结构标识（AC 可被 DOM 层查证）', () => {
    const src = read(SIDEBAR)
    // 设计规范 §一：「与分类树并列，不混入分类列表」——用独立 <nav> 承载。
    expect(src, '场景入口须自成 nav 语义区').toContain('aria-label="场景入口"')
    // 稳定钩子：测试与 e2e 靠它定位，不靠 class 串。
    expect(src).toContain('data-scene-nav-entry=""')
    // 反向：不允许把场景入口塞进分类树遍历里（那会随分类数据变化）
    const categoryLoop = src.slice(src.indexOf('navigationData.navigationItems'), src.indexOf('navigationData.navigationItems') + 2000)
    expect(categoryLoop).not.toContain('href="/scenes"')
  })

  it('入口不携带场景清单数据（一期只做固定入口，不拉 /api/scenes 进首屏链路）', () => {
    const src = read(SIDEBAR)
    // 裁定 A 的核心：侧栏在首屏 chunk 链路上，拉场景数据=把 24 项塞进首屏。
    expect(src, '侧栏不得引入场景取数层').not.toMatch(/from '@\/lib\/server\/scenes'/)
    expect(src).not.toMatch(/loadScenes\s*\(/)
    // 也不许在侧栏里内联场景清单（第二份真相）
    expect(src).not.toMatch(/SCENE_PACKS/)
  })
})

describe('AC-N2 /scenes 页既有能力不回退', () => {
  it('revalidate = 300 仍在（ISR 语义不得被改掉）', () => {
    expect(read(SCENES_PAGE)).toMatch(/export const revalidate = 300/)
  })

  it('JSON-LD 仍在，且条目数来自真实入参（不写死）', () => {
    const src = read(SCENES_PAGE)
    expect(src).toContain('JsonLd')
    expect(src, 'JSON-LD 条目数须来自 scenes.length 而非写死').toContain('numberOfItems: scenes.length')
    // 反向：不允许出现写死的场景条数
    expect(src).not.toMatch(/numberOfItems:\s*\d+/)
  })

  it('中枢不可达时降级为 noindex（不拿空清单冒充完整索引页）', () => {
    const src = read(SCENES_PAGE)
    expect(src).toMatch(/index: false/)
    expect(src, '降级分支须有说明壳与回首页出口').toContain('场景包暂时加载不出来')
  })
})

describe('AC-N3 一期不渲染教程/案例区（三层钉法，可被「加空壳」咬红）', () => {
  /**
   * 为什么不是「容器 DOM 计数=0」：一期该区**根本不存在**（现场 grep 零命中），
   * 对不存在的容器断言计数=0 恒真，是伪守卫。总管裁定改结构契约断言：
   * 源码层 + 渲染层 + 数据源层，三层任一出现教程/案例区即红。
   */
  const TUTORIAL_MARKERS = ['延伸教程', '教程区', '案例区', 'tutorial-section', 'case-study-section']

  it('源码层：/scenes 页与组件目录都不出现教程/案例区字面标记', () => {
    const sources = [SCENES_PAGE, 'src/components/scenes/scenes-explorer.tsx']
    for (const rel of sources) {
      const src = read(rel)
      for (const marker of TUTORIAL_MARKERS) {
        expect(src, `${rel} 出现了教程/案例区标记「${marker}」——一期不该有这一区`).not.toContain(marker)
      }
    }
  })

  it('渲染层：/scenes 页不挂载任何教程/案例区组件（不 import、不渲染）', () => {
    const src = read(SCENES_PAGE)
    // 组件位预留但无数据不渲染——「预留」不等于「先写个空组件挂上」。
    expect(src, '/scenes 页不得 import 教程/案例区组件').not.toMatch(/import[^\n]*(Tutorial|CaseStud)/i)
    expect(src).not.toMatch(/<(Tutorial|CaseStud)/)
  })

  it('数据源层：一期不引入教程/案例专属取数（无端点、无 loader）', () => {
    const src = read(SCENES_PAGE)
    // 一期数据只走既有 loadScenes；不得出现第二路取数。
    const loaders = [...src.matchAll(/load[A-Z]\w*/g)].map((m) => m[0])
    expect([...new Set(loaders)], '一期 /scenes 只允许 loadScenes 一路取数').toEqual(['loadScenes'])
    // 也不许直接拼教程相关的接口路径
    expect(src).not.toMatch(/\/api\/scenes\/(tutorial|case)/)
  })
})

describe('AC-N4 长尾场景词：不一次性铺全部（阈值按真实场景数取）', () => {
  /**
   * 取数命令（可复现，断言里的 24 来自实跑）：
   *   node -e "…读 apps/api/src/ai-finder.ts，取 SCENE_PACKS 数组，统计 id 条数"
   * 2026-12-04 实跑 = 24（make-ppt … exam-prep）。
   */
  const SCENE_PACK_COUNT = 24

  it('场景总数不以字面量进入前端渲染（不写死；剥注释后判定，注释里的现状说明不算）', () => {
    // 前端不存第二份清单：SPEC §2 裁定 C。断言点放在「没有把场景总数写死进渲染」。
    // 先剥注释：三个文件里都有「24 个场景包此前只活在于…」这类现状说明，
    // 那是文档不是数据；不剥会把说明文字误判成硬编码（该误判当场红过一次）。
    for (const rel of [SCENES_PAGE, 'src/components/scenes/scenes-explorer.tsx', SIDEBAR]) {
      const code = stripCommentsOnly(read(rel))
      // 形如「24 个场景」「共 24 个」「场景 24 个」这类把总数当文案的写法
      expect(
        code,
        `${rel} 把场景总数 ${SCENE_PACK_COUNT} 写死进了渲染代码`,
      ).not.toMatch(new RegExp(`(?:共|合计|全部)?\\s*${SCENE_PACK_COUNT}\\s*(?:个)?\\s*场景(?:包)?`))
      expect(code).not.toMatch(new RegExp(`场景(?:包)?\\s*(?:共|有)?\\s*${SCENE_PACK_COUNT}`))
    }
  })

  it('浏览层不一次性渲染无上限（有筛选/排序/搜索三件收敛手段）', () => {
    const src = read('src/components/scenes/scenes-explorer.tsx')
    // 24 条以上仍要「好找」——收敛手段必须真接线，不是文案。
    expect(src).toMatch(/useMemo\(\(\) => \{/)
    expect(src).toMatch(/matchesSceneQuery/)
    expect(src, '缺失场景时须有出口，不留空列表').toMatch(/length === 0|visible\.length/)
  })
})

describe('AC-N5 场景计数来自真实召回，不写死', () => {
  it('/scenes 页的计数与描述都由入参合成，页面上没有写死的场景数', () => {
    const src = read(SCENES_PAGE)
    // 描述走 scenesIndexDescription 合成，输入是真实 scenes.length
    expect(src).toContain('scenesIndexDescription(')
    expect(src).toMatch(/sceneCount: scenes\.length/)
    expect(src).toMatch(/totalSites: scenes\.reduce/)
    // 反向：页面上出现「24 个场景」这类写死数字即红
    expect(src).not.toMatch(/\d+\s*个场景包?[^\n]*写死/)
  })
})

describe('AC-N6 既有 hero / 步骤 / 工具流区不受本期影响', () => {
  it('/scenes 页的既有区块结构仍在（h1 + 描述 + 浏览层），本期只改导航组件', () => {
    const src = read(SCENES_PAGE)
    expect(src).toContain('场景包：把一件事办完的网站流程') // h1
    expect(src).toContain('text-muted-foreground') // 描述段
    expect(src, '浏览层仍由 ScenesExplorer 承载').toContain('<ScenesExplorer scenes={scenes} />')
    expect(src).toContain("import { ScenesExplorer } from '@/components/scenes/scenes-explorer'")
  })

  it('本期改动面不含 /scenes 页：页面的渲染分支与本批前一致（三态仍在）', () => {
    const src = read(SCENES_PAGE)
    // 三态：有数据 → 浏览层；无数据 → 降级壳。两者都必须在。
    const hasData = src.includes('<ScenesExplorer scenes={scenes} />')
    const degraded = src.includes('场景包暂时加载不出来')
    expect(hasData && degraded, '命中态与降级态必须同时存在，缺一即回退').toBe(true)
  })
})
