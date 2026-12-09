'use client'

import React, { createContext, useCallback, useContext, useEffect } from 'react'
import {
  DEFAULT_CONTENT_DENSITY,
  cardDensityOf,
  contentDensityOf,
  readUserPreferences,
  useContentDensity,
  updateUserPreferences,
  type ContentDensity,
} from '@/lib/user-preferences'
import { probeClientSession } from '@/lib/client-session'
import { hydrateSettingsFromCloud, saveSettingsPatchToCloud } from '@/lib/me-settings-save'
import { CARD_DENSITY_OPTIONS, normalizeUserSettings } from '@/lib/user-settings'

export type { ContentDensity }

interface DensityContextValue {
  density: ContentDensity
  setDensity: (density: ContentDensity) => void
  cycleDensity: () => void
  densityLabel: string
}

/**
 * 档位界面文案的唯一出处是 user-settings 的 CARD_DENSITY_OPTIONS（设置页下拉用的就是它）。
 * 此前首页切换菜单在这里另写一套「极客密排/舒适平衡/画廊沉浸」，与设置页的
 * 「紧凑密排/舒适/宽松沉浸」对不上号 —— 同一设置两套名字，用户两边对照时必然困惑。
 */
export function canonicalDensityLabel(density: ContentDensity): string {
  const mode = cardDensityOf(density)
  return CARD_DENSITY_OPTIONS.find((option) => option.value === mode)?.label ?? '舒适 (默认)'
}

/** 触发器 tooltip / aria 用的短标签：去掉括注（「舒适 (默认)」→「舒适」） */
function shortDensityLabel(density: ContentDensity): string {
  return canonicalDensityLabel(density).split(' (')[0]
}

const DENSITY_META: Record<ContentDensity, { label: string; description: string; next: ContentDensity }> = {
  dense: {
    label: shortDensityLabel('dense'),
    description: '75% 间距压缩，高屏效比，适合极客多屏作业',
    next: 'comfortable',
  },
  comfortable: {
    label: shortDensityLabel('comfortable'),
    description: '100% 黄金间隙，层次清晰，官方推荐默认',
    next: 'spacious',
  },
  spacious: {
    label: shortDensityLabel('spacious'),
    description: '125% 宽幅留白，宽屏展陈，适合平板与大屏触控',
    next: 'dense',
  },
}

const DensityContext = createContext<DensityContextValue | null>(null)

/**
 * 登录态缓存：水合时已探过会话，setDensity 直接用它，免得每次切换都先等一次会话
 * 探测。重负载下一次探测可达数秒 —— 慢的那次 PATCH 会比用户随后在设置页的写入
 * 更晚落盘，把新值冲回旧值（fix-run-2 实测：切换后 4.7s 才落盘，冲掉了设置页
 * 刚写的 compact）。未知（水合未完成）时才现探并缓存结果；登录/登出都走整页
 * 跳转、模块状态随文档重载而重置，不会拿旧缓存跨会话。
 */
let loggedInCache: boolean | null = null

/**
 * 密度改动双写云端（I4 修复）。
 *
 * 断点：`setDensity` 只经 `updateUserPreferences` 写 localStorage，登录态下也从不发
 * PATCH，于是换设备登录后密度回默认，与 /me/settings 下拉（走云端）两套真相源。
 * 修法：先本地落盘（界面立刻响应；匿名与断网时行为不变），再在登录态下把同一档
 * 经 `saveSettingsPatchToCloud`（与 /me/settings 下拉同一入口）PATCH 上云。
 * 云端同步失败不回滚本地、不弹错：切换本身已生效，云端下次由水合交接补齐。
 */
function syncDensityToCloud(next: ContentDensity): void {
  void (async () => {
    try {
      let loggedIn = loggedInCache
      if (loggedIn === null) {
        const probe = await probeClientSession()
        if (probe.kind !== 'ok') return
        loggedIn = !!probe.session.user?.id
        loggedInCache = loggedIn
      }
      if (!loggedIn) return
      await saveSettingsPatchToCloud({ cardDensity: cardDensityOf(next) })
    } catch {
      /* 云端同步失败不阻断切换：本地已是新值 */
    }
  })()
}

