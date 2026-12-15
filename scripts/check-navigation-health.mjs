#!/usr/bin/env node
/**
 * check-navigation-health —— 导航健康数据的「可信口径」校验（2026-11-07 九维评审 4-1）。
 *
 * 问题：navigation-live.json 用 health.ok:boolean 一个维度承载三种语义
 *   - 从未探测（httpStatus / error / lastCheckedAt 全 null）
 *   - 探测被中止（httpStatus=null，但有 error / lastCheckedAt / latencyMs）
 *   - 确认 HTTP 失败（有 httpStatus 且 ok=false）
 * 于是名义失败率 1005/1365=73.63%，而可信失败率只有 24/429=5.59%，
 * 相差约 13 倍；告警与排期若照名义值走，会把 1005 条当成待修死链。
 *
 * 本脚本**只读**，做两件事：
 *   1. 重算并输出双口径指标（trustworthy_fail_rate / untested_rate）；
 *   2. --check 断言数值自洽，并守住「探测中止不得归类为 unverified」这条语义边界。
 *
 * 它不修改快照、不替业务决定 status/active —— 经核实假红不直接影响
 * sitemap 收录（apps/web-overlay/src/lib/seo/sitemap-entries.ts:17-25 的
 * SiteRef 无 health 字段），定位是「告警与排期口径」而非收录事故。
 *
 * 数据源（2026-12-15 修复「默认路径写死父目录、仓库内跑不起来」）：
 *   1. --file=<path>          显式快照（最高优先）
 *   2. data/navigation-live.json（仓库内约定位置）
 *   3. ../navigation-live.json（历史父目录位置，兼容）
 *   4. data/navhub.db（兜底：sites 表已具备三态字段，现场构造等价健康视图）
 * 仓库当前并不落盘 navigation-live.json，DB 兜底让本门禁在仓库内可跑。
 *
 * 用法（在仓库根运行）：
 *   node scripts/check-navigation-health.mjs
 *   node scripts/check-navigation-health.mjs --json
 *   node scripts/check-navigation-health.mjs --check
 *   node scripts/check-navigation-health.mjs --file=/path/to/navigation-live.json
 *   node scripts/check-navigation-health.mjs --db=/path/to/navhub.db --check
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const ROOT = resolve(process.cwd());

/** 默认快照候选路径（仓库内优先，兼容历史父目录位置）。 */
export const DEFAULT_SNAPSHOT_CANDIDATES = [
  "data/navigation-live.json",
  "../navigation-live.json",
];

/** 解析快照路径：--file 优先，其次候选列表；找不到返回 null，交由 DB 兜底。 */
export function resolveSnapshotPath(argv, root = ROOT) {
  const fileArg = argv.find((a) => a.startsWith("--file="));
  if (fileArg) return resolve(fileArg.slice("--file=".length));
  for (const rel of DEFAULT_SNAPSHOT_CANDIDATES) {
    const p = resolve(root, rel);
    if (existsSync(p)) return p;
  }
  return null;
}

/**
 * 从 NavHub 库现场构造与 navigation-live.json 等价的健康视图（只读）。
 * sites 表已具备三态字段 health_ok / http_status / health_error / last_checked_at，
 * 无需落盘快照即可复算「可信失败率」。
 */
export function buildDbHealthView(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const rows = db
      .prepare(
        "SELECT title, url, health_ok, http_status, health_error, last_checked_at " +
          "FROM sites WHERE deleted_at IS NULL AND enabled = 1",
      )
      .all();
    return {
      navigationItems: [
        {
          title: "database-view",
          subCategories: [
            {
              title: "active-sites",
              items: rows.map((r) => ({
                title: r.title || r.url,
                health: {
                  ok: r.health_ok === 1 ? true : r.health_ok === 0 ? false : null,
                  httpStatus: r.http_status ?? null,
                  error: r.health_error ?? null,
                  lastCheckedAt: r.last_checked_at ?? null,
                  // DB 无 health.status 三态字段，留空以如实反映「快照尚未落地三态」
                },
              })),
            },
          ],
        },
      ],
    };
  } finally {
    db.close();
  }
}

