import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import {
  auditVideoSeoReadiness,
  enrichVideoItemSeo,
  generateVideoObjectSchema,
  generateVideoRssFeed,
  generateVideoSitemapXml,
} from '../src/lib/video-seo'
import type { NavigationSubItem } from '../src/types/navigation'

/**
 * 视频 sitemap / 结构化数据诚实性守卫（#844，fixall 2026-12-17 22:17 周期）：
 * - 显式 indexable=false 不被 enrich 抹掉，详情页 noindex 与 sitemap/RSS/audit 同口径；
 * - qualityScore 是内部启发式分，不冒充 video:rating 用户评分；
 * - family_friendly / isFamilyFriendly 无来源字段，不硬编码；
 * - 详情页 JSON-LD 不回退假域名 nav.example.com。
 */

function makeItem(overrides: Partial<NavigationSubItem> = {}): NavigationSubItem {
  return {
    id: 'vid_honesty_01',
    title: '诚实性守卫样本视频',
    href: 'https://www.bilibili.com/video/BV1honesty',
    description: '用于验证 sitemap 与结构化数据不编造评分与收录状态的样本。',
    icon: 'https://i0.hdslb.com/bfs/archive/sample.jpg',
    enabled: true,
    videoConfig: {
      type: 'bilibili',
      bvid: 'BV1honesty',
      author: '样本作者',
      durationSec: 600,
      publishedAt: '2026-03-01T12:00:00.000Z',
      qualityScore: 92,
      healthStatus: 'healthy',
      stats: { views: 1000 },
    },
    ...overrides,
  }
}

function readSource(rel: string) {
  const src = readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8')
  return ts.createSourceFile(rel, src, ts.ScriptTarget.Latest, true)
}

function bodyOf(file: ts.SourceFile, name: string) {
  const body = file.statements.filter(ts.isFunctionDeclaration).find((fn) => fn.name?.text === name)?.body
  if (!body) throw new Error(`${file.fileName} 缺少 ${name} 函数体`)
  return body
}

