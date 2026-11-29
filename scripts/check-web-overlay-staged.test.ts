import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tempDirs: string[] = []

function isolatedGitEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env = { ...process.env, ...overrides }
  for (const key of [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_COMMON_DIR',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
    'GIT_NAMESPACE',
  ]) delete env[key]
  return env
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
})

function git(cwd: string, args: string[]): void {
  execFileSync('git', args, { cwd, env: isolatedGitEnv(), stdio: 'ignore' })
}

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'navhub-overlay-staged-'))
  tempDirs.push(dir)
  mkdirSync(join(dir, 'scripts', 'lib'), { recursive: true })
  copyFileSync(join(ROOT, 'scripts', 'check-web-overlay.mjs'), join(dir, 'scripts', 'check-web-overlay.mjs'))
  copyFileSync(join(ROOT, 'scripts', 'lib', 'overlay-drift.mjs'), join(dir, 'scripts', 'lib', 'overlay-drift.mjs'))
  git(dir, ['init', '-q'])
  git(dir, ['config', 'user.email', 'guard@test.local'])
  git(dir, ['config', 'user.name', 'guard-test'])
  writeFileSync(join(dir, 'README.md'), 'seed\n')
  git(dir, ['add', 'README.md'])
  git(dir, ['commit', '-q', '-m', 'init'])
  return dir
}

function writePair(repo: string, rel: string, overlay: string, web = overlay): void {
  for (const [base, content] of [['apps/web-overlay', overlay], ['apps/web', web]] as const) {
    const path = join(repo, base, ...rel.split('/'))
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
  }
}

function run(repo: string, overrides: NodeJS.ProcessEnv = {}): { code: number | null; out: string } {
  const result = spawnSync(process.execPath, ['scripts/check-web-overlay.mjs', '--staged'], {
    cwd: repo,
    env: isolatedGitEnv(overrides),
    encoding: 'utf8',
  })
  return { code: result.status, out: `${result.stdout}${result.stderr}` }
}

