/**
 * standalone 镜像静态资产守卫（fullscan-1211 A-02）。
 *
 * Next standalone 产物不含 public/ 与 .next/static：Dockerfile.web.slim 若只拷
 * standalone，favicon/logo/sw.js/PWA 图标/og 图与静态 chunk 会整组 404
 * （58q8 现网 2026-12-11 实测）。本守卫钉死三条 COPY 与入口 server.js 路径，
 * 防止 slim 镜像再次漏拷静态资产。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
/** overlay 与 apps/web 两份布局下都指向仓库根 */
const REPO = resolve(HERE, '..', '..', '..')
const read = (rel: string) => readFileSync(resolve(REPO, rel), 'utf8')

describe('Dockerfile.web.slim standalone 静态资产', () => {
  const dockerfile = read('docker/Dockerfile.web.slim')
  const entrypoint = read('docker/entrypoint-web-standalone.sh')

  it('从 apps/web 的 standalone 产物拷贝（不是不存在的 /app/.next）', () => {
    expect(dockerfile).toContain('COPY --from=builder /app/apps/web/.next/standalone ./')
    expect(dockerfile).not.toContain('/app/.next/standalone')
  })

  it('public 与 .next/static 拷入 apps/web 对应位置', () => {
    expect(dockerfile).toContain('COPY --from=builder /app/apps/web/public ./apps/web/public')
    expect(dockerfile).toContain(
      'COPY --from=builder /app/apps/web/.next/static ./apps/web/.next/static',
    )
  })

  it('入口执行 apps/web/server.js', () => {
    expect(entrypoint).toContain('exec node /app/apps/web/server.js')
    expect(entrypoint).not.toContain('exec node /app/server.js')
  })
})
