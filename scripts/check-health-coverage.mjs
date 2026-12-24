#!/usr/bin/env node
/**
 * check-health-coverage —— 健康探测的「覆盖 / 新鲜度」SLO 校验（2026-11-07 九维评审 4-2）。
 *
 * 问题：收录刷新是**分钟级**（apps/web/src/app/sitemap.ts:41 `revalidate = 300`），
 * 而健康判定是**天级**（apps/api/src/jobs.ts 的 DEFAULT_CRON_SCHEDULES：
 * health_check 每 24h 一轮、每轮 limit=100）。实测库 4839 条活跃站点里
 * 4258 条 `last_checked_at IS NULL` —— 一个站点从失效到被移出收录，
 * 时延由「多久轮到它一次」决定，而这个时延此前没有任何指标、也没有上限。
 *
 * 本脚本**只读**，做三件事：
 *   1. 量三条 SLO（4-2 验收标准）：
 *      ① 已探测样本中 `lastCheckedAt` 超过 7×24h 的比例 ≤5%
 *      ② 单类目未探测占比 ≤20%
 *      ③ `status=active AND health_ok IS NULL` 的站点不得在证据不足时被降级
 *         （落成可判定的不变量：broken 必须有「最近 3 次巡检全失败」作为依据）
 *   2. 按当前日预算投影「清空未知状态还要多久」，把两条 SLO 抢同一个预算的
 *      算术摆出来（不再靠猜）；
 *   3. `--check` 只对**不变量**判红。SLO 差额是已知积压、不是代码缺陷，
 *      把它做成硬门禁会得到一条永远红的检查——那正是本报告批评的
 *      「必然绿灯的假门禁」的镜像版本。要按 SLO 判红用 `--strict`。
 *
 * 用法（在仓库根运行）：
 *   node scripts/check-health-coverage.mjs
 *   node scripts/check-health-coverage.mjs --json
 *   node scripts/check-health-coverage.mjs --check      # 只判不变量
 *   node scripts/check-health-coverage.mjs --check --strict  # 连 SLO 一起判
 *   node scripts/check-health-coverage.mjs --db=/path/to/navhub.db
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const ROOT = resolve(process.cwd());
const requireFromRoot = createRequire(import.meta.url);
const argv = process.argv.slice(2);
const dbArg = argv.find((a) => a.startsWith("--db="));
const dbPath = dbArg ? resolve(dbArg.slice("--db=".length)) : resolve(ROOT, "data", "navhub.db");
const asJson = argv.includes("--json");
const asCheck = argv.includes("--check");
const asStrict = argv.includes("--strict");

/** 4-2 验收标准的三个阈值，集中在这里，改阈值必须连带改测试 */
const SLO = {
  /** 已探测样本中超过 7×24h 的比例上限（%） */
  staleRatePct: 5,
  /** 单类目未探测占比上限（%） */
  categoryUncheckedPct: 20,
  /** 新鲜度窗口（天） */
  freshnessWindowDays: 7,
  /**
   * 类目占比的噪声地板：1 条站点的类目，未探测 1 条就是 100%，
   * 这个粒度下「≤20%」没有意义。只对 ≥5 条站点的类目判 SLO，其余计入「小类目」单列。
   */
  minCategorySize: 5,
};

/** 与 apps/api/src/jobs.ts 的 DEFAULT_CRON_SCHEDULES 同源，允许 env 覆盖 */
const dailyBudget = (() => {
  const raw = Number(process.env.NAVHUB_HEALTH_LIMIT ?? 240);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 240;
})();
// 读回填占比环境变量：非法值回退 0.25，夹取到 0~1
const backfillShare = (() => {
  const raw = Number(process.env.NAVHUB_HEALTH_BACKFILL_SHARE ?? 0.25);
  return Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : 0.25;
})();

if (!existsSync(dbPath)) {
  console.error(`[health-coverage] 找不到数据库：${dbPath}（用 --db=<path> 指定）`);
  process.exit(2);
}

