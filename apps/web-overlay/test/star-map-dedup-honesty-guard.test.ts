/**
 * 星图查重诚实性守卫（fixall 2026-12-29 02:17，#844）：
 * 1. 「一键融合」曾只有 toast.success、无任何动作，假成功；
 *    现仅本地标记，文案须明示本地/未提交服务器。
 * 2. 查重失败后 dedupReport 仍为 null，曾无条件渲染转圈（永久转圈）；
 *    现失败态须有 dedupError 面板 + 重试，转圈只在加载/未失败时。
 * 3. 查重 effect 不得依赖寻路起终点，改路径不连带重跑全站扫描。
 * 源码守卫原因同 admin-auth-source-guard：vitest node 环境无 RTL。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const src = readFileSync(
  resolve(ROOT, 'src/components/graph/knowledge-star-map-modal.tsx'),
  'utf8',
)

describe('星图查重诚实性', () => {
  it('无假融合成功文案，标记明示本地', () => {
    expect(src).not.toContain('一键融合标签与关联')
    expect(src).not.toContain('已标记合并操作')
    expect(src).toContain('标记待处理（本地）')
    expect(src).toContain('未提交服务器')
    expect(src).toContain('setMarkedPairs')
  })

  it('查重失败有错误态与重试，不永久转圈', () => {
    expect(src).toContain('setDedupError')
    expect(src).toContain('dedupError && !dedupLoading')
    expect(src).toContain('重试扫描')
  })

  it('查重 effect 与寻路依赖拆开', () => {
    expect(src).toContain('}, [open, loadMesh, loadDuplicates])')
    expect(src).not.toContain(
      '}, [open, loadMesh, handleFindPath, loadDuplicates, pathStart, pathTarget])',
    )
  })
})
