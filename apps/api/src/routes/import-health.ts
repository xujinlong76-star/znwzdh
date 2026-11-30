/**
 * 导入体检：服务端批量健康探针（/import Step 2 用）。
 *
 * 为什么必须走服务端：浏览器不能直接探任意 URL（跨域 + 内网地址根本不可达），
 * 体检只能由服务端出站探测。复用 `candidate-probe.ts` 的 `probeCandidates`
 *（缓存 + 条件请求 + 整批预算），不另起一套探针。
 *
 * 三条硬约束：
 * 1. 并发上限 + 总预算：单批最多 30 条、同时最多 5 路出站、整批 20 秒预算
 *    （前端 /api/hub/* 代理的耐心约 30 秒）；预算用尽的条目按「未检」回，
 *    不给假档位、不让接口挂着。
 * 2. 限流 20 次/分钟（与 `batch-classify` 同量级：探针也是出站重活；测试
 *    环境放宽到 10_000，与 batch-classify 同款写法）。
 * 3. 隐私门（服务端第二道）：私密 URL 在进探针前就被 `isPrivateImportUrl`
 *    拦下，返回「未检·私密」，绝不发请求、不进探针缓存、不进日志。
 *    规则与前端 `import-workbench.ts` 的 `inspectPrivacy` 同口径（9 类），
 *    实现已归一到 `./import-privacy-gate.ts`（唯一家在前端，服务端是同构
 *    副本，一致性由 `scripts/import-privacy-parity.test.ts` 守卫；改动须
 *    双边同步）；`guardedFetch` 的 SSRF 守卫是第三道（防 DNS 重绑定）。
 *
 * 只读计算型端点：不读库、不写任何业务表（探针缓存文件写入除外，与
 * health-audit 的探针调用同款）。scope public，见 route-policy.test.ts
 * 的匿名写快照登记（计算型、无业务写入）。
 */
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { isBotBlockedStatus } from "@navhub/core";
import { probeCandidateUrl, probeCandidates, type CandidateProbe, type StructuredReplacementCandidate } from "../candidate-probe.ts";
import type { AppContext } from "../context.ts";
import { badRequest } from "./shared.ts";
import { isPrivateImportUrl } from "./import-privacy-gate.ts";
// 保持旧导入路径可用：既有测试仍从本文件 import { isPrivateImportUrl }
export { isPrivateImportUrl };

/** 单批上限：与前端 AI 归类 chunk（30 条）对齐；超限直接 400，不静默截断 */
export const IMPORT_HEALTH_PROBE_MAX_ITEMS = 30;
/** 同时出站的探针路数：5 路 × 单条 2.5 秒超时，30 条最坏 15 秒 < 代理耐心 */
export const IMPORT_HEALTH_PROBE_CONCURRENCY = 5;
/** 整批探活总预算（毫秒）：probeCandidates 的预算截止点，超了按「未检」回 */
export const IMPORT_HEALTH_PROBE_BUDGET_MS = 20_000;

/** 体检结果状态：与前端 ImportHealthState（SiteHealthStateName | 'unchecked'）逐字同源 */
export type ImportHealthProbeState =
  | "accessible"
  | "dead"
  | "suspect-bot"
  | "suspect-parked"
  | "suspect-soft404"
  | "suspect-thin"
  | "anomaly"
  | "unchecked";

/** 单条体检结果：字段形状按侦察报告 §6.2（state / httpStatus / latencyMs / checkedAt / reason） */
export interface ImportHealthProbeResult {
  id: string;
  url: string;
  state: ImportHealthProbeState;
  httpStatus: number | null;
  latencyMs: number | null;
  /** 实测时刻（毫秒 epoch）；null = 本次未检（私密跳过 / 预算用尽） */
  checkedAt: number | null;
  /** 未检 / 异常时面向用户的原因；已检正常（accessible）时为空串 */
  reason: string;
}

/** 私密跳过结果：checkedAt 为 null（本次没探），reason 点名「未检·私密」 */
export function privateImportHealth(id: string, url: string, privacyReason: string): ImportHealthProbeResult {
  return { id, url, state: "unchecked", httpStatus: null, latencyMs: null, checkedAt: null, reason: `未检·私密：${privacyReason}` };
}

/* ------------------------------------------------------------------ *
 * 探活结论 → 体检状态（dead-link 旧口径）                             *
 * ------------------------------------------------------------------ */