let Database;
try {
  // pnpm workspace 不做根提升：better-sqlite3 挂在 apps/api 与 packages/store 下，
  // 从仓库根裸 resolve 会失败。显式给候选路径，而不是要求调用方先 cd。
  const entry = requireFromRoot.resolve("better-sqlite3", {
    paths: [ROOT, resolve(ROOT, "apps/api"), resolve(ROOT, "packages/store")],
  });
  Database = requireFromRoot(entry);
} catch {
  console.error("[health-coverage] 缺少 better-sqlite3（在仓库根运行，或在 apps/api 下执行）");
  process.exit(2);
}

let db;
try {
  db = new Database(dbPath, { readonly: true, fileMustExist: true });
} catch (err) {
  console.error(`[health-coverage] 打不开数据库：${err instanceof Error ? err.message : String(err)}`);
  process.exit(2);
}

// 判断 SQLite 里是否存在指定表
const tableExists = (name) =>
  Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(name));
if (!tableExists("sites")) {
  console.error(`[health-coverage] ${dbPath} 里没有 sites 表，不像 NavHub 库`);
  process.exit(2);
}
const hasHealthChecks = tableExists("health_checks");
// 优先复检监控依赖的列（149 §4）：旧库/夹具缺列时降级为「不可用」，
// 绝不假报零积压——没测到和测到零是两回事。
const siteColumns = new Set(
  db.prepare("PRAGMA table_info(sites)").all().map((r) => String(r.name)),
);
const hasPriorityColumns = siteColumns.has("consecutive_failures");
const hasHealthError = siteColumns.has("health_error");

// 查一行：无结果返回空对象
const one = (sql, params = []) => db.prepare(sql).get(...params) ?? {};
// 查多行
const all = (sql, params = []) => db.prepare(sql).all(...params);
// 算百分比（保留两位小数）；分母为 0 返回 0
const pct = (n, d) => (d > 0 ? Number(((n / d) * 100).toFixed(2)) : 0);

// ---------------------------------------------------------------- 基数
const base = one(
  `SELECT COUNT(*) AS total,
          SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
          SUM(CASE WHEN status = 'broken' THEN 1 ELSE 0 END) AS broken,
          SUM(CASE WHEN last_checked_at IS NULL THEN 1 ELSE 0 END) AS unchecked,
          SUM(CASE WHEN last_checked_at IS NOT NULL THEN 1 ELSE 0 END) AS checked,
          SUM(CASE WHEN last_checked_at IS NOT NULL AND health_ok IS NULL THEN 1 ELSE 0 END) AS inconsistent
     FROM sites WHERE deleted_at IS NULL AND enabled = 1`,
);
const total = Number(base.total ?? 0);
const unchecked = Number(base.unchecked ?? 0);
const checked = Number(base.checked ?? 0);
const inconsistent = Number(base.inconsistent ?? 0);

// ---------------------------------------------------------- ① 新鲜度
const staleBefore = Date.now() - SLO.freshnessWindowDays * 86_400_000;
const stale = Number(
  one(
    `SELECT COUNT(*) AS n FROM sites
      WHERE deleted_at IS NULL AND enabled = 1
        AND last_checked_at IS NOT NULL AND last_checked_at < ?`,
    [staleBefore],
  ).n ?? 0,
);
const staleRatePct = pct(stale, checked);
const fresh = Math.max(0, checked - stale);
const freshPct = pct(fresh, checked);

// ------------------------------------ ④ broken/suspect 优先复检 + bot-blocked 占比
/**
 * 149 §4 监控口径：broken（确认恢复）与 suspect（active 且连续失败 ≥1、
 * 单次失败未定性，第二击要快）优先复检，SLA 与新鲜度同为 7 天——
 * 超过 7 天还没复检的优先站就是积压告警。bot-blocked（health_error 以
 * BOT_BLOCKED: 前缀标记，probe-policy 同源）计数清零、不算 suspect、
 * 永不判死，只监控占比：占比骤升先查巡检链/风控，不放宽判定。
 */
const priorityRow = hasPriorityColumns
  ? one(
      `SELECT
         SUM(CASE WHEN status = 'broken' THEN 1 ELSE 0 END) AS broken,
         SUM(CASE WHEN status <> 'broken' AND consecutive_failures >= 1 THEN 1 ELSE 0 END) AS suspect,
         SUM(CASE WHEN status = 'broken' AND (last_checked_at IS NULL OR last_checked_at < ?) THEN 1 ELSE 0 END) AS overdue_broken,
         SUM(CASE WHEN status <> 'broken' AND consecutive_failures >= 1 AND (last_checked_at IS NULL OR last_checked_at < ?) THEN 1 ELSE 0 END) AS overdue_suspect
       FROM sites WHERE deleted_at IS NULL AND enabled = 1`,
      [staleBefore, staleBefore],
    )
  : {};
