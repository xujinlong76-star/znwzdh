import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * Wayback 自愈按钮匿名隐藏守卫（William 2026-12-07 点选）。
 *
 * 背景（双面板合体收尾实测，fix-3-omnibar/finish ISSUE 1）：自愈按钮对匿名
 * 用户可见，但 heal 写接口经 hub 网关按 write 作用域要求管理员会话
 * （hub-route-policy：read/write/admin → 管理员会话），匿名与普通登录用户
 * 点击必 403 失败 toast。按钮是管理员动作，显隐必须与服务端能力同口径：
 * fail-closed（默认不渲染），挂载后用服务端唯一口径探针 hasAdminAccess()
 * （含 GitHub 白名单，与 F-09 视频采集按钮同一先例）确认后才渲染。
 * 静态徽标（palette「快照自愈」/ spotlight「可能死链」）是信息展示，
 * 不随按钮隐藏——匿名仍能看到站点可能不可达的提示。
 */

const SRC = fileURLToPath(new URL('../src', import.meta.url))
const read = (rel: string) => readFileSync(join(SRC, rel), 'utf8')

const extensions = read('components/search/omnibar-extensions.tsx')
const palette = read('components/search/search-palette-presentation.tsx')
const spotlightResults = read('components/search/spotlight-results.tsx')

/** 取 WaybackHealAction 组件体（从 export function 到下一个顶层 export 之前） */
function healActionBody(src: string): string {
  const start = src.indexOf('export function WaybackHealAction')
  expect(start, 'WaybackHealAction 组件应存在').toBeGreaterThan(-1)
  const rest = src.slice(start)
  const next = rest.indexOf('\nexport ', 1)
  return next === -1 ? rest : rest.slice(0, next)
}

describe('Wayback 自愈按钮：无管理员会话不渲染（匿名隐藏）', () => {
  const body = healActionBody(extensions)

  it('用服务端唯一口径探针 hasAdminAccess 判定（与 F-09 同先例，含白名单）', () => {
    expect(extensions).toContain("from '@/lib/client-auto-auth'")
    // 组件经模块级缓存探针 probeAdminAccess 调用 hasAdminAccess（多行共用一次探针）
    expect(body).toContain('probeAdminAccess()')
    expect(extensions).toContain('adminProbePromise = hasAdminAccess()')
  })

  it('fail-closed：初始不渲染，探针未确认前返回 null', () => {
    expect(body).toMatch(/useState\(false\)/)
    expect(body).toMatch(/if \(!canHeal\) return null/)
  })

  it('探针确认后才渲染自愈按钮（按钮在门控之后）', () => {
    const gate = body.indexOf('if (!canHeal) return null')
    const button = body.indexOf('<Button')
    expect(gate).toBeGreaterThan(-1)
    expect(button).toBeGreaterThan(gate)
  })

  it('palette 静态徽标保留：broken 行仍显示「快照自愈」信息徽标', () => {
    expect(palette).toContain('快照自愈')
    expect(palette).toContain('<WaybackHealAction')
  })

  it('spotlight 静态徽标保留：broken 行仍显示「可能死链」徽标', () => {
    expect(spotlightResults).toContain('可能死链')
    expect(spotlightResults).toContain('<WaybackHealAction')
  })
})
