import { isIP } from 'node:net'

/**
 * IPv4/IPv6 受保护网段判定（自 ssrf-guard.ts 拆分，行数棘轮治理；由 ssrf-guard.ts 转出）。
 */
function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p))
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true
  const [a, b, c] = parts as [number, number, number, number]
  if (a === 0) return true
  if (a === 10) return true
  if (a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 192 && b === 0 && c === 0) return true
  if (a === 192 && b === 0 && c === 2) return true
  if (a === 192 && b === 31 && c === 196) return true
  if (a === 192 && b === 175 && c === 48) return true
  if (a === 192 && b === 88 && c === 99) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a === 198 && b === 51 && c === 100) return true
  if (a === 203 && b === 0 && c === 113) return true
  if (a >= 224) return true
  return false
}

export function ipv6ToBytes(input: string): Uint8Array | null {
  let s = input.toLowerCase().split('%')[0] ?? ''
  if (!s || !s.includes(':')) return null
  if (s.includes('.')) {
    const idx = s.lastIndexOf(':')
    if (idx < 0) return null
    const v4 = s.slice(idx + 1).split('.').map((p) => Number(p))
    if (v4.length !== 4 || v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null
    const hi = ((v4[0]! << 8) | v4[1]!).toString(16)
    const lo = ((v4[2]! << 8) | v4[3]!).toString(16)
    s = s.slice(0, idx + 1) + hi + ':' + lo
  }
  const halves = s.split('::')
  if (halves.length > 2) return null
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves.length === 2 ? (halves[1] ? halves[1].split(':') : []) : []
  let groups: string[]
  if (halves.length === 2) {
    const missing = 8 - left.length - right.length
    if (missing < 0) return null
    groups = [...left, ...Array<string>(missing).fill('0'), ...right]
  } else {
    if (left.length !== 8) return null
    groups = left
  }
  const bytes = new Uint8Array(16)
  for (let i = 0; i < 8; i++) {
    const g = groups[i]!
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null
    const v = Number.parseInt(g, 16)
    bytes[i * 2] = v >> 8
    bytes[i * 2 + 1] = v & 0xff
  }
  return bytes
}

export function allZero(bytes: Uint8Array, from: number, to: number): boolean {
  for (let i = from; i < to; i++) if (bytes[i] !== 0) return false
  return true
}

export function embeddedIpv4(bytes: Uint8Array): string {
  return [bytes[12], bytes[13], bytes[14], bytes[15]].join('.')
}

export function isSpecialIpv6Bytes(b: Uint8Array): boolean {
  if (b[0] === 0x5f && b[1] === 0x00) return true
  if (b[0] === 0x3f && b[1] === 0xff && (b[2]! & 0xf0) === 0x00) return true
  if (b[0] !== 0x20 || b[1] !== 0x01 || b[2]! > 0x01) return false
  if (b[2] === 0x00 && b[3] === 0x03) return false
  if (b[2] === 0x00 && b[3] === 0x04 && b[4] === 0x01 && b[5] === 0x12) return false
  if (b[2] === 0x00 && (b[3]! & 0xf0) === 0x30) return false
  if (b[2] === 0x00 && b[3] === 0x01 && allZero(b, 4, 15) && (b[15] === 1 || b[15] === 2)) return false
  return true
}

export function isBlockedIp(ip: string): boolean {
  const v = ip.toLowerCase()
  if (isIP(v) === 4) return isBlockedIpv4(v)
  if (isIP(v) !== 6) return true
  const b = ipv6ToBytes(v)
  if (!b) return true
  if (allZero(b, 0, 16)) return true
  if (allZero(b, 0, 15) && b[15] === 1) return true
  if (allZero(b, 0, 10) && b[10] === 0xff && b[11] === 0xff) return isBlockedIpv4(embeddedIpv4(b))
  if (allZero(b, 0, 8) && b[8] === 0xff && b[9] === 0xff && b[10] === 0 && b[11] === 0) {
    return isBlockedIpv4(embeddedIpv4(b))
  }
  if (allZero(b, 0, 12)) return isBlockedIpv4(embeddedIpv4(b))
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && allZero(b, 4, 12)) {
    return isBlockedIpv4(embeddedIpv4(b))
  }
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && b[4] === 0x00 && b[5] === 0x01) return true
  if (b[0] === 0x26 && b[1] === 0x20 && b[2] === 0x00 && b[3] === 0x4f && b[4] === 0x80 && b[5] === 0x00) return true
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x04 && b[4] === 0x01 && b[5] === 0x12) return true
  if (b[0] === 0x20 && b[1] === 0x02) return true
  if (isSpecialIpv6Bytes(b)) return true
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return true
  if (b[0] === 0xfe && ((b[1]! & 0xc0) === 0x80 || (b[1]! & 0xc0) === 0xc0)) return true
  if ((b[0]! & 0xfe) === 0xfc) return true
  if (b[0] === 0xff) return true
  if (b[0] === 0x01 && b[1] === 0x00 && allZero(b, 2, 8)) return true
  return false
}
