/**
 * 场景包的「服务端展开」单一实现：按步骤 queries 逐组走站内混合检索，
 * 跨步骤全局去重（同一站点只出现在它命中的第一个步骤），召回不到的
 * 步骤整步跳过而不是编造。
 *
 * 为什么单独成模块：POST /api/ai/find（交互找站）与 GET /api/scenes
 * （SEO 落地页取数）必须同口径——同一套检索参数（lexicalOnly 策展过滤、
 * pinCategory: false）、同一步内上限、同一种去重。此前只有 ai/find 一条
 * 链路，落地页若各写一份展开逻辑，两边迟早漂移（前端手抄 SCENES 清单
 * 就是同类教训）。这里是唯一实现，两条链路共用。
 */
import type { Site as NavSite } from "@navhub/core";
import type { AppContext } from "./context.ts";
import { listCategoriesCached, retrieveCopilotCandidates, retrievalQueryOf } from "./routes/copilot.ts";
import { toolFactsOf, type SiteToolFacts } from "./site-decision.ts";
import {
  SCENE_PACKS,
  finderSiteOf,
  localReasonOf,
  sceneMetaOf,
  type FinderSite,
  type SceneCost,
  type SceneGroupId,
  type SceneLevel,
  type ScenePack,
} from "./ai-finder.ts";

/** 每步最多下发几个站点（与 ai/find 的 PER_STEP_LIMIT 同值，抽为共用常量） */
export const SCENE_STEP_SITE_LIMIT = 4;

export interface SceneStepGroup {
  label: string;
  sites: NavSite[];
  /**
   * 本步是否走了关键词回落：门控（categories）召回为空时，整步才回落关键词召回，
   * 调用方须明确标为「相关推荐」，不得冒充本步工具。
   */
  fallback: boolean;
}

export interface SceneResolution {
  groups: SceneStepGroup[];
  /** 任一步检索失败：调用方据此如实标注，不把部分结果冒充完整 */
  retrievalFailed: boolean;
}

/**
 * 把一个场景包展开成「步骤 → 真实站点」分组。顺序即建议使用顺序；
 * 空步骤不出现在结果里（与 ai/find 的既有行为一致）。
 *
 * 门控（step.categories，1–2 个子分类）：
 *  - 锚点（pins，每步最多 2 个）先占位：只留库里真实存在、在门控内、在用的站点；
 *  - 再按 queries 召回并过滤到门控内：同一步多个查询轮流取位，避免第一个
 *    查询占满 4 席（如「配音」挤掉「AI 音乐」）；
 *  - 门控召回为空（锚点也没命中）时才回落关键词召回（不过滤），整步标
 *    fallback，调用方须明确标为「相关推荐」；
 *  - 没有 categories 的步骤沿用旧行为（查询按顺序填满），其它场景包不受影响。
 */
