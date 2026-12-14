/**
 * 视频采集子系统升级（2026-11-05）的回归锚点。
 *
 * 覆盖升级方案的四类改动：
 *   A. B 站域名断言（bili-parse 匿名端点不再把任意 URL 转发给第三方解析站）；
 *   B. 死链探活覆盖非内置平台（此前 vimeo/ted/… 一律 healthy，巡检空转）；
 *   C. 双层租约（中枢 KV CAS）、指标 max 合并与任务排队语义；
 *   D. 解析引擎合规倒置（官方优先、第三方兜底/可关停）；
 *   E. bili-stream 的 DNS/IP 级 SSRF 校验与空闲看门狗；
 *   F. 假数据治理与路由状态码语义（源码守卫）。
 *
 * 写法沿用本仓先例：能离线单测的行为直接测；跑不起来的（要中枢/登录态）
 * 用源码守卫钉住关键写法。
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

function src(rel: string): string {
  return readFileSync(fileURLToPath(new URL(`../src/${rel}`, import.meta.url)), 'utf8')
}

/** 去掉注释，避免「注释里写了旧代码」导致守卫误判（同 video-api-guards） */
function stripComments(code: string): string {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
}

// 本文件的 import 图里只有任务队列/锁需要中枢适配器：mock 掉 github，
// 顺便绕开 next-auth 在 vitest 下的解析问题（见 video-write-guard.ts 头注释）
vi.mock('@/lib/github', () => ({
  commitFile: vi.fn(async () => ({ ok: true })),
  getFileContent: vi.fn(async () => ({ navigationItems: [] })),
  readStorageFresh: vi.fn(async () => null),
  getStorageVersionStrict: vi.fn(async () => null),
  getFileContentWithStatus: vi.fn(async () => ({ data: { navigationItems: [] }, degraded: false })),
  invalidateContentCache: vi.fn(),
}))

// 任务队列的 worker 只在本文件里跑到 mock 报告即可（真实引擎另测）
vi.mock('@/lib/video-harvester', () => ({
  runVideoHarvestAndRotation: vi.fn(async () => ({
    timestamp: 0,
    dryRun: true,
    totalCheckedCategories: 0,
    totalHarvestedCount: 0,
    totalAddedCount: 0,
    totalReplacedCount: 0,
    additions: [],
    replacements: [],
    degradedKeywords: [],
    categorySummaries: [],
  })),
  VideoShrinkBlockedError: class VideoShrinkBlockedError extends Error {},
}))

/**
 * 2026-12-05 R64/R71（W4b）：探活/采集已改走 ssrf-guard（safeFetch/guardedFetch，
 * node:http 直连），桩全局 fetch 再也打不到出站层。这里在模块边界把守卫换成
 * 「转发当前全局 fetch」的薄壳：B 节的 HEAD/GET 探活与 D 节的 wbi nav 仍按桩
 * Response 被测（D 节尤其依赖 nav 经桩 fetch 快速失败），SSRF 五道防线由
 * ssrf-* 测试单独覆盖。壳每次调用都读 globalThis.fetch（不用模块加载时的
 * 快照）；重定向按真实守卫口径模拟（仅 301/302/303/307/308 跟随，每跳调实际
 * isHostAllowed，不合规即抛 SsrfBlockedError）。
 * 例外：E 节第 1 条要测真实守卫的 DNS 后 IP 校验，那里用 vi.doMock 临时换回
 * 真实模块（见该用例内注释），不走这个壳。
 */
