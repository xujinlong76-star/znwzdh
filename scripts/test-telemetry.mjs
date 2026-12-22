#!/usr/bin/env node
/**
 * 测试遥测：把 JUnit 结果沉淀成「flake 率」与「隔离清单」读数。
 *
 * 为什么需要：CI 里 Playwright retries=1，一个用例首次失败、重试通过时
 * 整轮是绿的——于是没人知道它在抖。等到某天重试也救不回来，才当成
 * 「新故障」排查，而它其实已经抖了很久。
 *
 * P0-34-A Agent 5 修复（2026-12-17，根因 B）：
 *   - 旧版 CI 传 `--junit=... --quarantine-only` 时提前 return，JUnit
 *     从不扫描，打印「0 用例 ✅」——四分片各 1 条 flaky 全漏报。
 *     现口径：只要传了 --junit 就必须扫；--quarantine-only 只表示
 *     「隔离过期也判红」，不再跳过扫描。没传 --junit 时明说未扫描，
 *     不对 flake 下任何结论。
 *   - flaky 识别与 flaky-summary 共用 lib/junit-flaky.mjs（附件口径），
 *     旧版只认 vitest 的 flakyFailure，对 Playwright 永远 0。
 *   - 隔离清单单一事实源 = e2e/QUARANTINE.md（根 quarantine.json
 *     空占位已删）；旧版读空占位，过期永远报不出来。
 *   - 输出扫描文件清单 + 每文件用例数 + 总数；「无 flaky」只在
 *     total>0 时成立；显式 --junit 文件缺失 → exit 2，不被吞。
 *   - 历史：CI 把 --history 指向 telemetry JSON 并以 artifact 保存
 *     ≥90 天（.cache 在 CI 不持久化，旧历史每轮清零）；不自动回写仓库，
 *     跨轮聚合由人工/定时任务下载 artifact 后合并。
 *
 * 用法：
 *   node scripts/test-telemetry.mjs --junit=junit-e2e-1.xml --quarantine-only
 *   node scripts/test-telemetry.mjs --junit="junit-*.xml" --json
 *   node scripts/test-telemetry.mjs --quarantine-only   # 只校验台账到期
 *   node scripts/test-telemetry.mjs --junit=junit-quarantine.xml --expect-total=0
 *
 * 退出码：0 正常 / 1 隔离过期、flake 超阈值、条数不符 / 2 用法错误或 JUnit 缺失
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { escapeMarkdownCell, parseJUnitCases } from "./lib/junit-flaky.mjs";
import { expiredEntries, parseQuarantineLedger } from "./lib/quarantine-ledger.mjs";

export const HISTORY_LIMIT = 20;

/** 解析 JUnit XML（共享口径见 lib/junit-flaky.mjs） */
export function parseJUnit(xml) {
  const cases = parseJUnitCases(xml);
  return {
    total: cases.length,
    failed: cases.filter((c) => c.status === "failed").length,
    flaky: cases.filter((c) => c.status === "flaky").map((c) => c.id),
    flakyCases: cases.filter((c) => c.status === "flaky"),
    cases,
  };
}

/** 把一次运行并入历史；同一用例累计 runs / fails / flakes */
export function updateHistory(history, run, limit = HISTORY_LIMIT) {
  const next = {
    version: 1,
    runs: [...(history?.runs ?? []), run].slice(-limit),
    tests: { ...(history?.tests ?? {}) },
  };
  for (const c of run.cases) {
    const prev = next.tests[c.id] ?? { runs: 0, fails: 0, flakes: 0, last: "" };
    next.tests[c.id] = {
      runs: prev.runs + 1,
      fails: prev.fails + (c.status === "failed" ? 1 : 0),
      flakes: prev.flakes + (c.status === "flaky" ? 1 : 0),
      last: c.status,
    };
  }
  return next;
}

/** 用例级 flake 率：flakes / runs（只看历史里有记录的） */
export function flakeRate(history, id) {
  const rec = history?.tests?.[id];
  if (!rec || rec.runs === 0) return 0;
  return rec.flakes / rec.runs;
}

/** 隔离条目里已过期的（到期日当天仍有效，次日起失效） */
export function expiredQuarantine(entries, todayISO) {
  return expiredEntries(entries, todayISO);
}

/**
 * 展开 JUnit 通配。显式文件不存在记入 missing（调用方 exit 2，不吞）；
 * 通配无命中同样记 missing。
 */
export function expandGlobs(patterns) {
  const files = [];
  const missing = [];
  for (const pattern of patterns) {
    if (!pattern.includes("*")) {
      if (existsSync(pattern)) files.push(pattern);
      else missing.push(pattern);
      continue;
    }
    const dir = dirname(pattern);
    // 通配只认 *：其余正则元字符全部转义（CodeQL js/regex-injection +
    // js/incomplete-sanitization #355/#354——旧版只转义 . 与 *，参数里的
    // + ? ( ) [ ] { } ^ $ | \ 会被当正则语法，文件名含这些字符即误匹配）
    const base = pattern.split("/").pop() ?? "";
    const re = new RegExp(
      "^" + base.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$",
    );
    const hits = existsSync(dir) ? readdirSync(dir).filter((name) => re.test(name)).map((name) => join(dir, name)) : [];
    if (hits.length === 0) missing.push(pattern);
    else files.push(...hits);
  }
  return { files: [...new Set(files.map((f) => resolve(f)))], missing };
}

