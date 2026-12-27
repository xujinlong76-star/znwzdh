#!/usr/bin/env node
/**
 * A6 守卫「先红后绿」变异验证脚本（仅在隔离 worktree 运行）。
 *
 * 每项变异：
 *  1. 按字节备份目标文件（含 overlay 与镜像双份）并计算原始 SHA-256；
 *  2. 注入单点缺陷（验证目标串唯一命中）；
 *  3. 跑对应定向 vitest 用例，断言 exit !== 0（证明守卫真红）；
 *  4. finally 中按字节还原并断言 SHA-256 完全一致；
 *  5. 全部变异结束后重跑完整 4 个 A6 核心测试文件，断言 exit === 0（真绿）。
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..', '..', '..')
const LOG_DIR = join(HERE, 'logs')
mkdirSync(LOG_DIR, { recursive: true })

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')

function runVitest(args) {
  const res = spawnSync(
    process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
    ['exec', 'vitest', 'run', ...args],
    {
      cwd: ROOT,
      encoding: 'utf8',
      shell: process.platform === 'win32',
      maxBuffer: 16 * 1024 * 1024,
    },
  )
  return {
    status: res.status ?? -1,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  }
}

function webPair(rel) {
  return [join(ROOT, 'apps/web-overlay', rel), join(ROOT, 'apps/web', rel)]
}

const MUTATIONS = [
  {
    id: 'G1-home-task-event',
    desc: '移除 HomeTaskCapsuleHub 对 HOME_TASK_SELECT_EVENT 的监听',
    files: webPair('src/components/home-task-capsule-hub.tsx'),
    target: 'window.addEventListener(HOME_TASK_SELECT_EVENT, onTaskSelect)',
    replacement: '/* MUTATION G1: removed HOME_TASK_SELECT_EVENT listener */',
    vitestArgs: ['apps/web/test/command-pwa-a6-behavior.test.ts', '-t', 'G1：'],
  },
  {
    id: 'G2-hero-hotkey-and-event',
    desc: '把命令面板按钮退回旧键位 ⌘K 与旧事件 navhub:focus-search',
    files: webPair('src/components/home-task-capsule-hub.tsx'),
    edits: [
      {
        target: "window.dispatchEvent(new CustomEvent('open-spotlight'))",
        replacement: "window.dispatchEvent(new CustomEvent('navhub:focus-search'))",
      },
      {
        target: '              {spotlightKeyLabel}',
        replacement: '              ⌘K',
      },
    ],
    vitestArgs: ['apps/web/test/command-pwa-a6-behavior.test.ts', '-t', 'G2：'],
  },
  {
    id: 'G3-fe-subsite-filter',
    desc: '前端子站提取绕过 directSubLinks（放行 {q} 搜索模板与非法 scheme）',
    files: webPair('src/lib/search/spotlight-quick-jumps.ts'),
    target: 'const links = directSubLinks(site.actions)',
    replacement: 'const links = site.actions',
    vitestArgs: ['apps/web/test/command-pwa-a6-behavior.test.ts', '-t', 'G3：'],
  },
  {
    id: 'G3-api-actions-passthrough',
    desc: '后端行映射剥离 actions（使 /api/search 不再透传 ECOSYSTEM_MAP / metadata.actions）',
    files: [join(ROOT, 'packages/store/src/repository/dialect.ts')],
    target: 'actions: Array.isArray(metaParsed.actions) ? (metaParsed.actions as Site["actions"]) : enhanced.actions,',
    replacement: 'actions: undefined,',
    vitestArgs: ['apps/api/test/search-actions-subsites.test.ts'],
  },
  {
    id: 'G6-spotlight-task-enter',
    desc: 'Spotlight 回车打开首页任务时去掉 HOME_TASK_SELECT_EVENT 派发',
    files: webPair('src/hooks/use-spotlight-controller.ts'),
    target: 'window.dispatchEvent(new CustomEvent(HOME_TASK_SELECT_EVENT, { detail: { taskId: item.taskId } }))',
    replacement: '/* MUTATION G6: removed task select dispatch */',
    vitestArgs: ['apps/web/test/command-pwa-a6-behavior.test.ts', '-t', 'G6/G7：'],
  },
  {
    id: 'G7-scenes-negative-cache',
    desc: '禁用 /api/hub/scenes 失败后的负缓存冷却窗口判断',
    files: webPair('src/hooks/use-spotlight-controller.ts'),
    target: 'if (Date.now() < scenesRetryAfterRef.current) return',
    replacement: '/* MUTATION G7: disabled negative cache cooldown */',
    vitestArgs: ['apps/web/test/command-pwa-a6-behavior.test.ts', '-t', '负缓存冷却'],
  },
  {
    id: 'G7-guide-unmount-cleanup',
    desc: '移除 PwaHomeGuide 卸载清理复制定时器 clearTimeout',
    files: webPair('src/components/pwa-home-guide.tsx'),
    target: `      if (copyTimerRef.current !== null) {\n        window.clearTimeout(copyTimerRef.current)\n        copyTimerRef.current = null\n      }`,
    replacement: '      /* MUTATION G7: skipped clearTimeout on unmount */',
    vitestArgs: ['apps/web/test/command-pwa-a6-behavior.test.ts', '-t', '定时器在卸载时被清理'],
  },
  {
    id: 'G7-cmd-pwa-guide',
    desc: '移除 Spotlight 系统指令 cmd-pwa-guide',
    files: webPair('src/components/search/omnibar-extensions.tsx'),
    target: "id: 'cmd-pwa-guide',",
    replacement: "id: 'cmd-pwa-guide-removed',",
    vitestArgs: ['apps/web/test/command-pwa-a6-behavior.test.ts', '-t', '系统指令'],
  },
]

