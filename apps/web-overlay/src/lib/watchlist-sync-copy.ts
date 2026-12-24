/**
 * 追剧清单同步状态条的文案决策：与收藏的 favorites-sync-copy 同构，
 * 但名词换成追剧清单自己的（清单里装的是在追的剧，不是站点）。
 * 纯函数化是为了让「失败一定带原因」「墓碑删除一定告知」能被测试钉住。
 */

type WatchSyncTone = 'syncing' | 'success' | 'error' | 'hidden'

export interface WatchSyncBannerInput {
  syncing?: boolean
  ok?: boolean
  pushed?: number
  /** U-460：服务端确认应用的 ops 数（缺失时回退 pushed，老调用方仍能用） */
  applied?: number
  /** U-460：被另一台设备的更新版本覆盖、LWW 跳过的 ops 数 */
  skipped?: number
  remoteRemoved?: number
  error?: string
  retryable?: boolean
}

interface WatchSyncBanner {
  tone: WatchSyncTone
  text: string
}

/**
 * 描述追剧清单同步横幅：同步中、成功（含被覆盖提示）与失败三态文案。
 * @param input 同步输入（是否同步中、是否成功、已合并/被跳过/被移除数与错误）；为空返回隐藏态
 * @returns 横幅语气与文案
 */
export function describeWatchlistSyncBanner(input: WatchSyncBannerInput | null): WatchSyncBanner {
  if (!input) return { tone: 'hidden', text: '' }
  if (input.syncing) return { tone: 'syncing', text: '正在与云端同步追剧清单…' }

  if (input.ok) {
    // U-460：成功数按 applied 说，不许拿 pushed（提交数）冒充「已合并」。
    // 老调用方没传 applied 时回退 pushed，文案与以前一致。
    const pushed = input.pushed ?? 0
    const applied = typeof input.applied === 'number' ? input.applied : pushed
    const skipped = input.skipped ?? 0
    // 被跳过的改动必须说出来：用户要知道「有改动没上去、本机还留着」，
    // 而不是看到一句「已合并」以为万事大吉。
    if (skipped > 0) {
      const text =
        applied > 0
          ? `已把本机 ${applied} 条追剧更新合并到云端；另有 ${skipped} 条被另一台设备的更新版本覆盖，本机改动已保留，再改一次即可重试同步`
          : `本次提交的 ${pushed} 条追剧更新都被另一台设备的更新版本覆盖，未合并到云端；本机改动已保留，再改一次即可重试同步`
      const removed =
        input.remoteRemoved && input.remoteRemoved > 0
          ? `；另一台设备移除了 ${input.remoteRemoved} 部剧，已与云端保持一致`
          : ''
      return { tone: 'success', text: text + removed }
    }
    if (input.remoteRemoved && input.remoteRemoved > 0) {
      return { tone: 'success', text: `另一台设备移除了 ${input.remoteRemoved} 部剧，已与云端保持一致` }
    }
    return {
      tone: 'success',
      text:
        applied > 0
          ? `已把本机 ${applied} 条追剧更新合并到云端`
          : '云端同步正常',
    }
  }

  const reason = input.error?.trim()
  return {
    tone: 'error',
    text: reason
      ? `云端同步失败：${reason}。追剧清单已保存在本机浏览器，换设备登录可能看不到。`
      : '云端同步失败：原因未知。追剧清单已保存在本机浏览器，换设备登录可能看不到。',
  }
}

/**
 * 是否应给追剧同步失败提供重试入口：非同步中、失败且可重试时才提供。
 * @param input 同步输入
 * @returns 应提供重试返回 true，否则返回 false
 */
export function shouldOfferWatchlistRetry(input: WatchSyncBannerInput | null): boolean {
  return Boolean(input && !input.syncing && input.ok === false && input.retryable === true)
}

/** 未登录提示（沿用 B15 收藏页的诚实口径）：只存本机 / 怎么丢 / 登录能同步，三件实事 */
export function describeAnonymousWatchlistNote(): string {
  return '未登录（仅本机保存）：追剧清单只保存在这台设备的浏览器里，清除浏览器数据或换设备会丢失。登录后可同步到云端，换设备也能接着追。'
}

/**
 * 追剧隐私锚点（209 单 C / 291 C1）：/privacy、/me/data、/me/watchlist
 * 三处同文，靠共用本常量由构造保证，不许各页手抄改字。
 * 只写可从代码核实的事实：watch_entries 为服务端明文字段（剧名/平台/
 * 用户手动记录的集数/节奏/时间），与收藏 E2EE 金库二分；个人数据导出
 * 含 watchEntries（me.ts 导出载荷实证）。集数只说是用户手动记录，
 * 不断言平台播出进度（禁断言集数红线）。
 */
export const WATCHLIST_PRIVACY_ANCHOR =
  '追剧清单同步说明：登录后，追剧清单以服务端明文字段保存（剧名、平台、你手动记录的集数、更新节奏与相关时间），服务端能看到这些字段；这与收藏的端到端加密（E2EE）金库不同，追剧清单不在金库里。导出个人数据时，追剧清单包含在 watchEntries 字段中。'

export type WatchlistClearTierId = 'local' | 'cloud' | 'all' | 'account'

export interface WatchlistClearTier {
  id: WatchlistClearTierId
  title: string
  body: string
}

/**
 * 清除四档文案（209 单 C）：四种范围最容易被用户混为一谈，必须分开说清
 * 后果——清本机下次同步会拉回、清云端其它设备变空且离线改动不再上传、
 * 清全部个性化逐项列明、注销连账号一起删。文案只承诺已实证的行为：
 * 云端清除的客户端防回灌接线（单 C2）完成前，清单页该入口置灰明示
 * 暂未开放，不拿文案冒充已生效功能。
 */
export const WATCHLIST_CLEAR_TIERS: ReadonlyArray<WatchlistClearTier> = [
  {
    id: 'local',
    title: '清除本机追剧清单',
    body: '只清这台设备浏览器里的追剧清单（原数据会留一份本机隔离备份，可在数据页的本机隔离区查看、下载或删除）。已登录同步的，云端清单还在，下次同步会把云端清单拉回本机；未登录的没有云端副本，清掉后清单不会自动回来，只剩这份隔离备份，删掉这份备份后无法找回。',
  },
  {
    id: 'cloud',
    title: '清除云端追剧清单',
    body: '清掉云端保存的追剧清单：其它设备下次联网同步后清单会变空，离线期间的改动不再上传。清除前请先导出个人数据备份，清掉后无法恢复。',
  },
  {
    id: 'all',
    title: '清除全部个性化数据',
    body: '范围比清追剧大得多：收藏、追剧、搜索与浏览历史、个性化画像、偏好设置都属于要清的范围。目前没有一键全清按钮，数据页按域清理只开放了搜索历史、行为事件与个性化画像等部分域，收藏、追剧、偏好设置暂未开放按域清理入口，去数据页也清不全上面所列范围，只能先清已开放的部分；只想清追剧时不要动这一档。',
  },
  {
    id: 'account',
    title: '注销账号',
    body: '删除账号本身与全部云端个人数据，邮箱与密码一并删除，旧密码无法再登录；重新注册是全新的空账号。只想清数据、保留账号时不要注销。',
  },
]
