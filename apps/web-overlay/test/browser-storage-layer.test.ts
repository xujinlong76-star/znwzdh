/**
 * §4.2 统一持久化层（lib/browser-storage.ts）行为与守卫。
 *
 * 收敛前全站 localStorage 直调散布 93 个文件；收敛后唯一访问入口是
 * 本层。本测试钉四件事：
 *  1. 往返等价：层写入的字节与改前直调逐字一致（raw 串、JSON 串），
 *     存量旧数据（直调时代写下的值）经层读回不变；
 *  2. 降级：配额超限 writeRaw 返回 false 不抛、tryWriteRaw 保留原始
 *     异常供分类、writeRawOrThrow 抛原始异常（既有 catch 控制流）；
 *     解析失败 readJson 回退 fallback；存储不可用读 null 写 false；
 *  3. 注入：结构型替身（ByteStore/HomeDiyStorage 等子集接口）可注入，
 *     显式 null 表示无存储；
 *  4. 守卫：src 内除统一层本身外，localStorage/sessionStorage 直调
 *     零残留（文本扫描；预绘脚本片段由层生成，字面量只在层内）。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  getBrowserStorage,
  listKeys,
  onStorageChange,
  prepaintRead,
  readJson,
  readRaw,
  readSessionJson,
  readSessionRaw,
  removeKeys,
  removeRaw,
  tryReadRaw,
  tryWriteRaw,
  writeJson,
  writeRaw,
  writeRawOrThrow,
  writeSessionJson,
  writeSessionRaw,
} from '../src/lib/browser-storage'

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = resolve(HERE, '..', 'src')

/** 内存版 Storage 替身（Map 实现，length/key 枚举齐全） */
function memoryStorage(seed: Record<string, string> = {}) {
  const map = new Map(Object.entries(seed))
  return {
    map,
    get length() {
      return map.size
    },
    key(index: number) {
      return [...map.keys()][index] ?? null
    },
    getItem(key: string) {
      return map.has(key) ? (map.get(key) as string) : null
    },
    setItem(key: string, value: string) {
      map.set(key, value)
    },
    removeItem(key: string) {
      map.delete(key)
    },
    clear() {
      map.clear()
    },
  }
}

/** 配额满的替身：setItem 抛 QuotaExceededError（与浏览器同名） */
function quotaStorage() {
  const inner = memoryStorage()
  return {
    ...inner,
    setItem() {
      const err = new Error('quota exceeded')
      err.name = 'QuotaExceededError'
      throw err
    },
  }
}

describe('统一持久化层往返与存量兼容', () => {
  it('raw 往返：写入字节与直调 setItem 逐字一致', () => {
    const storage = memoryStorage()
    expect(writeRaw('navhub_test_raw', 'plain-value', storage)).toBe(true)
    expect(storage.map.get('navhub_test_raw')).toBe('plain-value')
    expect(readRaw('navhub_test_raw', storage)).toBe('plain-value')
    expect(readRaw('navhub_missing', storage)).toBeNull()
  })

  it('存量旧数据读回不变：直调时代写下的 raw/JSON 经层读回逐字一致', () => {
    const legacy = memoryStorage({
      theme: 'dark',
      navhub_user_settings: '{"cardDensity":"dense","updatedAt":123}',
      'navhub.favorites.v1': '[{"siteId":"a"}]',
    })
    expect(readRaw('theme', legacy)).toBe('dark')
    expect(readJson('navhub_user_settings', null, legacy)).toEqual({ cardDensity: 'dense', updatedAt: 123 })
    expect(readJson('navhub.favorites.v1', [], legacy)).toEqual([{ siteId: 'a' }])
  })

  it('writeJson 落盘形态与手写 JSON.stringify 一致', () => {
    const storage = memoryStorage()
    expect(writeJson('k', { a: 1, b: ['x'] }, storage)).toBe(true)
    expect(storage.map.get('k')).toBe(JSON.stringify({ a: 1, b: ['x'] }))
    expect(readJson('k', null, storage)).toEqual({ a: 1, b: ['x'] })
  })

  it('removeRaw/removeKeys/listKeys 按前缀枚举与批量删', () => {
    const storage = memoryStorage({ 'navhub.growth.a': '1', 'navhub.growth.b': '2', theme: 'dark' })
    expect(listKeys('navhub.growth.', storage).sort()).toEqual(['navhub.growth.a', 'navhub.growth.b'])
    removeKeys(listKeys('navhub.growth.', storage), storage)
    expect(listKeys(undefined, storage)).toEqual(['theme'])
    removeRaw('theme', storage)
    expect(readRaw('theme', storage)).toBeNull()
  })

  it('会话级 raw/json 往返', () => {
    const storage = memoryStorage()
    expect(writeSessionRaw('s', 'v', storage)).toBe(true)
    expect(readSessionRaw('s', storage)).toBe('v')
    expect(writeSessionJson('sj', { n: 2 }, storage)).toBe(true)
    expect(readSessionJson('sj', null, storage)).toEqual({ n: 2 })
  })
})

