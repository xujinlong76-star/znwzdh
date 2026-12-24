/**
 * 定时排期表与入队 scope 判定（从 jobs.ts 拆出，文件行数棘轮真实拆分）。
 * 逻辑原样移动，jobs.ts 转出保持既有导入口径。
 */
import type { JobKind } from "./jobs/index.ts";

/**
 * 每轮 `health_check` 把多少比例的抓取名额分给「从未探测过」的站点。
 *
 * 为什么需要这个旋钮（2026-11-07 九维评审 4-2）：两条 SLO 抢同一个日预算 ——
 *   ① 已探测样本里 `lastCheckedAt` 超过 7×24h 的比例 ≤5%（新鲜度）；
 *   ② 未探测站点占比要往下走（覆盖率）。
 * 实测库 4839 条活跃站点、4258 条未探测、581 条已探测：日预算 100 时，
 * 维持 ① 需 ≈581×0.95/7 ≈ 79 个名额，只剩 21 个给 ②，清空 4258 条要 203 天。
 * 也就是说**当前日预算无法同时满足两条 SLO**——这个数字由
 * `scripts/check-health-coverage.mjs` 按真实库实时投影，不写死在这里。
 *
 * 默认 0.5 是明确的取舍：先把 88% 的未知状态压下来，接受过渡期内已探测
 * 样本会变旧。运维可用 `NAVHUB_HEALTH_BACKFILL_SHARE` 覆盖（0~1）。
 */
export const HEALTH_BACKFILL_SHARE = (() => {
  const raw = Number(process.env.NAVHUB_HEALTH_BACKFILL_SHARE ?? 0.25);
  return Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : 0.25;
})();

/**
 * 每轮 `health_check` 的抓取名额。默认 100 沿用历史值。
 *
 * 为什么把它从硬编码挪到 env：4-2 的两条 SLO 是**预算的函数**，不是代码的函数。
 * 实测库 4839 条活跃站点 / 4258 条未探测时，日 100 只能做到「未知 86 天清空 +
 * 已探测 12 天轮一遍」，而 SLO 要求 7 天内轮完；同时满足约需 131/天。
 * 把预算做成可配，运维才能在不改代码的前提下对齐 SLO —— 而调高的代价
 * （外呼量、被风控概率，快照里已有 45 条探测中止）必须由人判断，不能由代码擅自决定。
 * 复核工具：`node scripts/check-health-coverage.mjs --check --strict`。
 */
export const HEALTH_CHECK_LIMIT = (() => {
  const raw = Number(process.env.NAVHUB_HEALTH_LIMIT ?? 240);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 240;
})();

export interface CronScheduleConfig {
  kind: JobKind;
  intervalMs: number;
  payload?: Record<string, unknown>;
}