vi.mock('@/lib/ssrf-guard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ssrf-guard')>()
  type ForwardStubResponse = {
    ok: boolean
    status?: number
    headers?: Headers
    body?: { cancel?: () => Promise<void> }
    arrayBuffer?: () => Promise<ArrayBuffer>
    json?: () => Promise<unknown>
    text?: () => Promise<string>
  }
  async function forwardSafeBody(response: ForwardStubResponse): Promise<Uint8Array> {
    if (typeof response.arrayBuffer === 'function') {
      return new Uint8Array(await response.arrayBuffer())
    }
    if (typeof response.json === 'function') {
      return new TextEncoder().encode(JSON.stringify(await response.json()))
    }
    if (typeof response.text === 'function') {
      return new TextEncoder().encode(await response.text())
    }
    return new Uint8Array(0)
  }
  return {
    ...actual,
    safeFetch: async (
      rawUrl: string,
      options: { method?: string; headers?: Record<string, string>; signal?: AbortSignal } = {},
    ) => {
      const response = (await globalThis.fetch(rawUrl, {
        method: options.method,
        headers: options.headers,
        signal: options.signal,
        redirect: 'manual',
      })) as unknown as ForwardStubResponse
      return {
        ok: response.ok,
        status: response.status ?? (response.ok ? 200 : 500),
        headers: response.headers ?? new Headers(),
        body: await forwardSafeBody(response),
        finalUrl: rawUrl,
        pinnedIp: null,
        redirects: [],
      }
    },
    guardedFetch: async (
      rawUrl: string,
      options: { maxRedirects?: number; allowedHosts?: readonly string[]; signal?: AbortSignal } = {},
      init: RequestInit = {},
    ) => {
      let current = rawUrl
      const maxRedirects = options.maxRedirects ?? 3
      const signal = options.signal ?? init.signal ?? undefined
      for (let hop = 0; hop <= maxRedirects; hop++) {
        const response = (await globalThis.fetch(current, {
          ...init,
          signal,
          redirect: 'manual',
        })) as unknown as ForwardStubResponse
        if ([301, 302, 303, 307, 308].includes(response.status ?? 0)) {
          const location = response.headers?.get?.('location')
          if (!location) return { response, finalUrl: current }
          await response.body?.cancel?.().catch(() => {})
          if (hop >= maxRedirects) {
            throw new actual.SsrfBlockedError(`重定向次数超过上限 (${maxRedirects})`)
          }
          const next = new URL(location, current)
          const hopHost = next.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
          if (!actual.isHostAllowed(hopHost, options.allowedHosts)) {
            throw new actual.SsrfBlockedError(`主机 ${hopHost} 不在域名白名单内`)
          }
          current = next.toString()
          continue
        }
        return { response, finalUrl: current }
      }
      throw new actual.SsrfBlockedError(`重定向次数超过上限 (${maxRedirects})`)
    },
  }
})

const { normalizeBilibiliTarget } = await import('../src/lib/video-bilibili-hd-url')
const { probeVideoAvailability } = await import('../src/lib/video-deadlink-sweeper')
const metrics = await import('../src/lib/video-harvest-metrics')
const parser = await import('../src/lib/video-bilibili-hd-parser')

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

afterAll(() => {
  vi.resetModules()
})

// ---------------------------------------------------------------------------
// A. B 站域名断言
// ---------------------------------------------------------------------------
describe('A：normalizeBilibiliTarget 只放行 B 站域（P0-4 任意 URL 中继）', () => {
  it('B 站域（含 www / b23.tv 短链）照常放行', () => {
    expect(normalizeBilibiliTarget({ url: 'https://www.bilibili.com/video/BV1MmUSB5Efw' }).bvid).toBe('BV1MmUSB5Efw')
    expect(normalizeBilibiliTarget({ url: 'https://b23.tv/ab3cd9' }).canonicalUrl).toContain('b23.tv')
  })

  it('非 B 站 http(s) URL 直接拒绝，不再转发给第三方解析站', () => {
    expect(() => normalizeBilibiliTarget({ url: 'https://evil.example.com/steal?u=1' })).toThrow(/仅支持 B 站/)
    expect(() => normalizeBilibiliTarget({ url: 'http://127.0.0.1:8787/internal' })).toThrow(/仅支持 B 站/)
  })

  it('含 BV 号的内容不受影响（强标识优先于域名判断）', () => {
    const target = normalizeBilibiliTarget({ url: ' BV1MmUSB5Efw ' })
    expect(target.bvid).toBe('BV1MmUSB5Efw')
    expect(target.canonicalUrl).toBe('https://www.bilibili.com/video/BV1MmUSB5Efw')
  })
})

