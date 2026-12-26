import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 页面层 origin 抛错守卫（#844 / PR #1679 返修扩面）。
 * configuredSiteOrigin() 在生产 NAVHUB_SITE_URL 非公网时抛错
 * （fail-loud，sitemap/feed 靠它收敛 503，见 #1672）。但页面/
 * 组件层（根布局 generateMetadata、首页、分类/标签/视频等各页
 * JSON-LD、面包屑共用组件）裸调抛错 = 该页 500，与各处「缺
 * origin 降级不输出 canonical/OG/JSON-LD」承诺矛盾。页面层必须
 * 用 tryConfiguredSiteOrigin()（捕获回 null 走既有降级）。
 *
 * 扫描面：apps/web-overlay/src/app + src/components 全部
 * .ts/.tsx，匹配前剥注释（注释提及裸调名不误报），
 * tryConfiguredSiteOrigin( 不误报。
 * 白名单（逐项理由）：
 * - **\/route.ts：route handler 面（sitemap/feed/robots/llms/api
 *   等），503 纪律要求 fail-loud，继续裸调并自行收敛；
 * - src/lib/seo/origin.ts 定义处与测试文件本身不在扫描面内。
 * 白名单外新增裸调必须让本守卫变红。
 */

/** 剥块注释与行注释，保留字符串字面量（避免 https:// 误剥）。 */
function stripComments(src: string): string {
  let out = ''
  let i = 0
  while (i < src.length) {
    const c = src[i]
    const next = src[i + 1]
    if (c === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2)
      const stop = end === -1 ? src.length : end + 2
      // 保留换行以维持行号
      out += src.slice(i, stop).replace(/[^\n]/g, ' ')
      i = stop
    } else if (c === '/' && next === '/') {
      const end = src.indexOf('\n', i + 2)
      const stop = end === -1 ? src.length : end
      out += ' '.repeat(stop - i)
      i = stop
    } else if (c === "'" || c === '"' || c === '`') {
      let j = i + 1
      while (j < src.length) {
        if (src[j] === '\\') j += 2
        else if (src[j] === c) {
          j += 1
          break
        } else j += 1
      }
      out += src.slice(i, j)
      i = j
    } else {
      out += c
      i += 1
    }
  }
  return out
}

const BARE_CALL = /(?<!try)(?<![\w$])configuredSiteOrigin\s*\(/g

function collectFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectFiles(full))
    else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(full)
  }
  return out
}

describe('页面层 origin 抛错收敛', () => {
  it('src/app + src/components 页面层零裸调 configuredSiteOrigin（route.ts 白名单除外）', () => {
    const overlay = join(process.cwd(), 'apps/web-overlay')
    const roots = [join(overlay, 'src/app'), join(overlay, 'src/components')]
    const offenders: string[] = []
    for (const root of roots) {
      for (const file of collectFiles(root)) {
        // 白名单：route handler（503 纪律面，fail-loud 不动）
        if (file.endsWith('/route.ts') || file.endsWith('\\route.ts')) continue
        const stripped = stripComments(readFileSync(file, 'utf8'))
        for (const match of stripped.matchAll(BARE_CALL)) {
          const line = stripped.slice(0, match.index).split('\n').length
          offenders.push(`${relative(overlay, file)}:${line}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('lib/seo/metadata.ts 用 tryConfiguredSiteOrigin 且不裸调', () => {
    const src = stripComments(
      readFileSync(
        join(process.cwd(), 'apps/web-overlay/src/lib/seo/metadata.ts'),
        'utf8',
      ),
    )
    expect(src).toContain('tryConfiguredSiteOrigin()')
    expect(src).not.toMatch(/(?<!try)(?<![\w$])configuredSiteOrigin\s*\(/)
  })

  it('origin.ts 安全版捕获抛错回 null、日志去重且不打印 env 原值', () => {
    const src = readFileSync(
      join(process.cwd(), 'apps/web-overlay/src/lib/seo/origin.ts'),
      'utf8',
    )
    const fn = src.slice(src.indexOf('export function tryConfiguredSiteOrigin'))
    expect(fn).toContain('try {')
    expect(fn).toContain('return configuredSiteOrigin()')
    expect(fn).toContain('return null')
    expect(fn).not.toContain('process.env.NAVHUB_SITE_URL')
    // 模块级去重：进程内只记一次，防根布局参与每条路由刷屏
    expect(src).toContain('let tryOriginFailureLogged')
    expect(fn).toContain('tryOriginFailureLogged = true')
  })
})
