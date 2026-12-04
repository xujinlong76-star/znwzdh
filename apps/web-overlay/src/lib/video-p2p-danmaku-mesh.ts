
export interface GossipDanmakuMessage {
  id: string
  text: string
  timeSec: number
  originPeerId: string
  hopCount: number
  timestamp: number
  color?: string
}

export interface MeshTopologyStats {
  connectedPeersCount: number
  totalRelayedMessages: number
  deduplicatedCount: number
  dropCount: number
  averageLatencyMs: number
}

/**
 * Lightweight 64-bit Bloom filter for O(1) message deduplication across gossip hops.
 */
export class SimpleBloomFilter {
  private size: number
  private bits: Uint8Array

  // 布隆过滤器的构造：默认 256 位位图
  constructor(size: number = 256) {
    this.size = size
    this.bits = new Uint8Array(Math.ceil(size / 8))
  }

  // 布隆过滤器哈希：种子加权累加后取模
  private hash(str: string, seed: number): number {
    let h = seed
    for (let i = 0; i < str.length; i++) {
      h = (Math.imul(31, h) + str.charCodeAt(i)) | 0
    }
    return Math.abs(h) % this.size
  }

  // 把一条弹幕 id 加入布隆过滤器（双哈希置位）
  add(item: string): void {
    const h1 = this.hash(item, 0x1234)
    const h2 = this.hash(item, 0x5678)
    this.setBit(h1)
    this.setBit(h2)
  }

  // 判断弹幕 id 是否可能已见过（双哈希位都置位即可能存在）
  has(item: string): boolean {
    const h1 = this.hash(item, 0x1234)
    const h2 = this.hash(item, 0x5678)
    return this.getBit(h1) && this.getBit(h2)
  }

  // 置布隆过滤器指定位
  private setBit(pos: number): void {
    const byteIdx = Math.floor(pos / 8)
    const bitIdx = pos % 8
    this.bits[byteIdx] |= 1 << bitIdx
  }

  // 读布隆过滤器指定位
  private getBit(pos: number): boolean {
    const byteIdx = Math.floor(pos / 8)
    const bitIdx = pos % 8
    return (this.bits[byteIdx] & (1 << bitIdx)) !== 0
  }
}

/**
 * Token bucket rate limiter preventing flood storms during live streaming danmaku peaks.
 */
export class TokenBucketLimiter {
  private capacity: number
  private fillRatePerSec: number
  private tokens: number
  private lastFillTime: number = Date.now()

  // 令牌桶限流器的构造：容量与每秒补充速率，初始令牌满桶
  constructor(capacity: number = 30, fillRatePerSec: number = 10) {
    this.capacity = capacity
    this.fillRatePerSec = fillRatePerSec
    this.tokens = capacity
  }

  // 尝试消费令牌：按流逝时间先补充，不够返回 false
  tryConsume(tokens: number = 1): boolean {
    const now = Date.now()
    const elapsed = (now - this.lastFillTime) / 1000
    this.lastFillTime = now

    this.tokens = Math.min(this.capacity, this.tokens + (elapsed * this.fillRatePerSec))
    if (this.tokens >= tokens) {
      this.tokens -= tokens
      return true
    }
    return false
  }
}

/**
 * P2P Danmaku Mesh Coordinator managing virtual gossip dissemination.
 */
export class P2PDanmakuMeshCoordinator {
  private peerId: string
  private videoId: string
  private bloomFilter = new SimpleBloomFilter(512)
  private limiter = new TokenBucketLimiter(20, 5)
  private stats: MeshTopologyStats = {
    connectedPeersCount: 6,
    totalRelayedMessages: 0,
    deduplicatedCount: 0,
    dropCount: 0,
    averageLatencyMs: 24,
  }
  private listeners = new Set<(msg: GossipDanmakuMessage) => void>()

  constructor(videoId: string, peerId: string = `peer-${Math.random().toString(36).slice(2, 7)}`) {
    this.videoId = videoId
    this.peerId = peerId
  }

  // 返回弹幕网状网络的统计快照
  getStats(): MeshTopologyStats {
    return { ...this.stats }
  }

  // 广播一条弹幕：限流耗尽时丢弃计数并返回 null，否则记入布隆并通知监听方
  broadcastDanmaku(text: string, timeSec: number, color?: string): GossipDanmakuMessage | null {
    if (!this.limiter.tryConsume(1)) {
      this.stats.dropCount++
      return null
    }

    const msg: GossipDanmakuMessage = {
      id: `gossip-${this.peerId}-${Date.now()}`,
      text,
      timeSec,
      originPeerId: this.peerId,
      hopCount: 0,
      timestamp: Date.now(),
      color,
    }

    this.bloomFilter.add(msg.id)
    this.stats.totalRelayedMessages++
    this.listeners.forEach(cb => cb(msg))
    return msg
  }

  // 收一条 gossip 弹幕：布隆判重，已见过记去重并返回 false，否则通知监听方
  receiveIncomingGossip(msg: GossipDanmakuMessage): boolean {
    if (this.bloomFilter.has(msg.id)) {
      this.stats.deduplicatedCount++
      return false
    }

    this.bloomFilter.add(msg.id)
    this.stats.totalRelayedMessages++
    this.listeners.forEach(cb => cb(msg))
    return true
  }

  onDanmakuReceived(cb: (msg: GossipDanmakuMessage) => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }
}
