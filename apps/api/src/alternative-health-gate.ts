/**
 * 平替目标存活门槛共享谓词（149 规格 §5，2026-12-24）。
 *
 * A 级策展平替（relations alternative）、B 级向量兜底与 C 级同分类/标签
 * 启发式（/api/rank/alternatives）共用同一套目标门槛，禁止各写一份分叉：
 * 分级宣称不冒充——只有 A 级可宣称「对标平替」，B 只宣称「同类替代」，
 * C 只宣称「同类站点」（标注由各端点按来源给出，本模块只判目标存活）。
 *
 * 目标门槛：status=broken 或巡检 dead 档一律剔除——dead 档与前端
 * site-health 同口径（已巡检 ∧ 连续失败>=2 ∧ 失效语义状态码
 * 404/410/451/5xx；API 侧 SiteHealth 无 auditStatus，审计高置信
 * 分支不在此复刻）。suspect-bot（巡检被拒）保留但标注、不写可用；
 * stale（>7 天）/未巡检/单次疑似保留但不冒充可用。carryover
 * 「仍可正常使用」宣称资格（usableClaim）仅当目标 status=active、
 * fresh（0<=age<=7 天，与前端 hasUsableCarryoverTarget/site-decision
 * 健康新鲜度 SLA 同口径，未来时间戳不算 fresh）且巡检 ok 时成立。
 */
import { isBotBlockedHealthRecord, isBotBlockedStatus } from "@navhub/core";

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
