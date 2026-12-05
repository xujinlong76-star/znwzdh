/**
 * R104：客户端文件导入读前大小守卫。
 *
 * 两层锁：
 *  1. 守卫函数本身：5MB 门槛、边界值、非法 size 的 fail-open；
 *  2. 源码守卫：7 个文件的 8 处 readAsText 调用点，每一处之前都必须先调
 *     importFileSizeError（mock file.size 的行为级测试做不到组件级覆盖，
 *     用“守卫调用在读调用之前”的源码断言锁住 8 处入口不漂移）。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { importFileSizeError, MAX_CLIENT_IMPORT_BYTES } from '../src/lib/import-file-size'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8')

describe('R104：读前大小守卫函数', () => {
  it('上限为 5MB', () => {
    expect(MAX_CLIENT_IMPORT_BYTES).toBe(5 * 1024 * 1024)
  })

  it('5MB 及以下放行，超过 5MB 返回拒绝文案', () => {
    expect(importFileSizeError({ size: 5 * 1024 * 1024 })).toBeNull()
    expect(importFileSizeError({ size: 5 * 1024 * 1024 - 1 })).toBeNull()
    expect(importFileSizeError({ size: 0 })).toBeNull()
    const over = importFileSizeError({ size: 5 * 1024 * 1024 + 1 })
    expect(over).toContain('文件过大')
    expect(over).toContain('5 MB')
    // mock file.size：超大文件（如 300MB 误选）在读取前即被拒绝
    expect(importFileSizeError({ size: 300 * 1024 * 1024 })).toContain('文件过大')
  })

  it('自定义上限生效', () => {
    expect(importFileSizeError({ size: 1024 }, 512)).toContain('文件过大')
    expect(importFileSizeError({ size: 512 }, 512)).toBeNull()
  })

  it('非法 size 不抛错、交由后置校验兜底（不误拦正常导入）', () => {
    expect(importFileSizeError({ size: NaN })).toBeNull()
    expect(importFileSizeError({ size: -1 })).toBeNull()
  })
})

describe('R104：8 处 readAsText 调用点都在读取前判了 file.size', () => {
  // 审计点名文件（overlay 同款）：每处 readAsText(file) 之前必须先调 importFileSizeError(file)。
  const CALL_SITES = [
    'src/app/me/data/page.tsx',
    'src/app/favorites/page.tsx',
    'src/components/home-diy-backup-dialog.tsx',
    'src/components/modular/modular-canvas.tsx',
    'src/components/user-center/bookmark-import-button.tsx',
    'src/components/user-center/universal-bookmark-modal.tsx',
    'src/components/video-caption-import-dialog.tsx',
  ] as const

  it.each(CALL_SITES)('%s：每个 readAsText 之前都有 importFileSizeError 守卫', (rel) => {
    const src = read(rel)
    expect(src).toContain("from '@/lib/import-file-size'")
    // 按 readAsText 切段：除最后一段外，每段（即每次读调用之前）都必须含守卫调用。
    const segments = src.split('readAsText(file)')
    expect(segments.length).toBeGreaterThan(1)
    for (let i = 0; i < segments.length - 1; i++) {
      expect(segments[i]).toContain('importFileSizeError(file)')
    }
  })

  it('universal-bookmark-modal 的选文件与拖放两处入口都有守卫', () => {
    const src = read('src/components/user-center/universal-bookmark-modal.tsx')
    expect(src.split('readAsText(file)').length - 1).toBe(2)
    expect(src.split('importFileSizeError(file)').length - 1).toBe(2)
  })
})