describe('统一持久化层降级', () => {
  it('配额超限：writeRaw 返回 false 不抛，tryWriteRaw 保留原始异常', () => {
    const storage = quotaStorage()
    expect(writeRaw('k', 'v', storage)).toBe(false)
    const result = tryWriteRaw('k', 'v', storage)
    expect(result.ok).toBe(false)
    if (!result.ok) expect((result.error as Error).name).toBe('QuotaExceededError')
  })

  it('writeRawOrThrow 抛原始异常（既有 catch 判失败控制流）', () => {
    const storage = quotaStorage()
    expect(() => writeRawOrThrow('k', 'v', storage)).toThrowError(/quota/)
    const ok = memoryStorage()
    expect(() => writeRawOrThrow('k', 'v', ok)).not.toThrow()
    expect(ok.map.get('k')).toBe('v')
  })

  it('存储不可用（显式 null）：读 null、写 false、tryWriteRaw error 为 null', () => {
    expect(readRaw('k', null)).toBeNull()
    expect(writeRaw('k', 'v', null)).toBe(false)
    expect(tryWriteRaw('k', 'v', null)).toEqual({ ok: false, error: null })
    expect(readJson('k', 'fallback', null)).toBe('fallback')
    expect(listKeys(undefined, null)).toEqual([])
  })

  it('解析失败：readJson 回退 fallback 不抛；缺键同样回退', () => {
    const storage = memoryStorage({ bad: '{not json' })
    expect(readJson('bad', { d: 1 }, storage)).toEqual({ d: 1 })
    expect(readJson('missing', [1], storage)).toEqual([1])
  })

  it('tryReadRaw 区分读失败与键不存在', () => {
    const throwing = {
      getItem() {
        const err = new Error('denied')
        err.name = 'SecurityError'
        throw err
      },
    }
    const failed = tryReadRaw('k', throwing)
    expect(failed.ok).toBe(false)
    expect(tryReadRaw('k', memoryStorage())).toEqual({ ok: true, value: null })
  })

  it('结构型替身注入：只有 setItem 的写替身可写、removeRaw 无 removeItem 时无操作成功', () => {
    const written: Record<string, string> = {}
    const writerOnly = {
      setItem(key: string, value: string) {
        written[key] = value
      },
    }
    expect(writeRaw('k', 'v', writerOnly)).toBe(true)
    expect(written.k).toBe('v')
    expect(removeRaw('k', {})).toBe(true)
  })

  it('Node 环境（无 window）默认探测不抛：getBrowserStorage 返回 null、读回 null', () => {
    expect(getBrowserStorage()).toBeNull()
    expect(readRaw('anything')).toBeNull()
    expect(writeRaw('anything', 'v')).toBe(false)
    expect(onStorageChange(() => {})).toBeTypeOf('function')
  })
})

describe('预绘片段', () => {
  it('prepaintRead 生成与改前内联脚本等价的读取表达式', () => {
    expect(prepaintRead('theme')).toBe('localStorage.getItem("theme")')
    expect(prepaintRead('nav_pruned_ids')).toBe('localStorage.getItem("nav_pruned_ids")')
  })
})

describe('守卫：src 内存储直调零残留（统一层除外）', () => {
  function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name)
      if (statSync(p).isDirectory()) walk(p, out)
      else if (/\.(ts|tsx)$/.test(name)) out.push(p)
    }
    return out
  }

  it('无 localStorage/sessionStorage 成员直调、无 getItem/setItem/removeItem 直调', () => {
    const offenders: string[] = []
    for (const file of walk(SRC)) {
      if (file.endsWith(join('lib', 'browser-storage.ts'))) continue
      const text = readFileSync(file, 'utf8')
      const rel = file.slice(SRC.length + 1)
      if (/\b(localStorage|sessionStorage)\s*\./.test(text)) offenders.push(`${rel}: 存储全局成员访问`)
      if (/\.(getItem|setItem|removeItem)\s*\(/.test(text)) offenders.push(`${rel}: get/set/removeItem 直调`)
      if (/window\.(localStorage|sessionStorage)\b/.test(text)) offenders.push(`${rel}: window 存储引用`)
    }
    expect(offenders).toEqual([])
  })
})
