import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..', '..')
const workflow = readFileSync(resolve(ROOT, '.github/workflows/ci.yml'), 'utf8')

describe('CI 供应链边界', () => {
  it('所有远程 action 固定到 40 位 commit SHA，不能用可变主标签', () => {
    const uses = [...workflow.matchAll(/^\s*-\s+uses:\s*(\S+)/gm)].map((m) => m[1])
    expect(uses.length).toBeGreaterThan(0)
    for (const spec of uses) {
      if (spec.startsWith('./')) continue
      expect(spec, spec).toMatch(/^[^@]+@[0-9a-f]{40}$/)
    }
  })

  it('CI 只申请 contents: read 权限；公开 PR 不运行在长期自托管 Runner 上', () => {
    expect(workflow).toMatch(/^permissions:\s*\n\s+contents:\s*read\s*$/m)

    const dir = resolve(ROOT, '.github/workflows')
    const safe = (runner: string) => {
      const value = runner.trim()
      if (/^(ubuntu|windows|macos)-[\w.-]+$/.test(value)) return true
      return value.startsWith("${{") &&
        value.includes("github.event_name == 'push'") &&
        value.includes("github.ref == 'refs/heads/main'") &&
        value.includes("github.ref == 'refs/heads/master'") &&
        value.includes('self-hosted') &&
        value.includes('znwzdh-ci-linux') &&
        value.includes('ubuntu-26.04')
    }
    for (const name of readdirSync(dir).filter((n) => /\.ya?ml$/.test(n))) {
      const source = readFileSync(resolve(dir, name), 'utf8')
      if (!/^  pull_request(?:_target)?:/m.test(source)) continue
      const runners = [...source.matchAll(/^\s*runs-on:\s*(.*)$/gm)].map((m) => m[1]!.trim())
      expect(runners.length, name).toBeGreaterThan(0)
      for (const runner of runners) expect(safe(runner), `${name}: ${runner}`).toBe(true)
    }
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
    expect(e2e).toContain('--shard=${{ matrix.shard }}/4')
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
