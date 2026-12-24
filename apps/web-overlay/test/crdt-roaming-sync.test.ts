/**
 * CRDT 漫游同步（P1-3 3e：CAS 409 重放 + 单 op 16KB 上限 + 时间戳钳制）行为测试。
 *
 * 覆盖两块：
 *  1. lib/crdt-sync 新增纯逻辑：clampCrdtTimestamp / clampCrdtOperation /
 *     crdtPayloadBytes / planCrdtReplay（含常量口径）。这份是 core 的镜像，
 *     core 侧已有 crdt-cas-helpers.test.ts 钉同一语义；这里钉的是前端镜像
 *     本体，避免「core 测了、镜像漂移没人知道」。
 *  2. hooks/use-crdt-roaming 的同步状态机：首次拉取（成功/离线/报错）、
 *     dispatch 本地规约 + 广播 + 云端推送、409 合并重放（已落库/续推/
 *     3 轮耗尽保留队列）、413 超限 op 拆批、网络失败保留队列后拉取补推、
 *     响应形态异常、并发推送串行化、BroadcastChannel 收发与 presence 计数、
 *     enabled=false 不产生任何网络请求。
 *
 * 环境：仓库 vitest 是 node 环境、无 jsdom / @testing-library。hook 用极小
 * hooks 运行时（vi.mock('react')）真执行：useState/useRef/useCallback/
 * useEffect 按调用序槽位实现，setState 触发重渲染、effect 按 deps 语义
 * 运行并清理；BroadcastChannel / sessionStorage / window 用假件，
 * navhub-api 与 identity 用可控 mock，crdt-sync 与 crdt-presence 走真实现。
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clampCrdtOperation,
  clampCrdtTimestamp,
  CRDT_OP_FUTURE_SKEW_MS,
  CRDT_OP_PAST_WINDOW_MS,
  CRDT_OP_PAYLOAD_MAX_BYTES,
  crdtPayloadBytes,
  createCRDTOperation,
  planCrdtReplay,
  reduceOperationsToState,
  type CRDTOperation,
} from '@/lib/crdt-sync'

/* ------------------------------------------------------------------ *
 * 1. crdt-sync 纯逻辑：钳制 / 体积 / 重放规划
 * ------------------------------------------------------------------ */

const NOW = 1_700_000_000_000

describe('clampCrdtTimestamp：时间戳钳进 [now-30d, now+5min]', () => {
  it('窗口内原样返回，边界值不钳', () => {
    expect(clampCrdtTimestamp(NOW, NOW)).toBe(NOW)
    expect(clampCrdtTimestamp(NOW - 60_000, NOW)).toBe(NOW - 60_000)
    expect(clampCrdtTimestamp(NOW + CRDT_OP_FUTURE_SKEW_MS, NOW)).toBe(NOW + CRDT_OP_FUTURE_SKEW_MS)
    expect(clampCrdtTimestamp(NOW - CRDT_OP_PAST_WINDOW_MS, NOW)).toBe(NOW - CRDT_OP_PAST_WINDOW_MS)
  })

  it('未来时间戳钳到 now+5min：不能永久压制同实体的真实后续 op', () => {
    expect(clampCrdtTimestamp(NOW + 10 * 60_000, NOW)).toBe(NOW + 5 * 60_000)
    expect(clampCrdtTimestamp(NOW + 365 * 24 * 3600_000, NOW)).toBe(NOW + CRDT_OP_FUTURE_SKEW_MS)
  })

  it('过去时间戳钳到 now-30d：长离线队列不丢数据、只收窗口', () => {
    expect(clampCrdtTimestamp(NOW - 40 * 24 * 3600_000, NOW)).toBe(NOW - CRDT_OP_PAST_WINDOW_MS)
  })

  it('非有限数返回 now（NaN / ±Infinity 不毒化 LWW 比较）', () => {
    expect(clampCrdtTimestamp(Number.NaN, NOW)).toBe(NOW)
    expect(clampCrdtTimestamp(Number.POSITIVE_INFINITY, NOW)).toBe(NOW)
    expect(clampCrdtTimestamp(Number.NEGATIVE_INFINITY, NOW)).toBe(NOW)
  })

  it('常量口径：未来容忍 5 分钟、过去容忍 30 天、单 op 上限 16KB', () => {
    expect(CRDT_OP_FUTURE_SKEW_MS).toBe(5 * 60 * 1000)
    expect(CRDT_OP_PAST_WINDOW_MS).toBe(30 * 24 * 3600 * 1000)
    expect(CRDT_OP_PAYLOAD_MAX_BYTES).toBe(16 * 1024)
  })
})

