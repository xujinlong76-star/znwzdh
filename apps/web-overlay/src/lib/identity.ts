'use client'

/**
 * 终端用户身份（匿名优先）。
 *
 * 设计：收藏夹 / 搜索历史 / 个性化画像都绑定一个稳定身份。
 * 未登录时用 localStorage 里的 anonId（uuid），登录后由 Web 端把
 * GitHub 身份同步到中枢（POST /api/users/sync）拿到 canonical userId，
 * 两端数据按 userId 合并（见 useFavorites）。
 */

import { ANON_ID_STORAGE_KEY, USER_ID_STORAGE_KEY } from './identity-keys'
import { readRaw, removeRaw, writeRaw, writeRawOrThrow } from './browser-storage'
import { generateIdWithFallback } from './secure-random'


const ANON_KEY = ANON_ID_STORAGE_KEY

/** 取匿名 id；没有则生成并持久化。SSR 阶段返回空串（不读 window）。 */
export function getAnonId(): string {
  if (typeof window === 'undefined') return ''
  try {
    let id = readRaw(ANON_KEY)
    if (!id) {
      id = generateAnonId()
      writeRawOrThrow(ANON_KEY, id)
    }
    return id
  } catch {
    // 隐私模式 / 存储被禁：退化为进程内 id（刷新丢失，但功能可用）
    return generateAnonId()
  }
}

/** 当前身份：登录用户 id 优先，否则匿名 id。登录态由 Web 端 session 提供。 */
export function getIdentity(): string {
  if (typeof window === 'undefined') return ''
  try {
    const user = readRaw(USER_ID_STORAGE_KEY)
    if (user) return user
  } catch {
    // ignore
  }
  return getAnonId()
}

/**
 * P3-8：是否已登录。只看登录用户 id 键在不在 localStorage；
 * 未登录时身份是本机 anonId，数据仅保存在本机。SSR 阶段返回 false。
 */
export function isLoggedIn(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return Boolean(readRaw(USER_ID_STORAGE_KEY))
  } catch {
    return false
  }
}

// 保存登录用户 id 到本机：匿名 id（anon- 开头）绝不能写进 userId 键，否则会被误当登录身份
export function setIdentity(userId: string): void {
  const value = userId.trim()
  // 匿名 id 绝不能写进 userId 键：那会让 getIdentity() 把匿名身份误当登录身份，
  // 云端同步/作者中心/合并全部按错误归属读写。
  if (!value || value.startsWith('anon-')) return
  try {
    writeRaw(USER_ID_STORAGE_KEY, value)
  } catch {
    // ignore
  }
}

/** 退出登录时清掉登录身份，回落到匿名 id（匿名数据仍然保留） */
export function clearIdentity(): void {
  try {
    removeRaw(USER_ID_STORAGE_KEY)
  } catch {
    // ignore
  }
}

// 生成随机 id：走安全随机（randomUUID / getRandomValues），永不回退
// Math.random；Web Crypto 整体缺失时降级 id 带会话熵，防跨用户碰撞串号。
function randomId(): string {
  return generateIdWithFallback()
}

/** 生成一个新的匿名身份 id（anon- 前缀）；getAnonId 与测试共用同一生成口径。 */
export function generateAnonId(): string {
  return 'anon-' + randomId()
}
