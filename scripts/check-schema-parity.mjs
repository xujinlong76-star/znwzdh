#!/usr/bin/env node
/**
 * Schema 三源一致性门禁（后端升级 §3.1，2026-12-07）。
 *
 * 背景：表结构有三份独立维护的事实源——
 *   1. packages/store/src/driver.ts 的 DDL_SQLITE / DDL_PG（建表 DDL，双份手写）；
 *   2. packages/store/src/schema.ts 及同目录 *-table.ts（Drizzle sqliteTable
 *      类型层，双驱动共享；巨石棘轮下新表建模拆到 *-table.ts 单文件，
 *      如 plugin-taps-table.ts，守卫一并解析，重复建模即解析失败）；
 *   3. packages/store/src/migrate.ts 的 COLUMN_ALTERS + migrations/ 版本化建表
 *      （存量库补列/补表路径）。
 * 任一侧漏跟（加了表/列只改一处）都要到 PG 线上或存量库升级时才暴露。
 * 本门禁在 PR 阶段静态解析三方表名与列名集合，不一致即阻断。
 *
 * 判定规则：
 *   R1 表集合：有效表集合（DDL ∪ 版本化迁移建表 ∪ 运行时固定建表）在
 *      SQLite / PG 两方言间必须相等；单方言独有表须登记豁免。
 *   R2 列集合：共有表的有效列集合（DDL 列 ∪ COLUMN_ALTERS 列 ∪ 迁移建表列）
 *      在两方言间必须相等；方言专属列须登记豁免。
 *   R3 COLUMN_ALTERS：每条 alter 的表必须存在于有效表集合，且该列必须同时
 *      出现在两方言的 CREATE TABLE 中（新装库走 DDL、存量库走 alter，
 *      两条路径最终列集合一致）；缺失须登记豁免。
 *   R4 Drizzle 建模（schema.ts + *-table.ts）：每张 Drizzle 表必须存在于
 *      有效表集合且列集合与有效列相等；有效表未被建模（raw SQL 访问）须登记豁免。
 *   R5 迁移变体：同一张表在迁移文件/方言变体中出现多份不同列集合即报错。
 *
 * 豁免清单：scripts/schema-parity-exemptions.json，每条 {rule, table, column?, reason}。
 * 豁免只对登记的那一条差异生效；清单里有但实际已无差异的条目（过期豁免）
 * 同样报错，防止豁免烂账掩盖新漂移。
 *
 * 退出码：0 = 一致；1 = 有未豁免差异或过期豁免；2 = 解析失败（fail-closed，
 * 解析不了不等于没问题，必须先修解析器或源文件形状）。
 *
 * 用法：node scripts/check-schema-parity.mjs [--root <仓库根>] [--exemptions <json>]
 * --root 供证伪/历史树回放使用（把历史版本的源文件抽到临时树后指过去）。
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";

const P = "[schema-parity] ";
const SCRIPT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const opts = { root: SCRIPT_ROOT, exemptions: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--root") { opts.root = resolve(argv[i + 1] ?? ""); i += 1; }
    else if (arg.startsWith("--root=")) opts.root = resolve(arg.slice(7));
    else if (arg === "--exemptions") { opts.exemptions = resolve(argv[i + 1] ?? ""); i += 1; }
    else if (arg.startsWith("--exemptions=")) opts.exemptions = resolve(arg.slice(13));
  }
  if (!opts.exemptions) opts.exemptions = join(opts.root, "scripts/schema-parity-exemptions.json");
  return opts;
}

class ParseError extends Error {}

function readOrFail(path, label) {
  if (!existsSync(path)) throw new ParseError(`找不到${label}：${path}`);
  return readFileSync(path, "utf8");
}

/** 从 driver.ts 抽出 `const NAME = `...`;` 模板字面量原文（处理 \` 转义）。 */
function extractTemplateLiteral(src, name) {
  const marker = `const ${name} = \``;
  const start = src.indexOf(marker);
  if (start < 0) throw new ParseError(`driver.ts 中找不到 ${name} 模板字面量`);
  let i = start + marker.length;
  let out = "";
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\\" && i + 1 < src.length) { out += src[i + 1]; i += 2; continue; }
    if (ch === "`") return out;
    out += ch;
    i += 1;
  }
  throw new ParseError(`${name} 模板字面量未闭合`);
}

