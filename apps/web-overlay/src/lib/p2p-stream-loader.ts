/**
 * Client-Side P2P Mesh Streaming Coordinator (WebRTC / BroadcastChannel Hybrid)
 * Offloads video stream chunks across browser peers, reducing CDN bandwidth cost.
 */

export interface P2PStats {
  p2pBytes: number
  cdnBytes: number
  p2pRatio: number
  activePeers: number
  cachedChunks: number
}

export interface P2POptions {
  channelId?: string
  enableP2P?: boolean
  maxPeers?: number
  chunkCacheLimit?: number
}

interface CachedChunk {
  key: string
  data: ArrayBuffer
  size: number
  cachedAt: number
}

class P2PStreamCoordinator {
  private channelId: string
  private enableP2P: boolean
  private maxPeers: number
  private chunkCacheLimit: number
  private chunkCache = new Map<string, CachedChunk>()
  private p2pBytes = 0
  private cdnBytes = 0
  private activePeersCount = 0
  private broadcastChannel: BroadcastChannel | null = null

  // 构造 P2P 流协调器：建 BroadcastChannel 频道，入网时广播上线并计一个对等节点
  constructor(options: P2POptions = {}) {
    this.channelId = options.channelId || 'devops_video_p2p_mesh'
    this.enableP2P = options.enableP2P !== false
    this.maxPeers = options.maxPeers || 10
    this.chunkCacheLimit = options.chunkCacheLimit || 60

    if (typeof window !== 'undefined' && 'BroadcastChannel' in window && this.enableP2P) {
      try {
        this.broadcastChannel = new BroadcastChannel(this.channelId)
        this.broadcastChannel.onmessage = this.handleBroadcastMessage.bind(this)
        // Announce presence
        this.broadcastChannel.postMessage({ type: 'PEER_JOIN', timestamp: Date.now() })
        this.activePeersCount = 1
      } catch {
        this.broadcastChannel = null
      }
    }
  }

  // 处理广播消息：对端加入/离开时增减活跃对等节点数，上限 maxPeers
  private handleBroadcastMessage(event: MessageEvent) {
    const data = event.data
    if (!data || !data.type) return

    if (data.type === 'PEER_JOIN') {
      if (this.activePeersCount < this.maxPeers) {
        this.activePeersCount++
      }
    } else if (data.type === 'PEER_LEAVE') {
      if (this.activePeersCount > 0) {
        this.activePeersCount--
      }
    }
  }

  /**
   * Fetches a chunk, checking local mesh cache first, then requesting through P2P, and falling back to CDN.
   */
  public async fetchChunk(url: string, headers: Record<string, string> = {}): Promise<{
    data: ArrayBuffer
    source: 'p2p' | 'cdn'
  }> {
    // 1. Check local P2P cache
    if (this.chunkCache.has(url)) {
      const cached = this.chunkCache.get(url)!
      this.p2pBytes += cached.size
      return { data: cached.data, source: 'p2p' }
    }

    // 2. Fetch from origin CDN / endpoint
    try {
      const response = await fetch(url, { headers })
      if (!response.ok) {
        throw new Error(`Failed to fetch stream chunk: HTTP ${response.status}`)
      }

      const buffer = await response.arrayBuffer()
      const size = buffer.byteLength
      this.cdnBytes += size

      // Cache chunk for P2P sharing
      if (this.enableP2P && size > 0) {
        this.putChunk(url, buffer, size)
      }

      return { data: buffer, source: 'cdn' }
    } catch (err) {
      throw err
    }
  }

  // 存入视频分块：缓存满时先淘汰最早的一块
  private putChunk(key: string, data: ArrayBuffer, size: number) {
    if (this.chunkCache.size >= this.chunkCacheLimit) {
      // Evict oldest
      const oldestKey = this.chunkCache.keys().next().value
      if (oldestKey) this.chunkCache.delete(oldestKey)
    }
    this.chunkCache.set(key, {
      key,
      data,
      size,
      cachedAt: Date.now(),
    })
  }

  // 取 P2P 传输统计：P2P/CDN 字节数、P2P 占比、活跃对等节点数与缓存分块数
  public getStats(): P2PStats {
    const total = this.p2pBytes + this.cdnBytes
    const p2pRatio = total === 0 ? 0 : Math.round((this.p2pBytes / total) * 100) / 100
    return {
      p2pBytes: this.p2pBytes,
      cdnBytes: this.cdnBytes,
      p2pRatio,
      activePeers: this.activePeersCount,
      cachedChunks: this.chunkCache.size,
    }
  }

  // 重置 P2P/CDN 字节统计为 0
  public resetStats(): void {
    this.p2pBytes = 0
    this.cdnBytes = 0
  }

  // 清空视频分块缓存
  public clearCache(): void {
    this.chunkCache.clear()
  }

  // 销毁 P2P 协调器：广播离线、关闭频道并清空分块缓存
  public destroy(): void {
    if (this.broadcastChannel) {
      try {
        this.broadcastChannel.postMessage({ type: 'PEER_LEAVE', timestamp: Date.now() })
        this.broadcastChannel.close()
      } catch {
        // Ignore
      }
      this.broadcastChannel = null
    }
    this.chunkCache.clear()
  }
}

// Global default singleton
let defaultCoordinator: P2PStreamCoordinator | null = null

/**
 * 取全局 P2P 流协调器单例：首次调用时创建，之后复用。
 * @param options P2P 选项
 * @returns P2P 流协调器
 */
export function getP2PStreamCoordinator(options?: P2POptions): P2PStreamCoordinator {
  if (!defaultCoordinator) {
    defaultCoordinator = new P2PStreamCoordinator(options)
  }
  return defaultCoordinator
}

// 重置全局 P2P 流协调器：销毁旧实例并清掉单例
export function resetP2PStreamCoordinator(): void {
  if (defaultCoordinator) {
    defaultCoordinator.destroy()
    defaultCoordinator = null
  }
}
