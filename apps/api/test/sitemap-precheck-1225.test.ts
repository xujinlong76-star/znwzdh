import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * W931/W904 sitemap-precheck 四场景回归守卫（PASS / DEGRADED / FAIL / UNKNOWN）。
 *
 * 断言占语义结构（verdict + exitCode + 检查 id/level + 脱敏不回显），
 * 不钉无关字面量；直接执行真实脚本，验证退出码与 VERDICT/JSON 原文。
 */
const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..', '..', '..')
const SCRIPT = resolve(ROOT, 'scripts', 'sitemap-precheck.mjs')
const FIXTURES = resolve(ROOT, 'scripts', 'fixtures', 'sitemap-precheck')
const SENTINEL = 'ghp_w931supersecrettoken'

function run(args: string[]) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
  })
  return {
    status: r.status,
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
    output: `${r.stdout ?? ''}${r.stderr ?? ''}`,
  }
}

function runJson(args: string[]) {
  const r = run([...args, '--json'])
  let parsed: { verdict: string; exitCode: number; counts: Record<string, number>; checks: Array<{ id: string; level: string; detail: string }> } | null = null
  try { parsed = JSON.parse(r.stdout.trim()) } catch { /* 交由下方 expect 暴露原始输出 */ }
  return { ...r, parsed }
}

describe('W931 sitemap-precheck.mjs 四场景与退出码 0/1/2', () => {
  it('PASS：离线正常分片样本 → VERDICT=PASS EXIT=0，覆盖 core/taxonomy/sites 三族', () => {
    expect(existsSync(SCRIPT)).toBe(true)
    expect(existsSync(resolve(FIXTURES, 'ok-index.xml'))).toBe(true)

    const r = run(['--check', '--offline',
      `--index-file=${resolve(FIXTURES, 'ok-index.xml')}`,
      `--shard-dir=${FIXTURES}`])
    expect(r.status, r.output).toBe(0)
    expect(r.stdout).toMatch(/VERDICT=PASS EXIT=0/)
    expect(r.stdout).toMatch(/\[shard-families\].*core=true taxonomy=true sites-\*=/)
    expect(r.stdout).toMatch(/\[site-coverage\].*下限/)
    expect(r.stdout).toMatch(/\[category-coverage\].*下限/)
  })

  it('DEGRADED：69 loc 静态占位 urlset → VERDICT=DEGRADED EXIT=1，index-format 降级', () => {
    expect(existsSync(resolve(FIXTURES, 'degraded-69.xml'))).toBe(true)
    const r = run(['--check', '--offline',
      `--index-file=${resolve(FIXTURES, 'degraded-69.xml')}`,
      `--shard-dir=${FIXTURES}`])
    expect(r.status, r.output).toBe(1)
    expect(r.stdout).toMatch(/VERDICT=DEGRADED EXIT=1/)
    expect(r.stdout).toMatch(/\[sitemap-index-format\].*urlset 单文件/)
    expect(r.stdout).not.toMatch(/VERDICT=FAIL/)
  })

  it('FAIL：带凭证 --base 判 origin-config fail 且输出全量脱敏（不回显密钥）', () => {
    const r = runJson(['--check',
      `--base=https://user:${SENTINEL}@www.58q8.com`,
      '--offline',
      `--index-file=${resolve(FIXTURES, 'ok-index.xml')}`,
      `--shard-dir=${FIXTURES}`])
    expect(r.status, r.output).toBe(1)
    expect(r.parsed).not.toBeNull()
    expect(r.parsed?.verdict).toBe('FAIL')
    expect(r.parsed?.exitCode).toBe(1)
    expect(r.parsed?.counts.fail).toBeGreaterThan(0)
    const origin = r.parsed?.checks.find((c) => c.id === 'origin-config')
    expect(origin?.level).toBe('fail')
    expect(origin?.detail).toContain('userinfo')
    expect(r.output, '凭证不得回显到 stdout/stderr').not.toContain(SENTINEL)
    expect(r.output).not.toMatch(/user:[^@\s]+@/)
  })

  it('UNKNOWN：离线样本不可读 → EXIT=2，不把网络/样本不可判定误报代码失败', () => {
    const r = run(['--check', '--offline',
      `--index-file=${resolve(FIXTURES, 'nonexistent-w931.xml')}`,
      `--shard-dir=${FIXTURES}`])
    expect(r.status, r.output).toBe(2)
    expect(r.output).toMatch(/--offline 需要存在的 --index-file/)
    expect(r.output).not.toMatch(/VERDICT=FAIL/)
    expect(r.output).not.toMatch(/VERDICT=DEGRADED/)
  })
})