// ---------------------------------------------------------------------------
// B. 死链探活覆盖非内置平台
// ---------------------------------------------------------------------------
describe('B：非内置平台的真实 HTTP 探测（此前一律 healthy，巡检空转）', () => {
  const item = {
    id: 'item_vimeo_1',
    title: 'Vimeo 教程',
    href: 'https://vimeo.com/123456789',
    videoConfig: { type: 'vimeo' },
  }

  function fetchWith(headStatus: number | 'reject', getStatus = 200) {
    return vi.fn(async (_input: unknown, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'HEAD') {
        if (headStatus === 'reject') throw new Error('connect ECONNREFUSED')
        return new Response(null, { status: headStatus })
      }
      return new Response(null, { status: getStatus })
    }) as unknown as typeof fetch
  }

  it('HEAD 200 → healthy；404 → dead；403 → unverified（防盗链不判死）', async () => {
    vi.stubGlobal('fetch', fetchWith(200))
    const ok = await probeVideoAvailability(item as never, 500)
    expect(ok.state).toBe('healthy')

    vi.stubGlobal('fetch', fetchWith(404))
    const gone = await probeVideoAvailability(item as never, 500)
    expect(gone.state).toBe('dead')

    vi.stubGlobal('fetch', fetchWith(403))
    const blocked = await probeVideoAvailability(item as never, 500)
    expect(blocked.state).toBe('unverified')
  })

  it('站点不支持 HEAD（405/501）时用 GET 复核', async () => {
    vi.stubGlobal('fetch', fetchWith(405, 200))
    const result = await probeVideoAvailability(item as never, 500)
    expect(result.state).toBe('healthy')
  })

  it('超时/网络错误仍是 unverified，绝不进删除分母', async () => {
    vi.stubGlobal('fetch', fetchWith('reject'))
    const result = await probeVideoAvailability(item as never, 500)
    expect(result.state).toBe('unverified')
  })

  it('非 http(s) 目标无从探测：保持 healthy 并注明原因', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy as unknown as typeof fetch)
    const result = await probeVideoAvailability(
      { id: 'x', title: 't', videoConfig: { type: 'custom' } } as never,
      500,
    )
    expect(result.state).toBe('healthy')
    expect(result.reason).toContain('跳过')
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// C1. 指标合并（max 语义，重启后接历史）
// ---------------------------------------------------------------------------
describe('C1：mergeVideoMetrics 取 max（hydrate 不翻倍历史）', () => {
  it('落盘值接上历史累计，后续进程内累加继续生效', () => {
    metrics.resetVideoMetricsForTest()
    metrics.mergeVideoMetrics({
      harvest: { runs: 7, failed: 1, added: 20, replaced: 0, degradedKeywords: 2 },
      sweep: { runs: 0, failed: 0, healthy: 0, dead: 0, unverified: 0, pruned: 0 },
      lastHarvestAt: 12345,
      lastSweepAt: null,
      lastError: null,
    })
    const hydrated = metrics.videoMetricsSnapshot()
    expect(hydrated.harvest.runs).toBe(7)
    expect(hydrated.harvest.added).toBe(20)
    expect(hydrated.lastHarvestAt).toBe(12345)

    metrics.recordHarvestRun({ ok: true, added: 3 })
    const snap = metrics.videoMetricsSnapshot()
    expect(snap.harvest.runs).toBe(8) // max(7,7) 之后 +1
    expect(snap.harvest.added).toBe(23) // max(20,20) 之后 +3
    expect(snap.lastHarvestAt).toBeGreaterThan(12345)
  })

  it('两边都是 0/缺失时不出 1970 时间戳', () => {
    metrics.resetVideoMetricsForTest()
    metrics.mergeVideoMetrics(null)
    const snap = metrics.videoMetricsSnapshot()
    expect(snap.lastHarvestAt).toBeNull()
    expect(snap.lastSweepAt).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// C2. 跨实例租约（mock 中枢 github 适配器）
// ---------------------------------------------------------------------------
describe('C2：acquireHarvestLease 的 CAS 能力探测与降级', () => {
  it('适配器不支持版本号（version=null）→ 降级为仅进程内锁，如实标注 degraded', async () => {
    const github = await import('@/lib/github')
    ;(github.getStorageVersionStrict as ReturnType<typeof vi.fn>).mockResolvedValue(null)
    ;(github.readStorageFresh as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce(null)
      .mockResolvedValue({ version: 1, owner: 'owner_a', expiresAt: Date.now() + 60_000, savedAt: Date.now() })
    const lock = await import('../src/lib/video-harvest-lock')
    const outcome = await lock.acquireHarvestLease('owner_a', 60_000)
    expect(outcome.success).toBe(true)
    expect(outcome.degraded).toBe(true)
  })

  it('他人持有未过期租约 → 拒绝；本人持有 → 续租放行', async () => {
    const github = await import('@/lib/github')
    const version = 42
    ;(github.getStorageVersionStrict as ReturnType<typeof vi.fn>).mockResolvedValue(version)
    ;(github.readStorageFresh as ReturnType<typeof vi.fn>).mockResolvedValue({
      version: 1,
      owner: 'instance_1',
      expiresAt: Date.now() + 60_000,
      savedAt: Date.now(),
    })
    ;(github.commitFile as ReturnType<typeof vi.fn>).mockClear().mockResolvedValue({ ok: true })

    const lock = await import('../src/lib/video-harvest-lock')
    const denied = await lock.acquireHarvestLease('instance_2', 60_000)
    expect(denied.success).toBe(false)
    expect(denied.error).toContain('instance_1')

    const renewed = await lock.acquireHarvestLease('instance_1', 60_000)
    expect(renewed.success).toBe(true)
    expect(github.commitFile).toHaveBeenCalledWith(
      'data/video-harvest-lock.json',
      expect.any(String),
      expect.any(String),
      undefined,
      1,
      version,
    )
  })

  it('释放时只清自己的租约', async () => {
    const github = await import('@/lib/github')
    ;(github.getStorageVersionStrict as ReturnType<typeof vi.fn>).mockResolvedValue(7)
    ;(github.readStorageFresh as ReturnType<typeof vi.fn>).mockResolvedValue({
      version: 1,
      owner: 'instance_1',
      expiresAt: Date.now() + 60_000,
      savedAt: Date.now(),
    })
    ;(github.commitFile as ReturnType<typeof vi.fn>).mockClear().mockResolvedValue({ ok: true })

    const lock = await import('../src/lib/video-harvest-lock')
    await lock.releaseHarvestLease('instance_9') // 他人：不写
    expect(github.commitFile).not.toHaveBeenCalled()
    await lock.releaseHarvestLease('instance_1') // 本人：清空
    expect(github.commitFile).toHaveBeenCalledTimes(1)
  })
})

// ---------------------------------------------------------------------------
// C3. 任务排队语义（锁被占 → 排队而非 409；队列满 → 类型化错误）
// ---------------------------------------------------------------------------
describe('C3：scheduleAndRunVideoHarvest 的排队语义', () => {
  it('锁被占时任务入队（pending + 排队中），队列满抛 HarvestBusyError(queue_full)', async () => {
    vi.resetModules()
    const queue = await import('../src/lib/video-task-queue')

    // 占住锁，模拟「已有任务在跑」
    expect(queue.videoTaskQueue.acquireLock('someone_else', 60_000).success).toBe(true)

    const first = await queue.scheduleAndRunVideoHarvest({ dryRun: true, trigger: 'admin' })
    expect(first.queued).toBe(true)
    expect(first.task.status).toBe('pending')
    expect(first.task.progress.stage).toContain('排队中')

    await queue.scheduleAndRunVideoHarvest({ dryRun: true, trigger: 'admin' })
    await queue.scheduleAndRunVideoHarvest({ dryRun: true, trigger: 'admin' })
    expect(queue.videoTaskQueue.getQueueDepth()).toBe(3)

    await expect(queue.scheduleAndRunVideoHarvest({ dryRun: true, trigger: 'admin' })).rejects.toMatchObject({
      name: 'HarvestBusyError',
      code: 'queue_full',
    })

    // 收尾：放锁并唤起队列，worker 跑的是文件级 mock（不打网络）
    queue.videoTaskQueue.releaseLock('someone_else')
    queue.videoTaskQueue.drainQueuedTasks()
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
})

// ---------------------------------------------------------------------------
// D. 解析引擎合规倒置 + 第三方关停
// ---------------------------------------------------------------------------
describe('D：解析引擎官方优先，第三方可关停', () => {
  it('引擎优先级：官方 WBI 在第三方（星之阁/米人）之前', () => {
    const code = stripComments(src('lib/video-bilibili-hd-parser.ts'))
    const wbi = code.indexOf("name: 'bilibili_wbi'")
    const xz = code.indexOf("name: 'xingzhige'")
    const mir6 = code.indexOf("name: 'mir6'")
    expect(wbi).toBeGreaterThan(0)
    expect(xz).toBeGreaterThan(wbi)
    expect(mir6).toBeGreaterThan(xz)
    expect(code).toContain('NAVHUB_BILI_DISABLE_THIRD_PARTY')
  })

  it('第三方关停后，官方通道失败 → 直接内嵌兜底，不向第三方转发', async () => {
    vi.stubEnv('NAVHUB_BILI_DISABLE_THIRD_PARTY', '1')
    parser.clearBilibiliHdStreamCache()
    // 全局 fetch 也掐断：bilibili-wbi 取 mixinKey 的 nav 接口走全局 fetch，必须快速失败
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network offline')
      }) as unknown as typeof fetch,
    )
    const seen: string[] = []
    const fetchImpl = (async (input: RequestInfo | URL) => {
      seen.push(String(input))
      throw new Error('network offline')
    }) as unknown as typeof fetch

    const result = await parser.resolveBilibiliHdStream({ bvid: 'BV1MmUSB5Efw' }, fetchImpl)
    expect(result.ok).toBe(false)
    expect(result.source).toBe('iframe_fallback')
    expect(seen.join('|')).not.toContain('xingzhige')
    expect(seen.join('|')).not.toContain('mir6')
    expect(result.errorReason).not.toContain('xingzhige')
  })

  it('默认配置下第三方兜底仍然可用（官方全挂时由星之阁救回）', async () => {
    vi.stubEnv('NAVHUB_BILI_DISABLE_THIRD_PARTY', '')
    parser.clearBilibiliHdStreamCache()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network offline')
      }) as unknown as typeof fetch,
    )
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (new URL(url).hostname === 'api.xingzhige.com') {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              bvid: 'BV1MmUSB5Efw',
              video: { title: '兜底成功', url: 'https://upos-sz-mirrorhw.bilivideo.com/x.mp4' },
            },
          }),
          { status: 200 },
        )
      }
      throw new Error('network offline')
    }) as unknown as typeof fetch

    const result = await parser.resolveBilibiliHdStream({ bvid: 'BV1MmUSB5Efw' }, fetchImpl)
    expect(result.ok).toBe(true)
    expect(result.source).toBe('xingzhige')
  })
})