/**
 * 展开 DDL 模板里的 ${IDENT} 插值：IDENT 须为 driver.ts 本地或其相对导入模块
 * 中的模板字面量常量（如 jobs-schema.ts 的 JOBS_TABLE_DDL_SQLITE，P14-B 搬移）。
 * 复杂表达式或找不到定义 → ParseError（fail-closed，不把「展开不了」当没问题）。
 */
function resolveInterpolations(sql, driverSrc, storeDir, depth = 0) {
  if (depth > 4) throw new ParseError("DDL 模板插值嵌套过深");
  return sql.replace(/\$\{([^}]*)\}/g, (whole, expr) => {
    const name = expr.trim();
    if (!/^[A-Za-z_$][\w$]*$/.test(name)) {
      throw new ParseError(`DDL 模板插值不是简单常量引用：\${${expr}}`);
    }
    if (driverSrc.includes(`const ${name} = \``)) {
      return resolveInterpolations(extractTemplateLiteral(driverSrc, name), driverSrc, storeDir, depth + 1);
    }
    const importRe = new RegExp(`import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*["'](\\.[^"']+)["']`);
    const im = driverSrc.match(importRe);
    if (!im) {
      throw new ParseError(`DDL 模板插值 ${name} 在 driver.ts 及其相对导入中找不到模板字面量定义`);
    }
    const modSrc = readOrFail(join(storeDir, im[1]), `插值常量 ${name} 的来源模块 ${im[1]}`);
    return resolveInterpolations(extractTemplateLiteral(modSrc, name), modSrc, storeDir, depth + 1);
  });
}

/** 去掉 SQL 行注释（-- ...），但保留字符串字面量内的 --。 */
function stripSqlComments(sql) {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "'") {
      // 字符串字面量原样保留（含 '' 转义）
      out += ch; i += 1;
      while (i < sql.length) {
        out += sql[i];
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") { out += sql[i + 1]; i += 2; continue; }
          i += 1; break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === "-" && sql[i + 1] === "-") {
      while (i < sql.length && sql[i] !== "\n") i += 1;
      continue;
    }
    out += ch; i += 1;
  }
  return out;
}

// 表级约束的起始词。注意 KEY 也是合法列名（system_states.key / idempotency.key），
// 只在 KEY(...) 形态下才当约束；UNIQUE(...) 无空格形态同样按约束处理。
const CONSTRAINT_KEYWORDS = new Set([
  "PRIMARY", "UNIQUE", "CHECK", "CONSTRAINT", "FOREIGN", "EXCLUDE", "LIKE",
]);

/**
 * 解析一段 SQL 文本里的全部 CREATE TABLE，返回 Map<table, Set<column>>。
 * 表体按括号配平切分，列按顶层逗号切分（字符串字面量内的逗号/括号不算）。
 */
