/**
 * Step 5 收录守卫（2026-12-02 进化轮 03:22，W4）。
 *
 * 锁住：阶跃星辰 Step 5（2026-12-01 正式发布）单条目进
 * AI 工具 > 模型与数据集（reg-models-and-datasets），全库 393→394。
 *
 * 口径红线（W1 核实）：
 *   - 正式版 Step 5 ≠ 预览版 Step 5 Preview：描述不得写预览版参数
 *     （600B/27B/92 层等）、不得写成开源；价格与基准分不进描述。
 *   - href 用官网首页 https://www.stepfun.com/（R4：/step-5 页内容未直读成功，
 *     curl 仅证实 200 且与首页同体积，疑似 SPA 同壳；首页已直读验证，头条即 Step 5）。
 *   - icon 为 ""（www.stepfun.com/favicon.ico 实测 404，无真实品牌图标，绝不用占位图）。
 *   - URL 可达性不由本测试发实网请求：curl 200 已在实施笔记中记录
 *     （首页与 /step-5 均为 200）；本测试只断言 URL 格式与域名。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlayJson(rel: string): unknown {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return JSON.parse(readFileSync(hit, 'utf8')) as unknown
}

type NavItem = {
  id: string
  hubId?: string
  title: string
  href: string
  description: string
  icon?: string
  enabled: boolean
  tags?: string[]
}

type Nav = {
  navigationItems: Array<{
    id: string
    subCategories?: Array<{ id: string; items?: NavItem[] }>
  }>
}

function allItems(nav: Nav): NavItem[] {
  return nav.navigationItems.flatMap((c) => (c.subCategories ?? []).flatMap((s) => s.items ?? []))
}

function modelsItems(nav: Nav): NavItem[] {
  const ai = nav.navigationItems.find((c) => c.id === 'reg-ai-tools')
  const models = ai?.subCategories?.find((s) => s.id === 'reg-models-and-datasets')
  return models?.items ?? []
}

describe('Step 5 收录（2026-12-02 03:22 轮）', () => {
  it('navigation.json 实测：全库 394 站，模型与数据集 12 站', () => {
    const nav = overlayJson('src/navsphere/content/navigation.json') as Nav
    expect(allItems(nav).length).toBe(394)
    expect(modelsItems(nav).length).toBe(12)
  })

  it('Step 5 条目字段与 W1 核实口径一致', () => {
    const nav = overlayJson('src/navsphere/content/navigation.json') as Nav
    const entry = modelsItems(nav).find((i) => i.title === 'Step 5')
    expect(entry).toBeDefined()
    expect(entry).toMatchObject({
      id: 'nav-a8bd7aae16778767',
      hubId: 'nav-a8bd7aae16778767',
      title: 'Step 5',
      href: 'https://www.stepfun.com/',
      description:
        '阶跃星辰新一代旗舰基座模型，面向 AI 编程、软件工程与智能体任务，支持 100 万 Token 上下文。',
      icon: '',
      enabled: true,
      tags: ['大模型', '智能体', '编程'],
    })
  })

  it('href 为 stepfun.com 官方域的 https 链接', () => {
    const nav = overlayJson('src/navsphere/content/navigation.json') as Nav
    const entry = modelsItems(nav).find((i) => i.title === 'Step 5')
    expect(entry?.href).toMatch(/^https:\/\/www\.stepfun\.com\/$/)
  })

  it('描述不含预览版参数、开源与价格表述', () => {
    const nav = overlayJson('src/navsphere/content/navigation.json') as Nav
    const entry = modelsItems(nav).find((i) => i.title === 'Step 5')
    const desc = entry?.description ?? ''
    for (const banned of ['600B', '27B', '92层', '开源', '免费', '$', '¥', 'Preview', '预览版']) {
      expect(desc).not.toContain(banned)
    }
  })

  it('Step 5 全库唯一：标题与 href 均无重复', () => {
    const nav = overlayJson('src/navsphere/content/navigation.json') as Nav
    const items = allItems(nav)
    expect(items.filter((i) => i.title === 'Step 5').length).toBe(1)
    expect(items.filter((i) => i.href === 'https://www.stepfun.com/').length).toBe(1)
    expect(items.filter((i) => i.id === 'nav-a8bd7aae16778767').length).toBe(1)
  })
})