/**
 * 导入体检死链状态码（组装裁决，2026-11-30 核对项 3；唯一开关见本函数 +
 * probeResultToImportHealth，import 体检不再有第二处状态码改判）。
 *
 * 裁决口径：只有 404/410/451 算死链；5xx 不算死链，落 anomaly（疑似·检测异常）；
 * 无状态码（含 DNS 解析失败）不算死链，落 anomaly。
 *
 * 裁决理由（三方对齐）：
 * - 5xx：core probe-policy 把 5xx 定为 server-error / unverified，并记载
 *   「5xx 判死」是两次事故；总线 site-health.ts 对单次 5xx 也只给
 *   suspect-server-error（已失效要连续失败 >= 2 次）。import 体检是单次探活，
 *   没有连续失败证据，单次 5xx 判死与两边都冲突，故不采纳任务书旧口径的 5xx。
 * - 无状态码：任务书「无状态码→anomaly」与总线 site-health.ts（ok === false
 *   且无状态码 → anomaly）一致，保留。core probe-policy 的 DNS→dead 不采纳：
 *   同样因为 import 是单次探活——域名解析失败可能是本地网络问题，单次证据
 *   不足以判死；grade dead 且无状态码时仍落 anomaly（reason 原文点名 DNS 原因）。
 * - 404/410/451：三方一致（core CONFIRMED_GONE_STATUSES、总线、任务书），保留。
 *
 * 总线 site-health.ts 的 isDeadLinkStatus 仍含 5xx：那是总线自己的口径，
 * 已失效档另有「连续失败 >= 2 次」硬条件兜底，单次 5xx 到不了 dead；不是
 * import 体检的第二开关，故本次不改（改总线口径是全站行为变更，超出组装范围）。
 */
export function isImportDeadLinkStatus(httpStatus: number | null | undefined): boolean {
  if (httpStatus == null) return false;
  return httpStatus === 404 || httpStatus === 410 || httpStatus === 451;
}

/**
 * 探活结论 → 体检结果。判定只用 grade + httpStatus（ok ⟺ grade === 'verified'）：
 *  - verified → accessible（reason 为空串：已检正常不写原因）
 *  - blocked → suspect-bot（反爬）
 *  - suspicious → suspect-parked（停放/软 404/内容过薄都在此档，reason 原文区分）
 *  - dead / unverified + 死链状态码 → dead（404/410/451；5xx 与无状态码不算，见上）
 *  - 其余（超时、无状态码、DNS 解析失败、其它 4xx）→ anomaly（检测异常，疑似档）
 *  - probePending（预算用尽）→ unchecked（本次没结论，checkedAt 为 null）
 */
export function probeResultToImportHealth(
  id: string,
  url: string,
  candidate: StructuredReplacementCandidate,
): ImportHealthProbeResult {
  const httpStatus = candidate.status ?? null;
  const latencyMs = candidate.latencyMs ?? null;
  const reason = candidate.gradeReason ?? "";
  if (candidate.probePending) {
    return { id, url, state: "unchecked", httpStatus: null, latencyMs, checkedAt: null, reason };
  }
  const checkedAt = candidate.checkedAt ?? Date.now();
  switch (candidate.grade) {
    case "verified":
      return { id, url, state: "accessible", httpStatus, latencyMs, checkedAt, reason: "" };
    case "blocked":
      return { id, url, state: "suspect-bot", httpStatus, latencyMs, checkedAt, reason };
    case "suspicious":
      return { id, url, state: "suspect-parked", httpStatus, latencyMs, checkedAt, reason };
    case "dead":
      // 有状态码的 dead（404/410/451）才算死链；DNS/证书/拒绝连接无状态码，
      // 按任务口径「无状态码不算死链」落 anomaly（疑似），reason 原文点名原因。
      return isImportDeadLinkStatus(httpStatus)
        ? { id, url, state: "dead", httpStatus, latencyMs, checkedAt, reason }
        : { id, url, state: "anomaly", httpStatus, latencyMs, checkedAt, reason };
    case "unverified":
    default: {
      if (isImportDeadLinkStatus(httpStatus)) {
        return { id, url, state: "dead", httpStatus, latencyMs, checkedAt, reason };
      }
      // 防御：401/403/429 正常走 blocked 档；万一某条以 unverified 混进来，
      // 仍按反爬认，不把它算进疑似/死链。
      if (httpStatus !== null && isBotBlockedStatus(httpStatus)) {
        return { id, url, state: "suspect-bot", httpStatus, latencyMs, checkedAt, reason };
      }
      return { id, url, state: "anomaly", httpStatus, latencyMs, checkedAt, reason };
    }
  }
}

/* ------------------------------------------------------------------ *
 * 并发上限（极小信号量；仓内无 p-limit 依赖，不为 15 行引包）         *
 * ------------------------------------------------------------------ */

function createLimiter(limit: number): { acquire: () => Promise<void>; release: () => void } {
  let active = 0;
  const waiting: Array<() => void> = [];
  async function acquire(): Promise<void> {
    if (active < limit) {
      active += 1;
      return;
    }
    await new Promise<void>((resolve) => {
      waiting.push(resolve);
    });
    // 名额由 release 方直接过户，active 不动（否则两个等待者会同时超额）。
  }
  function release(): void {
    const next = waiting.shift();
    if (next) {
      next();
      return;
    }
    active -= 1;
  }
  return { acquire, release };
}