describe('clampCrdtOperation：op.timestamp 与 payload.updatedAt 同钳', () => {
  const baseOp = (timestamp: number, payload: unknown): CRDTOperation => ({
    id: 'op_fixed',
    type: 'SET_CATEGORY_PIN',
    entityId: 'cat-a',
    payload,
    timestamp,
    clientId: 'client_x',
  })

  it('未钳制时返回原对象、clamped=false（引用不变，调用方无需重写）', () => {
    const op = baseOp(NOW - 1000, { isPinned: true })
    const result = clampCrdtOperation(op, NOW)
    expect(result.clamped).toBe(false)
    expect(result.op).toBe(op)
  })

  it('未来 op.timestamp 被钳：id/clientId 不动、原对象不被改写', () => {
    const op = baseOp(NOW + 3600_000, { isPinned: true })
    const result = clampCrdtOperation(op, NOW)
    expect(result.clamped).toBe(true)
    expect(result.op.timestamp).toBe(NOW + CRDT_OP_FUTURE_SKEW_MS)
    expect(result.op.id).toBe('op_fixed')
    expect(result.op.clientId).toBe('client_x')
    expect(op.timestamp).toBe(NOW + 3600_000)
  })

  it('视频断点 payload.updatedAt 同钳（两个 LWW 键一起收）', () => {
    const op = baseOp(NOW - 1000, { title: 'v', updatedAt: NOW + 7200_000 })
    const result = clampCrdtOperation(op, NOW)
    expect(result.clamped).toBe(true)
    expect(result.op.timestamp).toBe(NOW - 1000)
    expect((result.op.payload as { updatedAt: number }).updatedAt).toBe(NOW + CRDT_OP_FUTURE_SKEW_MS)
    expect((result.op.payload as { title: string }).title).toBe('v')
  })

  it('payload.updatedAt 非数字 / payload 为空时不误钳', () => {
    expect(clampCrdtOperation(baseOp(NOW, { updatedAt: 'soon' }), NOW).clamped).toBe(false)
    expect(clampCrdtOperation(baseOp(NOW, null), NOW).clamped).toBe(false)
    expect(clampCrdtOperation(baseOp(NOW, undefined), NOW).clamped).toBe(false)
  })
})

describe('crdtPayloadBytes：JSON 序列化 UTF-8 字节数', () => {
  it('ASCII 与多字节按 UTF-8 计（中文一字 3 字节）', () => {
    expect(crdtPayloadBytes({ a: 1 })).toBe('{"a":1}'.length)
    // {"a":"中文"}：ASCII 部分 8 字节 + 中文 2×3 字节
    expect(crdtPayloadBytes({ a: '中文' })).toBe(14)
  })

  it('null / undefined 按 "null" 计 4 字节', () => {
    expect(crdtPayloadBytes(null)).toBe(4)
    expect(crdtPayloadBytes(undefined)).toBe(4)
  })

  it('不可序列化（循环引用）返回 Infinity，按超限处理而非 500', () => {
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    expect(crdtPayloadBytes(cyclic)).toBe(Number.POSITIVE_INFINITY)
    expect(crdtPayloadBytes(cyclic)).toBeGreaterThan(CRDT_OP_PAYLOAD_MAX_BYTES)
  })
})

