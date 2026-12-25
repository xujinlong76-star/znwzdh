/**
 * 场景包分享链接一键装：把单个「我的场景」编码进 URL 参数，
 * 接收方打开链接预览后一键装入本机场景（免登录、只存本机）。
 *
 * 安全口径：payload 永远只当数据——解码后走 cleanUserScene 全量
 * 清洗（未知字段丢弃、布局走 validateAndCleanDIYConfig 白名单），
 * 绝不执行 payload 内的任何代码，也绝不按 payload 里的任何
 * URL 跳转。损坏 / 超长 payload 诚实报错，不静默吞、不装半份。
 *
 * 编码：JSON（只含名称/图标/置顶/主题/布局/工作区筛选，不带
 * 分享者的场景 id 与时间戳）→ UTF-8 → base64url，无填充。
 */
import {
  MAX_USER_SCENES,
  cleanUserScene,
  newUserSceneId,
  type UserScene,
  type UserScenesDoc,
} from './user-scenes'

/** 分享链接的 URL 参数名：/?scene-share=<payload> */
export const SCENE_SHARE_PARAM = 'scene-share'

/**
 * payload 长度上限（字符）。默认布局编码后约 1k 字符；重度 DIY
 * （大量自定义分类/置顶）可达数 k。12000 是「链接还能被聊天
 * 软件完整传递」与「拒绝塞爆 URL 的攻击 payload」之间的界：
 * 超限编码、解码两端都诚实拒绝，不生成/不接受打不开的链接。
 */
export const MAX_SCENE_SHARE_PAYLOAD_LENGTH = 12000

const SHARE_VERSION = 1
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/

type EncodeResult =
  | { ok: true; payload: string }
  | { ok: false; reason: string }

type DecodeResult =
  | { ok: true; scene: UserScene; notes: string[] }
  | { ok: false; reason: string }

interface InstallResult {
  ok: boolean
  doc?: UserScenesDoc
  scene?: UserScene
  duplicateName?: boolean
  reason?: string
}

// UTF-8 文本 → base64url（无填充），浏览器与 Node 通用
function textToBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

// base64url → UTF-8 文本；非法字符/截断/非法 UTF-8 返回 null，不抛
function base64UrlToText(payload: string): string | null {
  if (!BASE64URL_RE.test(payload)) return null
  try {
    const base64 = payload.replaceAll('-', '+').replaceAll('_', '/')
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
    const binary = atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

/**
 * 把一个场景编码成分享 payload。先过 cleanUserScene 清洗再编码，
 * 保证分享出去的和接收方装入的是同一份清洗后数据；场景本身
 * 损坏或编码后超长时诚实报错，不生成打不开的链接。
 */
export function encodeSceneShare(scene: UserScene): EncodeResult {
  const notes: string[] = []
  const cleaned = cleanUserScene(scene, notes)
  if (!cleaned) {
    return { ok: false, reason: '这个场景的数据已损坏，无法生成分享链接' }
  }
  const payload = textToBase64Url(
    JSON.stringify({
      v: SHARE_VERSION,
      scene: {
        name: cleaned.name,
        icon: cleaned.icon,
        pinnedSiteIds: cleaned.pinnedSiteIds,
        theme: cleaned.theme,
        layout: cleaned.layout,
        workspaceFilter: cleaned.workspaceFilter ?? null,
      },
    }),
  )
  if (payload.length > MAX_SCENE_SHARE_PAYLOAD_LENGTH) {
    return {
      ok: false,
      reason: `这个场景内容过长（置顶/自定义分类太多），分享链接会超过 ${MAX_SCENE_SHARE_PAYLOAD_LENGTH} 字符上限，无法生成`,
    }
  }
  return { ok: true, payload }
}

/** 生成可复制的分享链接：<origin>/?scene-share=<payload> */
export function buildSceneShareUrl(
  scene: UserScene,
  origin: string,
): { ok: true; payload: string; url: string } | { ok: false; reason: string } {
  const encoded = encodeSceneShare(scene)
  if (!encoded.ok) return encoded
  const base = origin.replace(/\/+$/, '')
  return {
    ok: true,
    payload: encoded.payload,
    url: `${base}/?${SCENE_SHARE_PARAM}=${encoded.payload}`,
  }
}

/**
 * 解码分享 payload 为待装入场景：新 id、新时间戳（不沿用分享者
 * 的 id，避免与接收方本机场景撞 id）。任何一层对不上都诚实
 * 报错并说明原因；未知字段由 cleanUserScene 清洗丢弃。
 */
export function decodeSceneShare(payload: string): DecodeResult {
  if (!payload) return { ok: false, reason: '分享链接里没有场景数据' }
  if (payload.length > MAX_SCENE_SHARE_PAYLOAD_LENGTH) {
    return {
      ok: false,
      reason: `分享链接过长（超过 ${MAX_SCENE_SHARE_PAYLOAD_LENGTH} 字符上限），已拒绝装入`,
    }
  }
  const text = base64UrlToText(payload)
  if (text === null) {
    return { ok: false, reason: '分享链接已损坏（编码不完整或被截断），无法装入' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, reason: '分享链接已损坏（内容不是合法的场景数据），无法装入' }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: '分享链接已损坏（内容不是合法的场景数据），无法装入' }
  }
  const record = parsed as Record<string, unknown>
  if (record.v !== SHARE_VERSION) {
    return { ok: false, reason: '这个分享链接的版本不受支持，请让分享者重新生成链接' }
  }
  if (!record.scene || typeof record.scene !== 'object' || Array.isArray(record.scene)) {
    return { ok: false, reason: '分享链接里没有场景数据' }
  }
  const now = Date.now()
  const notes: string[] = []
  const scene = cleanUserScene(
    {
      ...(record.scene as Record<string, unknown>),
      id: newUserSceneId(now),
      createdAt: now,
      updatedAt: now,
      lastUsedAt: undefined,
    },
    notes,
  )
  if (!scene) {
    return {
      ok: false,
      reason: notes[0] ?? '分享链接里的场景数据已损坏，无法装入',
    }
  }
  return { ok: true, scene, notes }
}

/**
 * 把解码出的场景装入本机 doc：只追加，不改当前/默认场景，
 * 不自动切换（装不装、切不切由接收方决定）。场景数已达上限
 * 时诚实报错、原 doc 不变；id 撞车时换新 id；重名只提醒。
 */
export function installSharedScene(doc: UserScenesDoc, shared: UserScene): InstallResult {
  if (doc.scenes.length >= MAX_USER_SCENES) {
    return {
      ok: false,
      reason: `场景已满（${MAX_USER_SCENES} 个），请先删除不用的场景再装入`,
    }
  }
  const notes: string[] = []
  const now = Date.now()
  const cleaned = cleanUserScene(
    {
      ...shared,
      id: doc.scenes.some((s) => s.id === shared.id) ? newUserSceneId(now) : shared.id,
      createdAt: now,
      updatedAt: now,
      lastUsedAt: undefined,
    },
    notes,
  )
  if (!cleaned) {
    return { ok: false, reason: notes[0] ?? '分享场景的数据已损坏，无法装入' }
  }
  return {
    ok: true,
    doc: { ...doc, scenes: [...doc.scenes, cleaned], updatedAt: now },
    scene: cleaned,
    duplicateName: doc.scenes.some((s) => s.name === cleaned.name),
  }
}
