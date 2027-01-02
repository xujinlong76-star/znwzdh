/**
 * 配置清洗与防御：校验并清洗外部导入的 DIY JSON 配置 (Config Sanitization)。
 *
 * 分享链接经 #diy= hash 在 URL 里传播，因此这里是不可信输入的第一道防线：
 * 体积上限、枚举白名单、URL 协议白名单、数组长度与字符串长度全部夹紧。
 *
 * 夹紧必然吃掉内容，所以这里同时记账：dropped = 被丢弃/截断的条目数，
 * notes = 逐条原因。导入方有义务把它们展示给用户，不许宣称「全量还原」。
 * 本文件与 apps/web-overlay/src/lib/modular/diy-presets.ts 里的同名实现保持同一套台账语义。
 */

export interface DIYSanitizeResult {
  valid: boolean
  config?: ReturnType<typeof cleanConfig>
  error?: string
  /** 被白名单或上限丢弃/截断的用户内容条数 */
  dropped: number
  /** 逐条人话原因（含未计入 dropped 的枚举回退） */
  notes: string[]
}

// 新建清洗台账：dropped 记丢弃条数，notes 记逐条原因（供导入方展示给用户）
function createLedger() {
  return {
    dropped: 0,
    notes: [] as string[],
    // 记一笔丢弃：条数累加并追加一条人话原因（count ≤ 0 不记）
    claim(count: number, note: string) {
      if (!(count > 0)) return
      this.dropped += count
      this.notes.push(note)
    },
    // 追加一条说明（不计入 dropped，如枚举回退）
    note(text: string) {
      this.notes.push(text)
    },
  };
}

type Ledger = ReturnType<typeof createLedger>

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// 只转换 JSON 标量；导入对象可能有自己的 toString 字段，不能直接强制转换。
function scalarText(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : ''
}

function finiteNumber(value: unknown): number | undefined {
  if (value !== null && typeof value !== 'number' && typeof value !== 'string' && typeof value !== 'boolean') return undefined
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}

const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/** 分类/站点 id 列表：非法项与超限项分别记账 */
function cleanIdList(v: unknown, ledger: Ledger, label: string, max = 500): string[] {
  if (!Array.isArray(v)) return []
  const kept = (v as unknown[])
    .filter((x) => typeof x === 'string')
    .map((x) => String(x).slice(0, 128))
    .filter((x) => !UNSAFE_OBJECT_KEYS.has(x))
  ledger.claim(v.length - kept.length, `${label}：${v.length - kept.length} 项非法，已丢弃`)
  const out = kept.slice(0, max)
  ledger.claim(kept.length - out.length, `${label}：超出 ${max} 个上限，截断 ${kept.length - out.length} 个`)
  return out
}

/**
 * 校验并清洗外部导入的 DIY 配置（不可信输入的第一道防线）。
 * 体积上限 4KB、枚举白名单、URL 协议白名单、数组与字符串长度全部夹紧；
 * 被丢弃/截断的内容记入 dropped 与 notes。
 * @param raw 未校验的导入对象
 * @returns valid 为 false 时只返回 error；成功时返回清洗后的 config 与台账
 */
export function validateAndCleanDIYConfig(raw: unknown): DIYSanitizeResult {
  const ledger = createLedger()
  if (!isRecord(raw)) {
    return { valid: false, error: '导入的配置文件不是合法的 JSON 对象', dropped: 0, notes: ledger.notes }
  }
  // 长度上限：#diy= hash 分享经 URL 传播，4KB 以上拒绝（防 URL 过长与指纹滥用）
  try {
    if (JSON.stringify(raw).length > 4096) {
      return { valid: false, error: '配置过大（上限 4KB），请精简后再分享', dropped: 0, notes: ledger.notes }
    }
  } catch { return { valid: false, error: '配置序列化失败', dropped: 0, notes: ledger.notes } }

  if (typeof raw.viewMode !== 'string' && typeof raw.version !== 'number') {
    return { valid: false, error: '缺失必要的 DIY 配置元数据 (viewMode/version)', dropped: 0, notes: ledger.notes }
  }

  const config = cleanConfig(raw, ledger)
  return { valid: true, config, dropped: ledger.dropped, notes: ledger.notes }
}