export async function resolveSceneGroups(ctx: AppContext, scene: ScenePack): Promise<SceneResolution> {
  const groups: SceneStepGroup[] = [];
  let retrievalFailed = false;
  // 查询去重：同一轮展开里相同检索词只查一次（跨步骤共享结果）——
  // 旧实现逐条直查，两个步骤共用「PPT 制作」就打两次检索（scenes-resolve-cache 守卫）。
  const queryMemo = new Map<string, ReturnType<typeof retrieveCopilotCandidates>>();
  // 跨步骤全局去重：同一个站点只出现在它命中的第一个步骤里。
  // 只在单步内去重会出现「同一站点在 3 个步骤里各来一次」。
  const usedAcrossSteps = new Set<string>();
  for (const step of scene.steps) {
    const seen = new Set<string>();
    const sites: NavSite[] = [];
    let fallback = false;
    const allowed = step.categories && step.categories.length > 0 ? new Set(step.categories) : null;
    const take = (s: NavSite): boolean => {
      if (seen.has(s.id) || usedAcrossSteps.has(s.id) || sites.length >= SCENE_STEP_SITE_LIMIT) return false;
      seen.add(s.id);
      sites.push(s);
      return true;
    };
    // 1. 锚点先占位：只认库里真实存在、在门控内、在用的站点；取不到不拖垮本步。
    const pins = (step.pins ?? []).slice(0, 2);
    if (pins.length > 0) {
      try {
        const pinned = await ctx.repo.getSitesByIds(pins);
        for (const id of pins) {
          const s = pinned.get(id);
          if (!s || s.status !== "active") continue;
          if (allowed && !allowed.has(s.categoryId)) continue;
          take(s);
        }
      } catch {
        /* 锚点取不到不拖垮本步：走正常召回 */
      }
    }
    // 2. 按 queries 召回（与 ai/find 同一套检索参数）。
    const perQuery: NavSite[][] = [];
    for (const q of step.queries) {
      const key = retrievalQueryOf(q);
      let pending = queryMemo.get(key);
      if (!pending) {
        pending = retrieveCopilotCandidates(ctx, key, { pinCategory: false, lexicalOnly: true });
        queryMemo.set(key, pending);
      }
      const r = await pending;
      if (r.failed) retrievalFailed = true;
      perQuery.push(r.sites);
    }
    if (allowed) {
      // 门控召回：过滤到允许的子分类内，多查询轮流取位。
      const gated = perQuery.map((list) => list.filter((s) => allowed.has(s.categoryId)));
      const pointers = gated.map(() => 0);
      let progressed = true;
      while (sites.length < SCENE_STEP_SITE_LIMIT && progressed) {
        progressed = false;
        for (let qi = 0; qi < gated.length; qi++) {
          if (sites.length >= SCENE_STEP_SITE_LIMIT) break;
          const list = gated[qi]!;
          while (pointers[qi]! < list.length) {
            const s = list[pointers[qi]!]!;
            pointers.splice(qi, 1, pointers[qi]! + 1);
            if (take(s)) { progressed = true; break; }
          }
        }
      }
      // 3. 门控召回为空（锚点也没命中）时才回落关键词召回，整步标为相关推荐。
      if (sites.length === 0) {
        fallback = true;
        for (const list of perQuery) {
          for (const s of list) {
            if (!take(s)) continue;
            if (sites.length >= SCENE_STEP_SITE_LIMIT) break;
          }
          if (sites.length >= SCENE_STEP_SITE_LIMIT) break;
        }
      }
    } else {
      for (const list of perQuery) {
        for (const s of list) {
          if (!take(s)) continue;
          if (sites.length >= SCENE_STEP_SITE_LIMIT) break;
        }
        if (sites.length >= SCENE_STEP_SITE_LIMIT) break;
      }
    }
    if (sites.length > 0) {
      const kept = sites.slice(0, SCENE_STEP_SITE_LIMIT);
      for (const s of kept) usedAcrossSteps.add(s.id);
      groups.push({ label: step.label, sites: kept, fallback });
    }
  }
  return { groups, retrievalFailed };
}

export interface SceneStepView {
  label: string;
  /** 这一步的检索词（页面不展示，留作口径可审计：站点就是按它们召回的） */
  queries: string[];
  /** 本步是否走了关键词回落（门控召回为空）：页面须标为「相关推荐」，与本步工具区分 */
  fallback: boolean;
  /** 本步与下一步的衔接/避坑贴士（编辑文案，可空）：页面上单独一块，不混进站点理由 */
  tip: string | null;
  /**
   * 本步的「首选推荐」站点 id：**只认编辑钉住的锚点**（SCENE_PACKS 的 pins，
   * 且必须是本步第一个站点），没有锚点就是 null。
   *
   * 为什么不用「第一个召回结果」：召回是关键词/门控排序，第一名的相关性没有保证——
   * 实测「选平台投稿签约」第一步召回到的是视频剪辑工具，把它标成「首选推荐」
   * 等于替数据质量问题背书。没有编辑背书就不给这个标识。
   */
  recommendedSiteId: string | null;
  sites: SceneSiteView[];
}

/**
 * 场景步骤卡站点：在 FinderSite 之上附加核验事实（战略轮次12实验）。
 * 只在场景详情下发、不进 ai/find 载荷；未命中 tool-facts 记录为 null，
 * 前端不渲染徽章——无核验记录绝不冒充已核验。
 */
