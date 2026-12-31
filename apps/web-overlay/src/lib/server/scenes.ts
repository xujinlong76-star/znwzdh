import { cache } from 'react'
import { hubGet, hubGetProbe, type HubProbe } from './hub'
import type { SiteToolFacts } from '../site-decision'

// React cache() 在服务端单次渲染内对相同入参去重（让 generateMetadata 与页面体共享 1 次中枢取数）；
// 非 RSC 环境若无 cache 实现则透明退化为原函数。
const requestCache = <T extends (...args: never[]) => unknown>(fn: T): T =>
  typeof cache === 'function' ? cache(fn) : fn

/**
 * 场景包的服务端取数（GET /api/scenes、GET /api/scenes/:id）。
 *
 * 场景定义与展开都在中枢（SCENE_PACKS + scene-resolve），这里只是类型化
 * 转发：落地页 /scenes、/scenes/{id} 与 sitemap 都从这一层拿数据，
 * 前端不许再存第二份场景清单（旧 ai-finder-panel 手抄清单已删）。
 */

interface HubSceneSite {
  siteId: string
  slug?: string | null
  title: string
  url: string
  description: string | null
  categoryId: string
  /**
   * 卡片唯一简介：有本步用途的步骤是「用途——简介」，其余是本地拼装（简介 + 分类）。
   * 页面只渲染 reason，不再另渲 description，简介文字在卡片里只出现一次。
   */
  reason: string
  /**
   * 核验事实（战略轮次12）：中枢命中 tool-facts 才下发，未命中 null、
   * 旧版中枢不下发按 null 处理；步骤卡徽章只渲染已核验未过期字段。
   */
  toolFacts?: SiteToolFacts | null
}

interface HubSceneStep {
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

interface HubSceneDetailPayload {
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

/** 场景详情形状归一：steps/sites 非数组回落空数组，id/title 缺失判失败（与列表同口径） */
export function normalizeSceneDetail(raw: unknown): HubSceneDetail | null {
  if (!raw || typeof raw !== 'object') return null
  const s = raw as Partial<HubSceneDetail>
  if (typeof s.id !== 'string' || !s.id || typeof s.title !== 'string' || !s.title) return null
  const steps = (Array.isArray(s.steps) ? s.steps : [])
    .filter((st): st is HubSceneStep => Boolean(st) && typeof st === 'object')
    .map((st) => ({
      label: typeof st.label === 'string' ? st.label : '',
      queries: Array.isArray(st.queries) ? st.queries.filter((x): x is string => typeof x === 'string') : [],
      fallback: st.fallback === true,
      tip: typeof st.tip === 'string' ? st.tip : null,
      recommendedSiteId: typeof st.recommendedSiteId === 'string' ? st.recommendedSiteId : null,
      sites: (Array.isArray(st.sites) ? st.sites : []).filter(
        (x): x is HubSceneSite => Boolean(x) && typeof x === 'object' && typeof x.siteId === 'string' && typeof x.title === 'string' && typeof x.url === 'string',
      ),
    }))
  return {
    id: s.id,
    title: s.title,
    description: typeof s.description === 'string' ? s.description : '',
    intro: typeof s.intro === 'string' ? s.intro : '',
    group: s.group,
    cost: s.cost,
    level: s.level,
    steps,
    siteCount: typeof s.siteCount === 'number' && Number.isFinite(s.siteCount) ? s.siteCount : steps.reduce((n, st) => n + st.sites.length, 0),
    updatedAt: typeof s.updatedAt === 'number' && Number.isFinite(s.updatedAt) ? s.updatedAt : null,
    generated: s.generated === true ? true : undefined,
  }
}

const loadScenesCached = requestCache(async (revalidate: number): Promise<HubSceneSummary[] | null> => {
  // 20s：24 个场景首次展开实测 6–12s（本机 SQLite 冷缓存），默认 10s 会先降级成
  // 「暂时加载不出来」。有界失败仍由 hubGet 收敛为 null，不会挂死页面。
  const body = await hubGet<ScenesListPayload>('/api/scenes', revalidate, 20_000)
  if (!body || !Array.isArray(body.scenes)) return null
  return body.scenes.map(normalizeSceneSummary).filter((s): s is HubSceneSummary => s !== null)
})

/** 场景列表：失败返回 null，调用方降级（不生成假清单）；同次渲染内由 React cache() 请求级去重 */
export function loadScenes(revalidate = 300): Promise<HubSceneSummary[] | null> {
  return loadScenesCached(revalidate)
}

/**
 * 中枢场景摘要的形状归一（A3：/scenes 渲染崩溃）。
 * 旧版中枢或部分降级响应可能缺 stepLabels/siteCount 等字段；渲染层对
 * stepLabels 做展开、对计数做求和，缺字段即整页崩溃。这里逐项校验：
 * id/title 缺失的条目丢弃（不编造），数组字段非数组回落空数组，
 * 数值字段非有限数回落 0/ null——页面据实展示，不拿脏形状进渲染。
 */
export function normalizeSceneSummary(raw: unknown): HubSceneSummary | null {
  if (!raw || typeof raw !== 'object') return null
  const s = raw as Partial<HubSceneSummary>
  if (typeof s.id !== 'string' || !s.id || typeof s.title !== 'string' || !s.title) return null
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
  return {
    id: s.id,
    title: s.title,
    description: typeof s.description === 'string' ? s.description : '',
    intro: typeof s.intro === 'string' ? s.intro : '',
    group: s.group,
    cost: s.cost,
    level: s.level,
    weight: typeof s.weight === 'number' && Number.isFinite(s.weight) ? s.weight : undefined,
    stepCount: num(s.stepCount),
    resolvedStepCount: num(s.resolvedStepCount),
    siteCount: num(s.siteCount),
    stepLabels: Array.isArray(s.stepLabels) ? s.stepLabels.filter((x): x is string => typeof x === 'string') : [],
    updatedAt: typeof s.updatedAt === 'number' && Number.isFinite(s.updatedAt) ? s.updatedAt : null,
  }
}

const loadSceneDetailCached = requestCache(
  async (id: string, revalidate: number): Promise<HubProbe<HubSceneDetailPayload>> => {
    // AI 生成清单（gen- 前缀）走独立取数：按落库的步骤重建，站点仍为实时召回。
    // 不与编辑场景共用 /api/scenes/:id，避免把用户生成内容混进 24 个精选包里。
    const source = id.startsWith('gen-')
      ? `/api/scenes/g/${encodeURIComponent(id)}`
      : `/api/scenes/${encodeURIComponent(id)}`
    // 详情同样要有界：中枢 tcp 连上但不回包时，默认 0（不设超时）会把 SSR 挂死。
    const probe = await hubGetProbe<SceneDetailRawPayload>(source, revalidate, 15_000)
    if (probe.status !== 'ok') return probe
    if (!probe.data || !probe.data.scene) return { status: 'failed' }
    const scene = normalizeSceneDetail(probe.data.scene)
    if (!scene) return { status: 'failed' }
    return { status: 'ok', data: { scene, degraded: probe.data.degraded ?? null } }
  },
)

/**
 * 场景详情：用 probe 区分三种状态——ok（真数据）、miss（中枢明确 404，
 * 页面跟着 404）、failed（中枢不可达，页面降级渲染而不是误杀真页面）。
 * 同次渲染内由 React cache() 请求级去重（generateMetadata 与页面体共享 1 次请求）。
 */
export function loadSceneDetail(id: string, revalidate = 60): Promise<HubProbe<HubSceneDetailPayload>> {
  return loadSceneDetailCached(id, revalidate)
}
