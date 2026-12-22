/**
 * E2E 隔离台账（e2e/QUARANTINE.md）解析与校验——单一事实源的唯一解析口径。
 *
 * check-quarantine.mjs（门禁）与 test-telemetry.mjs（遥测读数）共用本文件，
 * 不再各读一份（P0-34-A Agent 5：根 quarantine.json 空占位与 QUARANTINE.md
 * 双事实源，遥测读的是空的那份，隔离过期永远报不出来；占位已删）。
 *
 * 字段（2026-12-17 扩展）：唯一ID / 测试名 / 文件:行 / project /
 * 首次 flake 日期 / 首败 run / 失败签名 / 分类 / 最终结果 / 证据 /
 * 归属人 / 修复提交 / 回归 / 到期日 / 关闭依据。
 * 「到期日」即 TTL：首次 flake 日期起 ≤14 天（TESTING-STRATEGY §4.3）。
 * 分类 A–F：A 产品逻辑缺陷 / B 测试代码缺陷 / C 环境资源竞争 /
 * D 网络外部依赖 / E 数据污染并发干扰 / F 证据不足待判定。
 * 最终结果 / 修复提交 / 回归 / 关闭依据在隔离期间填「待定」，关闭时回填
 * 后整行移出（关闭依据留在 PR 描述与本表 git 历史里）。
 */
import { PLAYWRIGHT_PROJECTS } from "./junit-flaky.mjs";

export const QUARANTINE_HEADERS = [
  "唯一ID",
  "测试名",
  "文件:行",
  "project",
  "首次 flake 日期",
  "首败 run",
  "失败签名",
  "分类",
  "最终结果",
  "证据",
  "归属人",
  "修复提交",
  "回归",
  "到期日",
  "关闭依据",
];
export const MAX_QUARANTINE_WINDOW_DAYS = 14;
export const QUARANTINE_START = "<!-- QUARANTINE_TABLE_START -->";
export const QUARANTINE_END = "<!-- QUARANTINE_TABLE_END -->";
const DAY = 86_400_000;

/** 严格 YYYY-MM-DD 且真实日历日，返回 UTC 毫秒或 null */
export function parseISODate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s))) return null;
  const [y, m, d] = String(s).split("-").map(Number);
  const t = Date.UTC(y, m - 1, d);
  const dt = new Date(t);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return t;
}

function tableCells(line) {
  // 单元格里的 \| 是转义竖线（失败签名/测试名可能带），先占位再切分
  const PLACEHOLDER = "\u0001";
  const c = line.replace(/\\\|/g, PLACEHOLDER).split("|").map((x) => x.trim().replaceAll(PLACEHOLDER, "|"));
  if (c.length && c[0] === "") c.shift();
  if (c.length && c[c.length - 1] === "") c.pop();
  return c;
}

function isTableRow(line) {
  const t = line.trim();
  return t.startsWith("|") && t.endsWith("|") && t.length > 1;
}

function isSeparator(cs) {
  return (
    cs.length === QUARANTINE_HEADERS.length &&
    cs.every((c) => {
      const t = c.replaceAll(":", "");
      return t.length >= 3 && [...t].every((ch) => ch === "-");
    })
  );
}

/**
 * 解析台账文本。形状/字段问题进 problems（调用方判红），
 * 过期只算 daysRemaining，由调用方按 --strict 口径处置。
 * @returns {{entries:object[],problems:string[],rowCount:number}}
 */