export interface SceneSiteView extends FinderSite {
  toolFacts: SiteToolFacts | null;
}

export interface SceneDetailView {
  id: string;
  title: string;
  description: string;
  intro: string;
  /** 展示元数据（与索引页同口径，详情页头部 chips 用） */
  group: SceneGroupId;
  cost: SceneCost;
  level: SceneLevel;
  steps: SceneStepView[];
  /** 全部步骤去重后的真实站点数（按本次召回算，不是写死数字） */
  siteCount: number;
  /** 本页站点的最近更新时间（毫秒戳），供 sitemap lastmod；无站点时为 null */
  updatedAt: number | null;
  /**
   * 是否由「一句话生成」临时组装（非编辑清单）：true 时调用方须标注
   * 「AI 生成·未审核」，不得与 24 个编辑场景混为一谈，也不进 sitemap。
   */
  generated?: boolean;
}

export interface SceneSummaryView {
  id: string;
  title: string;
  description: string;
  intro: string;
  /** 展示元数据：分类 Tab、成本/门槛标签与默认排序都用它（中枢下发，前端不再抄清单） */
  group: SceneGroupId;
  cost: SceneCost;
  level: SceneLevel;
  /** 编辑设定的热度权重，仅用于索引页默认排序 */
  weight: number;
  /** 场景定义的步骤数（含本次未召回站点的步骤——那是流程本身的长度） */
  stepCount: number;
  /** 本次真实召回到的站点步数：口径与 stepCount 分开，页面文案不得混用 */
  resolvedStepCount: number;
  siteCount: number;
  /** 每步的标题（定义顺序），索引页做流程预览 */
  stepLabels: string[];
  updatedAt: number | null;
}

/**
 * 卡片理由：有 purpose 的步骤，reason = 本步用途 + 站点简介——
 * 卡片只渲染 reason（模板不再另渲 description），简介文字在整张卡片里只出现一次；
 * 没有 purpose 的步骤沿用本地兜底（简介 + 分类），同样只出现一次。
 */
function reasonOf(site: NavSite, purpose: string | undefined, categoryTitle: string | undefined): string {
  if (purpose) {
    const desc = (site.description ?? "").trim();
    return desc ? `${purpose}——${desc}` : purpose;
  }
  return localReasonOf(site, categoryTitle);
}

// 步骤分组转展示视图：补提示、首选推荐与卡片理由
function toStepViews(scene: ScenePack, groups: SceneStepGroup[], categoryTitle: Map<string, string>): SceneStepView[] {
  const defByLabel = new Map(scene.steps.map((s) => [s.label, s]));
  const tips = sceneMetaOf(scene.id).stepTips;
  return groups.map((g) => {
    const def = defByLabel.get(g.label);
    const defIndex = def ? scene.steps.indexOf(def) : -1;
    const tip = defIndex >= 0 && tips ? tips[defIndex] ?? null : null;
    const firstSite = g.sites[0];
    const pins = def?.pins ?? [];
    // 只有「编辑钉住的锚点恰好排在第一位」才配叫首选推荐（见接口注释）
    const recommendedSiteId =
      !g.fallback && firstSite && pins.includes(firstSite.id) ? firstSite.id : null;
    return {
      label: g.label,
      queries: def?.queries ?? [],
      fallback: g.fallback,
      tip: typeof tip === "string" && tip.trim() !== "" ? tip : null,
      recommendedSiteId,
      sites: g.sites.map((s) => ({
        ...finderSiteOf(s, reasonOf(s, def?.purpose, categoryTitle.get(s.categoryId))),
        toolFacts: toolFactsOf(s),
      })),
    };
  });
}