describe('check-web-overlay --staged 索引完整性', () => {
  it('overlay 新增文件即使 HEAD 没有 web 镜像，也必须判缺失', () => {
    const repo = makeRepo()
    writePair(repo, 'src/new.ts', 'export const value = 1\n')
    rmSync(join(repo, 'apps/web/src/new.ts'))
    git(repo, ['add', 'apps/web-overlay/src/new.ts'])
    const { code, out } = run(repo)
    expect(code, out).toBe(1)
    expect(out).toContain('apps/web 缺少文件')
    expect(out).toContain('src/new.ts')
  })

  it('暂存删除 web 镜像而 overlay 仍在时必须失败', () => {
    const repo = makeRepo()
    writePair(repo, 'src/paired.ts', 'export const value = 1\n')
    git(repo, ['add', 'apps/web-overlay/src/paired.ts', 'apps/web/src/paired.ts'])
    git(repo, ['commit', '-q', '-m', 'pair'])
    rmSync(join(repo, 'apps/web/src/paired.ts'))
    git(repo, ['add', 'apps/web/src/paired.ts'])
    const { code, out } = run(repo)
    expect(code, out).toBe(1)
    expect(out).toContain('src/paired.ts')
  })

  it('暂存删除 overlay 镜像而 web 仍在时必须判孤儿', () => {
    const repo = makeRepo()
    writePair(repo, 'src/paired.ts', 'export const value = 1\n')
    git(repo, ['add', 'apps/web-overlay/src/paired.ts', 'apps/web/src/paired.ts'])
    git(repo, ['commit', '-q', '-m', 'pair'])
    rmSync(join(repo, 'apps/web-overlay/src/paired.ts'))
    git(repo, ['add', 'apps/web-overlay/src/paired.ts'])
    const { code, out } = run(repo)
    expect(code, out).toBe(1)
    expect(out).toContain('孤儿镜像')
    expect(out).toContain('src/paired.ts')
  })

  it('重命名后的 overlay 新路径缺 web 镜像时不能漏检', () => {
    const repo = makeRepo()
    writePair(repo, 'src/old.ts', 'export const value = 1\n')
    git(repo, ['add', 'apps/web-overlay/src/old.ts', 'apps/web/src/old.ts'])
    git(repo, ['commit', '-q', '-m', 'old pair'])
    git(repo, ['mv', 'apps/web-overlay/src/old.ts', 'apps/web-overlay/src/new.ts'])
    rmSync(join(repo, 'apps/web/src/old.ts'))
    git(repo, ['add', 'apps/web/src/old.ts'])
    const { code, out } = run(repo)
    expect(code, out).toBe(1)
    expect(out).toContain('src/new.ts')
  })

  it('被仓库忽略的生成镜像不要求进入本次提交', () => {
    const repo = makeRepo()
    writeFileSync(join(repo, '.gitignore'), 'apps/web/src/**\n')
    git(repo, ['add', '.gitignore'])
    git(repo, ['commit', '-q', '-m', 'ignore generated mirror'])
    writePair(repo, 'src/generated.ts', 'export const value = 1\n')
    rmSync(join(repo, 'apps/web/src/generated.ts'))
    git(repo, ['add', 'apps/web-overlay/src/generated.ts'])
    const { code, out } = run(repo)
    expect(code, out).toBe(0)
  })

  it('曾被强制跟踪的镜像即使命中忽略规则，删除后也必须失败', () => {
    const repo = makeRepo()
    writeFileSync(join(repo, '.gitignore'), 'apps/web/src/**\n')
    writePair(repo, 'src/tracked.ts', 'export const value = 1\n')
    git(repo, ['add', '.gitignore', 'apps/web-overlay/src/tracked.ts'])
    git(repo, ['add', '-f', 'apps/web/src/tracked.ts'])
    git(repo, ['commit', '-q', '-m', 'track generated mirror'])
    rmSync(join(repo, 'apps/web/src/tracked.ts'))
    git(repo, ['add', 'apps/web/src/tracked.ts'])
    const { code, out } = run(repo)
    expect(code, out).toBe(1)
    expect(out).toContain('src/tracked.ts')
  })

  it('两侧同步新增且索引一致时通过', () => {
    const repo = makeRepo()
    writePair(repo, 'src/new.ts', 'export const value = 1\n')
    git(repo, ['add', 'apps/web-overlay/src/new.ts', 'apps/web/src/new.ts'])
    const { code, out } = run(repo)
    expect(code, out).toBe(0)
  })

  it('外层 GIT_DIR 等变量不能把检查目标切换到另一个仓库', () => {
    const repo = makeRepo()
    const foreign = makeRepo()
    const foreignGit = (args: string[]) => execFileSync('git', args, {
      cwd: foreign,
      env: isolatedGitEnv(),
      encoding: 'utf8',
    }).trim()
    const foreignHead = foreignGit(['rev-parse', 'HEAD'])
    const foreignStatus = foreignGit(['status', '--porcelain'])
    writePair(repo, 'src/isolated.ts', 'export const value = 1\n')
    rmSync(join(repo, 'apps/web/src/isolated.ts'))
    git(repo, ['add', 'apps/web-overlay/src/isolated.ts'])

    const { code, out } = run(repo, {
      GIT_DIR: join(foreign, '.git'),
      GIT_WORK_TREE: foreign,
      GIT_INDEX_FILE: join(foreign, '.git', 'index'),
    })

    expect(code, out).toBe(1)
    expect(out).toContain('src/isolated.ts')
    expect(foreignGit(['rev-parse', 'HEAD'])).toBe(foreignHead)
    expect(foreignGit(['status', '--porcelain'])).toBe(foreignStatus)
  })

  it('只比较暂存内容，不因并发工作树漂移误报', () => {
    const repo = makeRepo()
    writePair(repo, 'src/paired.ts', 'export const value = 1\n')
    git(repo, ['add', 'apps/web-overlay/src/paired.ts', 'apps/web/src/paired.ts'])
    git(repo, ['commit', '-q', '-m', 'pair'])
    writePair(repo, 'src/paired.ts', 'export const value = 2\n')
    git(repo, ['add', 'apps/web-overlay/src/paired.ts', 'apps/web/src/paired.ts'])
    writeFileSync(join(repo, 'apps/web-overlay/src/paired.ts'), 'worktree only\n')
    const { code, out } = run(repo)
    expect(code, out).toBe(0)
  })
})
