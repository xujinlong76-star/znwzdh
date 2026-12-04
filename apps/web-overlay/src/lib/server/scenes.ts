import { hubGet, hubGetProbe, type HubProbe } from './hub'

/**
 * 场景包的服务端取数（GET /api/scenes、GET /api/scenes/:id）。
 *
 * 场景定义与展开都在中枢（SCENE_PACKS + scene-resolve），这里只是类型化
 * 转发：落地页 /scenes、/scenes/{id} 与 sitemap 都从这一层拿数据，
 * 前端不许再存第二份场景清单（旧 ai-finder-panel 手抄清单已删）。
 */

export interface HubSceneSite {
  siteId: string
  title: string
  url: string
  description: string | null
  categoryId: string
  /**
   * 卡片唯一简介：有本步用途的步骤是「用途——简介」，其余是本地拼装（简介 + 分类）。
   * 页面只渲染 reason，不再另渲 description，简介文字在卡片里只出现一次。
   */
  reason: string
}

export interface HubSceneStep {
  label: string
  queries: string[]
  /** 本步是否走了关键词回落：为 true 时页面须标为「相关推荐」，与本步工具视觉区分 */
  fallback: boolean
  /** 本步与下一步的衔接/避坑贴士（编辑文案）：旧版中枢不下发，按 null 处理 */
  tip?: string | null
  /** 「首选推荐」站点 id：只认编辑钉住的锚点（旧版中枢不下发，按 null 处理） */
  recommendedSiteId?: string | null
  sites: HubSceneSite[]
}

/** 场景分类（中枢 /api/scenes 的 group 字段；旧版中枢不下发，前端按 id 兜底） */
export type SceneGroupId = 'ai' | 'office' | 'media' | 'study' | 'life'
/** 成本口径：只描述「多数工具是否需要付费」，不承诺某站今天免费 */
export type SceneCost = 'free' | 'mixed' | 'paid'
/** 上手门槛 */
export type SceneLevel = 'starter' | 'quick' | 'pro'

export interface HubSceneDetail {
  id: string
  title: string
  description: string
  intro: string
  group?: SceneGroupId
  cost?: SceneCost
  level?: SceneLevel
  steps: HubSceneStep[]
  /** 全部步骤去重后的真实站点数（按本次召回算） */
  siteCount: number
  /** 本页站点最近更新时间（毫秒戳）；无站点时为 null */
  updatedAt: number | null
  /** 「一句话生成」的临时清单：true 时页面须标「AI 生成·未审核」 */
  generated?: boolean
}

export interface HubSceneSummary {
  id: string
  title: string
  description: string
  intro: string
  /** 展示元数据：分类 Tab / 成本门槛标签 / 默认排序（旧版中枢可能缺省） */
  group?: SceneGroupId
  cost?: SceneCost
  level?: SceneLevel
  /** 编辑设定的热度权重，仅用于默认排序（不是真实点击数据） */
  weight?: number
  /** 定义的步骤数（流程本身的长度） */
  stepCount: number
  /** 本次真实召回到站点的步骤数，与 stepCount 分开报，不混用 */
  resolvedStepCount: number
  siteCount: number
  stepLabels: string[]
  updatedAt: number | null
}

export interface HubSceneDetailPayload {
  scene: HubSceneDetail
  /** 检索部分失败时为 'error'：页面据实提示，不把部分结果冒充完整 */
  degraded: string | null
}

interface ScenesListPayload {
  scenes?: HubSceneSummary[]
}

interface SceneDetailRawPayload {
  scene?: HubSceneDetail
  degraded?: string | null
}

/**
 * 场景取数超时（比 hubGet 默认 10s 放宽）：列表冷展开是 24 个场景包的
 * 服务端检索聚合，中枢已做 SWR+单飞（过期回旧值、后台刷新），正常路径
 * 是毫秒级；放宽到 20s 只兜「中枢刚重启、缓存全冷」的首个请求——
 * 页面本身走 ISR 300s，这 20s 只花在再生那一次，不花在每个访客身上。
 * 2026-12-03 实况故障 U-2：默认 10s 在冷展开下超时，整页落降级壳。
 */
const SCENES_READ_TIMEOUT_MS = 20_000

/** 场景列表：失败返回 null，调用方降级（不生成假清单） */
export async function loadScenes(revalidate = 300): Promise<HubSceneSummary[] | null> {
  const body = await hubGet<ScenesListPayload>('/api/scenes', revalidate, SCENES_READ_TIMEOUT_MS)
  if (!body || !Array.isArray(body.scenes)) return null
  return body.scenes
}

/**
 * 场景详情：用 probe 区分三种状态——ok（真数据）、miss（中枢明确 404，
 * 页面跟着 404）、failed（中枢不可达，页面降级渲染而不是误杀真页面）。
 */
export async function loadSceneDetail(id: string, revalidate = 60): Promise<HubProbe<HubSceneDetailPayload>> {
  // AI 生成清单（gen- 前缀）走独立取数：按落库的步骤重建，站点仍为实时召回。
  // 不与编辑场景共用 /api/scenes/:id，避免把用户生成内容混进 24 个精选包里。
  const source = id.startsWith('gen-')
    ? `/api/scenes/g/${encodeURIComponent(id)}`
    : `/api/scenes/${encodeURIComponent(id)}`
  const probe = await hubGetProbe<SceneDetailRawPayload>(source, revalidate)
  if (probe.status !== 'ok') return probe
  if (!probe.data || !probe.data.scene) return { status: 'failed' }
  return { status: 'ok', data: { scene: probe.data.scene, degraded: probe.data.degraded ?? null } }
}