/* ------------------------------------------------------------------ *
 * 探针注入（测试用；verify.ts 的 probeOverride 同款模式）            *
 * ------------------------------------------------------------------ */

export type ImportHealthProbeFn = (url: string) => Promise<CandidateProbe>;

let probeOverride: ImportHealthProbeFn | null = null;

/** 测试注入假探活；传 null 恢复真实探针。只影响本端点，不碰其它调用方。 */
export function setImportHealthProbeOverride(fn: ImportHealthProbeFn | null): void {
  probeOverride = fn;
}

/* ------------------------------------------------------------------ *
 * 路由                                                                *
 * ------------------------------------------------------------------ */

const healthProbeBodySchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string().min(1).max(128),
        url: z.string().min(1).max(2000),
      }),
    )
    .min(1),
});

export const importHealthRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, _opts) => {
  /**
   * POST /api/import/health-probe —— 导入体检批量探活。
   *
   * 请求：{ items: [{ id, url }] }（id 由客户端定、原样回传；单批 ≤30 条）。
   * 响应：{ ok, received, probed, privateSkipped, results[], summary }，
   * results 与输入同序、每条一个结果（私密跳过也占位，checkedAt 为 null）；
   * summary 按结果计：accessible / dead / suspect / bot / unchecked
   *（suspect 含 suspect-parked/soft404/thin/anomaly；慢是前端展示档，
   * 由 accessible + latencyMs > 3000ms 派生，不在服务端单列）。
   */
  app.post(
    "/api/import/health-probe",
    {
      config: {
        scope: "public",
        rateLimit: { max: process.env.NODE_ENV === "test" ? 10_000 : 20, timeWindow: "1 minute" },
      },
    },
    async (req, reply) => {
      const parsed = healthProbeBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return badRequest(reply, "缺少待体检书签列表", parsed.error.issues);
      }
      const items = parsed.data.items;
      if (items.length > IMPORT_HEALTH_PROBE_MAX_ITEMS) {
        return badRequest(reply, `单批最多 ${IMPORT_HEALTH_PROBE_MAX_ITEMS} 条`);
      }

      // 隐私门（服务端第二道）：私密 URL 不进探针、不进缓存、不发请求。
      const publicItems: Array<{ id: string; url: string }> = [];
      const privateReasons = new Map<string, string>();
      let privateSkipped = 0;
      for (const item of items) {
        const verdict = isPrivateImportUrl(item.url);
        if (verdict.blocked) {
          privateReasons.set(item.url, verdict.reason);
          privateSkipped += 1;
        } else {
          publicItems.push(item);
        }
      }

      // 同一 URL 只探一次（批内重复由上游去重，但直接调接口时也得兜底）。
      const uniquePublic = [...new Map(publicItems.map((item) => [item.url, item])).values()];

      const limiter = createLimiter(IMPORT_HEALTH_PROBE_CONCURRENCY);
      const limitedProbe: ImportHealthProbeFn = async (url) => {
        await limiter.acquire();
        try {
          return await (probeOverride ?? probeCandidateUrl)(url);
        } finally {
          limiter.release();
        }
      };

      const probed = await probeCandidates(
        uniquePublic.map((item) => ({ title: item.id, url: item.url, reason: "" })),
        { probe: limitedProbe, budgetMs: IMPORT_HEALTH_PROBE_BUDGET_MS },
      );
      const probedByUrl = new Map(probed.candidates.map((c) => [c.url, c]));

      // 结果与输入同序、每条一个（probeCandidates 会按档位重排，这里排回去）。
      const results: ImportHealthProbeResult[] = items.map((item) => {
        const privReason = privateReasons.get(item.url);
        if (privReason !== undefined) return privateImportHealth(item.id, item.url, privReason);
        const candidate = probedByUrl.get(item.url);
        // probeCandidates 不删条目：拿不到结论是防御分支，按未检回，不编档位。
        if (!candidate) {
          return {
            id: item.id,
            url: item.url,
            state: "unchecked",
            httpStatus: null,
            latencyMs: null,
            checkedAt: null,
            reason: "未在探活预算内给出结论（慢 ≠ 死，需人工复核）",
          } satisfies ImportHealthProbeResult;
        }
        return probeResultToImportHealth(item.id, item.url, candidate);
      });

      const summary = {
        received: items.length,
        probed: uniquePublic.length,
        privateSkipped,
        accessible: 0,
        dead: 0,
        suspect: 0,
        bot: 0,
        unchecked: 0,
      };
      for (const r of results) {
        if (r.state === "accessible") summary.accessible += 1;
        else if (r.state === "dead") summary.dead += 1;
        else if (r.state === "suspect-bot") summary.bot += 1;
        else if (r.state === "unchecked") summary.unchecked += 1;
        else summary.suspect += 1;
      }

      return { ok: true, received: items.length, probed: uniquePublic.length, privateSkipped, results, summary };
    },
  );
};