export const DEFAULT_CRON_SCHEDULES: CronScheduleConfig[] = [
  { kind: "recompute_rank", intervalMs: 3600_000 },
  // CTR 先验聚合：与热度重算同为小时级（先验是慢变量，小时粒度足够）
  { kind: "search_ctr_aggregate", intervalMs: 3600_000 },
  { kind: "health_check", intervalMs: 86_400_000, payload: { limit: HEALTH_CHECK_LIMIT } },
  // 死链提案 sweep：扫 broken 且无活跃提案的站点逐站入队生成（转态入队的兜底）
  { kind: "site_self_healing", intervalMs: 86_400_000, payload: { sweep: true } },
  { kind: "purge_trash", intervalMs: 86_400_000, payload: { olderThanDays: 30 } },
  { kind: "token_audit", intervalMs: 7 * 86_400_000 },
  { kind: "taxonomy_audit", intervalMs: 86_400_000 },
  // 插件治理巡检：只产告警与审计，不自动下架任何插件/评价
  { kind: "plugin_governance", intervalMs: 4 * 3600_000 },
  // 搜索包 URL 健康探活（P1-4 前缀引擎登录墙化）：每天对 5 个 search-pack 种子的
  // 全部外部检索 URL 探活一次，只记事件与审计，不自动下架（见 tasks/plugin-url-health.task.ts）。
  { kind: "plugin_url_health", intervalMs: 86_400_000 },
  // 数据治理灰度（DS-09）：主阶段（rollup 删 events 明细、匿名场景/派生快讯
  // 回收）仍为 dry-run；副作用（超期遥测 + 用户自定义保留删除）开真删。
  // 真删不可逆：遥测与搜索历史删后无法恢复，但它们不是业务原数据。
  // 灰度顺序：先看若干轮 data_retention 事件里的 telemetry 删除量与
  // applyScope=telemetry 是否稳定，再决定 events 明细是否后行真删。
  // 全量真删仍须手动把 payload 改成 { mode: "rollup", apply: true }。
  { kind: "data_retention", intervalMs: 86_400_000, payload: { mode: "rollup", apply: false, applyScope: "telemetry", maxDays: 30, telemetryDays: 90 } },
  // 用户数据质量巡检（T24）：只统计与上报，不修复不删除——
  // 修复动作属于用户自检（POST /api/me/diagnostics 自动修）或运维决策。
  { kind: "user_data_audit", intervalMs: 86_400_000 },
  // 全网热榜刷新：每小时逐源拉取公开榜单进缓存（单源失败保留旧缓存）
  { kind: "hotlist_refresh", intervalMs: 3600_000 },
  // 每日简报：按天组版落库（热榜精选 + 新收录 + 小猫猫开场白）
  { kind: "daily_brief", intervalMs: 86_400_000 },
  // 短剧新集检查：每天对可查榜单取一次最新集数，变大才通知关注者
  { kind: "drama_update_check", intervalMs: 86_400_000 },
  // 短剧开播日历：每天拉一次搜短剧预约榜，解析预计档期存快照（与上条同频）
  { kind: "drama_calendar_refresh", intervalMs: 86_400_000 },
  // 短剧真榜单：每天拉一次搜短剧热播/热搜/收藏榜，解析存快照（与上条同频）
  { kind: "drama_rankings_refresh", intervalMs: 86_400_000 },
  // 短剧统一快照：每天把日历+榜单 DB 快照重清洗成 dramas.unified.json 喂 /drama（与上条同频）
  { kind: "drama_unified_refresh", intervalMs: 86_400_000 },
  // MCP 审计/配额双写对账（ADR-0010）：每天 5 点校验 quota==audit，差异告警 + 过期 key 清理
  { kind: "mcp_audit_reconciliation", intervalMs: 86_400_000 },
  // 采集执行器（P1-2 线A）：每小时 tick 扫到期采集源并消费 URL 队列；
  // 队列积压时 handler 以软预算/任务上限收手并自续排接力，不靠提高 tick 频率
  { kind: "crawl_fetch", intervalMs: 3600_000 },
  // 站点截图采集（U-5）：每天按到期口径截 100 站；未配置 CDP 端点时诚实跳过
  { kind: "screenshot_capture", intervalMs: 86_400_000, payload: { limit: 100 } },
  // crawl_sources 旧管线已停排期（F2-01 收敛）：到期源只由 crawl_fetch
  // 一条管线生产/消费；crawl_sources handler 保留手动排空存量任务。
  // 应用内定时全量备份：物理快照 + sha256 清单 + 保留轮换（日备 7 + 周备 4）。
  // intervalMs 可由 NAVHUB_BACKUP_INTERVAL_MS 覆盖（checkRecurringSchedules 生效值），
  // 表内 24h 是默认口径，与 DEFAULT_SCHEDULES 的 DAILY 声明一致。
  { kind: "scheduled_backup", intervalMs: 86_400_000 },
  // 订阅源每日同步（P14-C2）：遍历 enabled taps 走与手动同步同一路径（行租约防相撞），
  // 新导入/版本更新一律回 pending 并入队 plugin_audit 复检，不静默上架
  { kind: "tap_sync", intervalMs: 86_400_000 },
  // 采集候选 AI shadow 审核：每小时对未审核候选打标注，只写决策与证据、不自动放行
  { kind: "crawl_moderate", intervalMs: 3600_000 },
];

/**
 * 只能手动触发、**绝不进 DEFAULT_CRON_SCHEDULES** 的 kind。
 *
 * 入队只看 `checkRecurringSchedules()` 遍历的那张表（按 intervalMs 到期），
 * 与 cron 表达式、`cronDue()` 都无关 —— 所以「cron: "MANUAL"」并不构成保护：
 * 把这些 kind 加进排期表，它们就会按 intervalMs 真的自动跑起来。
 * backup_restore 一旦自动执行，是按备份把库改回去，属不可逆操作。
 * plugin_seed_sync / plugin_tap_sync 同理：两者都会向插件市场写库
 * （种子同步改版本、订阅源同步导入新包），自动跑等于无人值守改数据。
 * 守卫在 apps/api/test/upgrade-batch1.test.ts「手动专属任务绝不被排期」。
 */
export const MANUAL_ONLY_KINDS: JobKind[] = ["backup_restore", "plugin_seed_sync", "plugin_tap_sync"];

/**
 * 入队所需的最低 scope：常规任务 write，破坏性任务 admin。
 *
 * `POST /api/jobs` 的 route scope 只能是单一 label，但同一条路由下既有只产
 * 读数的巡检，也有不可逆操作（恢复覆盖数据、物理清空回收站、按保留策略删
 * 事件/审计）。路由 label 取最低门槛（write）才能同时拦住匿名与只读，
 * 破坏性的差别只能在处理器里按 kind 判定。
 *
 * 开放模式下匿名身份持有全部 scope（见 auth.ts `ANONYMOUS_IDENTITY`），
 * 因此这里不改变个人/NAS 部署的历史行为。
 */
export function jobEnqueueScope(kind: JobKind, payload: unknown): "write" | "admin" {
  // scheduled_backup 会写备份文件并按保留策略删旧备份，属破坏性面，手动触发需 admin
  //（定时入队是系统行为，不经此判定）。tap_sync 会真实导入/更新插件
  //（回 pending 待审），与手动同步路由同为 admin 门槛。
  if (kind === "backup_restore" || kind === "purge_trash" || kind === "scheduled_backup" || kind === "plugin_seed_sync" || kind === "plugin_tap_sync" || kind === "tap_sync") return "admin";
  if (kind === "data_retention") {
    const apply =
      typeof payload === "object" && payload !== null && (payload as { apply?: unknown }).apply === true;
    // dry-run 只统计不删，保持 write；apply:true 会真的删事件/审计，提级
    return apply ? "admin" : "write";
  }
  return "write";
}