/**
 * 登录态挂载水合（I4 修复）：首页以前从不取云端设置，全新上下文登录后直接进首页
 * 密度永远是默认档，直到用户逛一次 /me 或 /me/settings 才被动水合。
 * 这里在 Provider 挂载（根布局，全站页面）时拉一次云端设置，走与 useMeSettings
 * 同一口径的 `hydrateSettingsFromCloud`（云端无行且本机存过偏好时先把本机交上去，
 * 不拿云端默认值冲掉匿名期设置）。匿名态不发任何 /api/me/settings 请求。
 * 水合返回前若本地已被改过（用户在请求在飞时就切了密度），以本地新值为准，
 * 不拿旧云端值覆盖。
 */
async function hydrateDensityFromCloud(): Promise<void> {
  try {
    const probe = await probeClientSession()
    if (probe.kind !== 'ok') return
    loggedInCache = !!probe.session.user?.id
    if (!loggedInCache) return
    const localBefore = readUserPreferences()
    const res = await fetch('/api/me/settings', { cache: 'no-store' })
    if (!res.ok) return
    const data = (await res.json()) as { settings?: unknown }
    const cloud = normalizeUserSettings(data.settings)
    if (readUserPreferences().updatedAt !== localBefore.updatedAt) return
    await hydrateSettingsFromCloud(cloud, localBefore)
  } catch {
    /* 水合失败不阻塞页面：按本机偏好继续 */
  }
}

/**
 * 密度状态的唯一来源是用户偏好（`UserSettingsModel.cardDensity`）。
 *
 * 改造前这里读的是独立键 `navhub_content_density`，而用户中心另有一个
 * `cardDensity` 设置 —— 后者全仓无人消费，等于「卡片展示密度」这个设置项是空的。
 * 现在两处（这里的 DensityToggle 与用户中心设置页）写同一份偏好，
 * `[data-density]` 属性由偏好单向派生，不存在两个真相源。
 *
 * 云端契约不变：`me.ts` 的 zod 仍收 comfortable / compact / minimal 三档，
 * 映射集中在 `contentDensityOf`（compact→dense、minimal→spacious）。
 */
export function DensityProvider({ children }: { children: React.ReactNode }) {
  const density = useContentDensity()

  /**
   * 属性一律按「存储里的真实档位」落，而不是直接写 hook 值。
   *
   * 水合首帧 `useContentDensity` 只能拿 `getServerSnapshot`（React 的规则），值仍是默认档；
   * 而 `<head>` 里的预绘脚本已按存储把正确档位写上去了。照写 hook 值就会先把画对的布局
   * 打回默认、等订阅回读再改回来 —— 整片网格两次重排，比不改更糟。两者判据同源，所以
   * 「存储与 hook 不一致」只可能是订阅还没追上，这一拍直接跳过即可。
   */
  useEffect(() => {
    const stored = contentDensityOf(readUserPreferences().cardDensity)
    if (stored !== density) return
    document.documentElement.setAttribute('data-density', stored)
  }, [density])

  // 登录态挂载水合：只跑一次（StrictMode 重挂时第二次取到的已是水合后值，幂等）
  useEffect(() => {
    void hydrateDensityFromCloud()
  }, [])

  const setDensity = useCallback((next: ContentDensity) => {
    updateUserPreferences({ cardDensity: cardDensityOf(next) })
    syncDensityToCloud(next)
  }, [])

  const cycleDensity = useCallback(() => {
    setDensity(DENSITY_META[density]?.next ?? DEFAULT_CONTENT_DENSITY)
  }, [density, setDensity])

  const value: DensityContextValue = {
    density,
    setDensity,
    cycleDensity,
    densityLabel: DENSITY_META[density]?.label ?? '舒适',
  }

  return (
    <DensityContext.Provider value={value}>
      {children}
    </DensityContext.Provider>
  )
}

/**
 * 读当前内容密度与切换方法。
 * 未包 Provider 时降级为默认舒适档，切换直接落偏好（循环切换不可用）。
 * @returns 密度上下文；无 Provider 时返回降级实现
 */
export function useDensity() {
  const ctx = useContext(DensityContext)
  if (!ctx) {
    // 降级回退（如单元测试未包裹 Provider 时）：仍能落偏好，不至于点了没反应
    return {
      density: DEFAULT_CONTENT_DENSITY,
      setDensity: (next: ContentDensity) => {
        updateUserPreferences({ cardDensity: cardDensityOf(next) })
        syncDensityToCloud(next)
      },
      cycleDensity: () => {},
      densityLabel: '舒适',
    }
  }
  return ctx
}
