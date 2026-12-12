'use client'

/**
 * CRDT 零冲突多端协同漫游 Hook (Local-First Op-Log CRDT Roaming Hook)
 *
 * 结合 BroadcastChannel 跨标签页瞬时总线与云端 /api/crdt/sync 原子合并，
 * 实现毫秒级同端多 Tab 广播与跨设备因果收敛。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  CrdtStore,
  createCRDTOperation,
  planCrdtReplay,
  reduceOperationsToState,
  type CRDTOperation,
  type CRDTOpType,
  type CRDTReducedState,
} from '@/lib/crdt-sync'
import { fetchCrdtSync, pushCrdtSync } from '@/lib/navhub-api/workspaces'
import { getIdentity } from '@/lib/identity'
import { CrdtPresence, PEER_HEARTBEAT_MS } from '@/lib/crdt-presence'
import { readSessionRaw, writeSessionRaw } from '@/lib/browser-storage'


export type CrdtSyncStatus = 'synced' | 'syncing' | 'offline' | 'error'

const BROADCAST_CHANNEL_NAME = 'navhub-crdt-sync-channel'

interface UseCrdtRoamingOptions {
  /**
   * false 时不拉取云端、不派发操作（本地 Store 与跨标签页通道仍建，
   * 但不产生任何网络请求）。默认 true：不传参的调用方行为与之前完全一致。
   * 接力接线（D 组）只在已登录时启用，未登录不请求云端。
   */
  enabled?: boolean
}

/**
 * CRDT 跨标签页漫游同步：BroadcastChannel 收发操作流，云端合流后得到归约状态。
 * 初始态为 syncing（引擎尚未完成首次云端合流），避免挂载瞬间谎报已同步。
 * @param options.enabled 是否启用同步，未启用不拉取、不派发
 * @returns 同步状态、上次同步时间、归约后的漫游状态与派发操作的 dispatchOp
 */