function parseCreateTables(sql, label) {
  const clean = stripSqlComments(sql);
  const tables = new Map();
  const re = /CREATE\s+(?:VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"([^"]+)"|(\w+))\s*(?:USING\s+\w+\s*)?\(/gi;
  let m;
  while ((m = re.exec(clean)) !== null) {
    const name = (m[1] ?? m[2]).toLowerCase();
    const openIdx = re.lastIndex - 1;
    let depth = 0;
    let i = openIdx;
    let inStr = false;
    for (; i < clean.length; i += 1) {
      const ch = clean[i];
      if (inStr) {
        if (ch === "'") {
          if (clean[i + 1] === "'") { i += 1; continue; }
          inStr = false;
        }
        continue;
      }
      if (ch === "'") { inStr = true; continue; }
      if (ch === "(") depth += 1;
      else if (ch === ")") { depth -= 1; if (depth === 0) break; }
    }
    if (depth !== 0) throw new ParseError(`${label}：表 ${name} 的括号未配平`);
    const body = clean.slice(openIdx + 1, i);
    const cols = new Set();
    // 按顶层逗号切分列定义
    let cur = "";
    let d = 0;
    let s = false;
    const parts = [];
    for (let j = 0; j < body.length; j += 1) {
      const ch = body[j];
      if (s) {
        cur += ch;
        if (ch === "'") {
          if (body[j + 1] === "'") { cur += body[j + 1]; j += 1; continue; }
          s = false;
        }
        continue;
      }
      if (ch === "'") { s = true; cur += ch; continue; }
      if (ch === "(") d += 1;
      if (ch === ")") d -= 1;
      if (ch === "," && d === 0) { parts.push(cur); cur = ""; continue; }
      cur += ch;
    }
    if (cur.trim()) parts.push(cur);
    for (const part of parts) {
      const trimmed = part.trim();
      const first = trimmed.split(/\s+/)[0]?.replace(/^"|"$/g, "").replace(/,$/, "");
      if (!first) continue;
      const head = first.toUpperCase().split("(")[0];
      if (CONSTRAINT_KEYWORDS.has(head)) continue;
      if (/^KEY\s*\(/i.test(trimmed)) continue;
      cols.add(first.toLowerCase());
    }
    if (tables.has(name)) {
      // 同一来源内重复建表：列集合必须一致，否则是源内漂移
      const prev = tables.get(name);
      const same = prev.size === cols.size && [...cols].every((c) => prev.has(c));
      if (!same) throw new ParseError(`${label}：表 ${name} 在同一来源内重复定义且列集合不一致`);
    }
    tables.set(name, cols);
  }
  return tables;
}

