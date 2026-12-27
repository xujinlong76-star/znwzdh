#!/usr/bin/env node
/**
 * 伪守卫静态门禁（W147：把 W135 的三条判据做成 CI 检查）。
 *
 * 背景：本仓有 509 个测试文件同时含 readFileSync + toContain。这类「读源码文本」
 * 断言里有一批是结构性恒绿/恒红的伪守卫——全量测试跑绿也不代表它们能拦住回归。
 * 人工逐个变异不现实，先用静态判据把高危集圈出来，作为棘轮门禁（只许减不许增）。
 *
 * 三条判据（正则/逻辑原文见 CRITERIA 注释）：
 *   C1 indexOf 相对顺序：断言两个字面量在文本里的先后。对源码文本做这种断言是
 *      伪守卫——CSS 层叠只认样式表内规则顺序，与 class 属性里的字面量先后无关；
 *      正确等价重写会误红，删掉真规则也能靠换位置假绿（W121 实证）。
 *      其中断言对象是 renderToString 产物的，是 DOM 兄弟顺序契约，属合法，不算高危；
 *      断言对象源自读命令式脚本（.sh）的，是执行顺序契约（文本顺序即执行顺序，
 *      如回滚须先恢复 env 指纹再 docker compose up），同属合法（scriptOrder），不算高危。
 *      scriptOrder 白名单锚定：派生链上每一处 readFileSync 目标须为字面量 .sh 路径、
 *      派生定义不得含未解析函数调用、变量取断言前最近定义；同文件另读 .sh、混读
 *      声明式源码、变量遮蔽或辅助函数包装都不能给源自 .tsx/CSS 的断言放行。
 *   C2 剥注释后标识符只在注释里：expect(stripComments(x)).toContain("lit")，但 lit
 *      在被测源码里只出现在注释中 → 恒红（或断言原文则恒绿）。掩码器必须保留字符串
 *      与 JSX 文本，只去注释，否则会把正常文案误报（W135 实证）。
 *   C3 常量自证：expect(UPPER_CONST).toContain(...) 且该常量是测试内写死的字面量
 *      （右侧无函数调用）→ 源码怎么改都不影响。
 *
 * 门禁语义（不为了绿而放宽）：
 *   - C1 高危（源码文本顺序）与 C1 总数：棘轮基线，当前集合 ⊆ 基线集合；新增即红。
 *     现有登记是技术债，只许减不许增。
 *   - C2 / C3：恒为 0，任何新增命中即红（当前严格口径命中就是 0）。
 *
 * 用法：
 *   node scripts/check-pseudo-guards.mjs            # CI 检查（默认）
 *   node scripts/check-pseudo-guards.mjs --json     # 机器可读
 *   node scripts/check-pseudo-guards.mjs --baseline # 重新生成棘轮基线（仅授权时手工跑）
 */
import { readdirSync, readFileSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASELINE = join(ROOT, "scripts", "fixtures", "pseudo-guard-ratchet.json");
const AS_JSON = process.argv.includes("--json");
const WRITE_BASELINE = process.argv.includes("--baseline");

/* ---------- 收集集口径：与 vitest.config.ts include 一致 ---------- */
function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", ".git", ".cache", "coverage", "dist", ".next", ".next-wire"].includes(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.test\.(ts|tsx|mjs|js)$/.test(e.name)) out.push(relative(ROOT, p).replace(/\\/g, "/"));
  }
  return out;
}
/**
 * 判断某测试文件是否纳入伪守卫扫描范围：排除自检文件与非源码测试目录。
 * @param p 仓库相对路径
 * @returns 纳入返回 true
 */
export function isCollected(p) {
  if (p === "scripts/check-pseudo-guards.test.mjs") return false; // 判据自检文件：其 indexOf 字面量是测试夹具，不是被审计断言
  if (p.startsWith("apps/web-overlay/test/")) return false; // overlay/test 不在 include
  if (p.startsWith("apps/web/scripts/")) return false;        // 上游遗留
  if (p === "apps/web/test/video-live-harvest-check.test.ts") return false; // 默认排除
  return (
    (p.startsWith("packages/") && p.includes("/test/")) ||
    p.startsWith("apps/api/test/") ||
    p.startsWith("apps/web/test/") ||
    p.startsWith("apps/web-overlay/scripts/") ||
    p.startsWith("scripts/")
  );
}