const priorityRecheck = hasPriorityColumns
  ? {
      available: true,
      broken: Number(priorityRow.broken ?? 0),
      suspect: Number(priorityRow.suspect ?? 0),
      overdueBroken: Number(priorityRow.overdue_broken ?? 0),
      overdueSuspect: Number(priorityRow.overdue_suspect ?? 0),
      slaDays: SLO.freshnessWindowDays,
    }
  : { available: false, broken: null, suspect: null, overdueBroken: null, overdueSuspect: null, slaDays: SLO.freshnessWindowDays };
priorityRecheck.backlog = priorityRecheck.available ? priorityRecheck.broken + priorityRecheck.suspect : null;
priorityRecheck.overdue = priorityRecheck.available
  ? priorityRecheck.overdueBroken + priorityRecheck.overdueSuspect
  : null;

const botBlockedCount = hasHealthError
  ? Number(
      one(
        `SELECT COUNT(*) AS n FROM sites
          WHERE deleted_at IS NULL AND enabled = 1 AND health_error LIKE 'BOT_BLOCKED:%'`,
      ).n ?? 0,
    )
  : null;
const botBlocked = {
  count: botBlockedCount,
  pctOfChecked: botBlockedCount === null ? null : pct(botBlockedCount, checked),
};

// ---------------------------------------------------- ② 单类目未探测占比
const perCategory = all(
  `SELECT category_id,
          COUNT(*) AS total,
          SUM(CASE WHEN last_checked_at IS NULL THEN 1 ELSE 0 END) AS unchecked
     FROM sites
    WHERE deleted_at IS NULL AND enabled = 1 AND category_id IS NOT NULL
    GROUP BY category_id
    ORDER BY (CAST(SUM(CASE WHEN last_checked_at IS NULL THEN 1 ELSE 0 END) AS REAL) / COUNT(*)) DESC, category_id ASC`,
).map((r) => ({
  categoryId: String(r.category_id),
  total: Number(r.total),
  unchecked: Number(r.unchecked),
  uncheckedPct: pct(Number(r.unchecked), Number(r.total)),
}));
const bigCategories = perCategory.filter((c) => c.total >= SLO.minCategorySize);
const smallCategories = perCategory.filter((c) => c.total < SLO.minCategorySize);
const worstCategory = bigCategories[0] ?? null;
const maxCategoryUncheckedPct = worstCategory ? worstCategory.uncheckedPct : 0;
const categoriesOverSlo = bigCategories.filter((c) => c.uncheckedPct > SLO.categoryUncheckedPct);

// ------------------------------------------- ③ 降级必须有证据（不变量）
/**
 * 判定「broken 是否有连续失败作为依据」。
 *
 * 为什么这条等价于验收标准 ③：`updateSiteHealth` 只有在 `markBroken !== false`
 * 时才把 status 写成 broken，而 markBroken 来自 `shouldMarkBroken(false, 连续失败数, 阈值)`。
 * 所以经巡检降级的站点，最近 2 次巡检必须全是失败；否则说明降级绕过了阈值判定
 * （历史数据迁移、手工改库、或阈值逻辑回归）。阈值 2 与运行时一致
 * （03 §3.3 裁决，packages/core/src/health-sentinel.ts
 * CONSECUTIVE_FAILURES_THRESHOLD = 2）。
 *
 * 两个必须排除的合法情形，否则这条会变成误报机器：
 *   1. **手工降级**：`PATCH /api/sites/:id` 的 `setStatus` 允许直接把 status 改成
 *      broken（apps/api/src/routes/sites.ts:797,823），不写 health_checks。
 *      只判 `health_ok = 0` 的站点 —— 那是巡检路径留下的痕迹。
 *   2. **证据已被保留策略清理**：health_checks 只留 180 天
 *      （packages/store/src/retention.ts:247）。broken 站点若最后一次巡检早于
 *      该窗口，历史必然为空，这是策略使然而不是缺陷 —— 单列 evidenceExpired。
 */
