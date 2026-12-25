#!/usr/bin/env node
/**
 * 研究包入库闸门 CLI（接线入口，纯本地零网络）。
 *
 * 用法：
 *   node scripts/research-ingest.mjs check
 *     校验登记表结构（含 source 枚举、ingestedFile 真实存在），
 *     打印 41 包状态分布；有问题 exit 1。CI verify-gates 步跑此命令。
 *   node scripts/research-ingest.mjs gate <packId> --rows <原文.json> --sample <抽审.json> [--existing-hosts <hosts.json>]
 *     对单包跑 evaluateIngestGate；不过 exit 1 并逐条打印 failures。
 *     rows/sample 均为 JSON 数组（sample 条目须带 url/host + status）。
 *   node scripts/research-ingest.mjs stage <packId> --rows <原文.json> --sample <抽审.json> [--existing-hosts <hosts.json>]
 *     闸门全绿才把 kept 行写到 scripts/research-ingest-staging/<packId>.json
 *     供人工核对后另行落 navigation.json 等目标文件；本命令绝不直写
 *     navigation.json/seed-data，绝不改登记表 status（改 ingested 须人工
 *     在落库 PR 里连同 ingestedFile 一起改，check 步会核文件真实存在）。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dedupeRows, evaluateIngestGate, validateRegistry } from './lib/research-ingest.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const registryPath = join(root, 'scripts/research-ingest-registry.json')
const registry = JSON.parse(readFileSync(registryPath, 'utf8'))

const arg = (name) => {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const readJsonArray = (path, label) => {
  const v = JSON.parse(readFileSync(path, 'utf8'))
  if (!Array.isArray(v)) throw new Error(`${label} 必须是 JSON 数组：${path}`)
  return v
}

const cmd = process.argv[2]
if (cmd === 'check') {
  const problems = validateRegistry(registry, {
    exists: (f) => existsSync(join(root, f)),
  })
  const counts = {}
  for (const p of registry.packs) counts[p.status] = (counts[p.status] ?? 0) + 1
  console.log(`登记 ${registry.packs.length} 包，状态分布 ${JSON.stringify(counts)}`)
  if (problems.length) {
    for (const p of problems) console.error(`✗ ${p}`)
    process.exit(1)
  }
  console.log('登记表校验通过（source 枚举 / ingestedFile 存在 / 未入库逐包写明差什么）')
} else if (cmd === 'gate' || cmd === 'stage') {
  const packId = process.argv[3]
  const pack = registry.packs.find((p) => p.id === packId)
  if (!pack) {
    console.error(`✗ 登记表无此包：${packId}`)
    process.exit(1)
  }
  if (pack.status === 'ingested') {
    console.error(`✗ ${packId} 已标 ingested，重复入库须先人工复核登记表`)
    process.exit(1)
  }
  const rows = readJsonArray(arg('--rows'), 'rows')
  const sample = readJsonArray(arg('--sample'), 'sample')
  const existingHosts = arg('--existing-hosts')
    ? readJsonArray(arg('--existing-hosts'), 'existing-hosts')
    : []
  const result = evaluateIngestGate({ pack, rows, sample, existingHosts })
  if (!result.ok) {
    for (const f of result.failures) console.error(`✗ ${f}`)
    process.exit(1)
  }
  console.log(`✓ ${packId} 过闸：kept=${result.kept} duplicates=${result.duplicates} noHost=${result.noHost}`)
  if (cmd === 'stage') {
    const { kept } = dedupeRows(rows, existingHosts)
    const dir = join(root, 'scripts/research-ingest-staging')
    mkdirSync(dir, { recursive: true })
    const out = join(dir, `${packId}.json`)
    writeFileSync(out, `${JSON.stringify(kept, null, 2)}\n`)
    console.log(`已写暂存 ${out}（人工核对后另行落目标文件，本命令未改登记表）`)
  }
} else {
  console.error('用法：research-ingest.mjs check | gate <packId> --rows f --sample f | stage <packId> --rows f --sample f')
  process.exit(2)
}
