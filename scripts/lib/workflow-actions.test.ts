import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..', '..')
const workflow = readFileSync(resolve(ROOT, '.github/workflows/ci.yml'), 'utf8')

const TRUSTED_PUSH_SELF_HOSTED_REQUIRED = [
  "github.event_name == 'push'",
  "github.ref == 'refs/heads/main'",
  "github.ref == 'refs/heads/master'",
  "vars.USE_SELF_HOSTED_MAIN_CI == 'true'",
  'self-hosted',
  'znwzdh-ci-linux',
  "|| 'ubuntu-latest'",
] as const

function isSafeRunner(runner: string): boolean {
  const value = runner.trim()
  if (value === 'ubuntu-latest') return true
  if (/^(windows|macos)-[\w.-]+$/.test(value)) return true
  return (
    value.startsWith('${{') &&
    value.endsWith('}}') &&
    TRUSTED_PUSH_SELF_HOSTED_REQUIRED.every((needle) => value.includes(needle))
  )
}

describe('CI 供应链边界', () => {
  it('所有远程 action 固定到 40 位 commit SHA，不能用可变主标签', () => {
    const uses = [...workflow.matchAll(/^\s*-\s+uses:\s*(\S+)/gm)].map((m) => m[1])
    expect(uses.length).toBeGreaterThan(0)
    for (const spec of uses) {
      if (spec.startsWith('./')) continue
      expect(spec, spec).toMatch(/^[^@]+@[0-9a-f]{40}$/)
    }
  })

  it('CI 只申请 contents: read 权限；公开 PR 不运行在长期自托管 Runner 上，且全部 Linux 作业默认走 ubuntu-latest', () => {
    expect(workflow).toMatch(/^permissions:\s*\n\s+contents:\s*read\s*$/m)

    const dir = resolve(ROOT, '.github/workflows')
    const workflowFiles = readdirSync(dir).filter((n) => /\.ya?ml$/.test(n))
    expect(workflowFiles.length).toBeGreaterThan(0)

    for (const name of workflowFiles) {
      const source = readFileSync(resolve(dir, name), 'utf8')
      const runners = [...source.matchAll(/^\s*runs-on:\s*(.*)$/gm)].map((m) => m[1]!.trim())
      expect(runners.length, name).toBeGreaterThan(0)
      for (const runner of runners) {
        expect(isSafeRunner(runner), `${name}: ${runner}`).toBe(true)
        expect(runner, `${name}: 禁止残留 ubuntu-26.04 钉版`).not.toContain('ubuntu-26.04')
      }
      // pull_request_target 绝不允许出现自托管 runner 表达式
      if (/^  pull_request_target:/m.test(source)) {
        for (const runner of runners) {
          expect(runner, `${name}: pull_request_target 禁自托管`).not.toContain('self-hosted')
        }
      }
    }

    // 反向自证：裸 self-hosted、无显式开关门控的 push 自托管、以及回落 ubuntu-26.04 均须被守卫拦截
    expect(isSafeRunner('self-hosted')).toBe(false)
    expect(isSafeRunner('["self-hosted", "Linux", "X64", "znwzdh-ci-linux"]')).toBe(false)
    expect(
      isSafeRunner(
        "${{ github.event_name == 'push' && (github.ref == 'refs/heads/main' || github.ref == 'refs/heads/master') && fromJSON('[\"self-hosted\", \"Linux\", \"X64\", \"znwzdh-ci-linux\"]') || 'ubuntu-latest' }}",
      ),
    ).toBe(false)
    expect(
      isSafeRunner(
        "${{ github.event_name == 'push' && (github.ref == 'refs/heads/main' || github.ref == 'refs/heads/master') && vars.USE_SELF_HOSTED_MAIN_CI == 'true' && fromJSON('[\"self-hosted\", \"Linux\", \"X64\", \"znwzdh-ci-linux\"]') || 'ubuntu-26.04' }}",
      ),
    ).toBe(false)
    expect(isSafeRunner('ubuntu-26.04')).toBe(false)
  })

  it('ci.yml 保留可信 push 自托管例外但默认走托管官方源，防离线 runner 堵死 main CI', () => {
    const wf = workflow.replace(/\r\n/g, '\n')
    const optInRunners = [...wf.matchAll(/^\s*runs-on:\s*(.*)$/gm)]
      .map((m) => m[1]!.trim())
      .filter((r) => r.includes('self-hosted'))
    // 12 个核心 Linux 门禁作业保留可信 push 自托管显式开关例外，未开变量时一律回落 ubuntu-latest
    expect(optInRunners.length).toBe(12)
    for (const r of optInRunners) {
      expect(isSafeRunner(r), r).toBe(true)
    }
    // 顶层 NPM_CONFIG_REGISTRY 默认直连官方源（且顶层 env 不得引用 vars 上下文以免解析失败）
    const regLine = wf.split('\n').find((l) => /^  NPM_CONFIG_REGISTRY:/.test(l)) ?? ''
    expect(regLine).toContain('https://registry.npmjs.org/')
    expect(regLine).not.toContain('vars.')
    expect(regLine).not.toContain('registry.npmmirror.com')
  })
})

describe('CI 测试遥测接线（分片 + junit）', () => {
  // 工作区是 CRLF、git blob 是 LF：源码级断言先归一，否则同一条命令在一边匹配得到、
  // 在另一边静默匹配不到——那就是「钉子没钉」
  const wf = workflow.replace(/\r\n/g, '\n')
  const lineOf = (needle: string) => wf.split('\n').find((l) => l.includes(needle)) ?? ''

  it('分片与 junit 参数真的到得了 vitest / playwright：pnpm 后不能多写 `--`', () => {
    // pnpm 会把 `--` 原样透传给脚本；vitest / playwright 把其后的一切当文件过滤器。
    // 2026-10-28 run 40671824883 实测：三个「分片」各跑了全量 473 个文件，
    // junit 0 个产物——分片和遥测同时空转，上传步骤靠 warn 静默放行。
    const unit = lineOf('run: pnpm test ')
    expect(unit).toContain('pnpm test --shard=${{ matrix.shard }}/3')
    expect(unit).toContain('--outputFile.junit=junit-sqlite-${{ matrix.shard }}.xml')
    expect(unit, unit).not.toMatch(/pnpm test\s+--(\s|$)/)

    const e2e = lineOf('PLAYWRIGHT_JUNIT_OUTPUT_NAME=')
    // 2026-11-06 E2E 隔离接线后，本行多了 --grep-invert @quarantine，故按分段断言：
    // 仍必须①带分片参数②紧跟 pnpm 不出现裸 `--`（后者是 2026-10-28 那次空转的根因）。
    expect(e2e).toContain('pnpm test:e2e')
    expect(e2e).toContain('--grep-invert @quarantine')
    expect(e2e).toContain('--shard=${{ matrix.shard }}/8')
    expect(e2e, e2e).not.toMatch(/pnpm test:e2e\s+--(\s|$)/)
  })

  it('junit 缺失不能静默：两个 junit 上传都必须是 if-no-files-found: error', () => {
    for (const name of ['junit-sqlite-${{ matrix.shard }}', 'junit-e2e-${{ matrix.shard }}']) {
      const at = wf.indexOf(`name: ${name}`)
      expect(at, name).toBeGreaterThan(-1)
      const block = wf.slice(at, at + 220)
      expect(block, name).toContain('if-no-files-found: error')
    }
  })
})
