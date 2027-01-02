import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'

/**
 * /hot 重试失败不清空 SSR 旧榜（U-197）。
 *
 * 背景：重试 effect 用 Promise.all 六路并行重取，degrade() 把失败吞成
 * 空兜底，.then 原先无条件覆盖——在线首屏有榜时点重试、网络失败，
 * 三榜 + 时间戳一次被清空（「重试比不重试更糟」）。修法：每路独立
 * onDegraded 包装记失败标记，.then 里失败一路不覆盖旧榜，成功一路
 * 正常覆盖；recomputedAt 为 null 时不覆盖旧戳。
 *
 * 与 hot-recompute-stamp.test.ts 同风格：本仓库 vitest 是 node 环境，
 * 无 jsdom / @testing-library/react，钉住「接线都在、条件正确」，
 * 真实的断网重试行为由 Playwright e2e / 真机复核覆盖。
 */

const HOT_VIEW = join(import.meta.dirname, '..', 'src', 'app', 'hot', 'hot-view.tsx')
const NAVHUB_API = join(import.meta.dirname, '..', 'src', 'lib', 'navhub-api.ts')
const view = readFileSync(HOT_VIEW, 'utf8')
// 2026-12-04 巨型模块拆分批二：热榜/新品空兜底迁 catalog.ts、插件榜空兜底迁 plugins.ts，读入口+子模块合并源码，断言意图不变。
const api =
  readFileSync(NAVHUB_API, 'utf8') +
  readFileSync(join(import.meta.dirname, '..', 'src', 'lib', 'navhub-api', 'catalog.ts'), 'utf8') +
  readFileSync(join(import.meta.dirname, '..', 'src', 'lib', 'navhub-api', 'plugins.ts'), 'utf8')

// 只取重试 effect；任一锚点缺失都不能退化成对全文件的检查。
const retry = /if\s*\(\s*reloadToken\s*===\s*0\s*\)\s*return[\s\S]*?\},\s*\[\s*reloadToken\s*\]\s*\)/.exec(view)
if (!retry) throw new Error('未找到跳过 SSR 首帧的 reloadToken 重试 effect')
const effect = retry[0]
const effectStart = retry.index

// 沿真实语法树核对 then 分支（包括无花括号的单语句），避免仅凭源码先后顺序
// 放过已经移到守卫之后、else 内或注释里的写入。全文件计数，额外裸写也报错。
const source = ts.createSourceFile(HOT_VIEW, view, ts.ScriptTarget.Latest, true)
function expectGuardedWrite(setter: string, argument: string, guards: string[]) {
  const calls: ts.CallExpression[] = []
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && node.expression.getText() === setter) calls.push(node)
    ts.forEachChild(node, visit)
  }
  visit(source)
  expect(calls, setter).toHaveLength(1)
  const [call] = calls
  expect(call.getStart()).toBeGreaterThan(effectStart)
  expect(call.getEnd()).toBeLessThan(effectStart + effect.length)
  expect(call.arguments.map((arg) => arg.getText().replace(/\s/g, ''))).toEqual([argument])
  const conditions: string[] = []
  for (let child: ts.Node = call; child.parent; child = child.parent) {
    const parent = child.parent
    if (ts.isIfStatement(parent) && parent.thenStatement === child) {
      conditions.push(parent.expression.getText().replace(/\s/g, ''))
    }
  }
  expect(conditions, setter).toEqual(guards)
}

describe('/hot 重试失败保留旧榜（U-197）', () => {
  it('热度榜：失败一路不覆盖，setTrending 在 failed.trending 守卫块内', () => {
    expectGuardedWrite('setTrending', 'projectHotSites(t.sites)', ['!failed.trending'])
  })

  it('新品榜：失败一路不覆盖，setFresh 在 failed.fresh 守卫块内', () => {
    expectGuardedWrite('setFresh', 'projectHotSites(f)', ['!failed.fresh'])
  })

  it('插件四组：逐组守门，失败组取 prev、成功组取新 items', () => {
    expect(effect).toContain('setPluginRankings((prev) =>')
    expect(effect).toContain('trending: failed.pt ? prev.trending : pt.items')
    expect(effect).toContain('popular: failed.pp ? prev.popular : pp.items')
    expect(effect).toContain('rating: failed.pr ? prev.rating : pr.items')
    expect(effect).toContain('fresh: failed.pf ? prev.fresh : pf.items')
  })

  it('时间戳：recomputedAt 为 null 时不覆盖旧戳，且无裸写', () => {
    expectGuardedWrite('setRecomputedAt', 't.recomputedAt', ['t.recomputedAt!=null', '!failed.trending'])
  })

  it('失败标记来源：每路取数配独立回调；API 层空兜底未动', () => {
    expect(effect).toContain("markFailed('trending')")
    expect(effect).toContain("markFailed('fresh')")
    expect(effect).toContain("markFailed('pt')")
    expect(effect).toContain("markFailed('pp')")
    expect(effect).toContain("markFailed('pr')")
    expect(effect).toContain("markFailed('pf')")
    // 防有人为修此 bug 改动 API 层兜底：失败仍静默返回空，由 hot-view 侧标记区分
    expect(api).toContain('{ sites: [], recomputedAt: null }')
    expect(api).toContain('{ items: [], total: 0')
  })
})