// 取各步骤站点里最大的更新时间；无站点返回 null。
// 种子行 updatedAt 常为 0（live 6 条场景页因此缺 lastmod）：回退真实 createdAt，
// 两者皆无/为 0 不计，绝不拿 0 或生成时刻造假。
function maxUpdatedAt(groups: SceneStepGroup[]): number | null {
  let max: number | null = null;
  for (const g of groups) {
    for (const s of g.sites) {
      const ts =
        typeof s.updatedAt === "number" && s.updatedAt > 0
          ? s.updatedAt
          : typeof s.createdAt === "number" && s.createdAt > 0
            ? s.createdAt
            : null;
      if (ts !== null && (max === null || ts > max)) max = ts;
    }
  }
  return max;
}

// 取分类 id 到标题的映射（复用 copilot 的 30s 短 TTL + 单飞缓存）
async function categoryTitleMap(ctx: AppContext): Promise<Map<string, string>> {
  const categories = await listCategoriesCached(ctx);
  return new Map(categories.map((c) => [c.id, c.title]));
}

/** 场景详情短 TTL 缓存：与摘要缓存同口径 30s，按 ctx 隔离并限容 */
const SCENE_DETAIL_TTL_MS = 30_000;
const SCENE_DETAIL_CACHE_MAX = 128;
/** 跨进程/重启的详情快照前缀：仅持久化非 gen- 场景的成功展开结果 */
const SCENE_DETAIL_STATE_PREFIX = "scenes.detail.v1:";

type SceneDetailResult = { detail: SceneDetailView; retrievalFailed: boolean };
interface SceneDetailSnapshot {
  version: 1;
  builtAt: number;
  detail: SceneDetailView;
  retrievalFailed: false;
}

interface SceneDetailEntry {
  at: number;
  result?: SceneDetailResult;
  pending?: Promise<SceneDetailResult>;
  snapshotPending?: Promise<SceneDetailResult | null>;
  snapshotChecked?: boolean;
}

const sceneDetailCache = new WeakMap<AppContext, Map<string, SceneDetailEntry>>();

function isSceneDetailSnapshot(value: unknown, scene: ScenePack): value is SceneDetailSnapshot {
  if (!value || typeof value !== "object") return false;
  const snap = value as Partial<SceneDetailSnapshot>;
  if (snap.version !== 1 || snap.retrievalFailed !== false) return false;
  const d = snap.detail as Partial<SceneDetailView> | undefined;
  if (!d || typeof d !== "object") return false;
  if (d.id !== scene.id || typeof d.title !== "string" || typeof d.siteCount !== "number") return false;
  if (!Array.isArray(d.steps)) return false;
  return d.steps.every(
    (st) => !!st && typeof st.label === "string" && Array.isArray(st.sites),
  );
}

async function readSceneDetailSnapshot(
  ctx: AppContext,
  scene: ScenePack,
): Promise<SceneDetailResult | null> {
  if (typeof ctx.repo?.getSystemState !== "function") return null;
  try {
    const snap = await ctx.repo.getSystemState<unknown>(SCENE_DETAIL_STATE_PREFIX + scene.id);
    if (!isSceneDetailSnapshot(snap, scene)) return null;
    return { detail: snap.detail, retrievalFailed: false };
  } catch {
    return null;
  }
}

function persistSceneDetailSnapshot(
  ctx: AppContext,
  sceneId: string,
  detail: SceneDetailView,
): void {
  if (typeof ctx.repo?.setSystemState !== "function") return;
  const snapshot: SceneDetailSnapshot = {
    version: 1,
    builtAt: Date.now(),
    detail,
    retrievalFailed: false,
  };
  try {
    void ctx.repo.setSystemState(SCENE_DETAIL_STATE_PREFIX + sceneId, snapshot).catch(() => {
      /* 写快照是 fire-and-forget 的进程内缓存持久化，失败不影响本次展开结果 */
    });
  } catch {
    /* 写快照失败不影响本次结果 */
  }
}

async function resolveSceneDetailUncached(
  ctx: AppContext,
  scene: ScenePack,
): Promise<SceneDetailResult> {
  const [categoryTitle, { groups, retrievalFailed }] = await Promise.all([
    categoryTitleMap(ctx),
    resolveSceneGroups(ctx, scene),
  ]);
  const steps = toStepViews(scene, groups, categoryTitle);
  const meta = sceneMetaOf(scene.id);
  return {
    detail: {
      id: scene.id,
      title: scene.title,
      description: scene.description,
      intro: scene.intro,
      group: meta.group,
      cost: meta.cost,
      level: meta.level,
      steps,
      siteCount: steps.reduce((n, s) => n + s.sites.length, 0),
      updatedAt: maxUpdatedAt(groups),
    },
    retrievalFailed,
  };
}

