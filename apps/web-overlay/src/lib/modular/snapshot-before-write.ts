/**
 * B 线：Snapshot-Before-Write 接线（触发点判定 + 写前抓快照）。
 *
 * 报告 §6.4 为准，按风险排序。全部触发点都是「状态变更前抓当前
 * `WorkspaceState` 深拷贝、写一份 `install-auto` 快照」——注意自动
 * 持久化旁路（`use-modular-layout.ts:180–197` 每次变更自动落盘）：
 * 快照必须在状态变更前抓，不是在写盘后补。
 *
 * 写盘失败时 `snapshotBeforeWrite` 返回 null，调用方如实提示，
 * 不抛错、不静默丢数据（快照写失败不阻断本次写入本身：没有快照
 * 至多是丢了一次回滚机会，拦下写入才是丢数据）。
 *
 * 判定函数 `decideSnapshotBeforeWrite` 由各生产调用点在抓快照前咨询，
 * 是触发点判定的唯一事实源：`install-preset-direct`（install-direct）、
 * `workbench-bridge`（pin-dock）、hook 内 `applyTemplate`（apply-template，
 * reset-default 经此委托、判定同为 true）、`importLayoutJson`
 * （import-replace / import-append）、`installWidgetPreset`（install-hook，
 * AI 生成布局走同一函数、ai-install 判定同为 true）。某动作被判 false
 * 时调用点直接跳过抓快照（append / 纯收藏写 / 拖拽不调抓快照函数）。
 */
import {
  saveInstallAutoBackup,
  type WorkspaceSnapshot,
  type WorkspaceSnapshotStorage,
} from './workspace-snapshots'
import type { WorkspaceState } from './use-modular-layout'

/**
 * 快照触发动作。`import-append` 与日常拖拽/缩放（`drag-resize`）在
 * 列里是为了让判定函数对「不包」的情况也给出明确的否，而不是漏判：
 * append 只追加、不丢旧板；拖拽已有 `beginInteraction` 的一步撤销，
 * 高频写会炸快照表。
 */
export type SnapshotTriggerAction =
  | 'install-direct'
  | 'install-hook'
  | 'import-replace'
  | 'import-append'
  | 'apply-template'
  | 'reset-default'
  | 'pin-dock'
  | 'pin-favorite-only'
  | 'ai-install'
  | 'drag-resize'

export interface SnapshotTriggerDecision {
  /** 该动作写前是否抓一份 install-auto 快照 */
  snapshot: boolean
  /** 给调用方/日志的判定理由（UI 不直接展示） */
  reason: string
}

const DECISIONS: Record<SnapshotTriggerAction, SnapshotTriggerDecision> = {
  'install-direct': { snapshot: true, reason: '详情页安装：最高频的写入口，append/replace 都会改 boards' },
  'install-hook': { snapshot: true, reason: '画布内消费暂存预设：与直接安装同等风险' },
  'import-replace': { snapshot: true, reason: '导入 replace：整板覆盖，破坏力与 replace 安装相当' },
  'import-append': { snapshot: false, reason: '导入 append：只追加看板、不丢旧板，撤销栈已覆盖' },
  'apply-template': { snapshot: true, reason: '套用模板：整板覆盖，破坏力与 replace 相当' },
  'reset-default': { snapshot: true, reason: '重置为默认模板：整板覆盖，破坏力与 replace 相当' },
  'pin-dock': { snapshot: true, reason: '固定站点补 dock：改 boards（首行插入启动坞模块）' },
  'pin-favorite-only': { snapshot: false, reason: '纯收藏写：只写收藏键，不动工作台 boards' },
  'ai-install': { snapshot: true, reason: 'AI 规划安装：走 installWidgetPreset，与预设安装同等风险' },
  'drag-resize': { snapshot: false, reason: '日常拖拽/缩放：已有 beginInteraction 的一步撤销，高频写会炸快照表' },
}

/** 纯函数：某动作写前是否抓快照。未知动作一律否（fail-closed：不写快照≠丢数据）。 */
export function decideSnapshotBeforeWrite(action: SnapshotTriggerAction): SnapshotTriggerDecision {
  return DECISIONS[action] ?? { snapshot: false, reason: '未知动作：默认不抓快照' }
}

/** 撤销条文案用的动作名：写清改的是本机工作台布局，不是插件版本。 */
export const SNAPSHOT_TRIGGER_LABELS: Record<SnapshotTriggerAction, string> = {
  'install-direct': '安装预设',
  'install-hook': '安装预设',
  'import-replace': '导入配置（覆盖）',
  'import-append': '导入配置（追加）',
  'apply-template': '套用模板',
  'reset-default': '重置工作台',
  'pin-dock': '固定站点到工作台',
  'pin-favorite-only': '固定站点',
  'ai-install': 'AI 规划工作台',
  'drag-resize': '拖拽/缩放',
}

/**
 * 写前抓快照：深拷贝当前 state 后写一份 install-auto。
 * state 非法、存储写不进（配额满/隐私模式）返回 null。
 */
export function snapshotBeforeWrite(
  storage: WorkspaceSnapshotStorage,
  state: WorkspaceState | null | undefined,
  pluginSlug?: string,
): WorkspaceSnapshot | null {
  if (!state) return null
  return saveInstallAutoBackup(storage, state, pluginSlug)
}
