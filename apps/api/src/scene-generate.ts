/**
 * AI 动态生成场景包（P2）：一句话 → 2–4 个按顺序执行的步骤 → 每步站内真实召回。
 *
 * 为什么放在中枢而不是前端拼装：步骤拆解要调模型、召回要过站内混合检索与
 * 分类门控，这两件事只有中枢有；前端只拿最终 detail 渲染，避免出现第二份
 * 「场景怎么展开」的实现。
 *
 * 纪律（与 ai-finder 同源）：
 * - 模型只负责拆步骤和给检索词，站点永远来自站内召回，查不到的步骤整步丢弃，
 *   不编造站点/链接；
 * - 模型不可用（没配密钥、额度用尽、报错、返回非法 JSON）一律降级为「按原话
 *   检索」的单步方案，并如实标 mode:"local"，不把本地组装冒充 AI 生成；
 * - 生成结果按 query 哈希缓存 10 分钟，同一句话重复点不再烧模型额度。
 */
import { createHash } from "node:crypto";
import type { AppContext } from "./context.ts";
import type { SceneDetailView } from "./scene-resolve.ts";
import { resolveSceneDetail } from "./scene-resolve.ts";
import type { ScenePack, SceneStepDef } from "./ai-finder.ts";
import { llmProviderReadyAny, resolveLlm } from "./llm-config.ts";
import { reserveLlmQuota, settleLlmQuota } from "./llm-quota.ts";
import { callLlm, INTERACTIVE_LLM_BUDGET_MS } from "./llm-usage.ts";

export const GENERATED_MAX_STEPS = 4;
const CACHE_TTL_MS = 10 * 60_000;
const CACHE_MAX = 30;
const cache = new Map<string, { at: number; value: GeneratedScene }>();

export interface GeneratedScene {
  scene: SceneDetailView;
  /** 实际采用的步骤计划（模型清洗后或降级方案），供「保存并分享」落库 */
  plan: GeneratedPlan;
  /** ai = 模型拆过步骤；local = 模型不可用，按原话单步检索 */
  mode: "ai" | "local";
  degraded: "unconfigured" | "quota" | "error" | null;
}

export interface GeneratedPlan {
  title: string;
  description: string;
  steps: Array<{ label: string; queries: string[] }>;
}

// 清洗文本：空白折叠、去首尾、截断到指定长度
function cleanText(raw: unknown, max: number): string {
  return typeof raw === "string" ? raw.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

/**
 * 模型输出 → 可执行的计划。所有字段都收敛：标题/说明截断、步骤 2–4 个、
 * 每步 1–2 个检索词（每个 ≤24 字）、步骤名去重并补「第N步：」前缀。
 * 合格的步骤少于 2 个就判为无效（单步拆解没有「流程」价值，交给降级方案）。
 */
export function planFromModelOutput(raw: unknown, query: string): GeneratedPlan | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const rawSteps = Array.isArray(obj.steps) ? obj.steps : [];
  const steps: GeneratedPlan["steps"] = [];
  const usedLabels = new Set<string>();
  for (const item of rawSteps) {
    if (!item || typeof item !== "object") continue;
    const step = item as Record<string, unknown>;
    const label = cleanText(step.label, 18).replace(/^第\s*\d+\s*步\s*[:：]\s*/, "");
    const queries = (Array.isArray(step.queries) ? step.queries : [])
      .map((q) => cleanText(q, 24))
      .filter(Boolean)
      .slice(0, 2);
    if (!label || queries.length === 0) continue;
    if (usedLabels.has(label)) continue;
    usedLabels.add(label);
    steps.push({ label: `第${steps.length + 1}步：${label}`, queries });
    if (steps.length >= GENERATED_MAX_STEPS) break;
  }
  if (steps.length < 2) return null;
  return {
    title: cleanText(obj.title, 20) || cleanText(query, 20),
    description:
      cleanText(obj.description, 120) ||
      `按「${cleanText(query, 40)}」把站内能直接打开的工具串成一条流程，按顺序用即可。`,
    steps,
  };
}

/** 降级方案：模型不可用时，至少把用户原话当检索词给出一步真实召回 */
export function fallbackPlan(query: string): GeneratedPlan {
  const q = cleanText(query, 60);
  return {
    title: q.slice(0, 20) || "按需求找站",
    description: `按「${q}」检索站内可直接打开的工具。AI 步骤拆解暂不可用，这里给的是检索直接匹配的结果。`,
    steps: [{ label: "一步到位：按需求找工具", queries: [q] }],
  };
}