// ---------------------------------------------------------------------------
// E. bili-stream 的 DNS/IP 级 SSRF 校验（mock DNS 指向内网）
// ---------------------------------------------------------------------------
describe('E：bili-stream 域名白名单之外的解析后 IP 校验', () => {
  it('白名单域名解析到受保护网段 → 403，且不打上游', async () => {
    vi.doMock('node:dns/promises', () => ({
      default: { lookup: async () => [{ address: '127.0.0.1' }] },
      lookup: async () => [{ address: '127.0.0.1' }],
    }))
    // 本文件顶部用 vi.mock 把 ssrf-guard 换成了转发壳（B/D 节需要）；这条用例
    // 要测的是真实守卫的 DNS 后 IP 校验，必须临时换回真实模块，否则壳会直接
    // 调桩 fetch、DNS mock 根本不起作用。doMock 覆盖同路径的 vi.mock 注册，
    // 只影响本次 resetModules 之后的 import（之后 G 节再 import 到的就是
    // 真实模块，那里不发请求，无影响）。
    vi.doMock('@/lib/ssrf-guard', async () => await vi.importActual('@/lib/ssrf-guard'))
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy as unknown as typeof fetch)
    vi.resetModules()
    const mod = await import('../src/app/api/videos/bili-stream/route')
    const request = new Request(
      'https://app.example.com/api/videos/bili-stream?url=https%3A%2F%2Fupos-sz-mirrorhw.bilivideo.com%2Fx.mp4',
    )
    const res = await (mod.GET as any)(request)
    expect(res.status).toBe(403)
    expect(((await res.json()) as { error?: string }).error).toContain('受限')
    expect(fetchSpy, 'SSRF 拦截发生在出站之前').not.toHaveBeenCalled()
    vi.doUnmock('node:dns/promises')
  })

  it('源码守卫：路由单次 guardedFetch（流式钉扎）+ 空闲看门狗（暂停播放不再永久占槽）', () => {
    const code = stripComments(src('app/api/videos/bili-stream/route.ts'))
    // 2026-12-05 R68：旧的「每跳 resolveAndCheck → 裸 fetch → 建连后复核」
    // 三段式已被单次 guardedFetch 取代（两次独立解析间的 DNS 重绑定窗口由此关闭），
    // 注释里提及旧名不算数，这里断的是代码层。
    expect(code).not.toMatch(/resolveAndCheck\s*\(/)
    expect(code).toMatch(/guardedFetchWithHeaderTimeout\s*\(/)
    expect(code).toMatch(/headerTimeoutOnly:\s*true/)
    expect(code).toMatch(/SsrfBlockedError/)
    expect(code).toMatch(/setInterval\s*\(/)
    expect(code).toMatch(/clearInterval\s*\(\s*watchdog\s*\)/)
    expect(code).toMatch(/GLOBAL_STREAM_BUDGET/)
    expect(code).toMatch(/resolveRateLimitKey\s*\(/)
  })
})

// ---------------------------------------------------------------------------
// G. 平台 URL 识别规则表（插件化第一步）：注册表交叉校验
// ---------------------------------------------------------------------------
describe('G：PLATFORM_URL_RULES 与平台注册表交叉校验', () => {
  it('规则覆盖注册表中除 custom（解析兜底）外的全部平台，且 platform 名全部有效', async () => {
    const harvester = await import('../src/lib/video-multi-platform-harvester')
    const { PLATFORM_URL_RULES, VIDEO_PLATFORM_REGISTRY } = harvester
    const registryKeys = new Set(Object.keys(VIDEO_PLATFORM_REGISTRY))

    for (const rule of PLATFORM_URL_RULES) {
      expect(
        registryKeys.has(rule.platform),
        `规则表里的 ${rule.platform} 不在注册表中（改了枚举/注册表没跟上）`,
      ).toBe(true)
      expect(rule.patterns.length).toBeGreaterThan(0)
      expect(typeof rule.build).toBe('function')
    }

    const covered = new Set(PLATFORM_URL_RULES.map((r) => r.platform))
    for (const key of registryKeys) {
      if (key === 'custom') continue
      expect(
        covered.has(key as keyof typeof VIDEO_PLATFORM_REGISTRY),
        `平台 ${key} 缺少 URL 识别规则——新增平台必须同时登记规则表与注册表`,
      ).toBe(true)
    }
    // custom 兜底之外不允许出现第二个「表外处理」的平台
    expect(registryKeys.size - covered.size).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// F. 假数据治理 + 路由语义守卫
// ---------------------------------------------------------------------------
describe('F：假数据治理与路由状态码语义（源码守卫）', () => {
  it('连接器不再编造互动数据（RSS 50000 / stars×10）与默认时长', () => {
    const code = stripComments(src('lib/video-multi-source-connector.ts'))
    expect(code).not.toMatch(/views:\s*50000/)
    expect(code).not.toMatch(/likes:\s*3500/)
    expect(code).not.toMatch(/stars\s*\*\s*10/)
    expect(code).not.toMatch(/durationSec:\s*1200/)
    expect(code).not.toMatch(/durationSec:\s*1800/)
  })

  it('harvest/task 不再把一切错误当 409；畸形 JSON 是 400', () => {
    const code = stripComments(src('app/api/videos/harvest/task/route.ts'))
    expect(code).toMatch(/HarvestBusyError/)
    expect(code).toMatch(/request\.json\(\)\.catch\(/)
    // 忙碌 409 与程序错误 500 分支并存，畸形 JSON 有自己的 400
    expect(code).toMatch(/status: 400/)
    expect(code).toMatch(/status: 409/)
    expect(code).toMatch(/status: 500/)
  })

  it('采集参数有钳制，不再接受任意大数字', () => {
    const harvest = stripComments(src('app/api/videos/harvest/route.ts'))
    expect(harvest).toMatch(/clampPositiveInt\s*\(/)
    const ai = stripComments(src('app/api/videos/ai-autonomous-harvest/route.ts'))
    expect(ai).toMatch(/clampPositiveInt\s*\(/)
  })

  it('主采集路径不再吞写失败（缩水拦截显式失败，版本冲突交给整体重放）', () => {
    const code = stripComments(src('lib/video-harvester.ts'))
    expect(code).toMatch(/isVideoShrinkBlock\s*\(/)
    expect(code).toMatch(/VideoShrinkBlockedError/)
    // 旧的「降级为临时应用模式」吞错误写法必须消失
    expect(code).not.toMatch(/降级为临时应用模式/)
  })

  it('cron 采集入口接入指标落盘；巡检报告落中枢 KV', () => {
    const cron = stripComments(src('app/api/cron/video-harvest/route.ts'))
    expect(cron).toMatch(/hydrateVideoMetrics\s*\(/)
    // 巡检执行层在 2026-11-13 从路由抽到 lib/video-health-sweep-service.ts，
    // 报告落盘的断言跟实现一起搬家；路由本身仍不得出现 commitFile
    // （历史整包覆盖事故的守卫），且必须委托给服务层。
    const service = stripComments(src('lib/video-health-sweep-service.ts'))
    expect(service).toMatch(/persistSweepReport\s*\(/)
    expect(service).toMatch(/scheduleVideoMetricsPersist\s*\(/)
    expect(service).toMatch(/hydrateVideoMetrics\s*\(/)
    expect(service).not.toMatch(/\bcommitFile\s*\(/)
    const sweep = stripComments(src('app/api/cron/video-health-sweep/route.ts'))
    expect(sweep).toMatch(/runHealthSweepPage\s*\(/)
    expect(sweep).not.toMatch(/\bcommitFile\s*\(/)
  })

  it('匿名端点错误响应不再外泄内部异常信息', () => {
    const webhook = stripComments(src('app/api/videos/webhook-harvest/route.ts'))
    expect(webhook).not.toMatch(/message:\s*\(error as Error\)\.message/)
    const harvest = stripComments(src('app/api/videos/harvest/route.ts'))
    expect(harvest).not.toMatch(/details:\s*\(error as Error\)\.message/)
  })
})

describe('cron video-harvest 路由 F2-07 状态码语义（行为测试）', () => {
  const SECRET = 'test-cron-secret-694'

  async function loadRoute(runAutonomousCycleImpl: () => Promise<unknown>) {
    vi.resetModules()
    vi.doMock('@/lib/video-harvest-service', () => ({
      runPolicyHarvest: vi.fn(async () => ({ ok: true, report: null })),
      runAutonomousCycle: vi.fn(runAutonomousCycleImpl),
      submitHarvestIndexNow: vi.fn(async () => ({ submitted: 0 })),
    }))
    vi.doMock('@/lib/webhook-notifier', () => ({
      sendHarvestWebhookNotification: vi.fn(async () => undefined),
    }))
    vi.doMock('@/lib/video-metrics-store', () => ({
      hydrateVideoMetrics: vi.fn(async () => undefined),
    }))
    vi.doMock('@/lib/seo/origin', () => ({
      configuredSiteOrigin: () => 'https://example.com',
    }))
    return import('../src/app/api/cron/video-harvest/route.ts')
  }

  function cronRequest(query: string): Request {
    return new Request(`https://example.com/api/cron/video-harvest?${query}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${SECRET}` },
    })
  }

  afterEach(() => {
    vi.doUnmock('@/lib/video-harvest-service')
    vi.doUnmock('@/lib/webhook-notifier')
    vi.doUnmock('@/lib/video-metrics-store')
    vi.doUnmock('@/lib/seo/origin')
    vi.resetModules()
    delete process.env.CRON_SECRET
  })

  it('非法 mode 回 400 invalid_mode，不再静默 success', async () => {
    process.env.CRON_SECRET = SECRET
    const route = await loadRoute(async () => ({ ok: true, attempts: 1, report: null }))
    const res = await route.POST(cronRequest('mode=bogus'))
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toBe('invalid_mode')
  })

  it('自主采集 CAS 冲突未落盘回 409 harvest_conflict 可重试', async () => {
    process.env.CRON_SECRET = SECRET
    const route = await loadRoute(async () => ({ ok: false, conflict: true, attempts: 3 }))
    const res = await route.POST(cronRequest('mode=autonomous'))
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.error).toBe('harvest_conflict')
    expect(body.retryable).toBe(true)
    expect(body.attempts).toBe(3)
  })
})