describe('planCrdtReplay：409 后算出仍需重推的本地 op', () => {
  const op = (id: string): CRDTOperation => ({
    id,
    type: 'SET_CATEGORY_PIN',
    entityId: 'cat-a',
    payload: { isPinned: true },
    timestamp: NOW,
    clientId: 'client_x',
  })

  it('服务端已有的不重推，其余保持原序', () => {
    const pending = [op('a'), op('b'), op('c')]
    expect(planCrdtReplay(pending, [op('b')]).map((o) => o.id)).toEqual(['a', 'c'])
  })

  it('服务端日志为空时全部重推；待推为空时返回空', () => {
    expect(planCrdtReplay([op('a')], [])).toHaveLength(1)
    expect(planCrdtReplay([], [op('a')])).toEqual([])
  })

  it('重放规划与规约合流一致：服务端 op + 重推 op 规约出双方状态', () => {
    const serverOp = createCRDTOperation('SET_CATEGORY_PIN', 'cat-server', { isPinned: true }, 'client_s', NOW)
    const localOp = createCRDTOperation('SET_CATEGORY_PIN', 'cat-local', { isPinned: true }, 'client_x', NOW + 1)
    const replay = planCrdtReplay([localOp], [serverOp])
    const state = reduceOperationsToState([serverOp, ...replay])
    expect(state.pinnedCategoryIds.sort()).toEqual(['cat-local', 'cat-server'])
  })
})

/* ------------------------------------------------------------------ *
 * 2. useCrdtRoaming 状态机（极小 hooks 运行时真执行）
 * ------------------------------------------------------------------ */

interface HookSlot {
  kind: 'state' | 'ref' | 'callback' | 'effect'
  value?: unknown
  ref?: { current: unknown }
  fn?: unknown
  deps?: unknown[]
  pending?: (() => void | (() => void)) | undefined
  cleanup?: (() => void) | undefined
  ran?: boolean
}

const rt = vi.hoisted(() => {
  const state = { slots: [] as HookSlot[], cursor: 0, dirty: false }
  const depsEqual = (a?: unknown[], b?: unknown[]): boolean =>
    a !== undefined && b !== undefined && a.length === b.length && a.every((v, i) => Object.is(v, b[i]))
  const slot = (kind: HookSlot['kind'], init: () => HookSlot): HookSlot => {
    const i = state.cursor++
    if (!state.slots[i]) state.slots[i] = init()
    return state.slots[i]
  }
  return { state, depsEqual, slot }
})

vi.mock('react', () => ({
  useState: (init: unknown) => {
    const s = rt.slot('state', () => ({ kind: 'state', value: typeof init === 'function' ? (init as () => unknown)() : init }))
    const set = (v: unknown) => {
      const next = typeof v === 'function' ? (v as (p: unknown) => unknown)(s.value) : v
      if (!Object.is(next, s.value)) {
        s.value = next
        rt.state.dirty = true
      }
    }
    return [s.value, set]
  },
  useRef: (init: unknown) => {
    const s = rt.slot('ref', () => ({ kind: 'ref', ref: { current: init } }))
    return s.ref
  },
  useCallback: (fn: unknown, deps: unknown[]) => {
    const s = rt.slot('callback', () => ({ kind: 'callback', fn, deps }))
    if (!rt.depsEqual(s.deps, deps)) {
      s.fn = fn
      s.deps = deps
    }
    return s.fn
  },
  useEffect: (fn: () => void | (() => void), deps?: unknown[]) => {
    const s = rt.slot('effect', () => ({ kind: 'effect', ran: false }))
    if (!s.ran || deps === undefined || !rt.depsEqual(s.deps, deps)) {
      s.pending = fn
      s.deps = deps
    }
  },
}))

interface SyncResponse {
  ok: boolean
  operations?: unknown[]
}

const api = vi.hoisted(() => ({
  fetchCalls: [] as unknown[][],
  pushCalls: [] as unknown[][],
  fetchImpl: (async () => ({ ok: true, operations: [] })) as (...args: unknown[]) => Promise<SyncResponse>,
  pushImpl: (async () => ({ ok: true, operations: [] })) as (...args: unknown[]) => Promise<SyncResponse>,
}))

vi.mock('@/lib/navhub-api/workspaces', () => ({
  fetchCrdtSync: (...args: unknown[]) => {
    api.fetchCalls.push(args)
    return api.fetchImpl(...args)
  },
  pushCrdtSync: (...args: unknown[]) => {
    api.pushCalls.push(args)
    return api.pushImpl(...args)
  },
}))
vi.mock('@/lib/identity', () => ({ getIdentity: () => 'user-test' }))

