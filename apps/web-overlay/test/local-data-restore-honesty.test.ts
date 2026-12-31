/**
 * 本机备份还原诚实性守卫（2026-12-31 每小时维护轮）。
 *
 * 真实缺陷：local-data-manager 还原五段中只有 DIY 排版段看返回值，
 * 其余四段吞错——{} / 选错的任意 JSON 五段全跳过、终局报「还原成功」；
 * 收藏导入 ok:false 静默归零、skippedInvalid 不读；偏好设置写后不回读；
 * 收藏夹分组 catch 自认「忽略本地存储写入异常」。用户跨设备迁移看到
 * 「还原成功」可能清掉旧设备，随后才发现数据根本没落地。
 *
 * 这里钉住：信封门在写入前、失败台账 restoreFailures 覆盖各段、
 * 设置回读验证、终局 toast 按台账说真话、吞错注释不再回来。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  for (const p of candidates) {
    try {
      const text = readFileSync(p, 'utf8')
      if (p.replace(/\\/g, '/').includes('/web-overlay/')) return text
    } catch {
      /* 继续找下一个候选 */
    }
  }
  throw new Error('无法定位 overlay 文件 ' + rel)
}

describe('本机备份还原不谎报成功', () => {
  const mgr = overlayFile('src/components/user-center/local-data-manager.tsx')
  const body = mgr.slice(mgr.indexOf('const handleFileChange'), mgr.indexOf('const handleClearVisits'))

  it('信封门在任何写入之前：验 format 与已知段，{} 零写入被拒', () => {
    expect(body).toContain("data.format !== 'navhub-local-full-backup'")
    expect(body).toContain('KNOWN_SEGMENTS.some(segmentUsable)')
    expect(body).toContain('不是有效的本机备份文件')
    // 信封门必须排在第一段写入（收藏导入）之前
    expect(body.indexOf('KNOWN_SEGMENTS.some(segmentUsable)')).toBeLessThan(
      body.indexOf('importFavoritesJson('),
    )
  })

  it('收藏段：ok:false 与 skippedInvalid 都入失败台账', () => {
    expect(body).toContain('restoreFailures.push(`书签收藏未还原')
    expect(body).toContain('favRes.skippedInvalid > 0')
  })

  it('足迹段：脏条目跳过入账，不抛错炸掉已落地的前段', () => {
    expect(body).toContain('skippedVisits')
    expect(body).toContain("typeof visit === 'object'")
  })

  it('设置段写后回读验证，分组段 catch 入账不吞错', () => {
    expect(body).toContain('readLocalUserSettings().updatedAt !== written.updatedAt')
    expect(body).toContain('收藏夹分组未存住')
    expect(body).not.toContain('忽略本地存储写入异常')
  })

  it('终局 toast 按失败台账报部分还原并列明未落地段', () => {
    expect(body).toContain('failedParts.length > 0')
    expect(body).toContain('本地数据已部分还原')
    expect(body).toContain('未落地：${failedParts.join')
  })
})

describe('备份导出下载延迟回收 blob URL', () => {
  it('triggerFileDownload 与全量快照导出都不立即 revoke（旧 Safari 异步读 blob 会截断）', () => {
    const helper = overlayFile('src/lib/favorites-export-import.ts')
    const mgr = overlayFile('src/components/user-center/local-data-manager.tsx')
    for (const src of [helper, mgr]) {
      expect(src).toContain('setTimeout(() => URL.revokeObjectURL(url), 1000)')
      // 裸 revoke（行首空白后直接调用、非 setTimeout 包裹）不得回来
      expect(src).not.toMatch(/^\s*URL\.revokeObjectURL\(url\)/m)
    }
  })
})
