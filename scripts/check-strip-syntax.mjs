#!/usr/bin/env node
/**
 * strip-types 不兼容语法守卫（task-2 / 守卫 2）
 *
 * 扫 apps/api/src 全部 .ts，检测 Node 24 --experimental-strip-types（strip-only
 * 模式）**不支持**、需要生成代码的 TypeScript 语法：
 *   1. enum 声明（含 export enum / const enum）
 *   2. namespace / module X { } 声明
 *   3. 构造函数参数属性：constructor(private/protected/public/readonly x)
 *   4. 装饰器：@Foo 形式的声明前装饰器
 * 任一命中即违规。tsconfig.base.json 已开 erasableSyntaxOnly，但 tsc 全绿 ≠
 * 运行时不抛（vitest 走 esbuild 转换，测不出来），故加静态门禁。
 *
 * 精度要点（避免误报，实测过）：
 *   - 先把「行注释 / 块注释 / 字符串与模板字面量」整体抹成空格（保留换行与
 *     长度，行号不偏移）。否则 z.enum(...)（zod 方法）、注释里的
 *     "参数属性 / enum / namespace" 会被误判成违规。
 *   - enum / namespace 只认「声明」形态：关键字前不是 . 或标识符字符，
 *     并排除 z.enum 这类方法调用。
 *   - 参数属性只认 constructor(...) 形参表里的修饰符，用括号配对取参数段，
 *     不误伤类字段声明（private readonly x: number; 是可擦除的，合法）。
 *
 * 用法：node scripts/check-strip-syntax.mjs [--json] [--update]
 * 基线：scripts/strip-syntax-baseline.json（--update 写入；文件缺失按空基线处理）
 * 退出码：0 通过；1 出现新增违规或基线过期；2 形状错误（目录缺失 / 参数非法）。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

// 测试可经 NAVHUB_STRIP_ROOT 把扫描根指到临时 fixture；缺省回退脚本上级目录。
const ROOT = process.env.NAVHUB_STRIP_ROOT
  ? resolve(process.env.NAVHUB_STRIP_ROOT)
  : resolve(dirname(fileURLToPath(import.meta.url)), "..");
const API_SRC = join(ROOT, "apps", "api", "src");
const BASELINE_FILE = join(ROOT, "scripts", "strip-syntax-baseline.json");
const P = "[strip-syntax] ";
const argv = process.argv.slice(2);
const JSON_OUT = argv.includes("--json");
const UPDATE = argv.includes("--update");
const UNKNOWN = argv.filter((a) => a !== "--json" && a !== "--update");
const USAGE = "用法：node scripts/check-strip-syntax.mjs [--json] [--update]";

/** 基线文件缺失或形状非法时按空基线处理（--update 会重写该文件）。 */
function loadBaseline() {
  if (!existsSync(BASELINE_FILE)) return [];
  let raw;
  try {
    raw = JSON.parse(readFileSync(BASELINE_FILE, "utf8"));
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (x) => x && typeof x.id === "string" && typeof x.file === "string" && typeof x.kind === "string",
  );
}

/** 违规项：{ id: "apps/api/src/foo.ts:12:paramProperty", file, line, kind, snippet }。 */
let BASELINE = loadBaseline();

// 报形状错误并退出 2：--json 时输出机器可读 JSON，否则打印文本
function shapeError(msg) {
  if (JSON_OUT) {
    console.error(P + USAGE);
    console.log(JSON.stringify({ ok: false, exitCode: 2, error: "shape", message: msg }, null, 2));
  } else {
    console.error(P + "❌ 形状错误：" + msg + "\n" + P + USAGE);
  }
  process.exit(2);
}
if (UNKNOWN.length) shapeError("未知参数：" + UNKNOWN.join(" "));
if (!existsSync(API_SRC)) shapeError("找不到 apps/api/src");

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "coverage"]);
// 递归收集目录下的 .ts 文件（绝对路径），跳过声明文件与指定目录
function walk(dir, out = []) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); }
  catch { return out; }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(p, out); }
    else if (e.name.endsWith(".ts") && !e.name.endsWith(".d.ts")) out.push(p);
  }
  return out;
}
const files = walk(API_SRC);
if (!files.length) shapeError("apps/api/src 下没有 .ts 文件");

/**
 * 把注释与字符串内容替换为空格，保留换行与字符位置（行号可直接复用）。
 * 支持行注释、块注释、单引号、双引号、反引号模板字面量。
 */
