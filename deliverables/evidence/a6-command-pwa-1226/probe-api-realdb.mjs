#!/usr/bin/env node
/**
 * 使用 Fastify app.inject() 对 6,671 站真实快照库（%TEMP% 只读副本）执行 A6 G3/场景包契约实测。
 * 无 TCP 回环依赖，直接走完整 buildServer(ctx) 路由与数据库查询链路。
 */
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildServer } from '../../../apps/api/src/server.ts'
import { createContext } from '../../../apps/api/src/context.ts'
import { loadConfig } from '../../../apps/api/src/config.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const LOGS = join(HERE, 'logs')
mkdirSync(LOGS, { recursive: true })

const dbPath = join(process.env.TEMP || tmpdir(), 'navhub-a6-evidence-db', 'navhub.db')
const cacheDir = mkdtempSync(join(tmpdir(), 'navhub-a6-models-'))

const config = loadConfig({
  mode: 'lite',
  sqlitePath: dbPath,
  embedding: {
    model: 'Xenova/bge-small-zh-v1.5',
    endpoint: 'https://hf-mirror.com',
    dtype: 'q8',
    cacheDir,
    dim: 512,
    enabled: false,
  },
  llm: { baseUrl: 'https://api.deepseek.com', apiKey: null, model: 'deepseek-chat', timeoutMs: 5000 },
  fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: 'NavHubA6Probe/1.0' },
  corsOrigins: ['*'],
})

const ctx = await createContext(config)
const app = await buildServer(ctx)
await app.ready()

try {
  const health = await app.inject({ method: 'GET', url: '/api/health' })
  const scenes = await app.inject({ method: 'GET', url: '/api/scenes' })
  const scenesJson = scenes.json()

  const baidu = await app.inject({ method: 'GET', url: '/api/search?q=' + encodeURIComponent('百度') + '&limit=10' })
  const baiduJson = baidu.json()
  const baiduParents = (baiduJson.hits ?? [])
    .filter((h) => Array.isArray(h.site?.actions) && h.site.actions.length > 0)
    .map((h) => ({
      id: h.site.id,
      title: h.site.title,
      url: h.site.url,
      actionCount: h.site.actions.length,
      sampleActions: h.site.actions.slice(0, 6).map((a) => ({ id: a.id, label: a.label, urlTemplate: a.urlTemplate })),
    }))

  const github = await app.inject({ method: 'GET', url: '/api/search?q=GitHub&limit=10' })
  const githubJson = github.json()
  const githubParents = (githubJson.hits ?? [])
    .filter((h) => Array.isArray(h.site?.actions) && h.site.actions.length > 0)
    .map((h) => ({
      id: h.site.id,
      title: h.site.title,
      url: h.site.url,
      actionCount: h.site.actions.length,
      sampleActions: h.site.actions.slice(0, 6).map((a) => ({ id: a.id, label: a.label, urlTemplate: a.urlTemplate })),
    }))

  // 独立子站/无 actions 站点查证（G3 降格）
  const baiduFanyi = await app.inject({ method: 'GET', url: '/api/search?q=' + encodeURIComponent('百度翻译') + '&limit=5' })
  const fanyiJson = baiduFanyi.json()
  const fanyiHits = (fanyiJson.hits ?? []).map((h) => ({
    id: h.site?.id,
    title: h.site?.title,
    url: h.site?.url,
    actionCount: h.site?.actions?.length ?? 0,
  }))

  const figma = await app.inject({ method: 'GET', url: '/api/search?q=Figma&limit=5' })
  const figmaJson = figma.json()
  const figmaHits = (figmaJson.hits ?? []).map((h) => ({
    id: h.site?.id,
    title: h.site?.title,
    url: h.site?.url,
    actionCount: h.site?.actions?.length ?? 0,
  }))

  // 场景包统计
  const sceneStats = {
    status: scenes.statusCode,
    bytes: Buffer.byteLength(scenes.body, 'utf8'),
    ok: scenesJson.ok,
    degraded: scenesJson.degraded ?? null,
    total: scenesJson.total ?? scenesJson.scenes?.length ?? 0,
    nonEmptyCount: (scenesJson.scenes ?? []).filter((s) => (s.siteCount ?? 0) > 0).length,
    sample: (scenesJson.scenes ?? []).slice(0, 6).map((s) => ({ id: s.id, title: s.title, siteCount: s.siteCount, stepCount: s.stepCount })),
  }

  const out = {
    timestamp: new Date().toISOString(),
    mode: 'fastify-app-inject (real 6671-site SQLite snapshot copy)',
    health: { status: health.statusCode, body: health.json() },
    scenes: sceneStats,
    searchBaidu: {
      status: baidu.statusCode,
      bytes: Buffer.byteLength(baidu.body, 'utf8'),
      hitCount: baiduJson.hits?.length ?? 0,
      parentsWithActions: baiduParents,
    },
    searchGithub: {
      status: github.statusCode,
      bytes: Buffer.byteLength(github.body, 'utf8'),
      hitCount: githubJson.hits?.length ?? 0,
      parentsWithActions: githubParents,
    },
    searchBaiduFanyi: {
      status: baiduFanyi.statusCode,
      hits: fanyiHits,
    },
    searchFigma: {
      status: figma.statusCode,
      hits: figmaHits,
    },
  }

  writeFileSync(join(LOGS, 'api-realdb-inject.json'), JSON.stringify(out, null, 2) + '\n', 'utf8')
  const txt = [
    `# A6 Real-DB Fastify app.inject() Probe (${out.timestamp})`,
    `DB=${dbPath}`,
    `HEALTH=HTTP ${out.health.status} ok=${out.health.body?.ok}`,
    `SCENES=HTTP ${sceneStats.status} bytes=${sceneStats.bytes} ok=${sceneStats.ok} degraded=${sceneStats.degraded} total=${sceneStats.total} nonEmpty=${sceneStats.nonEmptyCount}`,
    `  SAMPLES=${JSON.stringify(sceneStats.sample)}`,
    `SEARCH_BAIDU=HTTP ${out.searchBaidu.status} bytes=${out.searchBaidu.bytes} hits=${out.searchBaidu.hitCount} parentsWithActions=${baiduParents.length}`,
    `  PARENTS=${JSON.stringify(baiduParents)}`,
    `SEARCH_GITHUB=HTTP ${out.searchGithub.status} bytes=${out.searchGithub.bytes} hits=${out.searchGithub.hitCount} parentsWithActions=${githubParents.length}`,
    `  PARENTS=${JSON.stringify(githubParents)}`,
    `SEARCH_BAIDU_FANYI=HTTP ${out.searchBaiduFanyi.status} hits=${JSON.stringify(fanyiHits)}`,
    `SEARCH_FIGMA=HTTP ${out.searchFigma.status} hits=${JSON.stringify(figmaHits)}`,
  ]
  writeFileSync(join(LOGS, 'api-realdb-inject.txt'), txt.join('\n') + '\n', 'utf8')
  console.log(txt.join('\n'))
} finally {
  await app.close()
  await ctx.close()
}