const RETENTION_DAYS = 180; // 同源：packages/store/src/retention.ts:247 { table: "health_checks", keepDays: 180 }
// 读失败阈值环境变量：非法或小于 1 时回退默认值 2
const failThreshold = (() => {
  // 默认值与运行时一致（03 §3.3 裁决阈值 2）；环境变量仍可临时覆盖回 3。
  const raw = Number(process.env.NAVHUB_HEALTH_FAIL_THRESHOLD ?? 2);
  return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 2;
})();
const retentionCutoff = Date.now() - RETENTION_DAYS * 86_400_000;
const demotionViolations = [];
const evidenceExpired = [];
let manualBroken = 0;
if (hasHealthChecks) {
  for (const row of all(
    `SELECT id, url, status, health_ok, last_checked_at
       FROM sites WHERE deleted_at IS NULL AND status = 'broken' ORDER BY id ASC`,
  )) {
    if (Number(row.health_ok) !== 0) {
      // health_ok 为 1/NULL 却被标 broken：只有手工 setStatus 会这样，不归本条判据管
      manualBroken += 1;
      continue;
    }
    const recent = all(
      "SELECT ok FROM health_checks WHERE site_id = ? ORDER BY checked_at DESC LIMIT ?",
      [row.id, failThreshold],
    );
    const failures = recent.filter((h) => Number(h.ok) === 0).length;
    if (recent.length >= failThreshold && failures >= failThreshold) continue;
    if (recent.length === 0 && row.last_checked_at !== null && Number(row.last_checked_at) < retentionCutoff) {
      evidenceExpired.push({ id: String(row.id), lastCheckedAt: Number(row.last_checked_at) });
      continue;
    }
    demotionViolations.push({
      id: String(row.id),
      url: String(row.url),
      runs: recent.length,
      consecutiveFailures: failures,
    });
  }
}

// ------------------------------------------------------------- 投影
const backfillPerDay = Math.max(1, Math.round(dailyBudget * backfillShare));
const refreshPerDay = Math.max(0, dailyBudget - backfillPerDay);
const daysToClearUnchecked = unchecked > 0 ? Math.ceil(unchecked / backfillPerDay) : 0;
const daysToRefreshAll = refreshPerDay > 0 ? Math.ceil(checked / refreshPerDay) : null;
const freshnessFeasible = daysToRefreshAll !== null && daysToRefreshAll <= SLO.freshnessWindowDays;
/** 要在一个新鲜度窗口内轮完全部已探测站点，需要的复核名额/天 */
const refreshNeededPerDay = checked > 0 ? Math.ceil(checked / SLO.freshnessWindowDays) : 0;
/** 同时满足「7 天内轮完已探测」与「X 天内清空未探测」所需的日预算 */
const budgetForBothSlo = refreshNeededPerDay + Math.ceil(unchecked / 90);
/**
 * 预算建议（149 §4）：在两条 SLO 预算之上，再给超 SLA 的优先复检积压
 * 留一天清完的名额。**只建议、不自动改**——调高外呼量与被风控概率的
 * 代价须人判断并记录（NAVHUB_HEALTH_LIMIT / NAVHUB_HEALTH_BACKFILL_SHARE
 * 是运维旋钮，代码不擅自决定）。
 */
const recommendedDailyLimit = Math.max(
  dailyBudget,
  budgetForBothSlo + (priorityRecheck.overdue ?? 0),
);
priorityRecheck.daysToClearOverdueAtRefreshQuota =
  priorityRecheck.overdue === null
    ? null
    : priorityRecheck.overdue === 0
      ? 0
      : refreshPerDay > 0
        ? Math.ceil(priorityRecheck.overdue / refreshPerDay)
        : null;

