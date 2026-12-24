/**
 * fixall 2026-12-22 06:47 守卫：平替详情页 sitemap 精选种子。
 *
 * 线上旧部署 sitemap 在册 5 条 /similar/{domain}（P0 平替词簇长尾页），
 * main 重写后只剩枢纽 /similar，种子丢失。本守卫钉住：种子清单与线上
 * 已提交口径一致、similarEntries 去重/非法域名过滤/origin 归一，
 * 且 sitemap.ts 必须接线（防纯函数写好却没人调用）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { SIMILAR_SEED_DOMAINS, similarEntries } from '../src/lib/seo/sitemap-entries'

const base = 'https://navhub.example.com'
const HERE = dirname(fileURLToPath(import.meta.url))

describe('similarEntries（平替详情页精选种子）', () => {
  it('默认种子与线上已提交口径一致，输出绝对 URL', () => {
    expect([...SIMILAR_SEED_DOMAINS]).toEqual([
      'cursor.com',
      'midjourney.com',
      'notion.so',
      'chatgpt.com',
      'deepseek.com',
    ])
    const entries = similarEntries(base + '/')
    expect(entries.map((e) => e.url)).toEqual(
      SIMILAR_SEED_DOMAINS.map((d) => `${base}/similar/${d}`),
    )
  })

  it('去重、大小写归一，非法域名（scheme/路径/端口/空白）跳过', () => {
    const entries = similarEntries(base, [
      'Cursor.com',
      'cursor.com',
      'https://evil.example.com',
      'a.com/path',
      'a.com:8080',
      'not a domain',
      '',
      'sub.example.co.uk',
    ])
    expect(entries.map((e) => e.url)).toEqual([
      `${base}/similar/cursor.com`,
      `${base}/similar/sub.example.co.uk`,
    ])
  })

  it('sitemap-server.ts 已接线 similarEntries（防写好不用）', () => {
    const candidates = [
      resolve(HERE, '..', 'src/lib/seo/sitemap-server.ts'),
      resolve(HERE, '..', '..', 'web-overlay', 'src/lib/seo/sitemap-server.ts'),
    ]
    const hit = candidates.find((q) => q.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(q))
    if (!hit) throw new Error('无法定位 sitemap-server.ts')
    const text = readFileSync(hit, 'utf8')
    expect(text).toContain('...similarEntries(origin)')
  })
})
