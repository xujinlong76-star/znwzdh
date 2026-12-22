import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { canonicalSimilarDomainParam } from '@/lib/similar-helpers'

/**
 * /similar/[domain] canonical 归一化守卫（#844，fixall 2026-12-22 11:17 周期）。
 *
 * 查询层已小写/去 www/去协议匹配，但 canonical 此前用原始参数，
 * 大小写、www、协议、尾斜杠变体同内容各自自指，重复页稀释
 * 平替长尾词权重。口径：域名型参数收敛为去 www 小写主机+路径键，
 * 名称型查询保持原样。
 */
describe('canonicalSimilarDomainParam', () => {
  it('域名变体收敛到同一键', () => {
    for (const variant of [
      'chatgpt.com',
      'ChatGPT.com',
      'www.chatgpt.com',
      'WWW.ChatGPT.COM',
      'https://chatgpt.com/',
      'https://www.chatgpt.com',
      'chatgpt.com.',
      'chatgpt.com/?utm_source=x',
    ]) {
      expect(canonicalSimilarDomainParam(variant)).toBe('chatgpt.com')
    }
  })

  it('带路径的域名键保留小写路径、去尾斜杠与文件后缀', () => {
    expect(canonicalSimilarDomainParam('https://www.Example.com/Tools/AI.html')).toBe(
      'example.com/tools/ai',
    )
    expect(canonicalSimilarDomainParam('example.com/zh/')).toBe('example.com')
  })

  it('名称型查询保持原样，空值返回空串', () => {
    expect(canonicalSimilarDomainParam('豆包')).toBe('豆包')
    expect(canonicalSimilarDomainParam('ChatGPT')).toBe('ChatGPT')
    expect(canonicalSimilarDomainParam('  ')).toBe('')
  })

  it('页面 canonical/JSON-LD/面包屑统一走归一化键', () => {
    const page = readFileSync(
      fileURLToPath(new URL('../src/app/similar/[domain]/page.tsx', import.meta.url)),
      'utf8',
    )
    expect(page.match(/canonicalSimilarDomainParam\(decoded\)/g)).toHaveLength(3)
    expect(page).not.toContain('/similar/${encodeURIComponent(decoded)}')
  })
})
