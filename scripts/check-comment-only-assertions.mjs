#!/usr/bin/env node
/**
 * 「新增测试非伪」门禁：抓「断言只在注释里的常量」的假绿守卫。
 *
 * 背景（W178）：`expect(src).toContain("X")` 里若 src 是**原始**源码文本（readFileSync /
 * overlayFile / read(...) 而非剥注释后的 code()），而 "X" 只出现在源码注释里，
 * 这条断言会通过，却什么行为都没证明——典型的「绿着但没测」。已实证两例：
 *  - jobs-honesty.test.ts 的 MANUAL_ONLY_KINDS（只在注释里）；
 *  - site-card 的 CSS 类名顺序（与层叠无关，W121）。
 *
 * 判据（与 check-pseudo-guards.mjs 的 C2 互补：C2 抓"剥注释后恒红"，本门禁抓"原文假绿"）：
 *  1. 找出测试里由**原始读取**赋值的变量：const X = readFileSync(...) / overlayFile(...) /
 *     read(...) / overlaySource(...) / src(...)（排除 stripComments/code()/maskNonCode() 等剥注释 helper）。
 *  2. 找出 expect(X).toContain("字面量") / toMatch(/.../)。
 *  3. 按断言位置之前**最近一次** `const X = read('...')` 赋值，把 X 绑定到它自己
 *     的源文件再比对（同名变量在不同 describe 里各自声明时互不串——2026-12-07
 *     错配修复：旧版扫整文件收集全部源文件、断言对每个源文件都比，把 SEC-04
 *     读 self-healing-agent.mjs 的 guardedFetch 断言错配到 SEC-10 的 taps 文件
 *     注释上而判红；且旧版 Map 只留同名变量最后一次声明）。
 *     把源码**只去注释**（保留字符串与 JSX 文本）。
 *  4. 若字面量出现在完整源码、但不出现在去注释源码里 → 该断言靠注释通过 → 假绿 → 判红。
 *
 * 棘轮：baseline 记录当前已知的命中（技术债），只许减不许增；新增命中即红。
 * 错配的 key 不登记进基线（会把错误配对合法化）。
 *
 * 用法：
 *   node scripts/check-comment-only-assertions.mjs            # CI 检查
 *   node scripts/check-comment-only-assertions.mjs --json
 *   node scripts/check-comment-only-assertions.mjs --baseline # 生成/收紧基线
 */
