import { describe, expect, it } from 'vitest'
import { parseSpeculativeIntent } from '@/lib/speculative'
import {
  decryptVault,
  encryptVault,
  measureVaultDeriveMs,
  VAULT_IV_LENGTH_BYTES,
  VAULT_SALT_LENGTH_BYTES,
} from '@/lib/vault'
import { compareVectorClocks, CrdtStore } from '@/lib/crdt-sync'
import { calculateMotionVector, isHeadingTowardsRect, KalmanFilter2D } from '@/lib/prefetch'

/**
 * 保留引擎的数字核对（2026-11-15 建，2026-12-11 随算法实验室删除收窄）。
 *
 * 实验室面板已删；本文件只保留生产仍在用的引擎（speculative 意图解析、
 * vault 金库加解密、crdt-sync、prefetch 轨迹外推）的数字核对：
 * 用测试里独立重写的算式再算一遍，与引擎输出逐项比对。
 * 预期值是手工重算的结果，不是把引擎返回值誊抄一遍：
 * 写测试时先在纸上/节点里独立算出数字，再断言引擎给出同样的数字。
 * 随机量（LDP 采样、加噪向量）只断言统计口径与形状，不锁死随机值。
 */

// ---------------------------------------------------------------- LinUCB
// ---------------------------------------------------------------- 联邦 LDP
// ---------------------------------------------------------------- 健康巡检
// ---------------------------------------------------------------- 双曲
// ---------------------------------------------------------------- 知识图谱
// ---------------------------------------------------------------- 视觉指纹
// ---------------------------------------------------------------- WebMCP
// ---------------------------------------------------------------- 意图推测
describe('意图解析：6 个快捷串的推测结果', () => {
  it('Base64 串：解码 Hello World，11 字节', () => {
    const r = parseSpeculativeIntent('SGVsbG8gV29ybGQ=')
    expect(r).not.toBeNull()
    expect(r!.type).toBe('base64_decode')
    expect(r!.previewValue).toBe('Hello World')
    expect(r!.subtitle).toBe('字符长度: 11 字节')
  })

  it('Unix 时间戳 1710328900：2024-03-13T11:21:40Z', () => {
    const r = parseSpeculativeIntent('1710328900')
    expect(r).not.toBeNull()
    expect(r!.type).toBe('timestamp')
    expect(r!.previewValue).toContain('2024-03-13T11:21:40.000Z')
  })

  it('HEX 色 #ff4500：#FF4500，rgb(255, 69, 0)', () => {
    const r = parseSpeculativeIntent('#ff4500')
    expect(r).not.toBeNull()
    expect(r!.type).toBe('color')
    expect(r!.previewValue).toBe('#FF4500')
    expect(r!.subtitle).toContain('rgb(255, 69, 0)')
  })

  it('算术 (128 + 64) * 8 = 1536', () => {
    const r = parseSpeculativeIntent('(128 + 64) * 8')
    expect(r).not.toBeNull()
    expect(r!.type).toBe('math')
    expect(r!.previewValue).toBe('1536')
  })

  it('JSON：2 个属性键，美化输出含 site/navhub', () => {
    const r = parseSpeculativeIntent('{"site":"navhub","v":4}')
    expect(r).not.toBeNull()
    expect(r!.type).toBe('json_format')
    expect(r!.subtitle).toContain('2 个属性键')
    expect(r!.previewValue).toContain('"site": "navhub"')
  })

  it('MD5 指纹串：识别为 MD5 (128-bit)，32 位十六进制', () => {
    const r = parseSpeculativeIntent('e10adc3949ba59abbe56e057f20f883e')
    expect(r).not.toBeNull()
    expect(r!.type).toBe('hash_detect')
    expect(r!.title).toContain('MD5 (128-bit)')
    expect(r!.subtitle).toContain('32 位十六进制')
    expect(r!.previewValue).toBe('e10adc3949ba59abbe56e057f20f883e')
  })

})

// ---------------------------------------------------------------- 推测预渲染
// ---------------------------------------------------------------- 工具合成器
// ---------------------------------------------------------------- 金库
describe('金库引擎：KDF 常量、往返加解密、篡改拦截', () => {
  it('加密包：Salt 16 字节（hex 32 位）、IV 12 字节（hex 24 位）、2 条书签', async () => {
    const items = [
      { id: '1', title: '内部 GitLab 敏捷看板', url: 'https://gitlab.corp.internal/board', isInternal: true },
      { id: '2', title: '生产数据库只读审计', url: 'https://10.0.8.50:9000/db', isInternal: true },
    ]
    const ms = await measureVaultDeriveMs('TestPass123!')
    expect(Number.isFinite(ms)).toBe(true)
    expect(ms).toBeGreaterThan(0)
    const payload = await encryptVault(items, 'TestPass123!')
    expect(payload.saltHex).toHaveLength(VAULT_SALT_LENGTH_BYTES * 2)
    expect(payload.ivHex).toHaveLength(VAULT_IV_LENGTH_BYTES * 2)
    expect(payload.itemCount).toBe(2)
    const back = await decryptVault(payload, 'TestPass123!')
    expect(back).toEqual(items)
    await expect(decryptVault(payload, 'WrongPass!456')).rejects.toThrow('金库解密失败')
  })

  it('篡改密文首位：位置 0、字符进一位，解密被 GCM 认证拦截', async () => {
    const items = [{ id: '1', title: 't', url: 'https://example.com' }]
    const payload = await encryptVault(items, 'TestPass123!')
    // 原 lab-vault 的 tamperCiphertextBase64 随算法实验室删除；篡改动作在此内联：
    // 把密文首字符换成另一个 base64 字符，GCM 认证应拦截。
    const from = payload.cipherTextBase64[0]!
    const to = from === 'A' ? 'B' : 'A'
    const tampered = to + payload.cipherTextBase64.slice(1)
    expect(to).not.toBe(from)
    expect(tampered.length).toBe(payload.cipherTextBase64.length)
    expect(tampered[0]).toBe(to)
    await expect(decryptVault({ ...payload, cipherTextBase64: tampered }, 'TestPass123!')).rejects.toThrow(
      '金库解密失败',
    )
  })
})

