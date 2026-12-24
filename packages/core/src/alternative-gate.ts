/**
 * 平替目标存活门槛（149 规格 §5，2026-12-24）的**唯一事实源**。
 *
 * 消费方：rank 端点（apps/api/src/routes/rank.ts，167/240 落地）与
 * MCP get_alternatives（packages/mcp/src/handlers/discovery.ts，261 同步）。
 * 两处曾各写一份平替逻辑、门槛只同步了一边（167 ISSUE3），故纯函数
 * 收敛到 core，消费方只做「读结论 + 组装本层字段」，不再各自判断。
 *
 * 分级宣称不冒充：A 关系平替（relations alternative）不在上述两处，
 * 两处永不宣称 A/「对标平替」；B 向量兜底只宣称「同类替代」，
 * C 同分类/标签启发式只宣称「同类站点」。alternativeScore 只排序，
 * 不是相似度百分比，消费方不得对外宣称精确度。
 *
 * 目标门槛：status=broken 或巡检 dead 档一律剔除——dead 档与前端
 * site-health 同口径（已巡检 ∧ 连续失败>=2 ∧ 失效语义状态码
 * 404/410/451/5xx；API 侧 SiteHealth 无 auditStatus，审计高置信
 * 分支不在此复刻）。suspect-bot（巡检被拒）保留但标注、不写可用；
 * stale（>7 天）/未巡检/单次疑似保留但不冒充可用。carryover
 * 「仍可正常使用」宣称资格仅当至少一条返回目标 status=active、
 * fresh（0<=age<=7 天，与前端 hasUsableCarryoverTarget/site-decision
 * 健康新鲜度 SLA 同口径，未来时间戳不算 fresh）且巡检 ok 时成立。
 */
import { isBotBlockedHealthRecord, isBotBlockedStatus } from "./probe-policy.ts";

const ALTERNATIVE_FRESH_MS = 7 * 24 * 60 * 60 * 1000;

export interface AlternativeTargetLike {
  status: string;
  health?:
    | {
        ok?: boolean | null | undefined;
        httpStatus?: number | null | undefined;
        error?: string | null | undefined;
        lastCheckedAt?: number | null | undefined;
        consecutiveFailures?: number | undefined;
      }
    | null
    | undefined;
}

export type AlternativeHealthState =
  | "fresh-accessible"
  | "suspect-bot"
  | "stale"
  | "unchecked"
  | "suspect"
  | "dead";

function isDeadSemanticsStatus(httpStatus: number | null | undefined): boolean {
  if (typeof httpStatus !== "number" || !Number.isFinite(httpStatus)) return false;
  return httpStatus === 404 || httpStatus === 410 || httpStatus === 451 || (httpStatus >= 500 && httpStatus <= 599);
}

/** 巡检 dead 档：单次失败永不定性，bot-blocked 永不进本档。 */
export function alternativeHealthState(site: AlternativeTargetLike, now: number): AlternativeHealthState {
  const health = site.health;
  const checkedAt =
    typeof health?.lastCheckedAt === "number" && Number.isFinite(health.lastCheckedAt) && health.lastCheckedAt > 0
      ? health.lastCheckedAt
      : null;
  if (checkedAt === null) return "unchecked";
  // bot-blocked 永不进 dead 档（234 小项②）：判定前置于 dead——
  // error=BOT_BLOCKED 且 httpStatus 为 5xx、连续>=2 时归 suspect-bot 保留，
  // 不因 5xx 失效语义被剔除。
  if (
    isBotBlockedHealthRecord(health?.error) ||
    (typeof health?.httpStatus === "number" && isBotBlockedStatus(health.httpStatus))
  ) {
    return "suspect-bot";
  }
  const consecutiveFailures = health?.consecutiveFailures ?? 1;
  if (consecutiveFailures >= 2 && isDeadSemanticsStatus(health?.httpStatus)) return "dead";
  if (health?.ok !== true) return "suspect";
  // 可用宣称与前端 hasUsableCarryoverTarget 同口径（234 小项①）：须
  // status 明确 active（pending/archived 的 fresh+ok 不冒充可用）且
  // 时间戳不在未来（age>=0，拒时钟漂移/脏数据恒真 fresh）。
  const ageMs = now - checkedAt;
  if (site.status !== "active" || ageMs < 0) return "suspect";
  return ageMs <= ALTERNATIVE_FRESH_MS ? "fresh-accessible" : "stale";
}

export function alternativeHealthGate(site: AlternativeTargetLike, now: number) {
  const state = alternativeHealthState(site, now);
  const checkedAt = site.health?.lastCheckedAt;
  return {
    state,
    // 只有 fresh 且巡检 ok 的目标才支撑「仍可正常使用」宣称
    usableClaim: state === "fresh-accessible",
    lastCheckedAt: typeof checkedAt === "number" && Number.isFinite(checkedAt) && checkedAt > 0 ? checkedAt : null,
  };
}

/** broken 或巡检 dead 档的目标不得作为平替推荐（宁少不编）。 */
export function isExcludedAlternativeTarget(site: AlternativeTargetLike, now: number): boolean {
  return site.status === "broken" || alternativeHealthState(site, now) === "dead";
}
