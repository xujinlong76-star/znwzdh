/**
 * 非工作台页面安装 workspace-preset 的本地接缝。
 *
 * 插件详情页只需要「把预设写进工作台」这一个动作；若为此静态引入
 * useModularLayout，会经 registry 把全部 widget 组件拉进详情页首屏
 * （2026-10-24 实测该 chunk 约 110 KB，含时钟/天气/番茄/RSS 等）。
 * 注册表改在动态 import 里，只有用户真正点「应用预设」时才下载；
 * 台账仍由 planPresetInstall 产出，措辞与工作台内安装完全一致。
 */
import type { Board, LayoutImportReport, PresetInstallInput } from './layout-import-plan'
import { planPresetInstall } from './layout-import-plan'
import { STORAGE_KEY } from './layout-storage'
import { backupCorruptPayload } from './workspace-storage'
import { browserWorkspaceSnapshotStorage, type WorkspaceSnapshot } from './workspace-snapshots'
import { snapshotBeforeWrite, decideSnapshotBeforeWrite } from './snapshot-before-write'
import { getBrowserStorage, readRaw, writeRaw, writeRawOrThrow } from '../browser-storage'


interface DirectPresetInstallResult {
  report: LayoutImportReport
  /** 看板是否真的写进了 localStorage；false 时 UI 必须如实提示 */
  persisted: boolean
  /**
   * B 线：写前刚抓的「安装前自动备份」快照（写入前才有；无旧布局可备、
   * 或快照写不进时为 null）。调用方凭它展示 10 秒撤销条。
   */
  snapshotBackup: WorkspaceSnapshot | null
  /** B 线：有旧布局可备、但快照写盘失败。true 时调用方须如实提示，不静默丢数据 */
  snapshotBackupFailed: boolean
}

interface StoredWorkspace {
  version?: number
  activeBoardId?: string
  boards?: Board[]
}

/**
 * 读本机存的工作台：解析失败或结构不对返回空看板并保留原始文本（供损坏备份用）。
 * @returns 看板列表与损坏的原始文本
 */
function readStoredWorkspace(): { boards: Board[]; activeBoardId: string; corruptRaw: string | null } {
  let raw: string | null = null
  try {
    raw = readRaw(STORAGE_KEY)
  } catch {
    return { boards: [], activeBoardId: '', corruptRaw: null }
  }
  if (!raw) return { boards: [], activeBoardId: '', corruptRaw: null }
  try {
    const parsed = JSON.parse(raw) as StoredWorkspace | null
    if (!parsed || !Array.isArray(parsed.boards)) return { boards: [], activeBoardId: '', corruptRaw: raw }
    return {
      boards: parsed.boards.filter(
        (b): b is Board => Boolean(b) && typeof b === 'object' && Array.isArray((b as Board).widgets),
      ),
      activeBoardId: typeof parsed.activeBoardId === 'string' ? parsed.activeBoardId : '',
      corruptRaw: null,
    }
  } catch {
    return { boards: [], activeBoardId: '', corruptRaw: raw }
  }
}

export interface InstallPresetDirectOptions {
  /** 装了哪个插件前备的份：记进快照，时光机里可溯源 */
  pluginSlug?: string
}

/**
 * 直接安装小组件预设：先按注册表做安装计划，损坏的旧布局先备份再覆盖；append 追加、replace 整表替换。
 * @param preset 预设安装输入
 * @param mode 安装模式 append（追加）或 replace（替换），默认 append
 * @returns 安装报告与是否已持久化
 */
export async function installWidgetPresetDirect(
  preset: PresetInstallInput | null | undefined,
  mode: 'append' | 'replace' = 'append',
  options: InstallPresetDirectOptions = {},
): Promise<DirectPresetInstallResult> {
  if (typeof window === 'undefined') {
    return {
      report: planPresetInstall(preset, () => false).report,
      persisted: false,
      snapshotBackup: null,
      snapshotBackupFailed: false,
    }
  }

  const { WIDGET_REGISTRY } = await import('./registry')
  const plan = planPresetInstall(preset, (type) => Boolean(WIDGET_REGISTRY[type]))
  if (!plan.report.ok)
    return { report: plan.report, persisted: false, snapshotBackup: null, snapshotBackupFailed: false }

  const stored = readStoredWorkspace()
  // 损坏的旧布局先留现场再覆盖，避免「应用预设」把用户还能抢救的数据抹掉
  if (stored.corruptRaw) backupCorruptPayload(STORAGE_KEY, stored.corruptRaw, Date.now(), getBrowserStorage())
  // B 线 Snapshot-Before-Write：状态变更前抓当前 state 深拷贝。
  // 只有解析出旧看板时才有可备的份：全新空工作台无旧布局可丢，不抓；
  // 损坏的旧布局已由 backupCorruptPayload 另行留现场，也不重复抓。
  // 抓不抓先问判定表（install-direct：true；判 false 时跳过抓快照）。
  let snapshotBackup: WorkspaceSnapshot | null = null
  let snapshotBackupFailed = false
  if (decideSnapshotBeforeWrite('install-direct').snapshot && !stored.corruptRaw && stored.boards.length > 0) {
    const storage = browserWorkspaceSnapshotStorage()
    snapshotBackup = storage
      ? snapshotBeforeWrite(
          storage,
          { version: 2, activeBoardId: stored.activeBoardId, boards: stored.boards },
          options.pluginSlug,
        )
      : null
    snapshotBackupFailed = snapshotBackup === null
  }
  const nextBoards = mode === 'replace' ? plan.boards : [...stored.boards, ...plan.boards]
  const activeBoardId = plan.boards[0]?.id ?? nextBoards[0]?.id ?? ''

  try {
    writeRawOrThrow(STORAGE_KEY, JSON.stringify({ version: 2, activeBoardId, boards: nextBoards }))
  } catch {
    return { report: plan.report, persisted: false, snapshotBackup, snapshotBackupFailed }
  }

  window.dispatchEvent(new Event('navhub_workbench_updated'))
  return { report: plan.report, persisted: true, snapshotBackup, snapshotBackupFailed }
}
