#!/usr/bin/env node
/**
 * E2E 隔离台账校验：把 docs/TESTING-STRATEGY.md §4.3 的「登记」落成机器可判。
 *
 * 单一事实源 = e2e/QUARANTINE.md（根 quarantine.json 空占位已于
 * P0-34-A Agent 5 删除，不再有第二份账）。解析口径在
 * scripts/lib/quarantine-ledger.mjs，与 test-telemetry 共用。
 *
 * 判据（阻断项）：
 *   1) 形状非法 → exit 1：解析标记缺失/顺序错、表头不符、缺分隔行、
 *      列数不符、任一字段空白、唯一ID/文件:行/project/首败 run/分类
 *      形状非法、日期非法、到期日早于首次 flake 日期、ID/测试名重复；
 *   2) 隔离窗口（TTL）> 14 天 → exit 1（§4.3）；
 *   3) tag ↔ 台账双向交叉不符 → exit 1：spec 里 @quarantine 用例未登记、
 *      台账条目在登记文件里找不到同名带标记 test、describe 级 tag 无法交叉。
 *      交叉默认只在校验真实台账时跑（夹具台账用 --cross 显式开启，
 *      配合 --e2e-dir 注入夹具 spec 目录）；
 *   4) --verify-list=<file>：playwright --list 输出与台账对账——
 *      台账 0 条时 list 必须 0 条（空跑声明）；>0 时每条台账标题必须
 *      出现在 list 里，且 list 里不得有台账外的隔离标题。判红 = 基础设施
 *      失败（隔离没按账执行），与用例本身失败（记账不阻塞）分开。
 *   5) 空台账（0 条）→ exit 0，并明确打印「当前 0 条」。
 *
 * 不判红（默认）：到期日已过 / 临近到期只提醒。--strict 档（CI
 * verify-gates 与治理聚合使用）：已过到期日即判红——§4.3「不允许
 * 无限期隔离」，SLA 无人催收等于没有 SLA。
 *
 * 用法：
 *   node scripts/check-quarantine.mjs                       # 校验（含交叉）
 *   node scripts/check-quarantine.mjs --strict              # 过期即红（CI）
 *   node scripts/check-quarantine.mjs --json                # 机器可读
 *   node scripts/check-quarantine.mjs --today=2026-11-06    # 注入「今天」
 *   node scripts/check-quarantine.mjs --ledger=<path>       # 注入替代台账（自测）
 *   node scripts/check-quarantine.mjs --e2e-dir=<path>      # 注入 spec 目录（自测）
 *   node scripts/check-quarantine.mjs --verify-list=<path>  # --list 输出对账
 * 退出码：0 通过（含空台账）；1 形状/窗口/交叉/对账不符或（strict）已过期；
 *         2 台账或对账文件读不了。
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_QUARANTINE_WINDOW_DAYS,
  crossCheckQuarantine,
  parseISODate,
  parseQuarantineLedger,
} from "./lib/quarantine-ledger.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const P = "[quarantine] ";
const iso = (t) => new Date(t).toISOString().slice(0, 10);

/** 递归收集 e2e 下的 spec 源码（交叉校验用） */
export function collectSpecs(e2eDir, root = ROOT) {
  const specs = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, name.name);
      if (name.isDirectory()) walk(full);
      else if (name.name.endsWith(".spec.ts")) {
        specs.push({
          file: relative(root, full).split(sep).join("/"),
          source: readFileSync(full, "utf8"),
        });
      }
    }
  };
  walk(e2eDir);
  return specs;
}

/**
 * playwright --list 输出对账：list 行形如
 * `  [desktop-chrome] › foo.spec.ts:12:3 › describe › 标题`，
 * 末尾 `Total: N tests in M files`。台账标题须逐条出现在 list 里；
 * 台账 0 条时 Total 必须为 0。
 */
export function verifyListOutput(entries, listText) {
  const problems = [];
  const totalMatch = String(listText).match(/Total:\s*(\d+)\s+tests?\s+in\s+\d+\s+files?/);
  // Playwright 无匹配时可能只打 "No tests found" 而无 Total 行：按 0 条读，
  // 台账 >0 时下方照样判红，台账 0 条时是合法空跑。
  const listedTotal = totalMatch ? Number(totalMatch[1]) : /No tests found/.test(String(listText)) ? 0 : null;
  if (entries.length === 0) {
    if (listedTotal === null) {
      problems.push("--list 输出里找不到 Total 行，无法确认隔离空跑（基础设施失败）");
    } else if (listedTotal !== 0) {
      problems.push(`台账 0 条但 --list 列出 ${listedTotal} 条 @quarantine 用例（tag 无账，见交叉校验）`);
    }
    return { problems, listedTotal };
  }
  if (listedTotal === null || listedTotal === 0) {
    problems.push(`台账 ${entries.length} 条但 --list 列出 ${listedTotal ?? "未知"} 条（隔离用例没被收集，基础设施失败）`);
    return { problems, listedTotal };
  }
  for (const e of entries) {
    if (!String(listText).includes(e.testName)) {
      problems.push(`台账 ${e.id}「${e.testName}」不在 --list 输出里（tag 丢失或标题已改，隔离没按账执行）`);
    }
  }
  return { problems, listedTotal };
}