/** 解析 migrate.ts 的 COLUMN_ALTERS：[{ table, column, sqlite, pg }, ...] */
function parseColumnAlters(src) {
  const start = src.indexOf("export const COLUMN_ALTERS");
  if (start < 0) throw new ParseError("migrate.ts 中找不到 COLUMN_ALTERS");
  const end = src.indexOf("\n];", start);
  if (end < 0) throw new ParseError("COLUMN_ALTERS 数组未闭合");
  const body = src.slice(start, end);
  const alters = [];
  const re = /\{\s*table:\s*"(\w+)",\s*column:\s*"(\w+)"/g;
  let m;
  while ((m = re.exec(body)) !== null) alters.push({ table: m[1].toLowerCase(), column: m[2].toLowerCase() });
  if (alters.length === 0) throw new ParseError("COLUMN_ALTERS 解析出 0 条（形状可能已变）");
  return alters;
}

/** 解析 schema.ts 的 sqliteTable 定义：表名 → 列名集合（列对象第一层）。 */
function parseDrizzleSchema(src) {
  const tables = new Map();
  const re = /sqliteTable\(\s*"(\w+)"\s*,\s*\{/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const name = m[1].toLowerCase();
    const openIdx = re.lastIndex - 1;
    let depth = 0;
    let i = openIdx;
    let inStr = false;
    let inLineComment = false;
    let inBlockComment = false;
    for (; i < src.length; i += 1) {
      const ch = src[i];
      const next = src[i + 1] ?? "";
      if (inLineComment) { if (ch === "\n") inLineComment = false; continue; }
      if (inBlockComment) { if (ch === "*" && next === "/") { inBlockComment = false; i += 1; } continue; }
      if (inStr) {
        if (ch === "\\") { i += 1; continue; }
        if (ch === '"') inStr = false;
        continue;
      }
      if (ch === "/" && next === "/") { inLineComment = true; continue; }
      if (ch === "/" && next === "*") { inBlockComment = true; continue; }
      if (ch === '"') { inStr = true; continue; }
      if (ch === "{") depth += 1;
      else if (ch === "}") { depth -= 1; if (depth === 0) break; }
    }
    if (depth !== 0) throw new ParseError(`schema.ts：表 ${name} 的列对象括号未配平`);
    const body = src.slice(openIdx + 1, i);
    const cols = new Set();
    const colRe = /\b(?:text|integer|real|blob)\(\s*"(\w+)"/g;
    let cm;
    while ((cm = colRe.exec(body)) !== null) cols.add(cm[1].toLowerCase());
    if (cols.size === 0) throw new ParseError(`schema.ts：表 ${name} 解析出 0 列`);
    tables.set(name, cols);
  }
  if (tables.size === 0) throw new ParseError("schema.ts 解析出 0 张表");
  return tables;
}

/** 扫描一个 .ts 文件里全部 CREATE TABLE 字符串（含模板字面量与普通字符串）。 */
function scanFileCreateTables(src, label) {
  // 直接对全文跑 SQL 解析：CREATE TABLE 只出现在 SQL 字符串里，
  // 注释中的提及会被 stripSqlComments 的 -- 处理与本函数的上下文过滤掉一部分；
  // 为避免把注释/文档里的示例当建表，要求语句带 IF NOT EXISTS 或紧跟列括号。
  return parseCreateTables(src, label);
}

function diffSets(a, b) {
  return {
    onlyA: [...a].filter((x) => !b.has(x)).sort(),
    onlyB: [...b].filter((x) => !a.has(x)).sort(),
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const storeDir = join(opts.root, "packages/store/src");

  const driverSrc = readOrFail(join(storeDir, "driver.ts"), "driver.ts");
  const migrateSrc = readOrFail(join(storeDir, "migrate.ts"), "migrate.ts");
  const schemaSrc = readOrFail(join(storeDir, "schema.ts"), "schema.ts");

  const ddlSqlite = parseCreateTables(resolveInterpolations(extractTemplateLiteral(driverSrc, "DDL_SQLITE"), driverSrc, storeDir), "DDL_SQLITE");
  const ddlPg = parseCreateTables(resolveInterpolations(extractTemplateLiteral(driverSrc, "DDL_PG"), driverSrc, storeDir), "DDL_PG");
  const alters = parseColumnAlters(migrateSrc);
  const drizzle = parseDrizzleSchema(schemaSrc);
  // 巨石棘轮下新表建模拆到 *-table.ts（P14-C2 plugin-taps-table.ts）：与 schema.ts
  // 同口径解析并入；文件存在却解析出 0 表、或与 schema.ts 重复建模同一张表，
  // 都按解析失败处理（fail-closed，不许靠拆文件绕过 R4）。
  for (const f of readdirSync(storeDir).filter((x) => x.endsWith("-table.ts")).sort()) {
    const extra = parseDrizzleSchema(readOrFail(join(storeDir, f), f));
    for (const [t, cols] of extra) {
      if (drizzle.has(t)) throw new ParseError(`${f}：表 ${t} 与 schema.ts 重复建模`);
      drizzle.set(t, cols);
    }
  }

  // 版本化迁移建表：migrations/*.ts + migrate.ts 内联建表（migrateWorkspaceBlobs 等）。
  // 同一表可能有 sqlite/pg 两个方言变体（列集合应一致，R5 校验）。
  const migrationVariants = new Map(); // table -> Map<variantKey, Set<cols>>
  const migrationFiles = [];
  const migDir = join(storeDir, "migrations");
  if (existsSync(migDir)) {
    for (const f of readdirSync(migDir).filter((x) => x.endsWith(".ts")).sort()) {
      migrationFiles.push(join(migDir, f));
    }
  }
  migrationFiles.push(join(storeDir, "migrate.ts"));
  for (const file of migrationFiles) {
    const src = readOrFail(file, file);
    const found = scanFileCreateTables(src, file);
    for (const [table, cols] of found) {
      if (!migrationVariants.has(table)) migrationVariants.set(table, new Map());
      const key = [...cols].sort().join(",");
      migrationVariants.get(table).set(key, cols);
    }
  }
  const migrationTables = new Map();
  for (const [table, variants] of migrationVariants) {
    const union = new Set();
    for (const cols of variants.values()) for (const c of cols) union.add(c);
    migrationTables.set(table, union);
  }

  // 运行时固定建表：repository/jobs.ts 的 job_runner_lease（SQLite sidecar，见豁免）。
  const runtimeTables = new Map();
  const jobsRepoPath = join(storeDir, "repository/jobs.ts");
  if (existsSync(jobsRepoPath)) {
    for (const [table, cols] of scanFileCreateTables(readOrFail(jobsRepoPath, "repository/jobs.ts"), "repository/jobs.ts")) {
      runtimeTables.set(table, cols);
    }
  }

  // 有效集合
  const alterColsByTable = new Map();
  for (const a of alters) {
    if (!alterColsByTable.has(a.table)) alterColsByTable.set(a.table, new Set());
    alterColsByTable.get(a.table).add(a.column);
  }
  function effectiveTables(ddl) {
    const out = new Map();
    for (const [t, cols] of ddl) out.set(t, new Set(cols));
    for (const [t, cols] of migrationTables) {
      if (!out.has(t)) out.set(t, new Set());
      for (const c of cols) out.get(t).add(c);
    }
    for (const [t, cols] of runtimeTables) {
      if (!out.has(t)) out.set(t, new Set());
      for (const c of cols) out.get(t).add(c);
    }
    for (const [t, cols] of alterColsByTable) {
      if (out.has(t)) for (const c of cols) out.get(t).add(c);
    }
    return out;
  }
  const effSqlite = effectiveTables(ddlSqlite);
  const effPg = effectiveTables(ddlPg);

  // 豁免清单
  let exemptions = [];
  if (existsSync(opts.exemptions)) {
    const parsed = JSON.parse(readFileSync(opts.exemptions, "utf8"));
    exemptions = parsed.exemptions ?? [];
    if (!Array.isArray(exemptions)) throw new ParseError("豁免清单 exemptions 不是数组");
    for (const e of exemptions) {
      if (!e.rule || !e.table || !e.reason) throw new ParseError(`豁免条目缺 rule/table/reason：${JSON.stringify(e)}`);
    }
  }
  const exemptionKey = (rule, table, column) => `${rule}|${table}|${column ?? ""}`;
  const exemptionSet = new Map(exemptions.map((e) => [exemptionKey(e.rule, e.table.toLowerCase(), e.column?.toLowerCase()), e]));
  const usedExemptions = new Set();

  const violations = [];
  function report(rule, table, column, detail) {
    const key = exemptionKey(rule, table, column);
    if (exemptionSet.has(key)) { usedExemptions.add(key); return; }
    violations.push({ rule, table, column: column ?? null, detail });
  }

  // R1 表集合
  {
    const { onlyA, onlyB } = diffSets(new Set(effSqlite.keys()), new Set(effPg.keys()));
    for (const t of onlyA) report("R1", t, null, `表仅存在于 SQLite 有效集合，PG 缺失`);
    for (const t of onlyB) report("R1", t, null, `表仅存在于 PG 有效集合，SQLite 缺失`);
  }

  // R2 列集合
  for (const t of [...effSqlite.keys()].filter((x) => effPg.has(x)).sort()) {
    const { onlyA, onlyB } = diffSets(effSqlite.get(t), effPg.get(t));
    for (const c of onlyA) report("R2", t, c, `列仅存在于 SQLite 有效集合，PG 缺失`);
    for (const c of onlyB) report("R2", t, c, `列仅存在于 PG 有效集合，SQLite 缺失`);
  }

  // R3 COLUMN_ALTERS
  for (const a of alters) {
    if (!effSqlite.has(a.table) || !effPg.has(a.table)) {
      report("R3", a.table, a.column, `alter 的表不在有效表集合中（死 alter 或表已被删）`);
      continue;
    }
    const inSqliteDdl = ddlSqlite.get(a.table)?.has(a.column) || migrationTables.get(a.table)?.has(a.column);
    const inPgDdl = ddlPg.get(a.table)?.has(a.column) || migrationTables.get(a.table)?.has(a.column);
    if (!inSqliteDdl) report("R3", a.table, a.column, `alter 列未出现在 DDL_SQLITE 的 CREATE TABLE 中（新装 SQLite 库靠启动补列，属漂移面）`);
    if (!inPgDdl) report("R3", a.table, a.column, `alter 列未出现在 DDL_PG 的 CREATE TABLE 中（新装 PG 库靠启动补列，属漂移面）`);
  }

  // R4 Drizzle 建模（schema.ts + *-table.ts）
  for (const [t, cols] of [...drizzle.entries()].sort()) {
    if (!effSqlite.has(t)) {
      report("R4", t, null, `Drizzle 建模定义了有效表集合中不存在的表`);
      continue;
    }
    const { onlyA, onlyB } = diffSets(cols, effSqlite.get(t));
    for (const c of onlyA) report("R4", t, c, `Drizzle 建模有此列但有效表集合没有（Drizzle 层指向不存在的列）`);
    for (const c of onlyB) report("R4", t, c, `有效表集合有此列但 Drizzle 未建模（Drizzle 层漏列）`);
  }
  for (const t of [...effSqlite.keys()].sort()) {
    if (!drizzle.has(t)) report("R4", t, null, `有效表未被 Drizzle 建模（须登记 raw SQL 访问等理由）`);
  }

  // R5 迁移变体
  for (const [t, variants] of [...migrationVariants.entries()].sort()) {
    if (variants.size > 1) {
      report("R5", t, null, `迁移建表出现 ${variants.size} 份不同列集合的变体（方言变体列不一致）`);
    }
  }

  // 过期豁免
  const stale = exemptions.filter((e) => !usedExemptions.has(exemptionKey(e.rule, e.table.toLowerCase(), e.column?.toLowerCase())));

  console.log(`${P}解析基线：DDL_SQLITE ${ddlSqlite.size} 表 / DDL_PG ${ddlPg.size} 表 / COLUMN_ALTERS ${alters.length} 条 / 迁移建表 ${migrationTables.size} 表 / Drizzle 建模 ${drizzle.size} 表 / 有效表 ${effSqlite.size} 张`);
  if (violations.length === 0 && stale.length === 0) {
    console.log(`${P}通过：三源表/列集合一致（豁免 ${usedExemptions.size} 条均在生效）。`);
    process.exit(0);
  }
  if (violations.length > 0) {
    console.error(`${P}发现 ${violations.length} 处未豁免差异：`);
    for (const v of violations) {
      console.error(`  [${v.rule}] ${v.table}${v.column ? `.${v.column}` : ""} — ${v.detail}`);
    }
    console.error(`${P}修复方式：补齐缺失一侧的表/列定义；确属方言专属或 raw SQL 建模取舍的，在 scripts/schema-parity-exemptions.json 逐项登记理由。`);
  }
  if (stale.length > 0) {
    console.error(`${P}发现 ${stale.length} 条过期豁免（登记的差异已不存在，请删除条目）：`);
    for (const e of stale) console.error(`  [${e.rule}] ${e.table}${e.column ? `.${e.column}` : ""} — ${e.reason}`);
  }
  process.exit(1);
}

try {
  main();
} catch (err) {
  if (err instanceof ParseError) {
    console.error(`${P}解析失败（fail-closed）：${err.message}`);
    process.exit(2);
  }
  throw err;
}