function refreshSceneDetail(
  ctx: AppContext,
  scene: ScenePack,
  entry: SceneDetailEntry,
): Promise<SceneDetailResult> {
  if (entry.pending) return entry.pending;
  const pending = resolveSceneDetailUncached(ctx, scene)
    .then((result) => {
      // 失败降级结果（retrievalFailed: true）绝不写入新鲜缓存或 DB 快照：
      // 若有旧成功结果则保留旧结果，若无旧结果则留空以便下一次请求立即可自愈。
      if (!result.retrievalFailed) {
        entry.result = result;
        entry.at = Date.now();
        if (!scene.id.startsWith("gen-")) {
          persistSceneDetailSnapshot(ctx, scene.id, result.detail);
        }
      }
      return result;
    })
    .finally(() => {
      if (entry.pending === pending) entry.pending = undefined;
    });
  entry.pending = pending;
  return pending;
}

/** 详情口径：一个场景包的完整展开（落地页用；30s TTL + 单飞 + SWR + 冷启动快照） */
export async function resolveSceneDetail(
  ctx: AppContext,
  scene: ScenePack,
  opts: { forceRefresh?: boolean } = {},
): Promise<{ detail: SceneDetailView; retrievalFailed: boolean }> {
  let map = sceneDetailCache.get(ctx);
  if (!map) {
    map = new Map<string, SceneDetailEntry>();
    sceneDetailCache.set(ctx, map);
  }
  let entry = map.get(scene.id);
  if (!entry) {
    if (map.size >= SCENE_DETAIL_CACHE_MAX) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    entry = { at: 0 };
    map.set(scene.id, entry);
  }
  if (opts.forceRefresh) return refreshSceneDetail(ctx, scene, entry);
  if (entry.result && Date.now() - entry.at < SCENE_DETAIL_TTL_MS) return entry.result;
  if (!entry.result && !entry.pending && !entry.snapshotChecked && !scene.id.startsWith("gen-")) {
    if (!entry.snapshotPending) {
      const target = entry;
      const sp = readSceneDetailSnapshot(ctx, scene).finally(() => {
        if (target.snapshotPending === sp) target.snapshotPending = undefined;
        target.snapshotChecked = true;
      });
      target.snapshotPending = sp;
    }
    const snapshot = await entry.snapshotPending;
    if (snapshot && !entry.result) {
      entry.result = snapshot;
      entry.at = 0;
    }
  }
  if (entry.result) {
    void refreshSceneDetail(ctx, scene, entry).catch(() => {
      /* 过期后后台刷新不阻塞：失败保留旧成功结果，下一次请求再试 */
    });
    return entry.result;
  }
  return refreshSceneDetail(ctx, scene, entry);
}

/** 列表口径：全部场景包的摘要（索引页与首页场景区用），与详情同一展开逻辑 */
const SCENE_RESOLVE_CONCURRENCY = 8;
/** 场景摘要短 TTL 缓存：与 HTTP cache maxAge=60 同口径，取 30s（半衰期）自愈 */
const SCENE_SUMMARY_TTL_MS = 30_000;
/** 跨进程/重启的摘要快照：DB 里存最近一次成功展开，冷启动先出旧快照再后台重建 */
const SCENE_SUMMARY_STATE_KEY = "scenes.summaries.v1";

type SceneSummaryResult = { scenes: SceneSummaryView[]; retrievalFailed: boolean };
interface SceneSummarySnapshot extends SceneSummaryResult {
  version: 1;
  builtAt: number;
}