function blankNonCode(src) {
  const out = src.split("");
  const n = src.length;
  // 把输出缓冲区的指定区间替换为空格（保留换行，行号不错位）
  const blank = (a, b) => { for (let k = a; k < b; k++) if (out[k] !== "\n" && out[k] !== "\r") out[k] = " "; };
  let i = 0;
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === "/" && d === "/") {
      let j = i + 2; while (j < n && src[j] !== "\n") j++;
      blank(i, j); i = j; continue;
    }
    if (c === "/" && d === "*") {
      let j = i + 2; while (j < n && !(src[j] === "*" && src[j + 1] === "/")) j++;
      j = Math.min(j + 2, n); blank(i, j); i = j; continue;
    }
    const BT = String.fromCharCode(96);
    if (c === "'" || c === '"' || c === BT) {
      const q = c; let j = i + 1;
      while (j < n) {
        if (src[j] === "\\") { j += 2; continue; }
        if (src[j] === q) { j++; break; }
        j++;
      }
      blank(i, j); i = j; continue;
    }
    i++;
  }
  return out.join("");
}

// 算文本中指定下标所在的行号
const lineOf = (text, idx) => text.slice(0, idx).split("\n").length;
// 取文本指定行的内容（去首尾空白，截断 160 字符）
const lineText = (text, ln) => (text.split("\n")[ln - 1] ?? "").trim().slice(0, 160);

// 检测一个文件里需剥离的语法：enum、namespace/module、装饰器、构造函数参数属性
function detect(file) {
  const raw = readFileSync(file, "utf8");
  const code = blankNonCode(raw);
  const rel = relative(ROOT, file).replaceAll("\\", "/");
  const found = [];
  // 记录一处需剥离语法命中：文件 + 行号 + 种类 + 行片段
  const push = (kind, idx) => {
    const ln = lineOf(raw, idx);
    found.push({ id: rel + ":" + ln + ":" + kind, file: rel, line: ln, kind, snippet: lineText(raw, ln) });
  };

  // 1) enum 声明：关键字前不是标识符/./$；z.enum(...) 前面是 "." → 排除
  const enumRe = /(?<![A-Za-z0-9_$.])(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/g;
  let m;
  while ((m = enumRe.exec(code))) push("enum", m.index);

  // 2) namespace / module 声明（module X { } / namespace X { }）
  const nsRe = /(?<![A-Za-z0-9_$.])(?:declare\s+)?(namespace|module)\s+([A-Za-z_$][\w$]*)\s*\{/g;
  while ((m = nsRe.exec(code))) push(m[1] === "module" ? "module" : "namespace", m.index);

  // 3) 装饰器：行首（可缩进）@Identifier
  const decRe = /^[ \t]*@([A-Za-z_$][\w$]*)/gm;
  while ((m = decRe.exec(code))) push("decorator", m.index);

  // 4) 构造函数参数属性：括号配对取 constructor(...) 的形参段
  const ctorRe = /\bconstructor\s*\(/g;
  while ((m = ctorRe.exec(code))) {
    let depth = 1, j = m.index + m[0].length;
    const start = j;
    while (j < code.length && depth > 0) {
      if (code[j] === "(") depth++;
      else if (code[j] === ")") depth--;
      j++;
    }
    const params = code.slice(start, Math.max(start, j - 1));
    const paramRe = /\b(readonly|private|protected|public)\b[^,()]*/g;
    let pm;
    while ((pm = paramRe.exec(params))) push("paramProperty", start + pm.index);
  }
  return found;
}

const violations = [];
for (const f of files) violations.push(...detect(f));
violations.sort((a, b) => a.id.localeCompare(b.id));

const known = new Set(BASELINE.map((b) => b.id));
const brandNew = violations.filter((v) => !known.has(v.id));
const stale = BASELINE.filter((b) => !violations.some((v) => v.id === b.id));

if (UPDATE) {
  mkdirSync(dirname(BASELINE_FILE), { recursive: true });
  writeFileSync(BASELINE_FILE, JSON.stringify(violations, null, 2) + "\n", "utf8");
  if (JSON_OUT) {
    console.log(JSON.stringify({ ok: true, exitCode: 0, updated: BASELINE_FILE, totalViolations: violations.length }, null, 2));
  } else {
    console.log(P + "基线已写入 " + BASELINE_FILE + "（" + violations.length + " 项）");
  }
  process.exit(0);
}

const result = {
  ok: brandNew.length === 0 && stale.length === 0,
  exitCode: brandNew.length || stale.length ? 1 : 0,
  scannedFiles: files.length,
  totalViolations: violations.length,
  baseline: BASELINE,
  brandNew,
  staleBaselineEntries: stale,
  violations,
};
if (JSON_OUT) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(P + "扫描 apps/api/src " + files.length + " 个 .ts，strip-types 违规 " + violations.length + " 处");
  for (const v of violations) console.log(P + (known.has(v.id) ? "· 基线 " : "❌ 新增 ") + v.id + "  " + v.snippet);
  if (stale.length) console.log(P + "❌ 以下基线项已不再命中，可移出 BASELINE：" + stale.join("、"));
  if (brandNew.length) console.error(P + "❌ 出现 " + brandNew.length + " 处新增违规；Node 24 strip-types 会在运行时抛 ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX");
  else console.log(P + "✅ 无新增 strip-types 违规（基线 " + BASELINE.length + " 项）");
}
process.exit((brandNew.length || stale.length) ? 1 : 0);
