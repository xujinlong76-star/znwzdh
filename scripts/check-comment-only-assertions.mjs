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
 *  3. 解析 X 读取的源码文件；把源码**只去注释**（保留字符串与 JSX 文本）。
 *  4. 若字面量出现在完整源码、但不出现在去注释源码里 → 该断言靠注释通过 → 假绿 → 判红。
 *
 * 棘轮：baseline 记录当前已知的命中（技术债），只许减不许增；新增命中即红。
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
    // 只收集"原始读取"变量
    const rawVars = new Map();
    for (const m of src.matchAll(RAW_VAR_RE)) {
      if (RAW_READ.test(m[2]) && !STRIP_HELPER.test(m[2])) rawVars.set(m[1], m[2].trim());
    }
    if (!rawVars.size) continue;
    const sources = sourceFilesReadBy(f, src).map((s) => {
      const full = readFileSync(s.p, "utf8");
      return { rel: s.rel, full, stripped: stripCommentsOnly(full) };
    });
    if (!sources.length) continue;

    // 检查一条断言：字面量只在源文件全文里、不在去注释版里出现时记一命中
    const check = (m) => {
      const varName = m[1], lit = m[2];
      if (!rawVars.has(varName)) return;
      // 跳过纯空白/常见短 token，降低噪声（字面量至少 4 字符且含字母）
      if (lit.length < 4 || !/[A-Za-z]/.test(lit)) return;
      for (const s of sources) {
        if (s.full.includes(lit) && !s.stripped.includes(lit)) {
          const line = src.slice(0, m.index).split("\n").length;
          hits.push({ file: f, line, lit, source: s.rel, rhs: rawVars.get(varName).slice(0, 80) });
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
