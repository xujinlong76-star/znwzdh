#!/usr/bin/env node
/**
 * 复现 A4 决策对比台两处阻断缺陷的「先红」单测日志（零污染仓库工作树）。
 *
 * 做法：
 *   1. 在系统临时目录中构造最小隔离镜像：
 *      - 从修复前基准提交（默认 7f0e4c2a2）读取 4 个受影响文件：
 *        compare-desk.ts / compare-desk-loader.ts / compare-desk-view.tsx / compare-desk-refs.ts
 *      - 从当前 HEAD 复制测试与其余只读守卫目标文件；
 *   2. 使用临时 vitest config 调用仓库本机 vitest 运行 compare-desk-a4.test.ts；
 *   3. 将命令原文、exit code 与完整 stdout/stderr 写入 red-run-pre-fix.txt（默认同目录），
 *      并在结束后清理临时目录。
 *
 * 用法：
 *   node deliverables/a4-compare-desk-evidence/reproduce-a4-red.mjs
 *   node deliverables/a4-compare-desk-evidence/reproduce-a4-red.mjs --base=7f0e4c2a2 --out=deliverables/a4-compare-desk-evidence/red-run-pre-fix.txt
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..')

function getArg(name, fallback) {
  const prefix = `--${name}=`
  const hit = process.argv.find((a) => a.startsWith(prefix))
  return hit ? hit.slice(prefix.length) : fallback
}

const baseRev = getArg('base', '7f0e4c2a2')
const outPath = resolve(REPO_ROOT, getArg('out', 'deliverables/a4-compare-desk-evidence/red-run-pre-fix.txt'))
const vitestBin = resolve(REPO_ROOT, 'node_modules/vitest/vitest.mjs')

const PRE_FIX_FILES = [
  'apps/web-overlay/src/lib/compare-desk.ts',
  'apps/web-overlay/src/lib/compare-desk-refs.ts',
  'apps/web-overlay/src/lib/server/compare-desk-loader.ts',
  'apps/web-overlay/src/components/compare-desk-view.tsx',
]

const HEAD_SUPPORT_FILES = [
  'apps/web-overlay/test/compare-desk-a4.test.ts',
  'apps/web-overlay/src/app/compare/desk/page.tsx',
  'apps/web-overlay/src/app/compare/desk/loading.tsx',
  'apps/web-overlay/src/app/compare/desk/error.tsx',
  'apps/web-overlay/src/components/compare-desk-controls-lazy.tsx',
  'apps/web-overlay/src/components/compare-desk-controls.tsx',
  'apps/web-overlay/src/components/compare-desk-detail-button.tsx',
  'apps/web-overlay/src/components/site-detail-view.tsx',
  'docs/metrics.json',
  'scripts/check-generated-not-in-pr.mjs',
]

const HEAD_SUPPORT_DIRS = ['packages/core/src']

const tmpRoot = mkdtempSync(join(tmpdir(), 'navhub-a4-red-'))
const toPosix = (p) => p.replaceAll('\\', '/')

try {
  for (const rel of PRE_FIX_FILES) {
    const content = execFileSync('git', ['show', `${baseRev}:${rel}`], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    })
    const dst = join(tmpRoot, rel)
    mkdirSync(dirname(dst), { recursive: true })
    writeFileSync(dst, content, 'utf8')
  }

  for (const rel of HEAD_SUPPORT_DIRS) {
    const src = resolve(REPO_ROOT, rel)
    if (!existsSync(src)) {
      throw new Error(`缺失支撑目录: ${rel}`)
    }
    const dst = join(tmpRoot, rel)
    mkdirSync(dirname(dst), { recursive: true })
    cpSync(src, dst, { recursive: true })
  }

  for (const rel of HEAD_SUPPORT_FILES) {
    const src = resolve(REPO_ROOT, rel)
    if (!existsSync(src)) {
      throw new Error(`缺失支撑文件: ${rel}`)
    }
    const dst = join(tmpRoot, rel)
    mkdirSync(dirname(dst), { recursive: true })
    cpSync(src, dst)
  }

  const tmpTestFile = toPosix(join(tmpRoot, 'apps/web-overlay/test/compare-desk-a4.test.ts'))
  const tmpSrc = toPosix(join(tmpRoot, 'apps/web-overlay/src'))
  const repoWebSrc = toPosix(resolve(REPO_ROOT, 'apps/web/src'))
  const repoCoreEntry = toPosix(resolve(REPO_ROOT, 'packages/core/src/index.ts'))
  const configPath = join(tmpRoot, 'vitest.red.config.mjs')

  const configCode = `
export default {
  resolve: {
    alias: [
      { find: /^@\\/lib\\/compare-desk$/, replacement: ${JSON.stringify(tmpSrc + '/lib/compare-desk.ts')} },
      { find: /^@\\/lib\\/compare-desk-refs$/, replacement: ${JSON.stringify(tmpSrc + '/lib/compare-desk-refs.ts')} },
      { find: /^@\\/lib\\/server\\/compare-desk-loader$/, replacement: ${JSON.stringify(tmpSrc + '/lib/server/compare-desk-loader.ts')} },
      { find: /^@\\/components\\/compare-desk-view$/, replacement: ${JSON.stringify(tmpSrc + '/components/compare-desk-view.tsx')} },
      { find: /^@\\//, replacement: ${JSON.stringify(repoWebSrc + '/')} },
      { find: /^@navhub\\/core$/, replacement: ${JSON.stringify(repoCoreEntry)} },
    ],
  },
  test: {
    environment: 'node',
    include: [${JSON.stringify(tmpTestFile)}],
    // 关闭 isolate 或保持默认均不影响，此处保持与主配置一致的独立执行语义
  },
}
`
  writeFileSync(configPath, configCode, 'utf8')

  const args = [vitestBin, 'run', '--config', configPath, '--reporter=verbose', '--no-color']
  const res = spawnSync(process.execPath, args, {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
  })

  const headRev = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim()
  const baseFull = execFileSync('git', ['rev-parse', baseRev], { cwd: REPO_ROOT, encoding: 'utf8' }).trim()
  const stripTmp = (text) => (text ?? '').replaceAll(tmpRoot, '<TMP_A4_RED>').replaceAll(toPosix(tmpRoot), '<TMP_A4_RED>')

  const log = [
    `# A4 决策对比台「先红」复现日志（零污染隔离运行）`,
    `timestamp: ${new Date().toISOString()}`,
    `base_pre_fix_commit: ${baseFull}`,
    `test_source_head: ${headRev}`,
    `node: ${process.version}`,
    `pre_fix_files_from_base:`,
    ...PRE_FIX_FILES.map((f) => `  - ${f}`),
    `command: node node_modules/vitest/vitest.mjs run --config <TMP_A4_RED>/vitest.red.config.mjs --reporter=verbose --no-color`,
    `exit_code: ${res.status ?? -1}`,
    ``,
    `--- STDOUT ---`,
    stripTmp(res.stdout),
    `--- STDERR ---`,
    stripTmp(res.stderr),
  ].join('\n')

  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, log, 'utf8')
  console.log(`[reproduce-a4-red] wrote ${outPath} (exit_code=${res.status ?? -1})`)
  if (res.status === 0) {
    console.warn('[reproduce-a4-red] WARNING: 预期修复前先红（非零退出），但本次 exit_code=0')
  }
} finally {
  rmSync(tmpRoot, { recursive: true, force: true })
}