/**
 * 缓存条目必须同时记录「正在构建的 Promise」：
 *  - 冷启动时并发进来的多个请求共用同一次展开，避免 24×步骤×查询 被重复跑；
 *  - 过期后先返回旧结果，同时在后台刷新（stale-while-revalidate），不让一次
 *    11s 的重建把整页 SSR 顶到超时；
 *  - 失败不覆盖旧结果，旧快照继续服务，下一次请求再重试。
 */
interface SceneSummaryEntry {
  at: number;
  result?: SceneSummaryResult;
  pending?: Promise<SceneSummaryResult>;
}

const sceneSummaryCache = new WeakMap<AppContext, SceneSummaryEntry>();

// 校验 DB 快照结构：版本、场景数与字段齐全才认
function isSceneSummarySnapshot(value: unknown): value is SceneSummarySnapshot {
  if (!value || typeof value !== "object") return false;
  const snap = value as Partial<SceneSummarySnapshot>;
  if (snap.version !== 1 || !Array.isArray(snap.scenes)) return false;
  if (snap.scenes.length !== SCENE_PACKS.length) return false;
  return snap.scenes.every(
    (s) =>
      !!s &&
      typeof s.id === "string" &&
      typeof s.title === "string" &&
      typeof s.siteCount === "number" &&
      Array.isArray(s.stepLabels),
  );
}

/** 冷启动读 DB 快照：读不到/结构不对/场景数变了都当作没有，走真实展开。 */
async function readSceneSummarySnapshot(ctx: AppContext): Promise<SceneSummaryResult | null> {
  try {
    const snap = await ctx.repo.getSystemState<unknown>(SCENE_SUMMARY_STATE_KEY);
    if (!isSceneSummarySnapshot(snap)) return null;
    return { scenes: snap.scenes, retrievalFailed: Boolean(snap.retrievalFailed) };
  } catch {
    return null;
  }
}

// 持久化场景摘要快照：fire-and-forget，失败不影响本次展开
function persistSceneSummarySnapshot(ctx: AppContext, result: SceneSummaryResult): void {
  const snapshot: SceneSummarySnapshot = { version: 1, builtAt: Date.now(), ...result };
  try {
    void ctx.repo.setSystemState(SCENE_SUMMARY_STATE_KEY, snapshot).catch(() => {
      /* 写快照是 fire-and-forget 的进程内缓存持久化，失败不影响本次展开结果；下次成功写入会覆盖 */
    });
  } catch {
    /* 写快照失败不影响本次结果 */
  }
}

// 刷新场景摘要：并发共用同一次展开，过期先出旧结果后台刷新
function refreshSceneSummaries(ctx: AppContext, entry: SceneSummaryEntry): Promise<SceneSummaryResult> {
  if (entry.pending) return entry.pending;
  const pending = resolveUncached(ctx)
    .then((result) => {
      entry.result = result;
      entry.at = Date.now();
      // 只落「完整召回」的快照：部分步骤检索失败时落盘，重启后会把缺站点的
      // 半份清单当成正常缓存发出去；失败的结果留在内存，下次请求再试。
      if (!result.retrievalFailed) persistSceneSummarySnapshot(ctx, result);
      return result;
    })
    .finally(() => {
      // 只清掉这一次的 Promise；若期间有 newer 请求，finally 不会误清新 Promise（同引用）
      if (entry.pending === pending) entry.pending = undefined;
    });
  entry.pending = pending;
  return pending;
}

