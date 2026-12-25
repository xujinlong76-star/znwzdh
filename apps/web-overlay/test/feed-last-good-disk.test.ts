import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { feedLastGood } from '../src/lib/seo/feed-last-good'
import { loadFeedLastGood, persistFeedLastGood } from '../src/lib/seo/feed-last-good-disk'

/**
 * feed last-good 落盘单测（2026-12-26 P1b，5389 §4 disk 子例）。
 * 目录经 env 注入 tmp 隔离目录；每例用独立 origin 防内存单例串扰。
 */

const XML = '<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel /></rss>\n'
let dir: string
let seq = 0

function freshOrigin(): string {
  seq += 1
  return `https://feed-disk-${seq}.example`
}

function fileFor(origin: string): string {
  return join(dir, createHash('sha256').update(origin).digest('hex') + '.json')
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'feed-last-good-disk-test-'))
  process.env.NAVHUB_FEED_LAST_GOOD_DIR = dir
})

afterEach(async () => {
  delete process.env.NAVHUB_FEED_LAST_GOOD_DIR
  await rm(dir, { recursive: true, force: true })
})

describe('feed last-good 落盘', () => {
  it('写读 roundtrip 且回填内存快照', async () => {
    const origin = freshOrigin()
    await persistFeedLastGood(origin, XML)
    const snap = await loadFeedLastGood(origin)
    expect(snap?.xml).toBe(XML)
    expect(typeof snap?.storedAt).toBe('number')
    expect(feedLastGood.get(origin)?.xml).toBe(XML)
  })

  it('空 XML 与超大 XML 不覆盖好快照', async () => {
    const origin = freshOrigin()
    await persistFeedLastGood(origin, XML)
    await persistFeedLastGood(origin, '   ')
    await persistFeedLastGood(origin, 'x'.repeat(2 * 1024 * 1024 + 1))
    expect((await loadFeedLastGood(origin))?.xml).toBe(XML)
  })

  it('无文件 → null（冷启动且从未成功）', async () => {
    expect(await loadFeedLastGood(freshOrigin())).toBeNull()
  })

  it('损坏 JSON / origin 不符 / 非 XML 正文 → null', async () => {
    const corrupt = freshOrigin()
    await writeFile(fileFor(corrupt), 'not json', 'utf8')
    expect(await loadFeedLastGood(corrupt)).toBeNull()

    const mismatched = freshOrigin()
    await writeFile(
      fileFor(mismatched),
      JSON.stringify({ origin: 'https://other.example', storedAt: Date.now(), xml: XML }),
      'utf8',
    )
    expect(await loadFeedLastGood(mismatched)).toBeNull()

    const notXml = freshOrigin()
    await writeFile(
      fileFor(notXml),
      JSON.stringify({ origin: notXml, storedAt: Date.now(), xml: '<html>oops</html>' }),
      'utf8',
    )
    expect(await loadFeedLastGood(notXml)).toBeNull()
  })

  it('超龄（>7 天）与未来时间戳 → null，宁可 503 不发陈旧版', async () => {
    const expired = freshOrigin()
    await writeFile(
      fileFor(expired),
      JSON.stringify({ origin: expired, storedAt: Date.now() - 8 * 24 * 3600_000, xml: XML }),
      'utf8',
    )
    expect(await loadFeedLastGood(expired)).toBeNull()

    const future = freshOrigin()
    await writeFile(
      fileFor(future),
      JSON.stringify({ origin: future, storedAt: Date.now() + 3600_000, xml: XML }),
      'utf8',
    )
    expect(await loadFeedLastGood(future)).toBeNull()
  })

  it('落盘文件为完整 JSON（原子 rename，无半截文件）', async () => {
    const origin = freshOrigin()
    await persistFeedLastGood(origin, XML)
    const parsed = JSON.parse(await readFile(fileFor(origin), 'utf8')) as {
      origin: string
      xml: string
    }
    expect(parsed.origin).toBe(origin)
    expect(parsed.xml).toBe(XML)
  })
})
