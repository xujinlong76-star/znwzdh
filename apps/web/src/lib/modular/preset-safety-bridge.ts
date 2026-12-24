/**
 * 新手预设包 ↔ 插件市场安全线：调用侧桥接（CALL-SIDE ONLY）。
 *
 * 归属声明（防撞车）：
 * - `WorkspaceState` / `PreviewSession` / `WorkspaceSnapshot` / `computePreviewDraft`
 *   的定义权与快照 machinery（创建 / 存储 / 恢复 / 预览沙盒 / 时光机抽屉）
 *   全部归安全基础设施线所有，本文件不实现其中任何一项。
 * - 安全线尚未落盘其类型（2026-11-30 01:00 核查：全树无 WorkspaceSnapshot /
 *   computePreviewDraft / PreviewSession），因此本文件先按用户规格第 3 节的
 *   名字写调用侧的结构类型与调用点；安全线落盘后，本文件的类型改为从安全线
 *   的模块 re-export，运行期委托点改为直接 import 安全线接口，本文件的占位
 *   声明随即删除——两线以安全线的落点为准，不并存两套快照系统。
 * - 本文件唯一的运行期行为是“委托或回退”：有安全线提供方时把快照交给它；
 *   没有时返回 null，由调用方走既有基线回滚（HomeDIYConfig 撤销历史，
 *   一次 Ctrl+Z / undoHomeDiy）。本文件不写盘、不存快照、不伪造快照 id。
 */
import type { HomeDIYConfig } from './home-diy-storage'
import type { ImportRollbackSnapshotProvider } from '../import-rollback-snapshot'
import type { InstalledSearchEngine } from '../plugins/search-pack-runtime'
import type { SearchEngineId } from '../user-settings'

/** 套用前的工作区状态（调用侧快照口径：配置 + 搜索引擎 + 已套用预设）。 */
export interface WorkspaceState {
  homeDiyConfig: HomeDIYConfig
  appliedPresetId: string | null
  searchEngines: InstalledSearchEngine[]
  defaultSearchEngine: SearchEngineId
  origin: string
}

/** 预览草稿：套用后会变成什么样（纯数据，不写盘、不改状态）。 */
export interface PreviewDraft {
  presetId: string
  pins: { before: string[]; after: string[] }
  blocks: Array<{ id: string; title: string; w: number; h: number; itemCount: number }>
  searchEngines: { before: number; after: InstalledSearchEngine[] }
  defaultSearchEngine: { before: SearchEngineId; after: SearchEngineId | null }
  ignoredMissingSiteCount: number
  droppedWidgetIds: string[]
  optionalAddons: Array<{ id: string; name: string; enabled: boolean }>
}

/** 一次预设预览会话（调用侧只描述，不实现沙盒）。 */
export interface PreviewSession {
  id: string
  presetId: string
  draft: PreviewDraft
  createdAt: number
}

/** 安全线快照（调用侧只引用其 id 与恢复入口，不创建、不存储）。 */
export interface WorkspaceSnapshot {
  id: string
  createdAt: number
  label: string
  state: WorkspaceState
}

/**
 * 安全线快照提供方（由安全线在 window 上挂载；未挂载 = 安全线尚未就绪）。
 * 这是本桥接唯一的集成点：安全线落盘后改为直接 import 其模块，本钩子随即废弃。
 */
export interface WorkspaceSnapshotProvider {
  takeSnapshot?: (label: string, state: WorkspaceState) => WorkspaceSnapshot | null
  restoreSnapshot?: (snapshotId: string) => boolean
}

declare global {
  interface Window {
    // 与 import-rollback-snapshot.ts 的声明逐字一致（全局接口合并要求同名同型）：
    // 运行时挂的是同一个提供方对象，本桥接在读取点按 WorkspaceSnapshotProvider 形状收窄。
    __navhubWorkspaceSnapshots?: ImportRollbackSnapshotProvider | null
  }
}

function snapshotProvider(): WorkspaceSnapshotProvider | null {
  if (typeof window === 'undefined') return null
  return (window.__navhubWorkspaceSnapshots ?? null) as WorkspaceSnapshotProvider | null
}

/** 安全线快照提供方是否已就绪（picker 用它决定回滚文案写哪一层）。 */
export function isWorkspaceSnapshotProviderAvailable(): boolean {
  const provider = snapshotProvider()
  return Boolean(provider?.takeSnapshot && provider?.restoreSnapshot)
}

/**
 * 套用前取回滚点：有安全线提供方时委托它创建快照并返回其 id；
 * 没有时返回 null（调用方走基线 Ctrl+Z 回滚，不阻塞套用）。
 */
export function takePresetRollbackPoint(label: string, state: WorkspaceState): string | null {
  const provider = snapshotProvider()
  if (!provider?.takeSnapshot) return null
  try {
    const snapshot = provider.takeSnapshot(label, state)
    return snapshot?.id ?? null
  } catch {
    return null
  }
}

/**
 * 按快照 id 回滚：有安全线提供方时委托它恢复，返回是否成功；
 * 没有提供方或恢复失败时返回 false，由调用方走基线 undoHomeDiy()。
 */
export function restorePresetRollbackPoint(snapshotId: string): boolean {
  const provider = snapshotProvider()
  if (!provider?.restoreSnapshot) return false
  try {
    return provider.restoreSnapshot(snapshotId) === true
  } catch {
    return false
  }
}