function main(argv) {
  const ledgerArg = argv.find((a) => a.startsWith("--ledger="));
  const LEDGER = ledgerArg ? resolve(ROOT, ledgerArg.slice(9)) : resolve(ROOT, "e2e/QUARANTINE.md");
  const e2eDirArg = argv.find((a) => a.startsWith("--e2e-dir="));
  const E2E_DIR = e2eDirArg ? resolve(ROOT, e2eDirArg.slice(10)) : resolve(ROOT, "e2e");
  const listArg = argv.find((a) => a.startsWith("--verify-list="));
  const todayArg = argv.find((a) => a.startsWith("--today="));
  let today;
  if (todayArg) {
    today = parseISODate(todayArg.slice(8));
    if (today === null) {
      console.error(P + "--today 必须是 YYYY-MM-DD 真实日期");
      return 2;
    }
  } else {
    const n = new Date();
    today = Date.UTC(n.getFullYear(), n.getMonth(), n.getDate());
  }

  if (!existsSync(LEDGER)) {
    console.error(P + "找不到台账：" + LEDGER);
    return 2;
  }
  let text;
  try {
    text = readFileSync(LEDGER, "utf8");
  } catch (e) {
    console.error(P + "台账读不了：" + e.message);
    return 2;
  }

  const { entries, problems, rowCount } = parseQuarantineLedger(text, { todayMs: today });
  const notices = [];
  for (const e of entries) {
    const label = `${e.id}「${e.testName.slice(0, 40)}」`;
    if (e.daysRemaining < 0) {
      const msg = `${label} 已过到期日 ${-e.daysRemaining} 天：按 §4.3 修好或删除，并记录「能力缺口」`;
      if (argv.includes("--strict")) problems.push(msg + "（--strict：隔离 SLA 已过期）");
      else notices.push(msg);
    } else if (e.daysRemaining === 0) notices.push(`${label} 今天到期：按 §4.3 修好或删除`);
    else if (e.daysRemaining <= 3) notices.push(`${label} 将在 ${e.daysRemaining} 天后到期`);
  }

  // tag ↔ 台账交叉：真实台账默认跑；夹具台账须 --cross 显式开启
  const crossEnabled = !ledgerArg || argv.includes("--cross");
  let taggedCount = null;
  if (crossEnabled) {
    if (!existsSync(E2E_DIR)) {
      console.error(P + "找不到 e2e 目录（交叉校验无法进行）：" + E2E_DIR);
      return 2;
    }
    const cross = crossCheckQuarantine(entries, collectSpecs(E2E_DIR));
    taggedCount = cross.taggedCount;
    problems.push(...cross.problems);
  }

  let listedTotal = null;
  if (listArg) {
    const listPath = resolve(ROOT, listArg.slice("--verify-list=".length));
    if (!existsSync(listPath)) {
      console.error(P + "--list 输出文件不存在（基础设施失败，不吞）：" + listPath);
      return 2;
    }
    const verified = verifyListOutput(entries, readFileSync(listPath, "utf8"));
    listedTotal = verified.listedTotal;
    problems.push(...verified.problems);
  }

  const ok = problems.length === 0;
  const ledgerRel = relative(ROOT, LEDGER).split(sep).join("/");
  if (argv.includes("--json")) {
    console.log(
      JSON.stringify(
        {
          ledger: ledgerRel,
          today: iso(today),
          maxWindowDays: MAX_QUARANTINE_WINDOW_DAYS,
          count: rowCount,
          taggedCount,
          listedTotal,
          ok,
          entries,
          problems,
          notices,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(
      P +
        (rowCount === 0 ? "当前 0 条隔离用例（空台账）" : `表格 ${rowCount} 条登记`) +
        `；隔离窗口（TTL）上限 ${MAX_QUARANTINE_WINDOW_DAYS} 天（§4.3）` +
        (taggedCount === null ? "" : `；spec 带 @quarantine 标记 ${taggedCount} 条（双向交叉${ok ? "通过" : "见下"}）`) +
        (listedTotal === null ? "" : `；--list 列出 ${listedTotal} 条`),
    );
    if (rowCount === 0 && listedTotal === 0) {
      console.log(P + "隔离空跑声明：台账 0 条、--list 0 条，本轮隔离 junit 应为 0 testcase（合法空跑）");
    }
  }
  for (const n of notices) console.error(P + "提醒：" + n);
  if (!ok) {
    for (const p of problems) console.error(P + "❌ " + p);
    console.error(P + `共 ${problems.length} 处问题（政策见 docs/TESTING-STRATEGY.md §4.3）`);
    return 1;
  }
  if (!argv.includes("--json")) {
    console.log(P + "✅ " + (rowCount === 0 ? "空台账，无需隔离用例" : `${rowCount} 条登记形状合法、隔离窗口均 ≤ ${MAX_QUARANTINE_WINDOW_DAYS} 天`));
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
