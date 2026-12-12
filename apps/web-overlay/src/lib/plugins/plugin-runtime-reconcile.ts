'use client'

/**
 * 插件运行时对账（M2，2026-12-11 全站深扫）。
 *
 * 搜索包注册表与插件主题只存 localStorage：换设备或清站点数据后，
 * 服务端已安装清单仍在，本机运行时却是空的——「已安装但不生效」，
 * 此前只能停用再启用自救。对账以服务端已安装清单为事实源：
 * 启用中的搜索包补注册（顺带对齐清单版本）、已停用/已卸载的注销；
 * 账号级主题 slug（user_settings.activePluginThemeSlug）已装启用时
 * 在新设备自动应用，被卸载/停用时清除。清单拉取失败一律放弃本轮，
 * 绝不因一次网络失败清空本机运行时。
 */

export interface ReconcileInstalledItem {
  slug: string
  kind: string
  disabled?: boolean
  /** L5：上架可用性（下架/待审=false）；缺省按可用处理（旧响应兼容） */
  available?: boolean
}

/** 运行时是否应生效：已停用或未上架都不得恢复运行效果 */
function runtimeEnabled(item: ReconcileInstalledItem): boolean {
  return !item.disabled && item.available !== false
}

export interface SearchPackReconcilePlan {
  register: string[]
  unregister: string[]
}

export function planSearchPackReconcile(
  items: ReconcileInstalledItem[],
  localEngines: Array<{ pluginSlug?: string }>,
): SearchPackReconcilePlan {
  const enabledPacks = new Set(
    items.filter((i) => i.kind === 'search-pack' && runtimeEnabled(i)).map((i) => i.slug),
  )
  const localSlugs = new Set(
    localEngines.map((e) => e.pluginSlug).filter((s): s is string => Boolean(s)),
  )
  return {
    // 启用中的一律重新注册：既补新设备缺口，也把清单版本对齐到最新
    register: [...enabledPacks],
    unregister: [...localSlugs].filter((slug) => !enabledPacks.has(slug)),
  }
}

export type ThemeReconcilePlan =
  | { action: 'apply'; slug: string }
  | { action: 'adopt'; slug: string }
  | { action: 'clear' }
  | { action: 'none' }

export function planThemeReconcile(
  accountSlug: string | null,
  items: ReconcileInstalledItem[],
  localSlug: string | null,
): ThemeReconcilePlan {
  const enabledThemes = new Set(
    items.filter((i) => i.kind === 'theme' && runtimeEnabled(i)).map((i) => i.slug),
  )
  if (accountSlug) {
    return enabledThemes.has(accountSlug)
      ? { action: 'apply', slug: accountSlug }
      : { action: 'clear' }
  }
  // 账号无记录但本机有生效主题（旧版本地数据）：采纳本机选择上账号，
  // 之后其它设备就能自动应用；本机主题已不在已装清单则清除本机残留。
  if (localSlug) {
    return enabledThemes.has(localSlug) ? { action: 'adopt', slug: localSlug } : { action: 'clear' }
  }
  return { action: 'none' }
}

export interface ReconcileDeps {
  /** null = 拉取失败，整轮放弃 */
  fetchInstalled: () => Promise<ReconcileInstalledItem[] | null>
  /** null = 清单拉取失败，该包保持既有注册不动 */
  fetchEngines: (slug: string) => Promise<unknown[] | null>
  fetchThemePayload: (slug: string) => Promise<{ name: string; tokens?: Record<string, string>; accent?: string } | null>
  getLocalEngines: () => Array<{ pluginSlug?: string }>
  registerEngines: (slug: string, engines: unknown) => void
  unregisterEngines: (slug: string) => void
  getAccountThemeSlug: () => string | null
  getLocalThemeSlug: () => string | null
  applyTheme: (slug: string, payload: { name: string; tokens?: Record<string, string>; accent?: string }) => void
  clearTheme: () => void
  saveAccountThemeSlug: (slug: string | null) => Promise<void>
}

export interface ReconcileResult {
  skipped: boolean
  registered: string[]
  unregistered: string[]
  themeAction: ThemeReconcilePlan['action']
}

/**
 * 生产入口：用真实依赖跑一轮对账。UserPrefsSync 登录后每会话跑一次，
 * 已安装页每次加载成功后跑一次（传入已取到的清单避免重复请求）。
 * accountThemeSlug 传云端值（UserPrefsSync 已取到）；不传则读本机设置。
 */
