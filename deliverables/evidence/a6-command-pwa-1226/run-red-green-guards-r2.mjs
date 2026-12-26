#!/usr/bin/env node
/**
 * A6 返修二轮（Requirement 4）G2 同型收口 + {q} 覆盖「先红后绿」变异验证。
 *
 * 验证项：
 *  1. G3-fe-subsite-filter-unit：绕过 directSubLinks 后 command-pwa-a6.test.ts -t 子站提取 必须变红（首轮漏网，补 {q} 后真红）；
 *  2. G2-shortcuts-bare-slash：恢复 keyboard-shortcuts-dialog.tsx 裸 / 派发 navhub:focus-search 后必须变红；
 *  3. G2-bento-stale-badge：bento-block-widgets.tsx 退回 badge="⌘K" 后必须变红；
 *  4. G2-entry-groups-stale：entry-groups.tsx 退回 '⌘K /' 后必须变红；
 *  5. G2-settings-panel-stale：settings-panel.tsx 退回 >⌘K 或 /< 后必须变红。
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
    id: 'G3-fe-subsite-filter-unit',
    desc: '绕过 directSubLinks，验证补强后的 command-pwa-a6.test.ts 查 Google 能够真红捕获 {q} 泄漏',
    files: webPair('src/lib/search/spotlight-quick-jumps.ts'),
    target: 'const links = directSubLinks(site.actions)',
    replacement: 'const links = site.actions',
    vitestArgs: ['apps/web/test/command-pwa-a6.test.ts', '-t', '子站提取'],
  },
  {
    id: 'G2-shortcuts-bare-slash',
    desc: '恢复 KeyboardShortcutsDialog 裸 / 派发 navhub:focus-search',
    files: webPair('src/components/keyboard-shortcuts-dialog.tsx'),
    target: "       * 时仍劫持裸 /；顶栏搜索框聚焦由 Ctrl/⌘+K（topSearchHotkeyMatches）负责。\n       */",
    replacement: "       * 时仍劫持裸 /；顶栏搜索框聚焦由 Ctrl/⌘+K（topSearchHotkeyMatches）负责。\n       */\n      if (e.key === '/' && bare) { e.preventDefault(); window.dispatchEvent(new CustomEvent('navhub:focus-search', { detail: { ai: false } })); return }",
    vitestArgs: ['apps/web/test/command-pwa-a6-behavior.test.ts', '-t', 'KeyboardShortcutsDialog'],
  },
  {
    id: 'G2-bento-stale-badge',
    desc: '将 BentoSearchBlock 徽标退回硬编码 badge="⌘K"',
    files: webPair('src/components/diy/bento-block-widgets.tsx'),
    target: 'badge={hotkeyLabel}',
    replacement: 'badge="⌘K"',
    vitestArgs: ['apps/web/test/command-pwa-a6-behavior.test.ts', '-t', 'BentoSearchBlock'],
  },
  {
    id: 'G2-entry-groups-stale',
    desc: "将 entry-groups.tsx defaultBadge 退回 '⌘K /'",
    files: webPair('src/components/user-center/dashboard/entry-groups.tsx'),
    target: "defaultBadge: spotlightHotkeyHint('both', 'Ctrl'),",
    replacement: "defaultBadge: '⌘K /',",
    vitestArgs: ['apps/web/test/command-pwa-a6-behavior.test.ts', '-t', 'BentoSearchBlock'],
  },
  {
    id: 'G2-settings-panel-stale',
    desc: '将 settings-panel.tsx 快捷键文本退回 >⌘K 或 /<',
    files: webPair('src/components/user-center/settings-panel.tsx'),
    target: '{spotlightHotkeyHint(value.spotlightShortcut, modKey)}',
    replacement: '⌘K 或 /',
    vitestArgs: ['apps/web/test/command-pwa-a6-behavior.test.ts', '-t', 'BentoSearchBlock'],
  },
]

const logLines = [`# A6 R2 Red-Green Guard Verification (${new Date().toISOString()})`, `ROOT=${ROOT}`]
let allCaught = true

function summarize(text) {
  return text
    .split(/\r?\n/)
    .filter((l) => /(×|FAIL|AssertionError|Expected|Received|Test Files|Tests\s+\d|Error:)/.test(l))
    .slice(0, 16)
    .join('\n')
}

for (const m of MUTATIONS) {
  const backups = m.files.map((fp) => {
    const raw = readFileSync(fp)
    return { fp, raw, hash: sha256(raw) }
  })
  logLines.push(`\n## [MUTATION] ${m.id} — ${m.desc}`)
  try {
    for (const b of backups) {
      let text = b.raw.toString('utf8')
      const hasCRLF = text.includes('\r\n')
      if (hasCRLF) text = text.replace(/\r\n/g, '\n')
      const idx = text.indexOf(m.target)
      if (idx === -1) throw new Error(`target not found in ${b.fp}: ${m.target}`)
      if (text.indexOf(m.target, idx + 1) !== -1) throw new Error(`target not unique in ${b.fp}: ${m.target}`)
      text = text.replace(m.target, () => m.replacement)
      if (hasCRLF) text = text.replace(/\n/g, '\r\n')
      writeFileSync(b.fp, Buffer.from(text, 'utf8'))
    }
    const res = runVitest(m.vitestArgs)
    const caught = res.status !== 0
    if (!caught) allCaught = false
    logLines.push(`CMD: pnpm exec vitest run ${m.vitestArgs.join(' ')}`)
    logLines.push(`RED_EXIT=${res.status} CAUGHT=${caught}`)
    logLines.push(summarize(res.stdout + '\n' + res.stderr))
  } finally {
    for (const b of backups) {
      writeFileSync(b.fp, b.raw)
      const after = sha256(readFileSync(b.fp))
      if (after !== b.hash) throw new Error(`RESTORE HASH MISMATCH: ${b.fp}`)
    }
    logLines.push(`RESTORED_SHA256_OK: ${backups.map((b) => b.hash.slice(0, 12)).join(', ')}`)
  }
}

logLines.push('\n## [GREEN] Full A6 Core Guard Suite After Byte-Exact Restore')
const greenArgs = [
  'apps/web/test/command-pwa-a6.test.ts',
  'apps/web/test/command-pwa-a6-behavior.test.ts',
  'apps/web/test/home-task-capsule-hub.test.ts',
  'apps/api/test/search-actions-subsites.test.ts',
]
const green = runVitest(greenArgs)
logLines.push(`CMD: pnpm exec vitest run ${greenArgs.join(' ')}`)
logLines.push(`GREEN_EXIT=${green.status}`)
logLines.push(green.stdout.trim())

logLines.push(`\nSUMMARY: red_caught=${allCaught ? MUTATIONS.length : 'PARTIAL'}/${MUTATIONS.length}, green_exit=${green.status}`)
const out = logLines.join('\n') + '\n'
writeFileSync(join(LOG_DIR, 'red-green-guard-r2.txt'), out, 'utf8')
console.log(out)
if (!allCaught || green.status !== 0) process.exit(1)
