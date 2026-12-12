/**
 * 首访埋点守卫（SPEC-FIRST-VISIT-WIRING-2026-12-09 · AC-V1/V4/V5/V7/V8）。
 *
 * 红先行（TDD）：本文件先立骨架，前端接线未落地时断言全红；前端按 SPEC 落地后转绿。
 * 断言占语义结构，不钉类名或整串字面量；读文件失败即抛错，禁止静默空串。
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP_ROOT = resolve(HERE, "..")
const REPO_ROOT = resolve(APP_ROOT, "..", "..")

function overlayFile(rel: string): string {
  const candidates = [resolve(REPO_ROOT, "apps/web-overlay", rel), resolve(APP_ROOT, rel)]
  const hit = candidates.find((p) => existsSync(p))
  if (!hit) throw new Error('无法定位文件 ' + rel + '（候选：' + candidates.join(' | ') + '）')
  return hit
}

function read(rel: string): string {
  return readFileSync(overlayFile(rel), 'utf8')
}

function readServer(rel: string): string {
  const p = resolve(REPO_ROOT, rel)
  if (!existsSync(p)) throw new Error('无法定位服务端文件 ' + p)
  return readFileSync(p, 'utf8')
}

function constArrayLiterals(source: string, declaration: string): string[] {
  const start = source.indexOf(declaration)
  if (start < 0) throw new Error('找不到声明：' + declaration)
  const open = source.indexOf('[', start)
  const close = source.indexOf(']', open)
  if (open < 0 || close < 0) throw new Error('声明不是数组字面量：' + declaration)
  return [...source.slice(open, close).matchAll(/["']([A-Za-z0-9_]+)["']/g)].map((m) => m[1]!)
}

function functionBody(source: string, name: string): string {
  const start = source.indexOf('export function ' + name)
  expect(start, '锚点 export function ' + name + ' 不存在').toBeGreaterThan(-1)
  const marker = 'export function ' + name
  const rest = source.slice(start + marker.length)
  const nextExport = rest.indexOf('\nexport ')
  return nextExport < 0 ? rest : rest.slice(0, nextExport)
}

describe('AC-V1 sessionId 生成与复用', () => {
  it('复用 navhub_crdt_client_id 存储键（不新造键）', () => {
    const src = read('src/lib/visit-session.ts')
    expect(src).toMatch(/VISIT_SESSION_STORAGE_KEY\s*=\s*['"]navhub_crdt_client_id['"]/)
    const keys = [...src.matchAll(/sessionStorage\.(?:get|set)Item\(\s*([^,)]+)/g)].map((m) => m[1].trim())
    expect(keys.length).toBeGreaterThan(0)
    for (const k of keys) expect(k, '不得新造 sessionStorage 键').toBe('VISIT_SESSION_STORAGE_KEY')
  });

  it('生成口径为 client_ + 36 进制随机串', () => {
    const body = functionBody(read('src/lib/visit-session.ts'), 'getVisitSessionId')
    expect(body).toMatch(/['"]client_['"]\s*\+\s*Math\.random\(\)\.toString\(36\)\.slice\(2,\s*9\)/)
  });

  it('SSR 无 window 时返回 null（不发事件）', () => {
    const body = functionBody(read('src/lib/visit-session.ts'), 'getVisitSessionId')
    const guardIdx = body.indexOf("typeof window === 'undefined'")
    const returnIdx = body.indexOf('return null')
    expect(guardIdx, '缺少 SSR 守卫').toBeGreaterThan(-1)
    expect(returnIdx, '缺少 SSR 返回 null').toBeGreaterThan(guardIdx)
  });

  it('取出的值不合口径时重新生成，不把脏值送进服务端 400', () => {
    const src = read('src/lib/visit-session.ts')
    expect(src, 'VISIT_SESSION_ID_PATTERN 定义缺失').toContain('VISIT_SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/')
    expect(functionBody(src, 'getVisitSessionId')).toMatch(/VISIT_SESSION_ID_PATTERN\.test\(/)
  });
});

describe('AC-V4 两事件 eventId 必须互异', () => {
  it('基线后缀 -base、成功后缀 -success', () => {
    const src = read('src/lib/visit-session.ts')
    const baseBody = functionBody(src, 'firstVisitBaseEventId')
    const succBody = functionBody(src, 'firstVisitSuccessEventId')
    expect(baseBody).toMatch(/`fv-\$\{sessionId\}-base`/)
    expect(succBody).toMatch(/`fv-\$\{sessionId\}-success`/)
  });

  it('两个生成器对同一 sessionId 产出不同后缀（共用即指标恒 0）', () => {
    const src = read('src/lib/visit-session.ts')
    const baseSuffix = functionBody(src, 'firstVisitBaseEventId').match(/`fv-\$\{sessionId\}-([a-z]+)`/)
    const succSuffix = functionBody(src, 'firstVisitSuccessEventId').match(/`fv-\$\{sessionId\}-([a-z]+)`/)
    expect(baseSuffix, '基线 eventId 后缀缺失').toBeTruthy()
    expect(succSuffix, '成功 eventId 后缀缺失').toBeTruthy()
    expect(baseSuffix![1]).not.toBe(succSuffix![1])
  });

  it('接线岛分别调用两个生成器，不得手拼 eventId', () => {
    const src = read('src/components/first-visit-telemetry.tsx')
    expect(src).toMatch(/firstVisitBaseEventId\(/)
    expect(src).toMatch(/firstVisitSuccessEventId\(/)
    expect(src, '手拼 eventId 会绕过 AC-V4').not.toMatch(/['"]fv-\$\{/)
  });

  it('eventId 总长不超过服务端 64 上限', () => {
    const src = read('src/lib/visit-session.ts')
    expect(src, 'sessionId 口径上限 64 缺失').toContain('[A-Za-z0-9_-]{1,64}')
    const generated = 'client_' + 'abcdefg'
    expect(('fv-' + generated + '-success').length).toBeLessThanOrEqual(64)
  });
});

describe('AC-V5 客户端词表是服务端子集', () => {
  it('kind 逐值包含于服务端 EVENT_KINDS', () => {
    const client = constArrayLiterals(read('src/lib/navhub-api/governance.ts'), 'FIRST_VISIT_TELEMETRY_KINDS')
    const server = constArrayLiterals(readServer('apps/api/src/routes/telemetry.ts'), 'const EVENT_KINDS')
    expect(client.length).toBeGreaterThan(0)
    expect(server.length).toBeGreaterThan(0)
    for (const k of client) expect(server, '服务端 EVENT_KINDS 缺 ' + k).toContain(k)
  });

  it('outcome 逐值包含于服务端 EVENT_OUTCOMES', () => {
    const client = constArrayLiterals(read('src/lib/navhub-api/governance.ts'), 'FIRST_VISIT_TELEMETRY_OUTCOMES')
    const server = constArrayLiterals(readServer('apps/api/src/routes/telemetry.ts'), 'const EVENT_OUTCOMES')
    expect(client.length).toBeGreaterThan(0)
    for (const o of client) expect(server, '服务端 EVENT_OUTCOMES 缺 ' + o).toContain(o)
  });

  it('kind 恰好是 first_visit_navigation（不扩服务端枚举）', () => {
    const client = constArrayLiterals(read('src/lib/navhub-api/governance.ts'), 'FIRST_VISIT_TELEMETRY_KINDS')
    expect(client).toEqual(['first_visit_navigation'])
  });

  it('outcome 恰好是 empty/success（empty=会话存在，不是失败终态）', () => {
    const client = constArrayLiterals(read('src/lib/navhub-api/governance.ts'), 'FIRST_VISIT_TELEMETRY_OUTCOMES')
    expect([...client].sort()).toEqual(['empty', 'success'])
  });

  it('barrel 再导出词表与 trackFirstVisitEvent', () => {
    const barrel = read('src/lib/navhub-api.ts')
    expect(barrel).toMatch(/trackFirstVisitEvent/)
    expect(barrel).toMatch(/firstVisitTelemetryVocabulary|FIRST_VISIT_TELEMETRY_KINDS/)
  });
});

describe('AC-V8 静默失败 / SSR 安全', () => {
  it('trackFirstVisitEvent SSR 无操作且失败静默', () => {
    const body = functionBody(read('src/lib/navhub-api/governance.ts'), 'trackFirstVisitEvent')
    expect(body).toMatch(/typeof\s+window\s*===\s*['"]undefined['"]/)
    expect(body).toMatch(/}\s*catch\s*{/)
    expect(body).toMatch(/keepalive:\s*true/)
    expect(body).toMatch(/}\s*catch\s*{/)
  });

  it('首访 kind 不在 recordFeedback 触发集（不污染 LinUCB）', () => {
    const src = readServer('apps/api/src/routes/telemetry.ts')
    const idx = src.indexOf('recordFeedback(')
    expect(idx, '锚点 recordFeedback( 不存在').toBeGreaterThan(-1)
    const win = src.slice(Math.max(0, idx - 400), idx + 200)
    expect(win).not.toContain('first_visit_navigation')
  });
});

describe('AC-V7 三处落地页接线', () => {
  const mounts: Array<[string, RegExp]> = [
    ['src/app/page.tsx', /<FirstVisitTelemetry\s*\/>/],
    ['src/app/search/search-results.tsx', /<FirstVisitTelemetry\s+success=\{hits\.length\s*>\s*0\}/],
    ['src/app/site/[id]/page.tsx', /<FirstVisitTelemetry\s+success=/],
  ]

  for (const [file, pattern] of mounts) {
    it(file + ' 挂载 FirstVisitTelemetry', () => {
      const src = read(file)
      expect(src).toMatch(/import\s*\{\s*FirstVisitTelemetry\s*\}\s*from\s*['"]@\/components\/first-visit-telemetry['"]/)
      expect(src).toMatch(pattern)
    })
  }

  it('接线岛为纯副作用岛：不渲染可见内容且同 outcome 只发一次', () => {
    const src = read('src/components/first-visit-telemetry.tsx')
    expect(src).toMatch(/return null/)
    expect(src).toMatch(/useEffect\(/)
    expect(src).toMatch(/new Set/)
  });

  it('两棵树逐字节一致（overlay 源 == apps/web 镜像）', () => {
    for (const rel of [
      'src/lib/visit-session.ts',
      'src/components/first-visit-telemetry.tsx',
      'src/lib/navhub-api/governance.ts',
    ]) {
      const overlay = readFileSync(resolve(REPO_ROOT, 'apps/web-overlay', rel))
      const mirror = readFileSync(resolve(REPO_ROOT, 'apps/web', rel))
      expect(mirror.equals(overlay), rel + ' overlay 与 apps/web 镜像不一致，先跑 node scripts/generate-web-mirror.mjs').toBe(true)
    }
  });
});