export async function runPluginRuntimeReconcile(opts?: {
  accountThemeSlug?: string | null
  items?: ReconcileInstalledItem[]
}): Promise<ReconcileResult> {
  const [
    { fetchInstalledPlugins, fetchPluginDetail },
    { getIdentity, isLoggedIn },
    { readLocalUserSettings },
    { getCustomSearchEngines, registerSearchPackEngines, unregisterSearchPackEngines },
    { getActiveTheme, setActiveTheme, resetTheme },
    { saveSettingsPatchLocal, saveSettingsPatchToCloud },
  ] = await Promise.all([
    import('@/lib/navhub-api'),
    import('@/lib/identity'),
    import('@/lib/user-settings'),
    import('@/lib/plugins/search-pack-runtime'),
    import('@/lib/plugins/theme-runtime'),
    import('@/lib/me-settings-save'),
  ])

  return reconcilePluginRuntimes({
    fetchInstalled: async () => {
      if (opts?.items) return opts.items
      let failed = false
      const res = await fetchInstalledPlugins(getIdentity(), () => {
        failed = true
      })
      if (failed) return null
      return res.items.map((i) => ({
        slug: i.slug,
        kind: i.kind,
        disabled: i.disabled,
        available: i.available === false ? false : undefined,
      }))
    },
    fetchEngines: async (slug) => {
      const detail = await fetchPluginDetail(slug)
      const engines = detail?.plugin?.manifest?.payload?.engines
      return Array.isArray(engines) ? engines : null
    },
    fetchThemePayload: async (slug) => {
      const detail = await fetchPluginDetail(slug)
      const payload = detail?.plugin?.manifest?.payload
      if (!payload) return null
      return {
        name: detail?.plugin?.name || slug,
        tokens: payload.tokens,
        accent: payload.accent,
      }
    },
    getLocalEngines: () => getCustomSearchEngines(),
    registerEngines: (slug, engines) => registerSearchPackEngines(slug, engines),
    unregisterEngines: (slug) => unregisterSearchPackEngines(slug),
    getAccountThemeSlug: () =>
      opts && 'accountThemeSlug' in opts
        ? (opts.accountThemeSlug ?? null)
        : readLocalUserSettings().activePluginThemeSlug,
    getLocalThemeSlug: () => getActiveTheme()?.slug ?? null,
    applyTheme: (slug, payload) =>
      setActiveTheme({
        slug,
        name: payload.name,
        tokens: payload.tokens,
        accent: payload.accent as never,
      }),
    clearTheme: () => resetTheme(),
    saveAccountThemeSlug: async (slug) => {
      saveSettingsPatchLocal({ activePluginThemeSlug: slug })
      if (isLoggedIn()) {
        await saveSettingsPatchToCloud({ activePluginThemeSlug: slug })
      }
    },
  })
}

export async function reconcilePluginRuntimes(deps: ReconcileDeps): Promise<ReconcileResult> {
  const items = await deps.fetchInstalled().catch(() => { /* 拉不到已装清单本轮跳过对账，下次登录再对 */ return null })
  if (!items) {
    return { skipped: true, registered: [], unregistered: [], themeAction: 'none' }
  }

  const plan = planSearchPackReconcile(items, deps.getLocalEngines())
  const registered: string[] = []
  for (const slug of plan.register) {
    const engines = await deps.fetchEngines(slug).catch(() => { /* 单个插件引擎拉取失败跳过该插件，不阻断其余对账 */ return null })
    if (engines) {
      deps.registerEngines(slug, engines)
      registered.push(slug)
    }
  }
  for (const slug of plan.unregister) {
    deps.unregisterEngines(slug)
  }

  const themePlan = planThemeReconcile(deps.getAccountThemeSlug(), items, deps.getLocalThemeSlug())
  if (themePlan.action === 'apply') {
    const payload = await deps.fetchThemePayload(themePlan.slug).catch(() => { /* 主题包拉取失败保留现主题，下次再对 */ return null })
    if (payload) deps.applyTheme(themePlan.slug, payload)
  } else if (themePlan.action === 'adopt') {
    await deps.saveAccountThemeSlug(themePlan.slug).catch(() => { /* 账号主题保存失败不阻断本地已生效主题 */ return undefined })
  } else if (themePlan.action === 'clear') {
    deps.clearTheme()
    await deps.saveAccountThemeSlug(null).catch(() => { /* 账号主题清除保存失败不阻断本地清除 */ return undefined })
  }

  return {
    skipped: false,
    registered,
    unregistered: plan.unregister,
    themeAction: themePlan.action,
  }
}
