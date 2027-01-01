import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { marketplaceCatalogHref } from '../src/lib/plugins/marketplace-catalog'
import { categoryHref } from '../src/lib/seo/category-url'
import { siteDetailPath } from '../src/lib/seo/site-url'

// Next 的 alternates 按段覆盖。只看导出的 metadata 和 generateMetadata 的实际返回对象，
// 不把注释、后台表单的 canonical 变量、分享卡 url 或组件内的 return 当成声明。
const app = fileURLToPath(new URL('../src/app/', import.meta.url))
const files = readdirSync(app, { recursive: true, encoding: 'utf8' }).map(f => f.split('\\').join('/'))
const pages = files.filter(f => f.split('/').at(-1) === 'page.tsx')

function field(obj: ts.Expression | undefined, key: string) {
  if (!obj || !ts.isObjectLiteralExpression(obj)) return undefined
  for (const p of obj.properties) {
    if (ts.isShorthandPropertyAssignment(p) && p.name.text === key) return p.name
    if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) &&
      p.name.text === key) return p.initializer
  }
  return undefined
}

function metadata(file: string) {
  const src = ts.createSourceFile(file, readFileSync(join(app, file), 'utf8'), ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX)
  const results: ts.Expression[] = []
  function visit(node: ts.Node) {
    if (ts.isFunctionLike(node)) return
    if (ts.isReturnStatement(node) && node.expression) results.push(node.expression)
    else ts.forEachChild(node, visit)
  }
  for (const stmt of src.statements) {
    if (!ts.canHaveModifiers(stmt) || !ts.getModifiers(stmt)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue
    if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === 'generateMetadata' && stmt.body) visit(stmt.body)
    if (ts.isVariableStatement(stmt)) {
      for (const d of stmt.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && d.name.text === 'metadata' && d.initializer) results.push(d.initializer)
      }
    }
  }
  return results.map(result => {
    const alt = field(result, 'alternates')
    const robots = field(result, 'robots')
    const noindex = field(robots, 'index')?.kind === ts.SyntaxKind.FalseKeyword ||
      !!(robots && ts.isStringLiteral(robots) && robots.text.split(',').some(t => t.trim() === 'noindex'))
    return { alt, canonical: field(alt, 'canonical'), languages: field(alt, 'languages'), robots, noindex }
  })
}

const layouts = files.filter(f => f.split('/').at(-1) === 'layout.tsx')
const declarations = new Map([...pages, ...layouts].map(f => [f, metadata(f)] as const))
const noindexOnly = new Set(['ask', 'custom', 'import', 'offline', 'pack', 'videos/player',
  'marketplace/[slug]/preview', 'marketplace/import', 'marketplace/installed', 'marketplace/mine', 'marketplace/publish'])

describe('W1488 页面 alternates 与布局继承', () => {
  it('真实语言对逐项互指，单语页与父布局不注入入口页的语言链接', () => {
    const expected = { 'zh-CN': '/', en: '/en', 'x-default': '/' }
    const owners = new Set(['page.tsx', 'en/page.tsx'])
    for (const file of owners) expect(declarations.get(file)?.length, file).toBeGreaterThan(0)
    for (const [file, branches] of declarations) {
      for (const { languages } of branches) {
        expect(Boolean(languages), file).toBe(owners.has(file))
        if (!languages) continue
        expect(ts.isObjectLiteralExpression(languages) && languages.properties.length, file).toBe(3)
        for (const [lang, target] of Object.entries(expected)) {
          const href = field(languages, lang)
          expect(href && ts.isStringLiteralLike(href) && href.text, file + ': ' + lang).toBe(target)
        }
      }
    }
  })

  it.each(pages)('%s：逐个返回分支核对 canonical 或有效 noindex', file => {
    const parts = file.split('/').slice(0, -1)
    const route = parts.filter(p => !p.startsWith('(')).join('/')
    const own = declarations.get(file) ?? []
    if (noindexOnly.has(route) || ['admin', 'auth', 'favorites', 'me'].includes(parts[0])) {
      // 子段显式声明 robots 时会覆盖祖先，不能用上层 noindex 掩盖子页的 index:true。
      const parents = layouts.filter(f => file.startsWith(f.slice(0, -'layout.tsx'.length)))
        .sort((a, b) => b.length - a.length)
      const source = [file, ...parents].map(f => declarations.get(f) ?? [])
        .find(branches => branches.some(m => m.robots))
      expect(source?.every(m => m.noindex), file).toBe(true)
      return
    }
    // 只有 /compare 的页面本身不导出元数据。合集等子页不能借用父级 canonical 过关。
    const branches = route === 'compare' && !own.length ? declarations.get('compare/layout.tsx') ?? [] : own
    expect(branches.length, file).toBeGreaterThan(0)
    for (const { alt, canonical, noindex } of branches) {
      if (route === 'vm/[mode]') {
        expect(alt && ts.isPropertyAccessExpression(alt) && alt.name.text).toBe('alternates')
        continue
      }
      // 未找到视频的空壳没有内容 URL；有效视频仍必须输出 canonical。
      if (route === 'videos/v/[id]' && noindex && !alt) continue
      expect(canonical && canonical.kind !== ts.SyntaxKind.NullKeyword, file).toBe(true)
      if (canonical && ts.isStringLiteralLike(canonical)) expect(canonical.text, file).toBe('/' + route)
    }
  })

  it('动态详情用规范键，分页保留页码，不回指列表或英文首页', () => {
    const ref = { id: 'old-id', slug: 'a b' }
    expect(categoryHref(ref, 2)).toBe('/category/a%20b/p/2')
    expect(siteDetailPath(ref)).toBe('/site/a%20b')
    expect(siteDetailPath({ id: 'a/b' })).toBe('/site/a%2Fb')
    expect(marketplaceCatalogHref(2)).toBe('/marketplace/categories/all/2')
  })
})