import { readdirSync, readFileSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASELINE = join(ROOT, "scripts", "fixtures", "comment-only-assertions-baseline.json");
const AS_JSON = process.argv.includes("--json");
const WRITE_BASELINE = process.argv.includes("--baseline");

// 递归收集仓库里的测试文件（相对路径），跳过依赖、构建产物等目录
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
 * 判断某测试文件是否纳入「注释常量假绿」扫描范围：排除自检文件与非源码测试目录。
 * @param p 仓库相对路径
 * @returns 纳入返回 true
 */
export function isCollected(p) {
  if (p.endsWith("check-comment-only-assertions.test.mjs")) return false; // 判据自检文件：字面量是夹具
  if (p === "scripts/check-pseudo-guards.test.mjs") return false;
  if (p.startsWith("apps/web-overlay/test/")) return false;
  if (p.startsWith("apps/web/scripts/")) return false;
  if (p === "apps/web/test/video-live-harvest-check.test.ts") return false;
  return (
    (p.startsWith("packages/") && p.includes("/test/")) ||
    p.startsWith("apps/api/test/") ||
    p.startsWith("apps/web/test/") ||
    p.startsWith("apps/web-overlay/scripts/") ||
    p.startsWith("scripts/")
  );
}

/** 只去注释、保留字符串与 JSX 文本 */
export function stripCommentsOnly(s) {
  let out = "", i = 0, st = "code";
  while (i < s.length) {
    const c = s[i], n = s[i + 1];
    if (st === "code") {
      if (c === "/" && n === "*") { out += "  "; i += 2; st = "block"; continue; }
      if (c === "/" && n === "/") { out += "  "; i += 2; st = "line"; continue; }
      if (c === "'" || c === '"' || c === "`") { out += c; i++; st = c; continue; }
      // '\' 在代码态只出现在正则字面量（如 /^image\//）：把 '\X' 当作转义单元，
      // 否则 '\/' 后的 '/' 会被误读为 '//'，单行压缩文件会吞掉其后全部内容（#538 误报）。
      if (c === "\\") { out += c + (n ?? ""); i += 2; continue; }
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

// 原始读取 helper（赋值右侧含这些即为未剥注释的源码文本）
const RAW_READ = /\b(readFileSync|overlayFile|overlayRead|overlaySource|\bread|\bsrc)\s*\(/;
// 剥注释 helper（出现则视为已剥，不属于本门禁范围，交给 check-pseudo-guards 的 C2）
const STRIP_HELPER = /\b(stripComments|maskNonCode|codeOnly|rawCode)\s*\(|(?<![.\w])\bcode\s*\(/;
const RAW_VAR_RE = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*([^;\n]+)/g;
const ASSERT_RE = /expect\s*\(\s*([A-Za-z_$][\w$]*)\s*!\s*\)\s*\.\s*toContain\s*\(\s*['"`]([^'"`]{2,120})['"`/]/g;
const ASSERT_RE2 = /expect\s*\(\s*([A-Za-z_$][\w$]*)\s*\)\s*\.\s*toContain\s*\(\s*['"`]([^'"`]{2,120})['"`/]/g;
const PATH_LIT_RE = /['"`]([^'"`]*\.(?:tsx|ts|mjs|js|css|md|json))['"`]/g;

// 从测试源码里提取它读过的源文件路径，逐个解析为仓库内真实存在的文件
function sourceFilesReadBy(testFile, src) {
  const testDir = dirname(join(ROOT, testFile));
  const rels = [...src.matchAll(/['"`]([^'"`]*\.(?:tsx|ts|mjs|css|md|json))['"`]/g)]
    .map((x) => x[1]).filter((r) => !/\.test\./.test(r));
  const out = [];
  for (const rel of rels) {
    const cands = [join(testDir, rel), join(ROOT, "apps", "web-overlay", rel), join(ROOT, "apps", "web", rel), join(ROOT, rel)];
    const hit = cands.find((p) => existsSync(p));
    if (hit && !out.some((o) => o.p === hit)) out.push({ p: hit, rel });
  }
  return out;
}

// 把一条引用路径解析为仓库内真实文件（与 sourceFilesReadBy 同一套候选顺序）
function resolveSourcePath(testFile, rel) {
  const testDir = dirname(join(ROOT, testFile));
  const cands = [join(testDir, rel), join(ROOT, "apps", "web-overlay", rel), join(ROOT, "apps", "web", rel), join(ROOT, rel)];
  const hit = cands.find((p) => existsSync(p));
  return hit ? { p: hit, rel } : null;
}

// CodeQL 不完全转义告警（#500）：id 虽由标识符正则约束（仅 $ 为正则元字符），
// 仍全量转义正则特殊字符，防后续调用方放宽输入时注入。
export const escId = (id) => id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * 从一次原始读取赋值的右侧解析它读的源文件（2026-12-07 错配修复）：
 *  - 直接字面量：const src = read('scripts/a.mjs')
 *  - 循环变量：const src = read(rel)，且文件里有 for (const rel of ['a.ts', 'b.ts'])
 *    或 const ARR = [...] + for (const rel of ARR)
 *  - 别名字符串：const p = 'scripts/a.mjs'; const src = read(p)
 * 解析不到返回 null（调用方回退到全文件源列表，不漏检）。
 */
export function resolveVarSources(testFile, src, rhs) {
  const lits = [...rhs.matchAll(PATH_LIT_RE)].map((x) => x[1]).filter((r) => !/\.test\./.test(r));
  if (lits.length) {
    const out = [];
    for (const rel of lits) {
      const h = resolveSourcePath(testFile, rel);
      if (h && !out.some((o) => o.p === h.p)) out.push(h);
    }
    if (out.length) return out;
    return null;
  }
  const idm = rhs.match(/\(\s*([A-Za-z_$][\w$]*)\s*\)/);
  if (!idm) return null;
  const id = idm[1];
  const forM = src.match(new RegExp(`for\\s*\\(\\s*(?:const|let|var)\\s+${escId(id)}\\s+of\\s+(\\[[^\\]]*\\]|([A-Za-z_$][\\w$]*))`));
  if (forM) {
    let arrText = forM[1];
    if (!arrText.startsWith("[")) {
      const cm = src.match(new RegExp(`(?:const|let|var)\\s+${escId(forM[2])}\\s*=\\s*(\\[[^\\]]*\\])`));
      if (cm) arrText = cm[1];
    }
    if (arrText && arrText.startsWith("[")) {
      const arrLits = [...arrText.matchAll(PATH_LIT_RE)].map((x) => x[1]).filter((r) => !/\.test\./.test(r));
      const out = [];
      for (const rel of arrLits) {
        const h = resolveSourcePath(testFile, rel);
        if (h && !out.some((o) => o.p === h.p)) out.push(h);
      }
      if (out.length) return out;
    }
  }
  const alias = src.match(new RegExp(`(?:const|let|var)\\s+${escId(id)}\\s*=\\s*['"\`]([^'"\`]+)['"\`]`));
  if (alias) {
    const h = resolveSourcePath(testFile, alias[1]);
    if (h) return [h];
  }
  return null;
}

/**
 * 找到断言位置之前最近一次对该变量的赋值。同名变量在不同 describe 里
 * 各自声明时，只认最近一次——旧版用 Map 只留最后一次声明，全文件断言
 * 都按最后一次的源文件比对，是本次错配的另一半根因。
 * @returns { name, rhs, index } 或 null
 */
export function nearestAssignment(src, varName, assertIndex) {
  let best = null;
  for (const m of src.matchAll(RAW_VAR_RE)) {
    if (m.index >= assertIndex) break;
    if (m[1] === varName) best = { name: m[1], rhs: m[2].trim(), index: m.index };
  }
  return best;
}

/**
 * 断言绑定的源文件：最近一次赋值的 RHS 解析结果；不是原始读取、
 * 或解析不到时返回 null（前者=跳过该断言，后者=调用方回退全文件源列表）。
 */
export function sourcesForAssertion(testFile, src, varName, assertIndex) {
  const asg = nearestAssignment(src, varName, assertIndex);
  if (!asg) return null;
  if (!RAW_READ.test(asg.rhs) || STRIP_HELPER.test(asg.rhs)) return null;
  return resolveVarSources(testFile, src, asg.rhs);
}

/**
 * 全仓扫描测试文件，找出断言字面量只存在于源文件注释里的「注释常量假绿」命中。
 * @returns 去重后的命中列表
 */
export function scan() {
  const files = walk(ROOT).filter(isCollected);
  const hits = [];
  for (const f of files) {
    let src;
    try { src = readFileSync(join(ROOT, f), "utf8"); } catch { continue; }
    // 只处理含原始读取赋值的测试文件
    let hasRaw = false;
    for (const m of src.matchAll(RAW_VAR_RE)) {
      if (RAW_READ.test(m[2]) && !STRIP_HELPER.test(m[2])) { hasRaw = true; break; }
    }
    if (!hasRaw) continue;
    const sources = sourceFilesReadBy(f, src).map((s) => {
      const full = readFileSync(s.p, "utf8");
      return { p: s.p, rel: s.rel, full, stripped: stripCommentsOnly(full) };
    });
    if (!sources.length) continue;

    // 检查一条断言：字面量只在它自己变量的源文件全文里、不在去注释版里出现时记一命中
    const check = (m) => {
      const varName = m[1], lit = m[2];
      // 跳过纯空白/常见短 token，降低噪声（字面量至少 4 字符且含字母）
      if (lit.length < 4 || !/[A-Za-z]/.test(lit)) return;
      const asg = nearestAssignment(src, varName, m.index);
      if (!asg) return;
      if (!RAW_READ.test(asg.rhs) || STRIP_HELPER.test(asg.rhs)) return;
      const bound = resolveVarSources(f, src, asg.rhs);
      let pool = sources;
      if (bound) {
        const mapped = bound.map((b) => sources.find((s) => s.p === b.p)).filter(Boolean);
        pool = mapped.length ? mapped : bound.map((b) => {
          const full = readFileSync(b.p, "utf8");
          return { p: b.p, rel: b.rel, full, stripped: stripCommentsOnly(full) };
        });
      }
      for (const s of pool) {
        if (s.full.includes(lit) && !s.stripped.includes(lit)) {
          const line = src.slice(0, m.index).split("\n").length;
          hits.push({ file: f, line, lit, source: s.rel, rhs: asg.rhs.slice(0, 80) });
          break;
        }
      }
    };
    for (const m of src.matchAll(ASSERT_RE)) check(m);
    for (const m of src.matchAll(ASSERT_RE2)) check(m);
  }
  // dedupe
  return [...new Map(hits.map((h) => [`${h.file}:${h.line}:${h.lit}:${h.source}`, h])).values()];
}

// 生成命中的基线键：文件 + 字面量 + 源文件
function keyOf(h) { return `${h.file}::${h.lit}::${h.source}`; }

/**
 * 入口：跑扫描并与基线比对，新增「注释常量假绿」命中判红退出 1；--baseline 写基线文件（写盘操作）。
 */
function main() {
  const hits = scan();
  if (WRITE_BASELINE) {
    mkdirSync(dirname(BASELINE), { recursive: true });
    const baseline = {
      note: "注释常量假绿棘轮（只许减不许增）。登记当前已知的『断言只在注释里的常量』技术债。",
      keys: hits.map(keyOf).sort(),
    };
    writeFileSync(BASELINE, JSON.stringify(baseline, null, 2) + "\n", "utf8");
    console.log(`[comment-only] 基线已写入 ${relative(ROOT, BASELINE)}：${baseline.keys.length} 条`);
    process.exit(0);
  }
  const problems = [];
  let baseline = null;
  if (existsSync(BASELINE)) {
    try { baseline = JSON.parse(readFileSync(BASELINE, "utf8")); }
    catch { problems.push("基线 JSON 解析失败"); }
  } else problems.push("缺少基线 scripts/fixtures/comment-only-assertions-baseline.json（跑 --baseline 生成）");

  if (baseline) {
    const cur = new Set(hits.map(keyOf));
    const base = new Set(baseline.keys ?? []);
    const added = [...cur].filter((k) => !base.has(k));
    const removed = [...base].filter((k) => !cur.has(k));
    if (added.length) problems.push(`新增「注释常量假绿」断言 ${added.length} 条：\n    ${added.join("\n    ")}`);
    if (removed.length && !AS_JSON) console.log(`[comment-only] 已消除 ${removed.length} 条历史命中`);
  }
  const summary = { ok: problems.length === 0, collectedFiles: walk(ROOT).filter(isCollected).length, hits: hits.length, problems, detail: hits.map((h) => `${h.file}:${h.line} lit=${JSON.stringify(h.lit)} src=${h.source}`) };
  if (AS_JSON) console.log(JSON.stringify(summary, null, 2));
  else {
    console.log(`[comment-only] 扫描 ${summary.collectedFiles} 个文件，命中 ${hits.length} 条注释常量断言`);
    for (const p of problems) console.error("[comment-only] FAIL: " + p);
    console.log(problems.length === 0 ? "[comment-only] OK 未新增注释常量假绿断言" : `[comment-only] FAIL ${problems.length} 项`);
  }
  process.exit(problems.length === 0 ? 0 : 1);
}

const invokedDirectly = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main();
