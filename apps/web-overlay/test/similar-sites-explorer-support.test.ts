import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { safeHostname, similarityTone } from '../src/components/similar-sites-explorer-support'

/**
 * similar-sites-explorer ratchet 真提取守卫（2026-12-25 01:28 维护轮，#844）：
 * 反馈/置顶存储与配色 helper 移入 support 模块后行为不变；主文件只经
 * support import 取用，不再内嵌定义（防提取回退把行数涨回基线以上）。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))
const MAIN = path.resolve(HERE, '..', 'src', 'components', 'similar-sites-explorer.tsx')

describe('similarityTone', () => {
  it('按 80/60/40 阈值分档', () => {
    expect(similarityTone(80).label).toBe('极高相似')
    expect(similarityTone(79).label).toBe('高度相关')
    expect(similarityTone(60).label).toBe('高度相关')
    expect(similarityTone(40).label).toBe('相关延伸')
    expect(similarityTone(39).label).toBe('参考拓展')
    expect(similarityTone(0).bar).toBe('bg-muted-foreground')
  })
})

describe('safeHostname', () => {
  it('去 www 前缀，解析失败返回原串', () => {
    expect(safeHostname('https://www.example.com/path')).toBe('example.com')
    expect(safeHostname('https://sub.example.com')).toBe('sub.example.com')
    expect(safeHostname('not a url')).toBe('not a url')
  })
})

describe('提取接线', () => {
  it('主文件经 support import 取用且不再内嵌 helper 定义', () => {
    const src = fs.readFileSync(MAIN, 'utf8')
    expect(src).toContain("from '@/components/similar-sites-explorer-support'")
    expect(src).not.toContain('function readFeedbackMap')
    expect(src).not.toContain('function similarityTone')
    expect(src).not.toContain("from '@/lib/browser-storage'")
  })
})