export function useCrdtRoaming({ enabled = true }: UseCrdtRoamingOptions = {}) {
  // 初始态必须是 'syncing' 而不是 'synced'：小药丸整棵子树已是 dynamic，
  // 挂载时引擎尚未完成首次云端合流；初始 'synced' 会在 chunk 到达后的
  // 一瞬间谎报“已同步”，随后又被 syncWithServer 翻回 'syncing'。
  const [status, setStatus] = useState<CrdtSyncStatus>('syncing')
  // 最近一次同步失败的可读原因（409 重放耗尽 / 超限 op 被拒等）：
  // 失败必须显式可见，绝不静默丢 op——status='error' 只说「坏了」，
  // 这里说清「哪条 op 为什么没同步」，供胶囊 tooltip / 设置页展示。
  const [lastSyncError, setLastSyncError] = useState<string | null>(null)
  const [peerCount, setPeerCount] = useState(1)
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null)
  const [reducedState, setReducedState] = useState<CRDTReducedState>({
    pinnedCategoryIds: [],
    categoryOrder: [],
    pinnedSiteIdsByCategory: {},
    customCategories: [],
    videoProgress: {},
  })

  const clientIdRef = useRef<string>('')
  // 每次 hook 实例化一个 instanceId：同 tab 双实例（桌面 Sidebar + 移动端
  // 抽屉各挂一个胶囊）共享同一个 sessionStorage clientId，必须靠实例 id
  // 区分消息来源；计数口径见 @/lib/crdt-presence。
  const instanceIdRef = useRef<string>('')
  const presenceRef = useRef<CrdtPresence | null>(null)
  const storeRef = useRef<CrdtStore | null>(null)
  const channelRef = useRef<BroadcastChannel | null>(null)
  const pendingOpsRef = useRef<CRDTOperation[]>([])
  // flushPending 定义在 syncWithServer 之后，用 ref 让拉取成功路径也能触发补推
  const flushPendingRef = useRef<(() => Promise<void>) | null>(null)

  // 初始化 ClientId 与 CrdtStore
  useEffect(() => {
    if (typeof window === 'undefined') return

    let cid = readSessionRaw('navhub_crdt_client_id')
    if (!cid) {
      cid = 'client_' + Math.random().toString(36).slice(2, 9)
      writeSessionRaw('navhub_crdt_client_id', cid)
    }
    clientIdRef.current = cid
    // instanceId 每次实例化随机生成：同 tab 双实例靠它区分，计数时只按
    // clientId 去重（见 crdt-presence 注释），所以这里不参与计数键。
    const instanceId = 'inst_' + Math.random().toString(36).slice(2, 9)
    instanceIdRef.current = instanceId
    presenceRef.current = new CrdtPresence(cid)
    storeRef.current = new CrdtStore(cid)

    // 过期扫除后刷新计数（只在集合变化时才 setState，避免无谓重渲染）。
    const refreshCount = () => {
      const presence = presenceRef.current
      if (!presence) return
      if (presence.prune(Date.now())) {
        setPeerCount(presence.peerCount)
      }
    }

    // 初始化跨标签页 BroadcastChannel
    let heartbeat: number | undefined
    let channel: BroadcastChannel | null = null
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel(BROADCAST_CHANNEL_NAME)
        channelRef.current = channel

        channel.onmessage = (event) => {
          const msg = event.data
          const presence = presenceRef.current
          if (!presence) return
          if (msg?.type === 'CRDT_OP_BROADCAST' && Array.isArray(msg.operations)) {
            // 收到同浏览器其他标签页推送的操作流
            const incoming = msg.operations as CRDTOperation[]
            storeRef.current?.applyRemoteBatch(incoming)
            setReducedState(reduceOperationsToState(storeRef.current?.getOperations() || []))
            // 发操作的远端 tab 一定活着：按 clientId 记一次即可。
            // 不再采信对方报来的 peerCount（旧代码 Math.max 会跨标签传染虚高）。
            if (presence.noteMessage(msg, Date.now())) {
              setPeerCount(presence.peerCount)
            }
          } else if (msg?.type === 'CRDT_PING') {
            // 收到探活即回 PONG（也顺带记下对方活着，PONG 丢了也不影响计数）。
            const isNewPeer = presence.noteMessage(msg, Date.now())
            channel?.postMessage({ type: 'CRDT_PONG', clientId: cid, instanceId })
            if (isNewPeer) setPeerCount(presence.peerCount)
          } else if (msg?.type === 'CRDT_PONG') {
            // 只按 clientId 去重记存活：重复 PONG 只刷新时间戳，不虚增；
            // 同 tab 另一实例的 PONG 与自己同 clientId，直接忽略。
            if (presence.noteMessage(msg, Date.now())) {
              setPeerCount(presence.peerCount)
            }
          }
        }

        // 发送探活 PING
        channel.postMessage({ type: 'CRDT_PING', clientId: cid, instanceId })
        // 心跳：每 5 秒重发 PING（让后加入的标签页发现自己），顺带过期扫除，
        // 15 秒未见的标签页摘除后计数回落。
        heartbeat = window.setInterval(() => {
          channel?.postMessage({ type: 'CRDT_PING', clientId: cid, instanceId })
          refreshCount()
        }, PEER_HEARTBEAT_MS)
      } catch {
        // BroadcastChannel 降级
      }
    }

    return () => {
      if (heartbeat !== undefined) window.clearInterval(heartbeat)
      channel?.close()
      channelRef.current = null
    }
  }, [])

  // 从服务端拉取初始操作日志与状态
  const syncWithServer = useCallback(async () => {
    setStatus('syncing')
    try {
      const identity = getIdentity()
      const res = await fetchCrdtSync(identity)
      if (res.ok && Array.isArray(res.operations)) {
        if (storeRef.current) {
          storeRef.current.applyRemoteBatch(res.operations)
          const allOps = storeRef.current.getOperations()
          setReducedState(reduceOperationsToState(allOps))
        }
        setLastSyncedAt(Date.now())
        setStatus('synced')
        // 拉取成功说明网络已通：此前失败保留的待推队列顺势补推，
        // 否则「已同步」会掩盖队列里还没落库的 op。
        if (pendingOpsRef.current.length > 0) void flushPendingRef.current?.()
      } else {
        setStatus('offline')
      }
    } catch {
      setStatus('error')
    }
  }, [])

  useEffect(() => {
    if (!enabled) return
    void syncWithServer()
  }, [syncWithServer, enabled])

  // 把服务端回传的日志合入本地 Store 并刷新规约状态（成功与 409 都走这里，
  // 保证本端最终看到与服务端一致的收敛状态，而不是只清队列假装同步完）。
  const applyServerOps = useCallback((ops: CRDTOperation[]) => {
    if (!storeRef.current) return
    storeRef.current.applyRemoteBatch(ops)
    setReducedState(reduceOperationsToState(storeRef.current.getOperations()))
  }, [])

  const flushInFlightRef = useRef<Promise<void> | null>(null)

  // 推送待同步队列：409 合并重放（有界 3 轮）、413 拆批、其余失败保留队列。
  // 并发 dispatch 只排队不并行推：同一队列两个在途推送会互相把对方的
  // 成功当成自己的，串行化后每轮推送的都是「当前全部待同步 op」。
  const flushPending = useCallback(async () => {
    if (flushInFlightRef.current) return flushInFlightRef.current
    const run = (async () => {
      const identity = getIdentity()
      // 409 重放轮次上限：冲突本就罕见（同账号双端并发推），3 轮仍撞
      // 说明竞争异常激烈——保留队列显式报错，等下一次 dispatch/同步再试，
      // 绝不无限重试、绝不丢 op。
      const MAX_REPLAY_ROUNDS = 3
      for (let round = 0; round <= MAX_REPLAY_ROUNDS; round++) {
        if (pendingOpsRef.current.length === 0) return
        setStatus('syncing')
        try {
          const res = await pushCrdtSync([...pendingOpsRef.current], identity)
          if (res.ok) {
            pendingOpsRef.current = []
            if (Array.isArray(res.operations)) applyServerOps(res.operations as CRDTOperation[])
            setLastSyncedAt(Date.now())
            setLastSyncError(null)
            setStatus('synced')
            return
          }
          // sendJson 对非 2xx 抛错，走到这里说明响应形态异常：保留队列报错
          setLastSyncError('云端同步响应异常，操作已保留待重试')
          setStatus('error')
          return
        } catch (err) {
          const e = err as Error & { status?: number; payload?: Record<string, unknown> }
          if (e.status === 409 && e.payload?.code === 'crdt_cas_conflict') {
            // 合并服务端最新日志后重放仍未落库的 op
            const serverOps = Array.isArray(e.payload.operations)
              ? (e.payload.operations as CRDTOperation[])
              : []
            applyServerOps(serverOps)
            pendingOpsRef.current = planCrdtReplay(pendingOpsRef.current, serverOps)
            if (pendingOpsRef.current.length === 0) {
              setLastSyncedAt(Date.now())
              setLastSyncError(null)
              setStatus('synced')
              return
            }
            if (round === MAX_REPLAY_ROUNDS) {
              setLastSyncError(`并发冲突重放 ${MAX_REPLAY_ROUNDS} 轮仍未成功，${pendingOpsRef.current.length} 条操作已保留待重试`)
              setStatus('error')
              return
            }
            continue
          }
          if (e.status === 413 && e.payload?.code === 'op_payload_too_large') {
            // 超限 op 永远推不上去：移出待推队列（本地状态仍保留在 Store 里），
            // 显式报错点名条数，其余 op 继续推——不让一条坏 op 卡死整队，
            // 也不假装它同步成功了。
            const oversized = Array.isArray(e.payload.oversizedOps)
              ? (e.payload.oversizedOps as Array<{ id?: string }>)
              : []
            const oversizedIds = new Set(oversized.map((o) => o.id).filter(Boolean))
            const rejectedCount = pendingOpsRef.current.filter((o) => oversizedIds.has(o.id)).length
            pendingOpsRef.current = pendingOpsRef.current.filter((o) => !oversizedIds.has(o.id))
            setLastSyncError(
              `${rejectedCount} 条操作超过单条体积上限，未能同步到云端（本机状态已保留）`
            )
            if (pendingOpsRef.current.length === 0) {
              setStatus('error')
              return
            }
            // 拆批后继续推剩余 op（与 409 重放共用轮次上限，防异常响应死循环）
            continue
          }
          // 网络类失败：队列原样保留，下一次 dispatch 会再推
          setStatus('offline')
          return
        }
      }
    })()
    flushInFlightRef.current = run
    try {
      await run
    } finally {
      if (flushInFlightRef.current === run) flushInFlightRef.current = null
    }
  }, [applyServerOps])
  flushPendingRef.current = flushPending

  // 提交并广播原子操作（未启用时直接丢弃：未登录不产生任何云端写入）
  const dispatchOp = useCallback(
    async <T = any>(type: CRDTOpType, entityId: string, payload: T) => {
      if (!enabled) return
      const cid = clientIdRef.current || 'client_anon'
      const op = createCRDTOperation(type, entityId, payload, cid)

      // 1. 本地 Store 立即入队与状态规约响应（0 延迟）
      if (storeRef.current) {
        storeRef.current.applyRemoteBatch([op])
        setReducedState(reduceOperationsToState(storeRef.current.getOperations()))
      }

      // 2. 跨标签页瞬时广播 (< 5ms)
      // 不再随广播带 peerCount：接收方只按 clientId 记 presence，
      // 不采信任何一方自报的计数（旧代码 Math.max 会跨标签传染虚高）。
      channelRef.current?.postMessage({
        type: 'CRDT_OP_BROADCAST',
        operations: [op],
        clientId: cid,
        instanceId: instanceIdRef.current,
      })

      // 3. 异步回写云端服务端合流（409 重放 / 413 拆批在 flushPending 内）
      pendingOpsRef.current.push(op)
      await flushPending()
    },
    [enabled, flushPending]
  )

  return {
    status,
    lastSyncError,
    peerCount,
    lastSyncedAt,
    reducedState,
    dispatchOp,
    syncWithServer,
  }
}