function expect503(branch: ts.Statement | undefined) {
  if (!branch) throw new Error('缺少 origin 不可用时的降级分支')
  const ret = ts.isBlock(branch) ? branch.statements.at(-1) : branch
  if (!ret || !ts.isReturnStatement(ret)) throw new Error('origin 不可用时必须返回响应')
  expect(ret.getText()).toMatch(/return\s+new\s+Response\([\s\S]*\bstatus\s*:\s*503\b/)
}

describe('视频 sitemap 诚实性', () => {
  it('enrich 不覆写显式 indexable=false', () => {
    const item = makeItem()
    item.videoConfig = { ...item.videoConfig!, indexable: false }
    expect(enrichVideoItemSeo(item, '分类').videoConfig?.indexable).toBe(false)
    expect(enrichVideoItemSeo(makeItem(), '分类').videoConfig?.indexable).toBe(true)
  })

  it('indexable=false 的视频不进 sitemap / RSS，audit 不计为可索引', () => {
    const hidden = makeItem({ id: 'vid_hidden_02' })
    hidden.videoConfig = { ...hidden.videoConfig!, indexable: false }
    const visible = enrichVideoItemSeo(makeItem(), '分类')
    const hiddenEnriched = enrichVideoItemSeo(hidden, '分类')

    const xml = generateVideoSitemapXml([visible, hiddenEnriched], 'https://www.58q8.com')
    expect(xml).toContain('/videos/v/vid_honesty_01')
    expect(xml).not.toContain('vid_hidden_02')

    const feed = generateVideoRssFeed([visible, hiddenEnriched], 'https://www.58q8.com')
    expect(feed).toContain('/videos/v/vid_honesty_01')
    expect(feed).not.toContain('vid_hidden_02')

    const audit = auditVideoSeoReadiness([visible, hiddenEnriched])
    expect(audit.totalVideos).toBe(2)
    expect(audit.indexableVideos).toBe(1)
    expect(audit.excludedBrokenOrDisabled).toBe(1)
  })

  it('sitemap 不输出假 rating 与硬编码 family_friendly', () => {
    const xml = generateVideoSitemapXml(
      [enrichVideoItemSeo(makeItem(), '分类')],
      'https://www.58q8.com',
    )
    expect(xml).not.toContain('<video:rating>')
    expect(xml).not.toContain('<video:family_friendly>')
    // 真实字段仍输出
    expect(xml).toContain('<video:view_count>1000</video:view_count>')
    expect(xml).toContain('<video:duration>600</video:duration>')
  })

  it('VideoObject 不硬编码 isFamilyFriendly', () => {
    const schema = generateVideoObjectSchema(makeItem(), 'https://www.58q8.com')
    expect(schema).not.toHaveProperty('isFamilyFriendly')
    expect(schema.url).toBe('https://www.58q8.com/videos/v/vid_honesty_01')
  })

  it('详情页 JSON-LD 不回退假域名', () => {
    const src = readFileSync(
      new URL('../src/app/videos/v/[id]/page.tsx', import.meta.url),
      'utf8',
    )
    expect(src).not.toContain('nav.example.com')
    expect(src).toContain('configuredSiteOrigin()')
  })

  it.each(['sitemap.xml', 'sitemap/[shard]', 'feed.xml'])('%s：GET 的 siteUrl 只取一次配置，禁止请求头兜底', (route) => {
    const file = readSource(`app/videos/${route}/route.ts`)
    const get = bodyOf(file, 'GET')
    // 分开数声明、写入和调用，再校验写入的右值就是该调用，排除注释、孤立调用及二次覆盖。
    const declarations: ts.VariableDeclaration[] = []
    const writes: ts.Expression[] = []
    const calls: ts.CallExpression[] = []
    function visit(node: ts.Node) {
      if (ts.isVariableDeclaration(node) && node.name.getText() === 'siteUrl') {
        declarations.push(node)
        if (node.initializer) writes.push(node.initializer)
      }
      if (ts.isBinaryExpression(node) && node.left.getText() === 'siteUrl' &&
          node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
        expect(node.operatorToken.kind).toBe(ts.SyntaxKind.EqualsToken)
        writes.push(node.right)
      }
      if (ts.isCallExpression(node) && node.expression.getText() === 'configuredSiteOrigin') calls.push(node)
      if (ts.isIdentifier(node)) expect(node.text).not.toBe('siteOrigin')
      node.forEachChild(visit)
    }
    visit(file)
    expect(declarations).toHaveLength(1)
    expect(writes).toHaveLength(1)
    expect(calls).toHaveLength(1)
    expect(calls[0].arguments).toHaveLength(0)
    expect(writes[0]).toBe(calls[0])
    const declaration = declarations[0]
    expect(declaration.parent.flags & (ts.NodeFlags.Const | ts.NodeFlags.Let)).not.toBe(0)
    expect(declaration.parent.parent.parent).toBe(get)

    // index / 子片当前为 const 直赋；feed 分开声明，解析抛错必须由包住赋值的 try 回 503。
    if (route === 'feed.xml' || !declaration.initializer) {
      const guarded = get.statements.filter(ts.isTryStatement)
        .find((stmt) => stmt.tryBlock.statements.includes(calls[0].parent.parent as ts.Statement))
      expect503(guarded?.catchClause?.block)
    }
    const missing = get.statements.filter(ts.isIfStatement).find((stmt) => stmt.expression.getText() === '!siteUrl')
    expect503(missing?.thenStatement)
  })

  it('空目录在生成层抛错，不能缓存空版 sitemap 或 feed', () => {
    const feed = bodyOf(readSource('app/videos/feed.xml/route.ts'), 'buildVideoFeedXml')
    const sitemap = bodyOf(readSource('lib/video-sitemap-server.ts'), 'loadEnrichedVideoItems')
    function emptyGuard(body: ts.Block) {
      const guard = body.statements.filter(ts.isIfStatement).find((stmt) => /^items\.length\s*===\s*0$/.test(stmt.expression.getText()))
      if (!guard) throw new Error(`${body.getSourceFile().fileName} 缺少空目录守卫`)
      const branch = guard.thenStatement
      const first = ts.isBlock(branch) ? branch.statements[0] : branch
      if (!first || !ts.isThrowStatement(first)) throw new Error('空目录必须抛错')
      return first.expression.getText()
    }
    expect(emptyGuard(feed)).toMatch(/^feedBuildError\(\s*['"]video catalog empty['"]\s*,\s*['"]empty_catalog['"]\s*\)$/)
    expect(emptyGuard(sitemap)).toMatch(/^new Error\(\s*['"]video catalog empty['"]\s*\)$/)
  })
})
