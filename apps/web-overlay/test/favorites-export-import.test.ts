import { describe, it, expect } from 'vitest'
import {
  exportFavoritesToHtml,
  exportFavoritesToMarkdown,
  parseUniversalBookmarks,
  generateBookmarkId,
  sanitizeBookmarkUrl,
  escapeHtml,
  decodeHtmlEntities,
} from '../src/lib/favorites-export-import'
import { parseNetscapeBookmarks } from '../src/lib/bookmarks-import'
import { buildLiveIndex, resolveFavorites } from '../src/lib/favorites-live-resolve'

describe('Universal Bookmarks Export & Import Engine', () => {
  const sampleFolders = [
    { id: 'f1', name: '开发工具' },
    { id: 'f2', name: '设计灵感' },
  ]

  const sampleFavorites = [
    {
      siteId: 'site-github',
      title: 'GitHub',
      href: 'https://github.com',
      description: '代码托管平台',
      folderId: 'f1',
      tags: ['git', 'code'],
      note: '常用工作平台',
      createdAt: 1700000000000,
    },
    {
      siteId: 'site-figma',
      title: 'Figma',
      href: 'https://figma.com',
      description: '在线协作设计工具',
      folderId: 'f2',
      tags: ['design'],
      createdAt: 1700000001000,
    },
    {
      siteId: 'site-google',
      title: 'Google',
      href: 'https://google.com',
      description: '全球搜索',
      folderId: null,
      createdAt: 1700000002000,
    },
  ]

  describe('HTML Export (Netscape Bookmark Format)', () => {
    it('应包含 Netscape HTML 标准头部与 DOCTYPE', () => {
      const html = exportFavoritesToHtml(sampleFavorites, sampleFolders)
      expect(html).toContain('<!DOCTYPE NETSCAPE-Bookmark-file-1>')
      expect(html).toContain('<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">')
      expect(html).toContain('<H1>Bookmarks</H1>')
    })

    it('应按文件夹组织 <H3> 节点并包含链接与描述', () => {
      const html = exportFavoritesToHtml(sampleFavorites, sampleFolders)
      expect(html).toContain('<H3 ADD_DATE=')
      expect(html).toContain('>开发工具</H3>')
      expect(html).toContain('>设计灵感</H3>')
      expect(html).toContain('<A HREF="https://github.com"')
      expect(html).toContain('>GitHub</A>')
      expect(html).toContain('<DD>代码托管平台 | [备注] 常用工作平台')
      expect(html).toContain('TAGS="git,code"')
    })

    it('应包含未分组书签', () => {
      const html = exportFavoritesToHtml(sampleFavorites, sampleFolders)
      expect(html).toContain('<A HREF="https://google.com"')
      expect(html).toContain('>Google</A>')
    })
  })

  describe('Markdown Export', () => {
    it('应生成结构化分级 Markdown', () => {
      const md = exportFavoritesToMarkdown(sampleFavorites, sampleFolders)
      expect(md).toContain('# NavSphere 收藏夹备份与导航清单')
      expect(md).toContain('## 📂 开发工具 (1)')
      expect(md).toContain('- [GitHub](https://github.com) - 代码托管平台 *(备注: 常用工作平台)* [#git #code]')
      expect(md).toContain('## 📂 设计灵感 (1)')
      expect(md).toContain('## 📌 未分组 (1)')
      expect(md).toContain('- [Google](https://google.com) - 全球搜索')
    })
  })

  describe('URL Sanitization', () => {
    it('应剥离跟踪参数并保留有效协议', () => {
      const dirty = 'https://github.com/trending?utm_source=twitter&utm_medium=social&ref=123&foo=bar'
      const clean = sanitizeBookmarkUrl(dirty)
      expect(clean).toBe('https://github.com/trending?foo=bar')
    })

    it('应过滤非 http/https 协议', () => {
      expect(sanitizeBookmarkUrl('javascript:alert(1)')).toBe('')
      expect(sanitizeBookmarkUrl('data:text/html,bad')).toBe('')
    })
  })

  describe('Universal Parser', () => {
    it('应正确解析 Netscape HTML 书签并提取文件夹', () => {
      const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
  <DT><H3>前端开发</H3>
  <DL><p>
    <DT><A HREF="https://react.dev" TAGS="react,frontend">React 官方文档</A>
    <DT><A HREF="https://vuejs.org">Vue.js</A>
  </DL><p>
  <DT><A HREF="https://developer.mozilla.org">MDN Web Docs</A>
</DL><p>`

      const result = parseUniversalBookmarks(html)
      expect(result.ok).toBe(true)
      expect(result.format).toBe('html')
      expect(result.items.length).toBe(3)
      expect(result.detectedFolders).toContain('前端开发')
      expect(result.items[0].href).toBe('https://react.dev/')
      expect(result.items[0].folderName).toBe('前端开发')
      expect(result.items[0].tags).toEqual(['react', 'frontend'])
    })

    it('Netscape 嵌套文件夹关闭后应回退父级，根级条目不归入子文件夹', () => {
      const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
  <DT><H3>工作</H3>
  <DL><p>
    <DT><A HREF="https://a.example.com">甲站</A>
    <DT><H3>子项目</H3>
    <DL><p>
      <DT><A HREF="https://b.example.com">乙站</A>
    </DL><p>
    <DT><A HREF="https://c.example.com">丙站</A>
  </DL><p>
  <DT><A HREF="https://d.example.com">丁站</A>
</DL><p>`
      const result = parseUniversalBookmarks(html)
      expect(result.ok).toBe(true)
      expect(result.items.map((i) => i.folderName)).toEqual([
        '工作',
        '子项目',
        '工作',
        undefined,
      ])
    })

    it('Netscape 单行压缩格式同样按标签顺序回退文件夹', () => {
      const html =
        '<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><DT><H3>甲夹</H3><DL>' +
        '<DT><A HREF="https://x.example.com">X站</A></DL>' +
        '<DT><A HREF="https://y.example.com">Y站</A></DL>'
      const result = parseUniversalBookmarks(html)
      expect(result.items.map((i) => i.folderName)).toEqual(['甲夹', undefined])
    })

    it('应正确解析 Markdown 格式书签并提取分类', () => {
      const md = `# 个人书签
## 📂 人工智能
- [ChatGPT](https://chat.openai.com) - OpenAI 对话助手
- [Claude](https://claude.ai) - Anthropic AI

## 工具
- [Vercel](https://vercel.com) - 云部署
`
      const result = parseUniversalBookmarks(md)
      expect(result.ok).toBe(true)
      expect(result.format).toBe('markdown')
      expect(result.items.length).toBe(3)
      expect(result.detectedFolders).toContain('人工智能')
      expect(result.detectedFolders).toContain('工具')
      expect(result.items[0].title).toBe('ChatGPT')
      expect(result.items[0].description).toBe('OpenAI 对话助手')
      expect(result.items[0].folderName).toBe('人工智能')
    })

    it('应正确解析 OneTab / 纯文本行格式', () => {
      const text = `https://nextjs.org | Next.js by Vercel
https://tailwindcss.com | Tailwind CSS
https://turbopack.org/`

      const result = parseUniversalBookmarks(text)
      expect(result.ok).toBe(true)
      expect(result.format).toBe('onetab')
      expect(result.items.length).toBe(3)
      expect(result.items[0].title).toBe('Next.js by Vercel')
      expect(result.items[0].href).toBe('https://nextjs.org/')
    })

    it('应正确生成确定性 ID', () => {
      const id1 = generateBookmarkId('https://github.com')
      const id2 = generateBookmarkId('https://github.com')
      const id3 = generateBookmarkId('https://google.com')
      expect(id1).toBe(id2)
      expect(id1).not.toBe(id3)
    })

    it('JSON 透传快捷链接字段：合法模板原样保留', () => {
      const json = JSON.stringify({
        version: 1,
        items: [
          {
            siteId: 'site-github',
            title: 'GitHub',
            href: 'https://github.com',
            quickPrefix: '!GH',
            templateUrl: 'https://github.com/search?q={q}',
          },
        ],
      })
      const result = parseUniversalBookmarks(json)
      expect(result.ok).toBe(true)
      expect(result.format).toBe('json')
      expect(result.items[0]).toMatchObject({
        siteId: 'site-github',
        quickPrefix: 'gh',
        templateUrl: 'https://github.com/search?q={q}',
      })
      expect(result.skippedCount).toBe(0)
    })

    it('JSON 里模板非法整条计入 skipped：javascript: / 缺 {q} 都不静默丢模板', () => {
      const json = JSON.stringify({
        version: 1,
        items: [
          { siteId: 'bad-js', title: '坏模板', href: 'https://js.example.com', quickPrefix: 'gh', templateUrl: 'javascript:alert({q})' },
          { siteId: 'bad-noq', title: '缺占位符', href: 'https://noq.example.com', quickPrefix: 'gh', templateUrl: 'https://github.com/search' },
          { siteId: 'good', title: '好模板', href: 'https://good.example.com', quickPrefix: 'gh', templateUrl: 'https://github.com/search?q={q}' },
        ],
      })
      const result = parseUniversalBookmarks(json)
      expect(result.ok).toBe(true)
      expect(result.items.map((i) => i.siteId)).toEqual(['good'])
      expect(result.skippedCount).toBe(2)
    })

    it('HTML / Markdown 导出不写模板字段（JSON 是唯一保真格式）', () => {
      const withQuicklink = [
        {
          siteId: 'site-github',
          title: 'GitHub',
          href: 'https://github.com',
          quickPrefix: 'gh',
          templateUrl: 'https://github.com/search?q={q}',
        },
      ]
      expect(exportFavoritesToHtml(withQuicklink)).not.toContain('{q}')
      expect(exportFavoritesToHtml(withQuicklink)).not.toContain('templateUrl')
      expect(exportFavoritesToMarkdown(withQuicklink)).not.toContain('{q}')
      expect(exportFavoritesToMarkdown(withQuicklink)).not.toContain('templateUrl')
    })

    it('B-3：单文件内同一链接出现两次——被丢的重复条进 droppedDuplicates，不再只剩一个数字', () => {
      const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
  <DT><H3>工作</H3>
  <DL><p>
    <DT><A HREF="https://dup.example.com/">第一条标题</A>
    <DT><A HREF="https://dup.example.com/">第二条标题</A>
    <DT><A HREF="https://other.example.com/">别的站</A>
  </DL><p>
</DL><p>`
      const result = parseUniversalBookmarks(html)
      expect(result.ok).toBe(true)
      expect(result.items).toHaveLength(2)
      expect(result.droppedDuplicates).toHaveLength(1)
      expect(result.droppedDuplicates![0]).toMatchObject({
        href: 'https://dup.example.com/',
        title: '第二条标题',
        folderName: '工作',
      })
      // 重复条不再计入 skipped：两处数字互不重叠，不双算
      expect(result.skippedCount).toBe(0)
    })

    it('B-3：Markdown / 纯文本的重复条同样进 droppedDuplicates', () => {
      const md = `# 书签
## 阅读
- [站 A](https://dup.example.com/)
- [站 A 换个标题](https://dup.example.com/)
- [站 B](https://b.example.com/)
`
      const mdResult = parseUniversalBookmarks(md)
      expect(mdResult.items).toHaveLength(2)
      expect(mdResult.droppedDuplicates).toHaveLength(1)
      expect(mdResult.droppedDuplicates![0]!.title).toBe('站 A 换个标题')
      expect(mdResult.skippedCount).toBe(0)

      // 纯文本格式 A（URL | 标题）重复：记入 droppedDuplicates，不进 skipped
      const textA = `https://dup.example.com/ | 第一标题
https://dup.example.com/ | 第二标题
https://b.example.com/ | 站 B`
      const textResult = parseUniversalBookmarks(textA)
      expect(textResult.items).toHaveLength(2)
      expect(textResult.droppedDuplicates).toHaveLength(1)
      expect(textResult.droppedDuplicates![0]!.title).toBe('第二标题')
      expect(textResult.skippedCount).toBe(0)

      // 纯文本格式 B（裸 URL）重复：同样进 droppedDuplicates
      const textB = `https://dup.example.com/ 第一标题
https://dup.example.com/ 第二标题`
      const textBResult = parseUniversalBookmarks(textB)
      expect(textBResult.items).toHaveLength(1)
      expect(textBResult.droppedDuplicates).toHaveLength(1)
      expect(textBResult.skippedCount).toBe(0)
    })

    it('B-3：JSON 分支重复条进 droppedDuplicates，标题/文件夹原样保留', () => {
      const json = JSON.stringify({
        version: 1,
        items: [
          { siteId: 'a1', title: '第一条', href: 'https://dup.example.com/', folderName: '工作' },
          { siteId: 'a2', title: '第二条', href: 'https://dup.example.com/', folderName: '阅读' },
          { siteId: 'b1', title: '站 B', href: 'https://b.example.com/' },
        ],
      })
      const result = parseUniversalBookmarks(json)
      expect(result.items).toHaveLength(2)
      expect(result.droppedDuplicates).toHaveLength(1)
      expect(result.droppedDuplicates![0]).toMatchObject({ title: '第二条', folderName: '阅读' })
      expect(result.skippedCount).toBe(0)
    })

    it('非阻塞 #5：JSON 模板非法不占去重槽位——非法条后的同链接有效条目仍能进来', () => {
      const json = JSON.stringify({
        version: 1,
        items: [
          { siteId: 'bad', title: '坏模板', href: 'https://same.example.com/', quickPrefix: 'gh', templateUrl: 'javascript:alert({q})' },
          { siteId: 'good', title: '好条目', href: 'https://same.example.com/' },
        ],
      })
      const result = parseUniversalBookmarks(json)
      expect(result.items.map((i) => i.siteId)).toEqual(['good'])
      expect(result.skippedCount).toBe(1)
      expect(result.droppedDuplicates ?? []).toHaveLength(0)
    })
  })
})

/**
 * 导出前 live 回填：收藏页 7 处导出（JSON/HTML/MD/批量×2/金库/插件清单）
 * 序列化前先 resolveFavorites；只把回填副本喂给序列化器，不写盘。
 * 旧 Remove.bg 快照（2026-12-01 停服）必须已是 Pixlr 链。
 */
describe('导出前 live 回填（resolveFavorites → 序列化）', () => {
  const folders = [{ id: 'f1', name: '开发工具' }]

  const PIXLR_ENTRY = {
    id: 'nav-6f5f8bed5bfb',
    title: 'Pixlr Remove BG',
    href: 'https://pixlr.com/remove-background',
    icon: 'https://pixlr.com/favicon.ico',
    description: '免费在线 AI 抠图去背景',
  }
  const LIVE_INDEX = buildLiveIndex([PIXLR_ENTRY])

  const oldRemoveBg = {
    siteId: 'nav-03b44480b539',
    title: 'Remove.bg',
    href: 'https://www.remove.bg',
    icon: 'https://remove.bg/favicon.ico',
    description: 'AI 一键抠图去背景',
    folderId: 'f1',
    tags: ['设计'],
    note: '抠图备用',
    createdAt: 1700000000000,
  }

  it('HTML 导出：已回填的旧 Remove.bg 写 Pixlr 链与新标题，不含旧链', () => {
    const html = exportFavoritesToHtml([...resolveFavorites([oldRemoveBg], LIVE_INDEX)], folders)
    expect(html).toContain('<A HREF="https://pixlr.com/remove-background"')
    expect(html).toContain('>Pixlr Remove BG</A>')
    expect(html).toContain('ICON="https://pixlr.com/favicon.ico"')
    expect(html).toContain('免费在线 AI 抠图去背景')
    expect(html).not.toContain('https://www.remove.bg')
    expect(html).not.toContain('https://remove.bg/favicon.ico')
  })

  it('Markdown 导出：同上，链接与标题均为 live 值，备注/标签保留', () => {
    const md = exportFavoritesToMarkdown([...resolveFavorites([oldRemoveBg], LIVE_INDEX)], folders)
    expect(md).toContain('- [Pixlr Remove BG](https://pixlr.com/remove-background)')
    expect(md).toContain('*(备注: 抠图备用)*')
    expect(md).toContain('[#设计]')
    expect(md).not.toContain('https://www.remove.bg')
  })

  it('索引为 null 时回退快照：导出仍含旧链（与改动前一致，文案另行注明）', () => {
    const html = exportFavoritesToHtml([...resolveFavorites([oldRemoveBg], null)], folders)
    expect(html).toContain('<A HREF="https://www.remove.bg"')
    expect(html).toContain('>Remove.bg</A>')
  })
  it('custom_site_* 自定义链接不回填：手输的旧 remove.bg 链接原样导出', () => {
    const custom = { ...oldRemoveBg, siteId: 'custom_site_1' }
    const html = exportFavoritesToHtml([...resolveFavorites([custom], LIVE_INDEX)], folders)
    expect(html).toContain('<A HREF="https://www.remove.bg"')
    expect(html).toContain('>Remove.bg</A>')
  })

  it('未命中 live 的条目原样导出，不静默删除', () => {
    const gone = {
      siteId: 'nav-gone',
      title: '已下架站',
      href: 'https://gone.example.com/',
      createdAt: 1700000000000,
    }
    const html = exportFavoritesToHtml([...resolveFavorites([gone], LIVE_INDEX)], folders)
    expect(html).toContain('<A HREF="https://gone.example.com/"')
  })
})

/**
 * 别名归一（W8 §4 测试 6/7/8，05:22 轮 W7）。
 * 解析层：旧 href 指纹命中 MOVED_SITE_ALIASES 时 siteId 归一为新条目 id，
 * href 保持原文件值（不改写成 Pixlr 链）；批内去重键仍用原始指纹。
 */
describe('别名归一：旧 remove.bg 链接 siteId 归一为 Pixlr（W8 §4 6/7/8）', () => {
  const PIXLR_ID = 'nav-6f5f8bed5bfb'
  const PIXLR_HREF = 'https://pixlr.com/remove-background'

  it('6-HTML：旧 remove.bg 链接 → siteId 归一，href 保持原文件值', () => {
    const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
  <DT><A HREF="https://remove.bg">Remove.bg</A>
</DL><p>`
    const result = parseUniversalBookmarks(html)
    expect(result.ok).toBe(true)
    expect(result.format).toBe('html')
    expect(result.items).toHaveLength(1)
    expect(result.items[0]).toMatchObject({ siteId: PIXLR_ID, href: 'https://remove.bg/' })
    expect(result.items[0]!.href).not.toBe(PIXLR_HREF)
  })

  it('6-HTML 尾斜杠/www 变体：https://remove.bg/ 与 https://www.remove.bg 同样命中', () => {
    // 注：两变体指纹相同（指纹去 www/尾斜杠），同文件只留一条是批内去重行为，
    // 故分开解析，各自断言归一命中。
    const slashHtml = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
  <DT><A HREF="https://remove.bg/">Remove.bg 尾斜杠</A>
</DL><p>`
    const slashResult = parseUniversalBookmarks(slashHtml)
    expect(slashResult.ok).toBe(true)
    expect(slashResult.items).toHaveLength(1)
    expect(slashResult.items[0]).toMatchObject({ siteId: PIXLR_ID, href: 'https://remove.bg/' })
    expect(slashResult.items[0]!.href).not.toBe(PIXLR_HREF)

    const wwwHtml = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
  <DT><A HREF="https://www.remove.bg">Remove.bg www</A>
</DL><p>`
    const wwwResult = parseUniversalBookmarks(wwwHtml)
    expect(wwwResult.ok).toBe(true)
    expect(wwwResult.items).toHaveLength(1)
    expect(wwwResult.items[0]).toMatchObject({ siteId: PIXLR_ID, href: 'https://www.remove.bg/' })
    expect(wwwResult.items[0]!.href).not.toBe(PIXLR_HREF)
  })

  it('6-Markdown：旧 remove.bg 链接 → siteId 归一，href 保持原文件值', () => {
    const md = `# 书签
## 设计
- [Remove.bg](https://remove.bg) - AI 一键抠图
`
    const result = parseUniversalBookmarks(md)
    expect(result.ok).toBe(true)
    expect(result.format).toBe('markdown')
    expect(result.items).toHaveLength(1)
    expect(result.items[0]).toMatchObject({ siteId: PIXLR_ID, href: 'https://remove.bg/' })
    expect(result.items[0]!.href).not.toBe(PIXLR_HREF)
  })

  it('6-JSON：旧 remove.bg 链接 → siteId 归一，href 保持原文件值', () => {
    const json = JSON.stringify({
      version: 1,
      items: [{ siteId: 'bm-1a2b3c4d-10', title: 'Remove.bg', href: 'https://remove.bg' }],
    })
    const result = parseUniversalBookmarks(json)
    expect(result.ok).toBe(true)
    expect(result.format).toBe('json')
    expect(result.items).toHaveLength(1)
    expect(result.items[0]).toMatchObject({ siteId: PIXLR_ID, href: 'https://remove.bg/' })
    expect(result.items[0]!.href).not.toBe(PIXLR_HREF)
  })

  it('6-OneTab：URL | 标题与裸 URL 两种写法都归一，href 保持原文件值', () => {
    const textA = 'https://remove.bg | Remove.bg'
    const resultA = parseUniversalBookmarks(textA)
    expect(resultA.ok).toBe(true)
    expect(resultA.format).toBe('onetab')
    expect(resultA.items).toHaveLength(1)
    expect(resultA.items[0]).toMatchObject({ siteId: PIXLR_ID, href: 'https://remove.bg/' })

    const textB = 'https://remove.bg'
    const resultB = parseUniversalBookmarks(textB)
    expect(resultB.ok).toBe(true)
    expect(resultB.format).toBe('onetab')
    expect(resultB.items).toHaveLength(1)
    expect(resultB.items[0]).toMatchObject({ siteId: PIXLR_ID, href: 'https://remove.bg/' })
  })

  it('7-JSON：文件自带旧导航 siteId（非 bm-*）同样被指纹归一覆盖，不信任文件 siteId', () => {
    const json = JSON.stringify({
      version: 1,
      items: [
        {
          siteId: 'nav-000000000001',
          title: 'Remove.bg',
          href: 'https://remove.bg',
          description: '旧备份里的已下线导航 id',
        },
      ],
    })
    const result = parseUniversalBookmarks(json)
    expect(result.ok).toBe(true)
    expect(result.items).toHaveLength(1)
    expect(result.items[0]!.siteId).toBe(PIXLR_ID)
    expect(result.items[0]!.siteId).not.toBe('nav-000000000001')
    expect(result.items[0]!.href).toBe('https://remove.bg/')
  })

  it('7-JSON custom_site_ 豁免：用户手输自定义收藏的 remove.bg 链接不归一进导航 id', () => {
    const json = JSON.stringify({
      version: 1,
      items: [
        {
          siteId: 'custom_site_1700000000000_ab12',
          title: '我自己的抠图',
          href: 'https://remove.bg',
        },
      ],
    })
    const result = parseUniversalBookmarks(json)
    expect(result.ok).toBe(true)
    expect(result.items).toHaveLength(1)
    expect(result.items[0]!.siteId).toBe('custom_site_1700000000000_ab12')
    expect(result.items[0]!.href).toBe('https://remove.bg/')
  })

  it('8-非别名链接不受影响：四格式 siteId 仍为 generateBookmarkId(href)', () => {
    const href = 'https://example.com/'
    const expected = generateBookmarkId(href)

    const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
  <DT><A HREF="https://example.com/">Example</A>
</DL><p>`
    const htmlResult = parseUniversalBookmarks(html)
    expect(htmlResult.items[0]!.siteId).toBe(expected)

    const md = `# 书签
- [Example](https://example.com/)
`
    const mdResult = parseUniversalBookmarks(md)
    expect(mdResult.items[0]!.siteId).toBe(expected)

    const json = JSON.stringify({
      version: 1,
      items: [{ title: 'Example', href: 'https://example.com/' }],
    })
    const jsonResult = parseUniversalBookmarks(json)
    expect(jsonResult.items[0]!.siteId).toBe(expected)

    const textResult = parseUniversalBookmarks('https://example.com/ | Example')
    expect(textResult.items[0]!.siteId).toBe(expected)
  })

  it('escapeHtml 转义导出文件注入面（合集书签导出复用同一口径）', () => {
    expect(escapeHtml('</A><script>alert(1)</script>')).toBe(
      '&lt;/A&gt;&lt;script&gt;alert(1)&lt;/script&gt;',
    )
    expect(escapeHtml('a"b\'c&d')).toBe('a&quot;b&#039;c&amp;d')
    expect(escapeHtml('')).toBe('')
  })
})

describe('HTML 实体解码：导出→导入往返不损坏（#844 维护轮）', () => {
  it('decodeHtmlEntities 单遍解码，不双重解码', () => {
    expect(decodeHtmlEntities('a&amp;b&#039;c&quot;d')).toBe('a&b\'c"d')
    expect(decodeHtmlEntities('&amp;lt;script&amp;gt;')).toBe('&lt;script&gt;')
    expect(decodeHtmlEntities('')).toBe('')
  })

  it('多参数 URL 经自家 HTML 导出→通用导入往返不变', () => {
    const html = exportFavoritesToHtml(
      [{ siteId: 's1', title: "Tom & Jerry's", href: 'https://example.com/search?q=a&page=2', tags: ['a&b'], folderId: 'f1' }],
      [{ id: 'f1', name: 'R&D' }],
    )
    const result = parseUniversalBookmarks(html)
    expect(result.ok).toBe(true)
    expect(result.items).toHaveLength(1)
    expect(result.items[0]!.href).toBe('https://example.com/search?q=a&page=2')
    expect(result.items[0]!.title).toBe("Tom & Jerry's")
    expect(result.items[0]!.folderName).toBe('R&D')
    expect(result.items[0]!.tags).toEqual(['a&b'])
  })

  it('浏览器原生 bookmarks.html 的 &amp; href 经 Netscape 解析还原', () => {
    const html = '<DL><p><DT><A HREF="https://example.com/search?q=a&amp;page=2">Tom &amp; Jerry&#039;s</A></DL><p>'
    const { items } = parseNetscapeBookmarks(html)
    expect(items).toHaveLength(1)
    expect(items[0]!.href).toBe('https://example.com/search?q=a&page=2')
    expect(items[0]!.title).toBe("Tom & Jerry's")
  })

  it('实体编码的 javascript: 锚点解码后仍被协议校验拦下', () => {
    const html = '<DL><p><DT><A HREF="javascript:alert(1)">x</A><DT><A HREF="https://example.com/?a=1&amp;b=2">ok</A></DL><p>'
    const result = parseUniversalBookmarks(html)
    expect(result.items.map((i) => i.href)).toEqual(['https://example.com/?a=1&b=2'])
  })
})