export function parseArgs(argv) {
  const opts = {
    junit: [],
    history: ".cache/test-history.json",
    quarantine: "e2e/QUARANTINE.md",
    maxFlake: 0.02,
    json: false,
    quarantineOnly: false,
    allowEmpty: false,
    expectTotal: null,
  };
  for (const arg of argv) {
    if (arg === "--json") opts.json = true;
    else if (arg === "--quarantine-only") opts.quarantineOnly = true;
    else if (arg === "--allow-empty") opts.allowEmpty = true;
    else if (arg.startsWith("--junit=")) opts.junit.push(arg.slice("--junit=".length));
    else if (arg.startsWith("--history=")) opts.history = arg.slice("--history=".length);
    else if (arg.startsWith("--quarantine=")) opts.quarantine = arg.slice("--quarantine=".length);
    else if (arg.startsWith("--max-flake=")) opts.maxFlake = Number(arg.slice("--max-flake=".length));
    else if (arg.startsWith("--expect-total=")) opts.expectTotal = Number(arg.slice("--expect-total=".length));
    else {
      console.error(`❌ 未知参数：${arg}`);
      process.exit(2);
    }
  }
  if (Number.isNaN(opts.maxFlake) || opts.maxFlake < 0 || opts.maxFlake > 1) {
    console.error("❌ --max-flake 需为 0~1 之间的小数");
    process.exit(2);
  }
  if (opts.expectTotal !== null && (!Number.isInteger(opts.expectTotal) || opts.expectTotal < 0)) {
    console.error("❌ --expect-total 需为 ≥0 整数");
    process.exit(2);
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const problems = [];
  const now = new Date().toISOString();

  // 1) 隔离台账（单一事实源 e2e/QUARANTINE.md）到期校验
  let quarantineEntries = [];
  let ledgerText;
  try {
    ledgerText = readFileSync(opts.quarantine, "utf8");
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
    console.error(`❌ 隔离台账不存在：${opts.quarantine}（单一事实源缺失，不当作 0 条）`);
    process.exit(2);
  }
  const parsedLedger = parseQuarantineLedger(ledgerText);
  quarantineEntries = parsedLedger.entries;
  for (const p of parsedLedger.problems) problems.push(`隔离台账形状问题：${p}`);
  const expired = expiredQuarantine(quarantineEntries, now);
  for (const e of expired) {
    problems.push(
      `隔离条目已过期：${e.id} ${e.testName}（到期 ${e.expiresAt}，归属 ${e.owner ?? "未标注"}）——要么修好，要么续期并写明原因`,
    );
  }

  // 2) JUnit 扫描：传了 --junit 就必须扫（--quarantine-only 不再跳过）
  if (opts.junit.length === 0) {
    return finish(
      problems,
      { scanned: false, quarantineCount: quarantineEntries.length, expired: expired.length },
      opts,
    );
  }
  const { files, missing } = expandGlobs(opts.junit);
  if (missing.length > 0) {
    console.error(`❌ JUnit 文件缺失（遥测链路断了，不吞）：${missing.join("、")}`);
    process.exit(2);
  }
  const merged = { total: 0, failed: 0, flaky: [], flakyCases: [], cases: [] };
  const scannedFiles = [];
  for (const file of files) {
    const parsed = parseJUnit(readFileSync(file, "utf8"));
    scannedFiles.push({ file, total: parsed.total, failed: parsed.failed, flaky: parsed.flaky.length });
    merged.total += parsed.total;
    merged.failed += parsed.failed;
    merged.flaky.push(...parsed.flaky);
    merged.flakyCases.push(...parsed.flakyCases);
    merged.cases.push(...parsed.cases);
  }
  if (opts.expectTotal !== null && merged.total !== opts.expectTotal) {
    problems.push(
      `JUnit testcase 条数不符：期望 ${opts.expectTotal} 条（台账对账），实际 ${merged.total} 条——隔离没按账执行（基础设施失败）`,
    );
  } else if (merged.total === 0 && !opts.allowEmpty && opts.expectTotal !== 0) {
    problems.push(`JUnit 里没有任何 testcase（${files.length} 个文件）——分片可能空跑，不能宣称无 flaky`);
  }

  // 3) 更新历史（CI 以 artifact 保存 ≥90 天，不自动回写仓库）
  const historyPath = resolve(opts.history);
  // 直接读、ENOENT 当空历史（CodeQL js/file-system-race #356：
  // existsSync 检查与 readFileSync 之间文件可被换掉）
  let history = { version: 1, runs: [], tests: {} };
  try {
    history = JSON.parse(readFileSync(historyPath, "utf8"));
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
  }
  const next = updateHistory(history, {
    at: now,
    files: scannedFiles,
    total: merged.total,
    failed: merged.failed,
    flaky: merged.flakyCases.map((c) => ({
      id: c.id,
      retries: c.retries,
      project: c.project,
      tracePaths: c.tracePaths,
    })),
    cases: merged.cases,
  });
  mkdirSync(dirname(historyPath), { recursive: true });
  writeFileSync(historyPath, JSON.stringify(next, null, 2), "utf8");

  const hot = [...new Set(merged.cases.map((c) => c.id))]
    .map((id) => ({ id, rate: flakeRate(next, id), runs: next.tests[id]?.runs ?? 0 }))
    .filter((x) => x.rate > opts.maxFlake && x.runs >= 3)
    .sort((a, b) => b.rate - a.rate)
    .slice(0, 10);
  for (const h of hot) {
    problems.push(`flake 率超阈值：${h.id} = ${(h.rate * 100).toFixed(1)}%（${h.runs} 次运行）`);
  }

  // 4) 已隔离但这次通过的用例：提示可以移除（按测试名匹配）
  const quarantinedNames = new Set(quarantineEntries.map((e) => e.testName));
  const passedNow = merged.cases
    .filter((c) => c.status === "passed" && (quarantinedNames.has(c.name) || quarantinedNames.has(c.id)))
    .map((c) => c.id);

  return finish(
    problems,
    {
      scanned: true,
      files: scannedFiles,
      total: merged.total,
      failed: merged.failed,
      flaky: merged.flakyCases.map((c) => ({
        id: c.id,
        retries: c.retries,
        project: c.project,
        tracePaths: c.tracePaths,
      })),
      hot,
      passedNow,
      quarantineCount: quarantineEntries.length,
      expired: expired.length,
      historyPath: opts.history,
    },
    opts,
  );
}

function finish(problems, summary, opts) {
  if (opts.json) {
    console.log(JSON.stringify({ summary, problems }, null, 2));
  } else if (!summary.scanned) {
    console.log(
      `测试遥测：未扫描 JUnit（未传 --junit）——仅校验隔离台账到期（${summary.quarantineCount} 条，过期 ${summary.expired} 条），不对 flake 下结论`,
    );
  } else {
    console.log(`测试遥测扫描文件清单（${summary.files.length} 个）：`);
    for (const f of summary.files) {
      console.log(`  · ${f.file} — ${f.total} 用例，${f.failed} 失败，${f.flaky} 靠重试通过`);
    }
    console.log(
      `测试遥测：共 ${summary.total} 个用例，${summary.failed} 失败，${summary.flaky.length} 靠重试通过（flaky）；隔离台账 ${summary.quarantineCount} 条，过期 ${summary.expired} 条`,
    );
    if (summary.total === 0) {
      console.log("  隔离空跑声明：0 testcase（与台账 0 条对账一致时合法），不对 flake 下结论");
    } else if (summary.flaky.length === 0) {
      console.log("  无 flaky（已扫描 total>0，结论成立）");
    }
    for (const f of summary.flaky) {
      console.log(
        `  ⚠️ flaky：${f.id}（project ${f.project ?? "未知"}，重试 ${f.retries} 次，trace ${f.tracePaths.join(" ") || "无"}）`,
      );
    }
    if (summary.hot?.length) {
      console.log("  flake 率最高：");
      for (const h of summary.hot) console.log(`   · ${h.id} — ${(h.rate * 100).toFixed(1)}%`);
    }
    if (summary.passedNow?.length) {
      console.log(`  已隔离但本次通过（可移出隔离）：${summary.passedNow.length} 条`);
      for (const id of summary.passedNow.slice(0, 5)) console.log(`   · ${id}`);
    }
    if (process.env.GITHUB_STEP_SUMMARY) {
      const rows = summary.flaky
        .map(
          (f) =>
            `| ${escapeMarkdownCell(f.id)} | ${escapeMarkdownCell(f.project ?? "未知")} | ${f.retries} | ${escapeMarkdownCell(f.tracePaths.join(" ") || "无 trace")} |`,
        )
        .join("\n");
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `\n### 测试遥测\n\n扫描 ${summary.files.length} 个 JUnit 文件、${summary.total} 个用例，${summary.failed} 失败，${summary.flaky.length} flaky；隔离台账 ${summary.quarantineCount} 条（过期 ${summary.expired}）。\n` +
          (rows ? `\n| 用例 | project | 重试 | trace |\n| :--- | :--- | :--- | :--- |\n${rows}\n` : ""),
      );
    }
  }

  if (problems.length > 0) {
    console.error(`\n❌ 测试遥测发现 ${problems.length} 个问题`);
    for (const p of problems) console.error("   - " + p);
    process.exit(1);
  }
  console.log(
    summary.scanned
      ? "\n✅ 测试遥测：无过期隔离、无超阈值 flake（基于已扫描 JUnit）"
      : "\n✅ 测试遥测：隔离台账无过期（未扫描 JUnit，flake 无结论）",
  );
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) main();