// 计划转场景包：id 由查询与计划内容哈希生成
function packOf(plan: GeneratedPlan, query: string): ScenePack {
  const id = `gen-${createHash("sha1").update(`${query}\0${JSON.stringify(plan)}`).digest("hex").slice(0, 12)}`;
  const steps: SceneStepDef[] = plan.steps.map((s) => ({
    label: s.label,
    queries: s.queries,
  }));
  return { id, title: plan.title, description: plan.description, intro: query, steps };
}

// 读生成缓存：过期返回 null，命中时 LRU 触碰
function cacheGet(key: string): GeneratedScene | null {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  // LRU 触碰：Map 迭代顺序即插入顺序，删后重插即把热项移到队尾
  cache.delete(key);
  cache.set(key, hit);
  return hit.value;
}

// 写生成缓存：超容量时淘汰最旧条目
function cacheSet(key: string, value: GeneratedScene): void {
  cache.set(key, { at: Date.now(), value });
  while (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (typeof oldest !== "string") break;
    cache.delete(oldest);
  }
}

// 按计划展开场景详情：把计划转场景包后走详情口径
async function resolvePlan(
  ctx: AppContext,
  plan: GeneratedPlan,
  query: string,
): Promise<SceneDetailView> {
  const { detail } = await resolveSceneDetail(ctx, packOf(plan, query));
  return detail;
}

/**
 * 生成场景：先查缓存，未命中时调模型拆步骤，模型不可用或额度不足时降级为本地单步检索。
 * @param ctx 应用上下文
 * @param query 用户原话
 * @param identity 用户身份，可为空
 * @returns 生成的场景（含步骤计划与降级模式）
 */
export async function generateScene(
  ctx: AppContext,
  query: string,
  identity: string | null,
): Promise<GeneratedScene> {
  const q = cleanText(query, 200);
  const key = createHash("sha1").update(q).digest("hex");
  const cached = cacheGet(key);
  if (cached) return cached;

  const llm = await resolveLlm(ctx, identity);
  let mode: GeneratedScene["mode"] = "local";
  let degraded: GeneratedScene["degraded"] = llmProviderReadyAny(llm) ? null : "unconfigured";
  let plan: GeneratedPlan | null = null;

  if (!degraded) {
    const quota = await reserveLlmQuota(ctx, identity, { source: llm.source });
    if (!quota.ok) degraded = "quota";
    try {
      if (quota.ok) {
        const res = await callLlm(ctx, llm, {
          scenario: "scene_generate",
          identity,
          messages: [
            {
              role: "system",
              content:
                "你是网址导航站的任务规划助手。把用户想办的一件事拆成 2–4 个按顺序执行的步骤，每步给 1–2 个中文检索关键词（尽量是工具品类词，不要品牌名）。" +
                "只做步骤拆解，不要推荐具体网站，不要编造链接。" +
                '严格只返回 JSON：{"title":"10字内场景名","description":"一句话说明这条流程","steps":[{"label":"步骤名（不超过14字）","queries":["检索词"]}]}',
            },
            { role: "user", content: `我想：${q}` },
          ],
          json: true,
          temperature: 0.2,
          maxTokens: 500,
          deadlineAt: Date.now() + INTERACTIVE_LLM_BUDGET_MS,
        });
        let raw: unknown = null;
        try {
          raw = JSON.parse((res.content || "").replace(/```json/gi, "").replace(/```/g, "").trim());
        } catch {
          raw = null;
        }
        plan = planFromModelOutput(raw, q);
        if (plan) {
          mode = "ai";
          degraded = null;
        } else {
          degraded = "error";
        }
      }
    } catch {
      degraded = "error";
      plan = null;
    } finally {
      await settleLlmQuota(ctx, quota.ok ? quota.hold : null).catch(() => {
        // 额度结算失败不阻断生成结果下发
      });
    }
  }

  let effectivePlan = plan ?? fallbackPlan(q);
  let scene = await resolvePlan(ctx, effectivePlan, q);
  // 模型给的检索词若在站内一条都召不到，不返回空壳：再按原话检索一次
  if (scene.steps.length === 0) {
    effectivePlan = fallbackPlan(q);
    mode = "local";
    degraded = degraded === "quota" ? "quota" : degraded ?? "error";
    scene = await resolvePlan(ctx, effectivePlan, q);
  }
  scene = { ...scene, generated: true };
  const value: GeneratedScene = { scene, plan: effectivePlan, mode, degraded };
  cacheSet(key, value);
  return value;
}