/* ---------- 判据 ---------- */
// C1：indexOf(a) 与 indexOf(b) 的相对大小断言
export const C1_RE = /\.indexOf\s*\(([^)]*)\)\s*\)\s*\.\s*to(BeLessThan|BeGreaterThan)\s*\(\s*[^)]*\.indexOf\s*\(([^)]*)\)/;
// C2：读源码的 helper 变量（剥注释后断言）
const C2_HELPER_RE = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:stripComments|code|maskNonCode|codeOnly|rawCode)\s*\(/g;
const C2_ASSERT_RE = /expect\s*\(\s*([A-Za-z_$][\w$]*)\s*\)\s*\.\s*toContain\s*\(\s*['"`]([^'"`]{2,80})['"`]/g;
// C3：常量自证
const C3_ASSERT_RE = /expect\s*\(\s*([A-Z][A-Z0-9_]{2,})\s*\)\s*\.\s*toContain/g;

/** 只去注释、保留字符串与 JSX 文本的掩码器（导出供测试用） */
export function stripCommentsOnly(s) {
  let out = "";
  let i = 0;
  let st = "code";
  while (i < s.length) {
    const c = s[i], n = s[i + 1];
    if (st === "code") {
      if (c === "/" && n === "*") { out += "  "; i += 2; st = "block"; continue; }
      if (c === "/" && n === "/") { out += "  "; i += 2; st = "line"; continue; }
      if (c === "'" || c === '"' || c === "`") { out += c; i++; st = c; continue; }
      out += c; i++; continue;
    }
    if (st === "line") { if (c === "\n") { out += "\n"; st = "code"; } else out += " "; i++; continue; }
    if (st === "block") { if (c === "*" && n === "/") { out += "  "; i += 2; st = "code"; continue; } out += c === "\n" ? "\n" : " "; i++; continue; }
    out += c;
    if (c === "\\") { out += n ?? ""; i += 2; continue; }
    if (c === st) st = "code";
    i++;
  }
  return out;
}

/** 解析测试里 read 的源码文件（用于 C2） */
function resolveSources(testFile, src) {
  const testDir = dirname(join(ROOT, testFile));
  const rels = [...src.matchAll(/['"`]([^'"`]*\.(?:tsx|ts|mjs|css))['"`]/g)]
    .map((x) => x[1]).filter((r) => !/\.test\./.test(r));
  const out = [];
  for (const rel of rels) {
    const cands = [join(testDir, rel), join(ROOT, "apps", "web-overlay", rel), join(ROOT, "apps", "web", rel), join(ROOT, rel)];
    const hit = cands.find((p) => existsSync(p));
    if (hit && !out.some((o) => o.p === hit)) out.push({ p: hit, rel });
  }
  return out;
}

/**
 * 取某变量在断言行之前最近一处定义的右侧（for-of 派生取迭代对象），无定义返回空串。
 * 取最近定义而非文件首定义：内层作用域同名遮蔽（如先读 .sh、后读 .tsx 再断言）
 * 必须按断言实际看到的定义判定，否则首定义是 .sh 即可给 .tsx 断言放行。
 */
const DEF_CAP = 2000;
/**
 * 从 start 扫描定义右侧：括号配平、跳字符串；depth0 的分号结束；depth0 换行仅在
 * 行尾运算符/下行行首续接符时跨行（无分号风格不吞后续语句）。上限 DEF_CAP，
 * 触顶返回长度 == DEF_CAP，classifyC1 据此不放行（疑似截断藏混读，探针5）。
 */
function scanRhs(src, start) {
  let depth = 0;
  let quote = "";
  for (let i = start; i < src.length && i - start < DEF_CAP; i++) {
    const c = src[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
      continue;
    }
    if (c === "'" || c === '"' || c === "`") quote = c;
    else if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) return src.slice(start, i);
      depth--;
    } else if (depth === 0 && c === ";") return src.slice(start, i);
    else if (depth === 0 && c === "\n") {
      const prev = src.slice(start, i).trimEnd().slice(-1);
      const next = src.slice(i + 1).trimStart().slice(0, 1);
      if (!"+.,?:|&<>=!*/%-".includes(prev) && !".+?:|&".includes(next)) return src.slice(start, i);
    }
  }
  return src.slice(start, start + DEF_CAP);
}
function defOf(fileSrc, name, beforeLine = Infinity) {
  if (!name) return "";
  const pats = [
    new RegExp("(?:const|let|var)\\s+" + name + "\\s+of\\s+", "g"),
    new RegExp("(?:const|let|var)\\s+" + name + "\\b[^=\\n]*=\\s*", "g"),
  ];
  let best = null;
  for (const pat of pats) {
    for (const m of fileSrc.matchAll(pat)) {
      const line = fileSrc.slice(0, m.index).split("\n").length - 1;
      if (line < beforeLine && (!best || m.index > best.index)) {
        best = { index: m.index, rhs: scanRhs(fileSrc, m.index + m[0].length) };
      }
    }
  }
  return best?.rhs ?? "";
}