// 无缓存展开全部场景摘要：有限并发 worker 池，按原下标写回
async function resolveUncached(ctx: AppContext): Promise<{ scenes: SceneSummaryView[]; retrievalFailed: boolean }> {
  // 24 个场景彼此独立：跨步骤去重集合 usedAcrossSteps 是 resolveSceneGroups
  // 内部的局部状态，不同场景之间不共享，因此并行展开不改变任何场景的去重口径。
  // 此前逐个 await 串行展开，实测 24 场景约 2.6–4.1s（每个 ~110ms × 24）。
  // 这里用有限并发worker池，按 SCENE_PACKS 原下标写回结果，输出顺序与串行逐字一致。
  const results = new Array<SceneSummaryView>(SCENE_PACKS.length);
  let retrievalFailed = false;
  let next = 0;
  const worker = async (): Promise<void> => {
    while (true) {
      const i = next++;
      if (i >= SCENE_PACKS.length) return;
      const scene = SCENE_PACKS[i]!;
      const { groups, retrievalFailed: failed } = await resolveSceneGroups(ctx, scene);
      if (failed) retrievalFailed = true;
      const meta = sceneMetaOf(scene.id);
      results[i] = {
        id: scene.id,
        title: scene.title,
        description: scene.description,
        intro: scene.intro,
        group: meta.group,
        cost: meta.cost,
        level: meta.level,
        weight: meta.weight,
        stepCount: scene.steps.length,
        resolvedStepCount: groups.length,
        siteCount: groups.reduce((n, g) => n + g.sites.length, 0),
        stepLabels: scene.steps.map((s) => s.label),
        updatedAt: maxUpdatedAt(groups),
      };
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(SCENE_RESOLVE_CONCURRENCY, SCENE_PACKS.length) }, () => worker()),
  );
  return { scenes: results, retrievalFailed };
}

/**
 * 通用 SWR 缓存工厂（scenes-resolve-cache 守卫钉的语义）：
 * 冷启动单飞共享一轮计算；新鲜期内直回缓存；过期先回旧值、后台单飞
 * 刷新，刷新失败保留旧值且下一次过期请求可重试。
 */
export function createSceneSummariesCache<T>(
  compute: () => Promise<T>,
  ttlMs: number,
  now: () => number = Date.now,
): { get(): Promise<T> } {
  let value: T | undefined;
  let at = 0;
  let has = false;
  let pending: Promise<T> | null = null;
  const start = (): Promise<T> => {
    if (pending) return pending;
    const p = (async () => {
      const v = await compute();
      value = v;
      at = now();
      has = true;
      return v;
    })().finally(() => {
      if (pending === p) pending = null;
    });
    pending = p;
    return p;
  };
  return {
    async get(): Promise<T> {
      if (has) {
        if (now() - at < ttlMs) return value as T;
        // 过期：旧值先回，后台单飞刷新（失败保留旧值，下次再试）
        void start().catch(() => {
          // SWR 后台刷新失败可吞：旧值已返回，失败只意味着下次 get 再刷新一次，
          // 不能让刷新错误冒泡打断已经拿到旧值的读路径。
        });
        return value as T;
      }
      return start();
    },
  };
}

/**
 * 解析场景摘要：30 秒 TTL 缓存，冷启动先出 DB 快照再后台重建，强制刷新立即重建。
 * @param ctx 应用上下文
 * @param opts.forceRefresh 是否强制刷新
 * @returns 场景摘要列表与检索失败标志
 */
export async function resolveSceneSummaries(
  ctx: AppContext,
  opts: { forceRefresh?: boolean } = {},
): Promise<{ scenes: SceneSummaryView[]; retrievalFailed: boolean }> {
  let entry = sceneSummaryCache.get(ctx);
  if (!entry) {
    entry = { at: 0 };
    sceneSummaryCache.set(ctx, entry);
  }
  if (opts.forceRefresh) return refreshSceneSummaries(ctx, entry);
  if (entry.result && Date.now() - entry.at < SCENE_SUMMARY_TTL_MS) return entry.result;
  if (!entry.result) {
    // 进程刚起、内存为空：先读 DB 里上一次成功展开的快照，毫秒级返回并立即后台重建。
    // 校验场景数/字段，SCENE_PACKS 改过或快照损坏就忽略，绝不拿旧结构冒充新清单。
    const snapshot = await readSceneSummarySnapshot(ctx);
    if (snapshot && !entry.result) {
      entry.result = snapshot;
      entry.at = 0;
    }
  }
  if (entry.result) {
    // 过了 TTL（或刚读的是旧快照）也不阻塞：旧结果先出，后台刷新；失败保留旧结果。
    void refreshSceneSummaries(ctx, entry).catch(() => {
      /* 过期后后台刷新不阻塞：失败保留旧结果继续服务，下一次请求会重试刷新 */
    });
    return entry.result;
  }
  return refreshSceneSummaries(ctx, entry);
}
