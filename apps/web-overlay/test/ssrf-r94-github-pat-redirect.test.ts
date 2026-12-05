/**
 * R94 回归（2026-12-05）：7 处 GitHub PAT 承载的 fetch 必须 redirect:'manual'。
 *
 * 背景：首跳 host 写死 api.github.com，但 undici 默认跟随最多 20 跳；跨源
 * 302 时 Authorization: Bearer <PAT> 是否被剥离，静态无法确认、须运行时
 * 验证（待验证子项，见修复笔记）。不跟随即无泄漏面：302 一律走既有失败
 * 路径（建 Issue/列表 500、详情 404、helper 抛错由 PATCH 兜底 500）。
 *
 * 路由处理器串着会话/管理员鉴权副作用，按仓库惯例
 * （ssrf-hub-proxy-guard.test.ts）只钉源码级调用关系。
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const OVERLAY = resolve(HERE, '..')

/** 去注释：负向断言不能被注释里的旧写法「匹配上」 */
function codeOnly(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

const SUBMISSIONS_ROUTE = codeOnly(
  readFileSync(resolve(OVERLAY, 'src/app/api/submissions/route.ts'), 'utf8'),
)
const NUMBER_ROUTE = codeOnly(
  readFileSync(resolve(OVERLAY, 'src/app/api/submissions/[number]/route.ts'), 'utf8'),
)

afterAll(() => {
  vi.resetModules()
})

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1
}

/** GitHub API fetch 调用点：fetch( 与模板字面量之间可能隔着换行+缩进 */
const GITHUB_FETCH_RE = /fetch\(\s*`\$\{GITHUB_API\}\/repos\//g

function countGithubFetches(source: string): number {
  return source.match(GITHUB_FETCH_RE)?.length ?? 0
}

describe('R94：7 处 GitHub PAT fetch 全部 redirect manual', () => {
  it('submissions/route.ts：建 Issue（POST）与列表（GET）共 2 处', () => {
    // 两处都是 fetch(`${GITHUB_API}/repos/...` 形态（换行+缩进也算）
    expect(countGithubFetches(SUBMISSIONS_ROUTE)).toBe(2)
    expect(count(SUBMISSIONS_ROUTE, "redirect: 'manual'")).toBe(2)
  })

  it('[number]/route.ts：详情 GET、helper GET、改标签 PATCH、评论 POST、关 Issue PATCH 共 5 处', () => {
    expect(countGithubFetches(NUMBER_ROUTE)).toBe(5)
    expect(count(NUMBER_ROUTE, "redirect: 'manual'")).toBe(5)
  })

  it('两文件合计 7 处，且每处 fetch 都带 redirect manual（无遗漏）', () => {
    const totalFetch = countGithubFetches(SUBMISSIONS_ROUTE) + countGithubFetches(NUMBER_ROUTE)
    const totalManual = count(SUBMISSIONS_ROUTE, "redirect: 'manual'")
      + count(NUMBER_ROUTE, "redirect: 'manual'")
    expect(totalFetch).toBe(7)
    expect(totalManual).toBe(7)
    expect(totalManual).toBe(totalFetch)
  })

  it('修复没动首跳目标与凭据头：仍钉死 api.github.com、仍带 PAT', () => {
    for (const src of [SUBMISSIONS_ROUTE, NUMBER_ROUTE]) {
      expect(src).toContain("const GITHUB_API = 'https://api.github.com'")
      expect(src).toContain("'Authorization': `Bearer ${GITHUB_PAT}`")
    }
  })
})