/** 沿标识符引用回溯断言变量的派生链定义（有界，防环），供 scriptOrder 锚定来源文件 */
function lineageDefs(fileSrc, varName, beforeLine = Infinity) {
  const seen = new Set();
  const defs = [];
  const queue = [varName];
  while (queue.length && seen.size < 24) {
    const name = queue.shift();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const def = defOf(fileSrc, name, beforeLine);
    if (!def) continue;
    defs.push(def);
    for (const id of def.matchAll(/[A-Za-z_$][\w$]*/g)) {
      // 只追有定义的标识符，方法名/字面量词不占派生链预算
      if (!seen.has(id[0]) && !queue.includes(id[0]) && defOf(fileSrc, id[0], beforeLine)) queue.push(id[0]);
    }
  }
  return defs;
}

/** 收集派生链内全部 readFileSync 调用的首参文本（括号配平，跳过字符串内括号） */
function readTargets(defs) {
  const out = [];
  for (const def of defs) {
    for (const m of def.matchAll(/readFileSync\s*\(/g)) {
      let i = m.index + m[0].length;
      let depth = 1;
      let quote = "";
      const start = i;
      for (; i < def.length && depth > 0; i++) {
        const c = def[i];
        if (quote) {
          if (c === "\\") i++;
          else if (c === quote) quote = "";
        } else if (c === "'" || c === '"' || c === "`") quote = c;
        else if (c === "(") depth++;
        else if (c === ")") depth--;
      }
      const inner = def.slice(start, depth === 0 ? i - 1 : i);
      // 首参 = 顶层第一个逗号之前
      let d = 0;
      let q = "";
      let cut = inner.length;
      for (let j = 0; j < inner.length; j++) {
        const c = inner[j];
        if (q) {
          if (c === "\\") j++;
          else if (c === q) q = "";
        } else if (c === "'" || c === '"' || c === "`") q = c;
        else if (c === "(" || c === "[" || c === "{") d++;
        else if (c === ")" || c === "]" || c === "}") d--;
        else if (c === "," && d === 0) { cut = j; break; }
      }
      out.push(inner.slice(0, cut).trim());
    }
  }
  return out;
}

/**
 * readFileSync 首参是否为字面量 .sh 路径（白名单）：纯字面量、new URL(字面量)、
 * join/resolve 拼字面量段均可；变量、函数返回值、模板插值一律不算——目标不可
 * 静态确认是 .sh 时不放行（pick(fallback) 之类包装由此封死）。
 */
function isShLiteralTarget(arg) {
  const lits = [...arg.matchAll(/(['"`])((?:(?!\1|\\).|\\.)*)\1/g)].map((x) => x[2]);
  if (!lits.length || lits.some((s) => s.includes("${"))) return false;
  const isSh = (s) => /\.sh$/.test(s);
  const noExt = (s) => !/\.[A-Za-z0-9]+$/.test(s.split("/").pop() ?? "");
  if (/^(['"`])/.test(arg)) return lits.length === 1 && isSh(lits[0]) && arg.replace(/(['"`])(?:(?!\1|\\).|\\.)*\1/, "").trim() === "";
  if (/^new\s+URL\s*\(/.test(arg)) return isSh(lits[0]);
  if (/^(?:path\s*\.\s*)?(?:join|resolve)\s*\(/.test(arg)) {
    return lits.some(isSh) && lits.every((s) => isSh(s) || noExt(s));
  }
  return false;
}

/**
 * 派生定义是否含未解析的裸函数调用（loadPage(sh) 之类）：方法调用（.slice 等）
 * 与 readFileSync/new URL/join/resolve/dirname/basename 合法，其余裸调用意味着
 * 断言对象来源不可静态确认，不放行 scriptOrder。
 */
function hasUnresolvedCall(def) {
  const allowed = new Set(["readFileSync", "URL", "join", "resolve", "dirname", "basename"]);
  for (const m of def.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)) {
    if (!allowed.has(m[1])) return true;
  }
  return false;
}

/** 判定某条 C1 断言的断言对象性质：sourceText（高危）/ renderedHtml、scriptOrder（合法）/ ambiguous */
export function classifyC1(lineText, fileSrc, lineIdx) {
  const varName = lineText.match(/([A-Za-z_$][\w$]*)\.indexOf/)?.[1] ?? "";
  const def = defOf(fileSrc, varName, lineIdx);
  if (/renderToString|createElement|\.html\b|res\.body|response\.body/.test(def)) return { kind: "renderedHtml", def };
  // 命令式脚本执行顺序合法类（白名单锚定，任一不满足即回落原判定）：
  // 派生链上至少一处 readFileSync 且每一处目标均为字面量 .sh 路径、派生定义无
  // 未解析函数调用、派生链未混入声明式源码字面量（黑名单纵深防御）。
  // 只认派生链、不认同文件其他位置的 .sh，避免误放行 .tsx/CSS 断言。
  const defs = lineageDefs(fileSrc, varName, lineIdx);
  const lineage = defs.join("\n");
  const targets = readTargets(defs);
  if (
    targets.length > 0 &&
    !defs.some((d) => d.length >= DEF_CAP) &&
    targets.every(isShLiteralTarget) &&
    !defs.some(hasUnresolvedCall) &&
    !/\.(?:tsx|ts|jsx|css|scss|html|vue|mdx|mjs|cjs|mts|cts|js|json)['"`]/.test(lineage)
  ) {
    return { kind: "scriptOrder", def };
  }
  if (/readFileSync|overlayFile|overlaySource|\bread\s*\(|\bsrc\s*\(|code\s*\(|\.tsx['"]|\.ts['"]/.test(def)) return { kind: "sourceText", def };
  const lines = fileSrc.split(/\r?\n/);
  const before = lines.slice(Math.max(0, lineIdx - 40), lineIdx).join("\n");
  if (/readFileSync|overlayFile|overlaySource/.test(before)) return { kind: "sourceText", def };
  return { kind: "ambiguous", def };
}

/** 稳定键：文件 + 两个被比较的字面量（去掉引号，避免格式变化导致假增） */
function keyOf(file, a, b) {
  // 去掉字符串首尾引号并 trim，供基线键归一化用
  const norm = (s) => s.trim().replace(/^['"`]|['"`]$/g, "");
  return `${file}::${norm(a)}::${norm(b)}`;
}

/**
 * 全仓扫描测试文件，找出三类伪守卫：C1 源码文本 indexOf 相对顺序、C2 剥注释后标识符只在注释、C3 常量自证。
 * @returns 三类命中与目标文件列表
 */
export function scan() {
  const files = walk(ROOT).filter(isCollected).filter((f) => {
    try {
      const s = readFileSync(join(ROOT, f), "utf8");
      return /readFileSync\s*\(/.test(s) && /\.toContain\s*\(/.test(s);
    } catch { return false; }
  });

  const c1 = [];
  const c2 = [];
  const c3 = [];
  for (const f of files) {
    const src = readFileSync(join(ROOT, f), "utf8");
    const lines = src.split(/\r?\n/);
    lines.forEach((l, i) => {
      const m = l.match(C1_RE);
      if (!m) return;
      const cls = classifyC1(l.trim(), src, i);
      c1.push({ file: f, line: i + 1, key: keyOf(f, m[1], m[3]), kind: cls.kind, text: l.trim().slice(0, 160) });
    });

    const helpers = new Set([...src.matchAll(C2_HELPER_RE)].map((m) => m[1]));
    if (helpers.size) {
      const sources = resolveSources(f, src).map((s) => {
        const full = readFileSync(s.p, "utf8");
        return { rel: s.rel, full, stripped: stripCommentsOnly(full) };
      });
      for (const m of src.matchAll(C2_ASSERT_RE)) {
        if (!helpers.has(m[1])) continue;
        const lit = m[2];
        if (sources.some((s) => s.full.includes(lit)) && !sources.some((s) => s.stripped.includes(lit))) {
          const line = src.slice(0, m.index).split("\n").length;
          c2.push({ file: f, line, lit });
        }
      }
    }

    lines.forEach((l, i) => {
      const m = l.match(C3_ASSERT_RE);
      if (!m) return;
      const d = src.match(new RegExp("(?:const|let|var)\\s+" + m[1] + "\\b\\s*(?::[^=]+)?=\\s*([^;\\n]+)"));
      if (!d) return;
      const rhs = d[1].trim();
      if (/\w\s*\(/.test(rhs)) return; // 由 helper 派生，非写死常量
      if (/^['"`]|^\[|^\{/.test(rhs)) c3.push({ file: f, line: i + 1, text: l.trim().slice(0, 150) });
    });
  }

  return {
    targetFiles: files.length,
    c1: { total: c1.length, high: c1.filter((x) => x.kind === "sourceText"), html: c1.filter((x) => x.kind === "renderedHtml"), script: c1.filter((x) => x.kind === "scriptOrder"), ambiguous: c1.filter((x) => x.kind === "ambiguous") },
    c2,
    c3,
  };
}

/**
 * 入口：跑扫描并与棘轮基线比对，新增高危判红；--baseline 写基线文件（写盘操作）。
 */
function main() {
  const r = scan();
  if (WRITE_BASELINE) {
    const baseline = {
      note: "伪守卫棘轮基线（只许减不许增）。c1HighKeys 为源码文本 indexOf 相对顺序的技术债登记；c2/c3 恒为 0。",
      targetFiles: r.targetFiles,
      c1Total: r.c1.total,
      c1ReSource: C1_RE.source,
      c1HighKeys: r.c1.high.map((x) => x.key).sort(),
    };
    mkdirSync(dirname(BASELINE), { recursive: true });
    writeFileSync(BASELINE, JSON.stringify(baseline, null, 2) + "\n", "utf8");
    console.log(`[pseudo-guard] 基线已写入 ${relative(ROOT, BASELINE)}：c1Total=${baseline.c1Total} c1HighKeys=${baseline.c1HighKeys.length}`);
    process.exit(0);
  }

  const problems = [];
  let baseline = null;
  if (existsSync(BASELINE)) {
    try { baseline = JSON.parse(readFileSync(BASELINE, "utf8")); }
    catch { problems.push("棘轮基线 JSON 解析失败"); }
  } else {
    problems.push("缺少棘轮基线 scripts/fixtures/pseudo-guard-ratchet.json（跑 --baseline 生成）");
  }

  if (baseline) {
    // 判据本身不许被悄悄放宽：正则字面量变化即红（防止把 C1_RE 改坏让命中归零骗绿）
    if (baseline.c1ReSource && baseline.c1ReSource !== C1_RE.source) {
      problems.push("C1 判据正则被改动（基线 " + JSON.stringify(baseline.c1ReSource) + " / 当前 " + JSON.stringify(C1_RE.source) + "），禁止放宽判据");
    }
    const curHigh = new Set(r.c1.high.map((x) => x.key));
    const baseHigh = new Set(baseline.c1HighKeys ?? []);
    const added = [...curHigh].filter((k) => !baseHigh.has(k));
    const removed = [...baseHigh].filter((k) => !curHigh.has(k));
    if (added.length) problems.push(`新增 C1 高危断言 ${added.length} 条（棘轮只许减不许增）：\n    ${added.join("\n    ")}`);
    if (r.c1.total > (baseline.c1Total ?? Infinity)) problems.push(`C1 候选总数 ${r.c1.total} 超过基线 ${baseline.c1Total}`);
    if (r.c2.length > 0) problems.push(`C2 剥注释后标识符只在注释：新增 ${r.c2.length} 条`);
    if (r.c3.length > 0) problems.push(`C3 常量自证：新增 ${r.c3.length} 条`);
    if (removed.length && !AS_JSON) console.log(`[pseudo-guard] 已消除 ${removed.length} 条历史高危（基线可在下次 --baseline 收紧）`);
  }

  const summary = {
    ok: problems.length === 0,
    targetFiles: r.targetFiles,
    c1Total: r.c1.total,
    c1High: r.c1.high.length,
    c1RenderedHtml: r.c1.html.length,
    c1ScriptOrder: r.c1.script.length,
    c1Ambiguous: r.c1.ambiguous.length,
    c2: r.c2.length,
    c3: r.c3.length,
    problems,
  };
  if (AS_JSON) {
    console.log(JSON.stringify({ ...summary, high: r.c1.high.map((x) => `${x.file}:${x.line}`) }, null, 2));
  } else {
    console.log(`[pseudo-guard] 扫描 ${r.targetFiles} 个文件：C1 候选 ${r.c1.total}（高危 ${r.c1.high.length} / DOM顺序 ${r.c1.html.length} / 脚本顺序 ${r.c1.script.length} / 待判 ${r.c1.ambiguous.length}），C2 ${r.c2.length}，C3 ${r.c3.length}`);
    for (const p of problems) console.error("[pseudo-guard] FAIL: " + p);
    console.log(problems.length === 0 ? "[pseudo-guard] OK 伪守卫棘轮未恶化" : `[pseudo-guard] FAIL ${problems.length} 项`);
  }
  process.exit(problems.length === 0 ? 0 : 1);
}

const invokedDirectly = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main();