// ---------------------------------------------------------------- Mesh/CRDT
describe('CRDT 引擎：双节点握手与收敛', () => {
  it('初始时钟各为 1，比对 CONCURRENT，交换后各应用 1 条、时钟收敛', () => {
    const nodeA = new CrdtStore('client-alpha')
    nodeA.addSite({ url: 'https://nextjs.org', title: 'Next.js 15', categoryId: 'framework' })
    const nodeB = new CrdtStore('client-beta')
    nodeB.addSite({ url: 'https://tauri.app', title: 'Tauri 2.0', categoryId: 'desktop' })
    expect(nodeA.getVectorClock()).toEqual({ 'client-alpha': 1 })
    expect(nodeB.getVectorClock()).toEqual({ 'client-beta': 1 })
    expect(compareVectorClocks(nodeA.getVectorClock(), nodeB.getVectorClock())).toBe('CONCURRENT')
    const deltaForB = nodeA.getDeltaSince(nodeB.getVectorClock())
    const deltaForA = nodeB.getDeltaSince(nodeA.getVectorClock())
    expect(deltaForB).toHaveLength(1)
    expect(deltaForA).toHaveLength(1)
    expect(nodeB.applyRemoteBatch(deltaForB)).toBe(1)
    expect(nodeA.applyRemoteBatch(deltaForA)).toBe(1)
    expect(nodeA.getVectorClock()).toEqual({ 'client-alpha': 1, 'client-beta': 1 })
    expect(nodeB.getVectorClock()).toEqual({ 'client-beta': 1, 'client-alpha': 1 })
    expect(nodeA.getActiveSites()).toHaveLength(2)
    expect(nodeB.getActiveSites()).toHaveLength(2)
  })
})

// ---------------------------------------------------------------- 轨迹/Kalman
describe('轨迹捕获器：运动矢量、朝向锥、Kalman 外推（固定增益 α=0.75）', () => {
  it('运动矢量：100px/100ms → 1px/ms；dt 钳在 [1,500]ms', () => {
    expect(calculateMotionVector({ x: 0, y: 0, t: 0 }, { x: 100, y: 0, t: 100 })).toEqual({
      vx: 1,
      vy: 0,
      speed: 1,
    })
    expect(calculateMotionVector({ x: 0, y: 0, t: 0 }, { x: 100, y: 0, t: 0 }).speed).toBe(0)
    expect(calculateMotionVector({ x: 0, y: 0, t: 0 }, { x: 100, y: 0, t: 1000 }).vx).toBeCloseTo(0.2, 10)
  })

  it('朝向锥：正对且 220px 内命中；超距/偏角/低速都不命中', () => {
    const rect = { left: 90, top: -10, right: 110, bottom: 10 }
    expect(isHeadingTowardsRect({ x: 0, y: 0 }, { vx: 1, vy: 0, speed: 1 }, rect, 220, 0.15)).toBe(true)
    const far = { left: 290, top: -10, right: 310, bottom: 10 }
    expect(isHeadingTowardsRect({ x: 0, y: 0 }, { vx: 1, vy: 0, speed: 1 }, far, 220, 0.15)).toBe(false)
    expect(isHeadingTowardsRect({ x: 0, y: 0 }, { vx: 0, vy: 1, speed: 1 }, rect, 220, 0.15)).toBe(false)
    expect(isHeadingTowardsRect({ x: 0, y: 0 }, { vx: 0.1, vy: 0, speed: 0.1 }, rect, 220, 0.15)).toBe(false)
  })

  it('Kalman 固定增益 k=0.6/(0.6+0.2)=0.75：两次更新 + 120ms 外推', () => {
    const kf = new KalmanFilter2D()
    const s1 = kf.update(100, 0, 100)
    expect(s1.x).toBeCloseTo(75, 10)
    expect(s1.vx).toBeCloseTo(0.75, 10)
    expect(kf.predictFuture(120).x).toBeCloseTo(165, 10)
    const s2 = kf.update(200, 0, 100)
    expect(s2.x).toBeCloseTo(187.5, 10)
    expect(s2.vx).toBeCloseTo(1.125, 10)
    expect(kf.predictFuture(120).x).toBeCloseTo(322.5, 10)
  })
})