/** 告警口径（只报不改）：优先积压超 SLA、新鲜占比跌破、新鲜度不可行 */
const alerts = [];
if (priorityRecheck.available && priorityRecheck.overdue > 0) {
  alerts.push(
    `优先复检积压：${priorityRecheck.overdue} 条 broken/suspect 超 ${SLO.freshnessWindowDays} 天未复检` +
      `（broken ${priorityRecheck.overdueBroken} / suspect ${priorityRecheck.overdueSuspect}），` +
      `按当前复核名额 ${refreshPerDay}/天约需 ${priorityRecheck.daysToClearOverdueAtRefreshQuota ?? "∞"} 天清完；` +
      `先查巡检链是否在跑，预算调整须人判断（建议日预算 ≈${recommendedDailyLimit}，不自动改）`,
  );
}
if (!priorityRecheck.available) {
  alerts.push("优先复检监控不可用：sites 缺 consecutive_failures 列（旧库），积压未知、不得按零处理");
}
if (checked > 0 && !freshnessFeasible) {
  alerts.push(
    `新鲜度 SLA 不可行：已探测 ${checked} 条按复核 ${refreshPerDay}/天需 ${daysToRefreshAll ?? "∞"} 天轮完 > ${SLO.freshnessWindowDays} 天；` +
      `不放宽 7 天口径凑数，预算调整须人判断（建议日预算 ≈${recommendedDailyLimit}，不自动改）`,
  );
}

const metrics = {
  db: dbPath,
  total,
  active: Number(base.active ?? 0),
  broken: Number(base.broken ?? 0),
  checked,
  unchecked,
  coveragePct: pct(checked, total),
  untestedRatePct: pct(unchecked, total),
  stale,
  staleRatePct,
  fresh,
  freshPct,
  botBlocked,
  priorityRecheck,
  alerts,
  categories: {
    counted: bigCategories.length,
    small: smallCategories.length,
    worst: worstCategory,
    overSlo: categoriesOverSlo.slice(0, 10),
    maxUncheckedPct: maxCategoryUncheckedPct,
  },
  invariants: {
    failThreshold,
    inconsistentHealth: inconsistent,
    demotionViolations,
    /** 手工 setStatus 置 broken（health_ok ≠ 0），不归阈值判据管 */
    manualBroken,
    /** broken 但巡检历史已被 180 天保留策略清空，无法复核 */
    evidenceExpired,
  },
  budget: {
    dailyLimit: dailyBudget,
    backfillShare,
    backfillPerDay,
    refreshPerDay,
    daysToClearUnchecked,
    daysToRefreshAll,
    refreshNeededPerDay,
    budgetForBothSlo,
    freshnessFeasible,
    /** 建议值只供人判断，autoApply 恒 false：代码永不擅自调预算 */
    recommendedDailyLimit,
    autoApply: false,
  },
};

const sloProblems = [];
if (checked > 0 && staleRatePct > SLO.staleRatePct) {
  sloProblems.push(
    `已探测样本里超过 ${SLO.freshnessWindowDays} 天的占 ${staleRatePct}% > ${SLO.staleRatePct}%（${stale}/${checked}）`,
  );
}
if (priorityRecheck.available && priorityRecheck.overdue > 0) {
  sloProblems.push(
    `优先复检积压 ${priorityRecheck.overdue} 条超 ${SLO.freshnessWindowDays} 天未复检（broken ${priorityRecheck.overdueBroken} / suspect ${priorityRecheck.overdueSuspect}）`,
  );
}
if (worstCategory && worstCategory.uncheckedPct > SLO.categoryUncheckedPct) {
  sloProblems.push(
    `类目 ${worstCategory.categoryId} 未探测占比 ${worstCategory.uncheckedPct}% > ${SLO.categoryUncheckedPct}%（${worstCategory.unchecked}/${worstCategory.total}），共 ${categoriesOverSlo.length} 个类目超标`,
  );
}

const invariantProblems = [];
if (inconsistent > 0) {
  invariantProblems.push(`${inconsistent} 条站点有 lastCheckedAt 但 health_ok 为 NULL：写路径不一致`);
}
if (demotionViolations.length > 0) {
  invariantProblems.push(
    `${demotionViolations.length} 条 broken 站点缺「连续 ${failThreshold} 次失败」证据：` +
      demotionViolations
        .slice(0, 5)
        .map((v) => `${v.id}(巡检 ${v.runs} 次/失败 ${v.consecutiveFailures} 次)`)
        .join("、"),
  );
}

