/**
 * apex 裸域残留守卫（fixall 2026-12-23 00:17，#844）。
 *
 * canonical 规范域名为 www.58q8.com，apex 已 301 跳 www。站内示例/模板/
 * security.txt 里写 apex 会让用户复制到多一跳的地址（curl 示例经 301 后
 * 方法与请求体还可能被降级），与 #1110 扩展、#1106 health-probe 同口径。
 * 本守卫扫描 src 与 public 的文本文件，禁止再出现 apex 字面量；
 * 测试夹具里刻意构造的 apex 输入不在扫描范围内。
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// URL 解析判 hostname 而非子串/正则匹配（CodeQL
// js/incomplete-url-substring-sanitization #353/#357）：提取文本中的
// URL 后用 URL 解析，hostname 恰为 apex 才算残留。
const URL_RE = /https?:\/\/[^\s"'`)<]+/g
function hasApexUrl(text: string): boolean {
  for (const m of text.matchAll(URL_RE)) {
    try {
      if (new URL(m[0]).hostname === '58q8.com') return true
    } catch {
      // 非法 URL 片段不是可复制的裸域地址，跳过
    }
  }
  return false
}
const TEXT_EXT = /\.(ts|tsx|js|jsx|mjs|json|txt|md|xml|webmanifest)$/

function scan(dir: string, offenders: string[], counter: { files: number }) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) scan(p, offenders, counter)
    else if (TEXT_EXT.test(entry.name)) {
      counter.files += 1
      if (hasApexUrl(readFileSync(p, 'utf8'))) offenders.push(p)
    }
  }
}

describe('apex 裸域残留守卫', () => {
  it('src 与 public 不再出现 https://58q8.com（规范域名 www）', () => {
    const offenders: string[] = []
    const counter = { files: 0 }
    scan(join(__dirname, '..', 'src'), offenders, counter)
    scan(join(__dirname, '..', 'public'), offenders, counter)
    // 锚点：确实扫到了文件，防目录改名后 0 扫描静默绿
    expect(counter.files).toBeGreaterThan(100)
    expect(offenders).toEqual([])
  })
})