function cleanConfig(raw: Record<string, unknown>, ledger: Ledger) {
  const viewMode = (['hybrid', 'classic', 'workbench'] as const).find((v) => v === raw.viewMode)
  const cardDisplayMode = (['standard', 'icon-wall', 'list', 'minimal', 'compact', 'rich', 'directory', 'mini-chip'] as const)
    .find((v) => v === raw.cardDisplayMode)
  const canvasBackground = (['mesh', 'dots', 'grid', 'aurora', 'clean'] as const).find((v) => v === raw.canvasBackground)
  if (typeof raw.viewMode === 'string' && !viewMode) {
    ledger.note(`视图模式「${String(raw.viewMode).slice(0, 32)}」不在支持列表，已回退 hybrid`)
  }
  if (raw.cardDisplayMode != null && !cardDisplayMode) {
    ledger.note(`卡片样式「${scalarText(raw.cardDisplayMode).slice(0, 32)}」不在支持列表，已回退 standard`)
  }
  if (raw.canvasBackground != null && !canvasBackground) {
    ledger.note(`画布背景「${scalarText(raw.canvasBackground).slice(0, 32)}」不在支持列表，已回退 mesh`)
  }
  // 与前端 apps/web-overlay/src/lib/safe-url.ts 的 safeHref 同口径（parity 测试钉住）：
  // 控制字符一律拒绝——浏览器解析 URL 前会删掉 Tab/LF/CR，"/\t/evil.com" 删完就是
  // 协议相对路径，校验的串与打开的串不是同一个；"//evil.com" 与反斜杠变体
  // "/\\evil.com" 同样会被浏览器解析成站外地址，不能当站内路径放行；
  // http(s) 绝对地址不带 userinfo（显示域名与真实域名不一致的钓鱼伪装）。
  const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
  const isSafeWallpaper = (u: unknown): boolean => {
    if (typeof u !== 'string' || !u) return false;
    if (CONTROL_CHARS.test(u)) return false;
    const v = u.trim();
    if (v.startsWith('/') && !v.startsWith('//') && !v.startsWith('/\\')) return true;
    if (/^data:image\/(png|jpeg|webp);base64,/.test(v)) return v.length <= 4096;
    try {
      const parsed = new URL(v);
      return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password;
    } catch { return false; }
  };
  const isSafeHref = (h: unknown): h is string => {
    if (typeof h !== 'string' || !h) return false;
    if (CONTROL_CHARS.test(h)) return false;
    const v = h.trim();
    if (!v) return false;
    if (v.startsWith('//') || v.startsWith('/\\')) return false;
    // 站内路径 / 锚点 / 相对路径（与 safeHref 的 RELATIVE_PREFIXES 一致）
    if (v.startsWith('/') || v.startsWith('#') || v.startsWith('./') || v.startsWith('../')) return true;
    try {
      const parsed = new URL(v);
      return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password;
    } catch { return false; }
  };
  const isSafeIcon = (ic: unknown): boolean => {
    if (typeof ic !== 'string' || !ic) return false;
    if (/^[a-zA-Z0-9_-]{1,64}$/.test(ic)) return true;
    return isSafeWallpaper(ic);
  };
  const sanitizePinnedMap = (input: unknown): Record<string, string[]> => {
    if (!isRecord(input)) return {};
    const all = Object.entries(input)
    const entries = all.filter((entry): entry is [string, unknown[]] => !UNSAFE_OBJECT_KEYS.has(entry[0]) && Array.isArray(entry[1]))
    const keptEntries = entries.slice(0, 500)
    const out: Record<string, string[]> = {};
    let droppedIds = 0
    for (const [k, v] of keptEntries) {
      const list = v.filter((id) => typeof id === 'string').map((id) => id.slice(0, 128))
      droppedIds += v.length - list.length
      const capped = list.slice(0, 500)
      droppedIds += list.length - capped.length
      out[k.slice(0, 128)] = capped
    }
    ledger.claim(all.length - entries.length, `分类置顶：${all.length - entries.length} 个分类键非法，已丢弃`)
    const skippedKeys = entries.length - keptEntries.length
    ledger.claim(skippedKeys, `分类置顶：超出 500 个分类上限，截断 ${skippedKeys} 个`)
    ledger.claim(droppedIds, `分类置顶：${droppedIds} 个站点 id 非法或超出 500 上限，已丢弃`)
    return out
  };
  const wallpaperRaw = raw.customWallpaperUrl
  const customWallpaperUrl = isSafeWallpaper(wallpaperRaw) ? String(wallpaperRaw).slice(0, 2048) : undefined
  if (customWallpaperUrl === undefined && typeof wallpaperRaw === 'string' && wallpaperRaw.trim()) {
    ledger.claim(1, '自定义壁纸：地址不在 http/https/相对路径/data:image 白名单，已忽略')
  }
  const overridesRaw =
    isRecord(raw.siteCategoryOverrides)
      ? Object.entries(raw.siteCategoryOverrides).filter(
          (entry): entry is [string, string] => !UNSAFE_OBJECT_KEYS.has(entry[0]) && typeof entry[1] === 'string',
        )
      : null
  if (overridesRaw) {
    const overflow = Math.max(0, overridesRaw.length - 2000)
    ledger.claim(overflow, `站点分类重映射：超出 2000 条上限，截断 ${overflow} 条`)
  }
  const widgets: unknown[] | null = Array.isArray(raw.heroDeckWidgets) ? raw.heroDeckWidgets : null
  const heroDeck = widgets?.filter((w) => typeof w === 'string').map((w) => w.slice(0, 64))
  if (widgets && heroDeck) {
    const invalid = widgets.length - heroDeck.length
    ledger.claim(invalid, `首屏小组件：${invalid} 个 id 非字符串，已丢弃`)
    const overflow = Math.max(0, heroDeck.length - 32)
    ledger.claim(overflow, `首屏小组件：超出 32 个上限，截断 ${overflow} 个`)
  }
  const categoryList: unknown[] = Array.isArray(raw.customCategories) ? raw.customCategories.slice(0, 100) : []
  if (Array.isArray(raw.customCategories)) {
    const overflow = raw.customCategories.length - categoryList.length
    ledger.claim(overflow, `自定义分类：超出 100 个上限，截断 ${overflow} 个`)
  }
  const customCategories = categoryList.map((entry) => {
    const c = isRecord(entry) ? entry : {}
    const rawItems: unknown[] = Array.isArray(c.items) ? c.items : []
    let unsafeItems = 0
    const mapped = rawItems
      .map((i) => {
        if (!isRecord(i) || !isSafeHref(i.href)) {
          unsafeItems += 1
          return null
        }
        return {
          id: scalarText(i.id || '') || `item_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          title: scalarText(i.title || '').slice(0, 200),
          href: i.href.slice(0, 2048),
          icon: isSafeIcon(i.icon) ? String(i.icon).slice(0, 2048) : undefined,
          description: scalarText(i.description || '').slice(0, 1000) || undefined,
        }
      })
      .filter((item) => item !== null)
    ledger.claim(unsafeItems, `自定义分类站点：${unsafeItems} 条链接协议不安全，已丢弃`)
    const capped = mapped.slice(0, 500)
    ledger.claim(mapped.length - capped.length, `自定义分类站点：单个分类超出 500 条上限，截断 ${mapped.length - capped.length} 条`)
    return {
      id: scalarText(c.id || '') || `custom_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      title: scalarText(c.title || '').slice(0, 64) || '自定义分类',
      icon: scalarText(c.icon || '').slice(0, 64) || 'FolderHeart',
      items: capped,
      createdAt: finiteNumber(c.createdAt) || Date.now(),
    }
  })

  const blur = finiteNumber(raw.glassmorphismBlur)
  const opacity = finiteNumber(raw.cardOpacity)
  return {
    version: 3 as const,
    viewMode: viewMode ?? 'hybrid',
    cardDisplayMode: cardDisplayMode ?? 'standard',
    canvasBackground: canvasBackground ?? 'mesh',
    accentColor: typeof raw.accentColor === 'string' ? raw.accentColor.slice(0, 64) : 'default',
    customWallpaperUrl,
    glassmorphismBlur: blur === undefined ? undefined : Math.max(0, Math.min(30, blur)),
    cardOpacity: opacity === undefined ? undefined : Math.max(0.2, Math.min(1, opacity)),
    siteCategoryOverrides: overridesRaw
      ? Object.fromEntries(overridesRaw.slice(0, 2000))
      : undefined,
    heroDeckCollapsed: Boolean(raw.heroDeckCollapsed),
    heroDeckWidgets: heroDeck ? heroDeck.slice(0, 32) : ['quick-search', 'clock-pomodoro', 'favorites-dock', 'quick-tools'],
    categoryOrder: cleanIdList(raw.categoryOrder, ledger, '分类顺序'),
    pinnedCategoryIds: cleanIdList(raw.pinnedCategoryIds, ledger, '置顶分类'),
    hiddenCategoryIds: cleanIdList(raw.hiddenCategoryIds, ledger, '隐藏分类'),
    collapsedCategoryIds: cleanIdList(raw.collapsedCategoryIds, ledger, '折叠分类'),
    pinnedSiteIdsByCategory: sanitizePinnedMap(raw.pinnedSiteIdsByCategory),
    customCategories,
    updatedAt: Date.now(),
  }
}