if (asJson) {
  console.log(JSON.stringify({ metrics, slo: { targets: SLO, problems: sloProblems }, invariants: { problems: invariantProblems } }, null, 2));
} else {
  console.log(`[health-coverage] 库：${dbPath}`);
  console.log(
    `[health-coverage] 活跃站点 ${total}（active ${metrics.active} / broken ${metrics.broken}）｜已探测 ${checked}｜未探测 ${unchecked}`,
  );
  console.log(
    `[health-coverage] 覆盖率 ${metrics.coveragePct}%｜未探测占比 ${metrics.untestedRatePct}%`,
  );
  console.log(
    `[health-coverage] ① 新鲜度：超过 ${SLO.freshnessWindowDays} 天 ${stale}/${checked} = ${staleRatePct}%（目标 ≤${SLO.staleRatePct}%）`,
  );
  if (worstCategory) {
    console.log(
      `[health-coverage] ② 类目：最差 ${worstCategory.categoryId} 未探测 ${worstCategory.uncheckedPct}%（${worstCategory.unchecked}/${worstCategory.total}，目标 ≤${SLO.categoryUncheckedPct}%）｜超标 ${categoriesOverSlo.length}/${bigCategories.length} 个类目`,
    );
  } else {
    console.log(`[health-coverage] ② 类目：没有 ≥${SLO.minCategorySize} 条站点的类目，占比无统计意义`);
  }
  console.log(
    `[health-coverage] ③ 降级证据：broken ${metrics.broken} 条｜按巡检降级 ${metrics.broken - manualBroken} 条（无「连续 ${failThreshold} 次失败」证据 ${demotionViolations.length} / 历史超 ${RETENTION_DAYS} 天已清理 ${evidenceExpired.length}）｜手工置 broken ${manualBroken} 条｜写路径不一致 ${inconsistent} 条`,
  );
  console.log(
    `[health-coverage] 预算：日 ${dailyBudget} = 补探 ${backfillPerDay} + 复核 ${refreshPerDay}（share ${backfillShare}）`,
  );
  console.log(
    `[health-coverage] 投影：清空未探测 ${daysToClearUnchecked} 天｜已探测轮完一遍 ${daysToRefreshAll ?? "∞"} 天（需 ≤${SLO.freshnessWindowDays}）`,
  );
  console.log(
    `[health-coverage] 两条 SLO 同时满足需要 ≈${budgetForBothSlo}/天（复核 ${refreshNeededPerDay} + 补探 ${Math.ceil(unchecked / 90)}，后者按 90 天清空折算）`,
  );
  console.log(
    priorityRecheck.available
      ? `[health-coverage] ④ 优先复检：broken ${priorityRecheck.broken} + suspect ${priorityRecheck.suspect} = 积压 ${priorityRecheck.backlog}，超 ${SLO.freshnessWindowDays} 天未复检 ${priorityRecheck.overdue}（broken ${priorityRecheck.overdueBroken} / suspect ${priorityRecheck.overdueSuspect}）｜新鲜占比 ${freshPct}%｜bot-blocked ${botBlocked.count ?? "未知"}（${botBlocked.pctOfChecked ?? "未知"}%）`
      : `[health-coverage] ④ 优先复检：监控不可用（缺 consecutive_failures 列），积压未知`,
  );
  console.log(
    `[health-coverage] 预算建议（须人判断、不自动改）：日预算 ≈${recommendedDailyLimit}（当前 ${dailyBudget}）`,
  );
  for (const a of alerts) console.log(`[health-coverage] 🚨 告警：${a}`);
  if (sloProblems.length) {
    for (const p of sloProblems) console.log(`[health-coverage] ⚠ SLO：${p}`);
  } else {
    console.log("[health-coverage] ✅ SLO：两项均在阈值内");
  }
  if (invariantProblems.length) {
    for (const p of invariantProblems) console.error(`[health-coverage] ❌ 不变量：${p}`);
  } else {
    console.log("[health-coverage] ✅ 不变量：降级都有证据、写路径一致");
  }
}

db.close();

if (!asCheck) process.exit(0);
if (invariantProblems.length > 0) process.exit(1);
if (asStrict && sloProblems.length > 0) process.exit(1);
process.exit(0);