export function parseQuarantineLedger(text, { todayMs } = {}) {
  const problems = [];
  const entries = [];
  let rowCount = 0;
  const lines = String(text).split(/\r?\n/);
  const s = lines.findIndex((l) => l.trim() === QUARANTINE_START);
  const e = lines.findIndex((l) => l.trim() === QUARANTINE_END);
  if (s < 0 || e < 0 || e <= s) {
    problems.push(`找不到成对的 ${QUARANTINE_START} / ${QUARANTINE_END} 解析标记（或顺序颠倒）：台账形状非法`);
    return { entries, problems, rowCount };
  }
  const tableLines = lines.slice(s + 1, e).filter(isTableRow);
  if (tableLines.length < 2) {
    problems.push("台账表格不完整：至少需要表头行 + 分隔行（当前 0 条也要保留这两行）");
    return { entries, problems, rowCount };
  }
  const head = tableCells(tableLines[0]);
  if (head.length !== QUARANTINE_HEADERS.length || head.some((h, i) => h !== QUARANTINE_HEADERS[i])) {
    problems.push(`表头列不符：必须是「${QUARANTINE_HEADERS.join(" | ")}」，实际「${head.join(" | ")}」`);
  }
  if (!isSeparator(tableCells(tableLines[1]))) {
    problems.push("缺 Markdown 分隔行或分隔行形状非法（列数须与表头一致）");
  }

  const seenIds = new Set();
  const seenNames = new Set();
  for (let i = 2; i < tableLines.length; i++) {
    rowCount++;
    const cs = tableCells(tableLines[i]);
    const label = `第 ${i - 1} 条（${(cs[1] || cs[0] || "?").slice(0, 40)}）`;
    if (cs.length !== QUARANTINE_HEADERS.length) {
      problems.push(`${label} 有 ${cs.length} 列，应为 ${QUARANTINE_HEADERS.length} 列`);
      continue;
    }
    const [id, testName, fileLine, project, firstFlake, firstRun, signature, category, finalResult, evidence, owner, fixCommit, regression, due, closeBasis] = cs;
    const fields = QUARANTINE_HEADERS.map((h, idx) => [h, cs[idx]]);
    let blank = false;
    for (const [k, v] of fields) {
      if (!v) {
        problems.push(`${label} 字段「${k}」为空（隔离期间未定项填「待定」，不许留空）`);
        blank = true;
      }
    }
    if (seenIds.has(id)) problems.push(`${label} 唯一ID 重复：${id}`);
    seenIds.add(id);
    if (seenNames.has(testName)) problems.push(`${label} 测试名重复：${testName}`);
    seenNames.add(testName);
    if (blank) continue;
    if (!/^Q-[A-Za-z0-9][A-Za-z0-9-]*$/.test(id)) {
      problems.push(`${label} 唯一ID 形状非法（须 Q- 前缀，如 Q-20261217-01）：${id}`);
    }
    if (!/\.spec\.ts:\d+$/.test(fileLine)) {
      problems.push(`${label} 文件:行 形状非法（须形如 e2e/foo.spec.ts:123）：${fileLine}`);
    }
    if (project !== "全部" && !PLAYWRIGHT_PROJECTS.includes(project)) {
      problems.push(`${label} project 不在 playwright.config.ts 的 project 列表（${PLAYWRIGHT_PROJECTS.join("/")} 或「全部」）：${project}`);
    }
    if (!/\d{6,}/.test(firstRun)) {
      problems.push(`${label} 首败 run 须含 CI run id（≥6 位数字或含 run id 的链接）：${firstRun}`);
    }
    if (!/^[A-F](\s|（|\(|$)/.test(category)) {
      problems.push(`${label} 分类须为 A–F 之一（A 产品/B 测试/C 环境/D 网络/E 数据/F 待判定）：${category}`);
    }
    const firstMs = parseISODate(firstFlake);
    const dueMs = parseISODate(due);
    if (firstMs === null) problems.push(`${label} 首次 flake 日期非法（需 YYYY-MM-DD 真实日期）：${firstFlake}`);
    if (dueMs === null) problems.push(`${label} 到期日非法（需 YYYY-MM-DD 真实日期）：${due}`);
    if (firstMs === null || dueMs === null) continue;
    const windowDays = Math.round((dueMs - firstMs) / DAY);
    if (windowDays < 0) {
      problems.push(`${label} 到期日 ${due} 早于首次 flake 日期 ${firstFlake}：形状非法`);
    } else if (windowDays > MAX_QUARANTINE_WINDOW_DAYS) {
      problems.push(
        `${label} 隔离窗口 ${windowDays} 天 > ${MAX_QUARANTINE_WINDOW_DAYS} 天（${firstFlake} → ${due}）：§4.3 到期日（TTL）必须 ≤14 天，请修好或删除该用例`,
      );
    }
    const daysRemaining = todayMs === undefined ? null : Math.round((dueMs - todayMs) / DAY);
    entries.push({
      id,
      testName,
      fileLine,
      file: fileLine.replace(/:\d+$/, ""),
      line: Number(fileLine.match(/:(\d+)$/)?.[1] ?? 0),
      project,
      firstFlake,
      firstRun,
      signature,
      category,
      finalResult,
      evidence,
      owner,
      fixCommit,
      regression,
      due,
      expiresAt: due,
      closeBasis,
      windowDays,
      daysRemaining,
    });
  }
  return { entries, problems, rowCount };
}

/** 已过到期日的条目（到期日当天仍有效，次日起过期） */
export function expiredEntries(entries, todayISO) {
  const today = String(todayISO).slice(0, 10);
  return (entries ?? []).filter((e) => typeof (e.expiresAt ?? e.due) === "string" && (e.expiresAt ?? e.due).slice(0, 10) < today);
}

/**
 * 从 spec 源码抽 @quarantine 标记的用例标题。
 * 只认 test 级标记：标题含 [quarantine] 前缀，或同一 test() 调用
 * 头部（标题后 400 字符内）带 { tag: '@quarantine' }。
 * @returns {{title:string,tagged:boolean}[]} tagged=是否带隔离标记（全部 test 都返回）
 */
export function extractSpecTests(source) {
  const text = String(source);
  const tests = [];
  const re = /\btest(?:\.(?:only|skip|fixme))?\s*\(\s*(['"`])((?:\\.|(?!\1)[\s\S])*?)\1/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const title = m[2].replace(/\\(.)/g, "$1");
    const head = text.slice(m.index, m.index + 600);
    // 标题之后的选项对象里找 tag；只看第一个 async/箭头之前的头部，避免串到用例体
    const headCut = head.split(/async\s*\(|=>/)[0];
    const tagged = title.includes("[quarantine]") || /@quarantine/.test(headCut);
    tests.push({ title, tagged });
  }
  return tests;
}

/**
 * tag ↔ 台账双向交叉：
 *  - spec 里带 @quarantine 的标题必须在台账（测试名精确相等）；
 *  - 台账每条的测试名必须在它登记的文件里以带标记的 test 存在；
 *  - spec 里出现 @quarantine 字样却抽不到带标记用例 → 无法交叉，判问题
 *    （describe 级 tag 不支持，防静默漏账）。
 * @param {object[]} entries 台账条目
 * @param {{file:string,source:string}[]} specs e2e spec 源码（file 为仓库相对路径）
 */
export function crossCheckQuarantine(entries, specs) {
  const problems = [];
  const byFile = new Map();
  const taggedTitles = [];
  for (const spec of specs) {
    const tests = extractSpecTests(spec.source);
    byFile.set(spec.file, tests);
    const tagged = tests.filter((t) => t.tagged);
    for (const t of tagged) taggedTitles.push({ file: spec.file, title: t.title });
    if (spec.source.includes("@quarantine") && tagged.length === 0) {
      problems.push(`${spec.file} 含 @quarantine 字样但抽不到带标记的 test（describe 级 tag 不支持交叉校验，请改 test 级 { tag: '@quarantine' }）`);
    }
  }
  const ledgerNames = new Set(entries.map((e) => e.testName));
  for (const t of taggedTitles) {
    if (!ledgerNames.has(t.title)) {
      problems.push(`${t.file} 的隔离用例「${t.title}」未登记进 e2e/QUARANTINE.md（tag 无账 = 无限期豁免）`);
    }
  }
  for (const e of entries) {
    // 精确路径优先；夹具注入的临时 e2e 目录路径与台账登记路径不同根，
    // 退到同名 spec 唯一命中（同名多个则不猜，按找不到处理）。
    let tests = byFile.get(e.file) ?? byFile.get(`e2e/${e.file}`);
    if (!tests) {
      const base = e.file.split("/").pop();
      const sameName = [...byFile.entries()].filter(([f]) => f.split("/").pop() === base);
      tests = sameName.length === 1 ? sameName[0][1] : [];
    }
    const hit = tests.find((t) => t.title === e.testName);
    if (!hit) {
      problems.push(`台账 ${e.id}「${e.testName}」在登记文件 ${e.file} 里找不到同名 test（账无用例，修好/删除后请同步销账）`);
    } else if (!hit.tagged) {
      problems.push(`台账 ${e.id}「${e.testName}」在 ${e.file} 里没有 @quarantine 标记（账有 tag 无，主门禁仍会跑它）`);
    }
  }
  return { problems, taggedCount: taggedTitles.length };
}