const logLines = []
const log = (s) => {
  process.stdout.write(s + '\n')
  logLines.push(s)
}

function summarizeOutput(text) {
  return text
    .split(/\r?\n/)
    .filter((l) =>
      /(×|FAIL|AssertionError|Expected|Received|Test Files|Tests\s+\d|Error:|EXIT)/.test(l),
    )
    .slice(0, 20)
    .join('\n')
}

log(`# A6 Red-Green Guard Verification (${new Date().toISOString()})`)
log(`ROOT=${ROOT}`)
let allRedCaught = true

for (const m of MUTATIONS) {
  const backups = m.files.map((fp) => {
    const raw = readFileSync(fp)
    return { fp, raw, hash: sha256(raw) }
  })
  log(`\n## [MUTATION] ${m.id} — ${m.desc}`)
  try {
    const edits = m.edits ?? [{ target: m.target, replacement: m.replacement }]
    for (const b of backups) {
      let text = b.raw.toString('utf8')
      const hasCRLF = text.includes('\r\n')
      if (hasCRLF) text = text.replace(/\r\n/g, '\n')
      for (const e of edits) {
        const idx = text.indexOf(e.target)
        if (idx === -1) throw new Error(`target not found in ${b.fp}: ${e.target}`)
        if (text.indexOf(e.target, idx + 1) !== -1) throw new Error(`target not unique in ${b.fp}: ${e.target}`)
        text = text.replace(e.target, () => e.replacement)
      }
      if (hasCRLF) text = text.replace(/\n/g, '\r\n')
      writeFileSync(b.fp, Buffer.from(text, 'utf8'))
    }
    const res = runVitest(m.vitestArgs)
    const caught = res.status !== 0
    if (!caught) allRedCaught = false
    log(`CMD: pnpm exec vitest run ${m.vitestArgs.join(' ')}`)
    log(`RED_EXIT=${res.status} CAUGHT=${caught}`)
    log(summarizeOutput(res.stdout + '\n' + res.stderr))
  } finally {
    for (const b of backups) {
      writeFileSync(b.fp, b.raw)
      const afterHash = sha256(readFileSync(b.fp))
      if (afterHash !== b.hash) {
        throw new Error(`RESTORE HASH MISMATCH for ${b.fp}: ${afterHash} !== ${b.hash}`)
      }
    }
    log(`RESTORED_SHA256_OK: ${backups.map((b) => b.hash.slice(0, 12)).join(', ')}`)
  }
}

log('\n## [GREEN] Full A6 Core Guard Suite After Byte-Exact Restore')
const greenArgs = [
  'apps/web/test/command-pwa-a6.test.ts',
  'apps/web/test/command-pwa-a6-behavior.test.ts',
  'apps/web/test/home-task-capsule-hub.test.ts',
  'apps/api/test/search-actions-subsites.test.ts',
]
const green = runVitest(greenArgs)
log(`CMD: pnpm exec vitest run ${greenArgs.join(' ')}`)
log(`GREEN_EXIT=${green.status}`)
log(green.stdout.trim())
if (green.stderr.trim()) log('STDERR:\n' + green.stderr.trim())

const summary = `\nSUMMARY: red_caught=${allRedCaught ? MUTATIONS.length : 'PARTIAL'}/${MUTATIONS.length}, green_exit=${green.status}`
log(summary)
writeFileSync(join(LOG_DIR, 'red-green-guard.txt'), logLines.join('\n') + '\n', 'utf8')
if (!allRedCaught || green.status !== 0) process.exit(1)