import { useCrdtRoaming } from '@/hooks/use-crdt-roaming'

type RoamingApi = ReturnType<typeof useCrdtRoaming>

class FakeBroadcastChannel {
  static instances: FakeBroadcastChannel[] = []
  onmessage: ((event: { data: unknown }) => void) | null = null
  posted: unknown[] = []
  closed = false
  constructor(readonly name: string) {
    FakeBroadcastChannel.instances.push(this)
  }
  postMessage(message: unknown): void {
    this.posted.push(message)
  }
  close(): void {
    this.closed = true
  }
  deliver(message: unknown): void {
    this.onmessage?.({ data: message })
  }
}

function installBrowser(): void {
  const store = new Map<string, string>()
  const g = globalThis as unknown as Record<string, unknown>
  g.window = { setInterval: () => 7, clearInterval: () => {} }
  g.sessionStorage = {
    getItem: (k: string) => (store.has(k) ? (store.get(k) as string) : null),
    setItem: (k: string, v: string) => {
      store.set(k, v)
    },
  }
  g.BroadcastChannel = FakeBroadcastChannel
}

function uninstallBrowser(): void {
  const g = globalThis as unknown as Record<string, unknown>
  delete g.window
  delete g.sessionStorage
  delete g.BroadcastChannel
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

interface Harness {
  api: () => RoamingApi
  settle: () => Promise<void>
  channel: () => FakeBroadcastChannel
  unmount: () => void
}

function mount(options: { enabled?: boolean } = {}): Harness {
  rt.state.slots = []
  rt.state.dirty = true
  let result: RoamingApi | null = null
  const render = () => {
    rt.state.cursor = 0
    rt.state.dirty = false
    // 本文件用极小 hooks 运行时（vi.mock('react')）真执行 hook，调用序槽位
    // 即运行时契约；这里不是 React 组件树，rules-of-hooks 的命名检查不适用。
    // eslint-disable-next-line react-hooks/rules-of-hooks
    result = useCrdtRoaming(options)
    for (const s of rt.state.slots) {
      if (s.kind === 'effect' && s.pending) {
        s.cleanup?.()
        const cleanup = s.pending()
        s.cleanup = typeof cleanup === 'function' ? cleanup : undefined
        s.pending = undefined
        s.ran = true
      }
    }
  }
  const settle = async () => {
    for (let i = 0; i < 60; i++) {
      render()
      await tick()
      if (!rt.state.dirty) {
        await tick()
        if (!rt.state.dirty) break
      }
    }
    render()
  }
  return {
    api: () => {
      if (result === null) throw new Error('hook 未渲染')
      return result
    },
    settle,
    channel: () => {
      const ch = FakeBroadcastChannel.instances[FakeBroadcastChannel.instances.length - 1]
      if (!ch) throw new Error('BroadcastChannel 未创建')
      return ch
    },
    unmount: () => {
      for (const s of rt.state.slots) {
        if (s.kind === 'effect') s.cleanup?.()
      }
    },
  }
}

const httpError = (status: number, payload: Record<string, unknown>) =>
  Object.assign(new Error(`HTTP ${status}`), { status, payload })

const pushedOps = (callIndex: number): CRDTOperation[] => api.pushCalls[callIndex]?.[0] as CRDTOperation[]

beforeEach(() => {
  installBrowser()
  FakeBroadcastChannel.instances = []
  api.fetchCalls = []
  api.pushCalls = []
  api.fetchImpl = async () => ({ ok: true, operations: [] })
  api.pushImpl = async () => ({ ok: true, operations: [] })
})

afterEach(() => {
  uninstallBrowser()
})

// mock 卫生（isolate:false 前提）：本文件跨模块 mock 了 react / navhub-api /
// identity，文件结束清模块缓存，避免 mock 驻留同 worker 后续测试文件。
afterAll(() => {
  vi.resetModules()
})

describe('useCrdtRoaming：首次拉取', () => {
  it('拉取成功：状态 synced、服务端 op 合入规约、PING 已广播、clientId 落 sessionStorage', async () => {
    const remoteOp = createCRDTOperation('SET_CATEGORY_PIN', 'cat-remote', { isPinned: true }, 'client_remote', NOW)
    api.fetchImpl = async () => ({ ok: true, operations: [remoteOp] })
    const h = mount()
    await h.settle()
    expect(h.api().status).toBe('synced')
    expect(h.api().lastSyncedAt).not.toBeNull()
    expect(h.api().reducedState.pinnedCategoryIds).toEqual(['cat-remote'])
    expect(api.fetchCalls).toHaveLength(1)
    expect(api.fetchCalls[0]?.[0]).toBe('user-test')
    const posted = h.channel().posted as Array<{ type: string }>
    expect(posted.some((m) => m.type === 'CRDT_PING')).toBe(true)
    const g = globalThis as unknown as { sessionStorage: { getItem: (k: string) => string | null } }
    expect(g.sessionStorage.getItem('navhub_crdt_client_id')).toMatch(/^client_/)
    h.unmount()
    expect(h.channel().closed).toBe(true)
  })

  it('拉取响应非 ok：状态 offline，不谎报同步', async () => {
    api.fetchImpl = async () => ({ ok: false })
    const h = mount()
    await h.settle()
    expect(h.api().status).toBe('offline')
    expect(h.api().lastSyncedAt).toBeNull()
  })

  it('拉取抛错：状态 error', async () => {
    api.fetchImpl = async () => {
      throw new Error('network down')
    }
    const h = mount()
    await h.settle()
    expect(h.api().status).toBe('error')
  })

  it('enabled=false：不拉取、不推送，dispatch 直接丢弃', async () => {
    const h = mount({ enabled: false })
    await h.settle()
    await h.api().dispatchOp('SET_CATEGORY_PIN', 'cat-a', { isPinned: true })
    await h.settle()
    expect(api.fetchCalls).toHaveLength(0)
    expect(api.pushCalls).toHaveLength(0)
    expect(h.api().reducedState.pinnedCategoryIds).toEqual([])
  })
})

describe('useCrdtRoaming：dispatch 与推送', () => {
  it('推送成功：本地规约立即生效、广播发出、服务端回传 op 合入、错误清空', async () => {
    const serverOp = createCRDTOperation('SET_CATEGORY_PIN', 'cat-server', { isPinned: true }, 'client_s', NOW)
    api.pushImpl = async () => ({ ok: true, operations: [serverOp] })
    const h = mount()
    await h.settle()
    await h.api().dispatchOp('SET_CATEGORY_PIN', 'cat-local', { isPinned: true })
    await h.settle()
    expect(h.api().status).toBe('synced')
    expect(h.api().lastSyncError).toBeNull()
    expect(h.api().reducedState.pinnedCategoryIds.sort()).toEqual(['cat-local', 'cat-server'])
    expect(api.pushCalls).toHaveLength(1)
    expect(pushedOps(0)).toHaveLength(1)
    expect(pushedOps(0)[0]?.entityId).toBe('cat-local')
    const broadcasts = (h.channel().posted as Array<{ type: string }>).filter((m) => m.type === 'CRDT_OP_BROADCAST')
    expect(broadcasts).toHaveLength(1)
  })

  it('推送响应形态异常（ok=false）：显式报错且队列保留，拉取成功后补推落库', async () => {
    api.pushImpl = async () => ({ ok: false })
    const h = mount()
    await h.settle()
    await h.api().dispatchOp('SET_CATEGORY_PIN', 'cat-a', { isPinned: true })
    await h.settle()
    expect(h.api().status).toBe('error')
    expect(h.api().lastSyncError).toContain('响应异常')
    // 网络恢复：手动同步拉取成功应顺势补推保留队列
    api.pushImpl = async () => ({ ok: true, operations: [] })
    await h.api().syncWithServer()
    await h.settle()
    expect(api.pushCalls).toHaveLength(2)
    expect(pushedOps(1)[0]?.entityId).toBe('cat-a')
    expect(h.api().status).toBe('synced')
    expect(h.api().lastSyncError).toBeNull()
  })

  it('网络失败：状态 offline、队列保留，下一次 dispatch 把两条一起推', async () => {
    api.pushImpl = async () => {
      throw new Error('offline')
    }
    const h = mount()
    await h.settle()
    await h.api().dispatchOp('SET_CATEGORY_PIN', 'cat-a', { isPinned: true })
    await h.settle()
    expect(h.api().status).toBe('offline')
    api.pushImpl = async () => ({ ok: true, operations: [] })
    await h.api().dispatchOp('SET_CATEGORY_PIN', 'cat-b', { isPinned: true })
    await h.settle()
    expect(pushedOps(1).map((o) => o.entityId)).toEqual(['cat-a', 'cat-b'])
    expect(h.api().status).toBe('synced')
  })

  it('并发 dispatch 串行化：第一推在途时第二推不另开推送', async () => {
    const gate: { release: ((v: SyncResponse) => void) | null } = { release: null }
    api.pushImpl = () =>
      new Promise<SyncResponse>((resolve) => {
        gate.release = resolve
      })
    const h = mount()
    await h.settle()
    const first = h.api().dispatchOp('SET_CATEGORY_PIN', 'cat-a', { isPinned: true })
    await tick()
    const second = h.api().dispatchOp('SET_CATEGORY_PIN', 'cat-b', { isPinned: true })
    await tick()
    expect(api.pushCalls).toHaveLength(1)
    gate.release?.({ ok: true, operations: [] })
    await Promise.all([first, second])
    await h.settle()
    expect(h.api().status).toBe('synced')
  })
})

describe('useCrdtRoaming：409 合并重放', () => {
  it('409 且服务端日志已含本 op：不重推，直接 synced', async () => {
    api.pushImpl = async (...args: unknown[]) => {
      const ops = args[0] as CRDTOperation[]
      throw httpError(409, { code: 'crdt_cas_conflict', operations: ops })
    }
    const h = mount()
    await h.settle()
    await h.api().dispatchOp('SET_CATEGORY_PIN', 'cat-a', { isPinned: true })
    await h.settle()
    expect(api.pushCalls).toHaveLength(1)
    expect(h.api().status).toBe('synced')
    expect(h.api().reducedState.pinnedCategoryIds).toEqual(['cat-a'])
  })

  it('409 且服务端尚无本 op：合入服务端日志后重推同一 op 成功', async () => {
    const serverOp = createCRDTOperation('SET_CATEGORY_PIN', 'cat-server', { isPinned: true }, 'client_s', NOW)
    let calls = 0
    api.pushImpl = async () => {
      calls++
      if (calls === 1) throw httpError(409, { code: 'crdt_cas_conflict', operations: [serverOp] })
      return { ok: true, operations: [] }
    }
    const h = mount()
    await h.settle()
    await h.api().dispatchOp('SET_CATEGORY_PIN', 'cat-a', { isPinned: true })
    await h.settle()
    expect(api.pushCalls).toHaveLength(2)
    expect(pushedOps(1)[0]?.id).toBe(pushedOps(0)[0]?.id)
    expect(h.api().status).toBe('synced')
    expect(h.api().reducedState.pinnedCategoryIds.sort()).toEqual(['cat-a', 'cat-server'])
  })

  it('409 重放 3 轮仍冲突：显式报错点名保留条数，队列不丢、后续可补推', async () => {
    api.pushImpl = async () => {
      throw httpError(409, { code: 'crdt_cas_conflict', operations: [] })
    }
    const h = mount()
    await h.settle()
    await h.api().dispatchOp('SET_CATEGORY_PIN', 'cat-a', { isPinned: true })
    await h.settle()
    // 首推 + 3 轮重放 = 4 次推送，有界不死循环
    expect(api.pushCalls).toHaveLength(4)
    expect(h.api().status).toBe('error')
    expect(h.api().lastSyncError).toContain('重放 3 轮')
    expect(h.api().lastSyncError).toContain('1 条操作已保留')
    api.pushImpl = async () => ({ ok: true, operations: [] })
    await h.api().dispatchOp('SET_CATEGORY_PIN', 'cat-b', { isPinned: true })
    await h.settle()
    expect(pushedOps(4).map((o) => o.entityId)).toEqual(['cat-a', 'cat-b'])
    expect(h.api().status).toBe('synced')
  })
})

describe('useCrdtRoaming：413 超限拆批', () => {
  it('单条超限：移出队列显式报错，本机规约状态保留', async () => {
    api.pushImpl = async (...args: unknown[]) => {
      const ops = args[0] as CRDTOperation[]
      throw httpError(413, { code: 'op_payload_too_large', oversizedOps: [{ id: ops[0]?.id }] })
    }
    const h = mount()
    await h.settle()
    await h.api().dispatchOp('SET_CATEGORY_PIN', 'cat-big', { isPinned: true })
    await h.settle()
    expect(h.api().status).toBe('error')
    expect(h.api().lastSyncError).toContain('1 条操作超过单条体积上限')
    expect(h.api().reducedState.pinnedCategoryIds).toEqual(['cat-big'])
  })

  it('一条超限不卡死整队：剔除后其余 op 继续推并落库', async () => {
    api.pushImpl = async () => {
      throw new Error('offline')
    }
    const h = mount()
    await h.settle()
    await h.api().dispatchOp('SET_CATEGORY_PIN', 'cat-big', { isPinned: true })
    await h.settle()
    const bigId = pushedOps(0)[0]?.id
    let calls = 0
    api.pushImpl = async () => {
      calls++
      if (calls === 1) throw httpError(413, { code: 'op_payload_too_large', oversizedOps: [{ id: bigId }] })
      return { ok: true, operations: [] }
    }
    await h.api().dispatchOp('SET_CATEGORY_PIN', 'cat-small', { isPinned: true })
    await h.settle()
    // 第二推带两条（413）→ 剔除超限 → 第三推只剩 cat-small 并成功
    expect(pushedOps(2).map((o) => o.entityId)).toEqual(['cat-small'])
    expect(h.api().status).toBe('synced')
  })
})

describe('useCrdtRoaming：跨标签页广播与 presence', () => {
  it('收到远端操作广播：规约更新且 peerCount 计 2', async () => {
    const h = mount()
    await h.settle()
    const remoteOp = createCRDTOperation('SET_CATEGORY_PIN', 'cat-peer', { isPinned: true }, 'client_peer', NOW)
    h.channel().deliver({ type: 'CRDT_OP_BROADCAST', operations: [remoteOp], clientId: 'client_peer', instanceId: 'inst_p' })
    await h.settle()
    expect(h.api().reducedState.pinnedCategoryIds).toEqual(['cat-peer'])
    expect(h.api().peerCount).toBe(2)
  })

  it('收到远端 PING 回 PONG 并计数；自己 clientId 的 PONG 不虚增', async () => {
    const h = mount()
    await h.settle()
    const g = globalThis as unknown as { sessionStorage: { getItem: (k: string) => string | null } }
    const ownId = g.sessionStorage.getItem('navhub_crdt_client_id')
    h.channel().deliver({ type: 'CRDT_PONG', clientId: ownId, instanceId: 'inst_sibling' })
    await h.settle()
    expect(h.api().peerCount).toBe(1)
    h.channel().deliver({ type: 'CRDT_PING', clientId: 'client_peer', instanceId: 'inst_p' })
    await h.settle()
    expect(h.api().peerCount).toBe(2)
    const pongs = (h.channel().posted as Array<{ type: string }>).filter((m) => m.type === 'CRDT_PONG')
    expect(pongs).toHaveLength(1)
  })

  it('未知 / 残缺广播消息不崩、不改状态', async () => {
    const h = mount()
    await h.settle()
    h.channel().deliver({ type: 'CRDT_UNKNOWN', clientId: 'client_peer' })
    h.channel().deliver(null)
    h.channel().deliver({ type: 'CRDT_OP_BROADCAST', operations: 'not-an-array' })
    await h.settle()
    expect(h.api().peerCount).toBe(1)
    expect(h.api().status).toBe('synced')
  })
})