/** 从导航视图复算双口径指标与语义边界违例。 */
export function computeHealthMetrics(items) {
  const isNull = (v) => v === null || v === undefined;
  let okTrue = 0;
  let okFalse = 0;
  let httpNull = 0;
  let untested = 0;
  let fetchAbort = 0;
  let httpFailed = 0;
  let probed = 0;
  let triState = 0;
  const misclassified = [];

  for (const it of items) {
    const h = it.health ?? {};
    if (h.ok === true) okTrue += 1;
    else okFalse += 1;
    if (isNull(h.httpStatus)) httpNull += 1;
    if (!isNull(h.lastCheckedAt)) probed += 1;
    if (typeof h.status === "string") triState += 1;

    const allNull = isNull(h.httpStatus) && isNull(h.error) && isNull(h.lastCheckedAt);
    if (allNull) {
      untested += 1;
    } else if (isNull(h.httpStatus) && !isNull(h.error)) {
      fetchAbort += 1;
      // 语义边界：探测中止是「试过但没取到状态」，不能被当成从未探测。
      if (h.status === "unverified") misclassified.push(it.title ?? it.id ?? "<无标题>");
    } else if (h.ok === false && !isNull(h.httpStatus)) {
      httpFailed += 1;
    }
  }

  const total = items.length;
  const rate = (n, d) => (d > 0 ? Number(((n / d) * 100).toFixed(2)) : 0);
  return {
    metrics: {
      total,
      okTrue,
      okFalse,
      nominalFailRatePct: rate(okFalse, total),
      httpStatusNull: httpNull,
      untested,
      untestedRatePct: rate(untested, total),
      fetchAbort,
      httpFailed,
      probed,
      trustworthyFailRatePct: rate(httpFailed, probed),
      triStateCoveragePct: rate(triState, total),
    },
    misclassified,
  };
}

/** --check 的口径自洽断言；返回问题列表（空数组 = 通过）。 */
export function checkHealthConsistency(metrics, misclassified) {
  const problems = [];
  const { okFalse, untested, fetchAbort, httpFailed, httpStatusNull } = metrics;
  if (okFalse !== untested + fetchAbort + httpFailed) {
    problems.push(
      `ok=false(${okFalse}) ≠ 从未探测(${untested}) + 探测中止(${fetchAbort}) + 确认失败(${httpFailed})：语义分类有漏项`,
    );
  }
  if (httpStatusNull !== untested + fetchAbort) {
    problems.push(
      `httpStatus=null(${httpStatusNull}) ≠ 从未探测(${untested}) + 探测中止(${fetchAbort})`,
    );
  }
  if (misclassified.length) {
    problems.push(
      `${misclassified.length} 条「探测中止」被标成 unverified：${misclassified.slice(0, 5).join("、")}`,
    );
  }
  return problems;
}

function main(argv) {
  const asJson = argv.includes("--json");
  const asCheck = argv.includes("--check");
  const dbArg = argv.find((a) => a.startsWith("--db="));
  const snapshot = resolveSnapshotPath(argv);

  let data;
  let file;
  if (snapshot) {
    data = JSON.parse(readFileSync(snapshot, "utf8"));
    file = snapshot;
  } else {
    const dbPath = dbArg
      ? resolve(dbArg.slice("--db=".length))
      : resolve(ROOT, "data/navhub.db");
    if (!existsSync(dbPath)) {
      console.error(`[nav-health] 找不到快照，也没有可用的数据库：${dbPath}`);
      console.error("[nav-health] 用 --file=<path> 指定快照，或 --db=<path> 指定库");
      process.exit(2);
    }
    data = buildDbHealthView(dbPath);
    file = dbPath + " (live DB view)";
  }

  const items = (data.navigationItems ?? []).flatMap((c) =>
    (c.subCategories ?? []).flatMap((s) => s.items ?? []),
  );
  const { metrics, misclassified } = computeHealthMetrics(items);

  if (asJson) {
    console.log(JSON.stringify({ file, metrics, misclassified }, null, 2));
  } else {
    console.log(`[nav-health] 快照：${file}`);
    console.log(
      `[nav-health] 条目 ${metrics.total}｜ok=false ${metrics.okFalse}（名义失败率 ${metrics.nominalFailRatePct}%）`,
    );
    console.log(
      `[nav-health] 其中 httpStatus=null ${metrics.httpStatusNull} = 从未探测 ${metrics.untested} + 探测中止 ${metrics.fetchAbort}`,
    );
    console.log(
      `[nav-health] 已探测样本 ${metrics.probed}｜确认 HTTP 失败 ${metrics.httpFailed}｜可信失败率 ${metrics.trustworthyFailRatePct}%`,
    );
    console.log(
      `[nav-health] 未探测占比 ${metrics.untestedRatePct}%｜三态字段覆盖率 ${metrics.triStateCoveragePct}%`,
    );
    if (metrics.triStateCoveragePct === 0) {
      console.log(
        "[nav-health] 提示：快照尚无三态字段，health.ok 仍为布尔二态；本脚本当前只校验口径自洽，不改写数据。",
      );
    }
  }

  if (!asCheck) process.exit(0);

  const problems = checkHealthConsistency(metrics, misclassified);
  if (problems.length) {
    console.error("[nav-health] ❌ 口径校验未通过：");
    for (const p of problems) console.error("  - " + p);
    process.exit(1);
  }
  console.log("[nav-health] ✅ 口径自洽：三种语义可分离，可信失败率可复算");
  process.exit(0);
}

const isCli =
  Boolean(process.argv[1]) &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isCli) main(process.argv.slice(2));
