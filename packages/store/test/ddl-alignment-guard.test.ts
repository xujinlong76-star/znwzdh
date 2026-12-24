/**
 * 双后端 DDL 对齐守卫（深度研究 P1-3，2026-12-03）。
 *
 * 防的是哪类静默错误：SQLite / PostgreSQL 两份手写 DDL（driver.ts 的
 * DDL_SQLITE / DDL_PG）靠人肉保持对齐，漂移时不报错、只在另一方言部署时爆
 * （migrate-dialect.test.ts 头注释记录过「PG 拿到 SQLite DDL」的静默 bug 类）。
 * 本守卫把对齐变成 CI 可拦截的断言：
 *   1. 两份 DDL 的表集合一致（方言特有表走显式 allowlist 并写明理由）；
 *   2. 每张共享表的列集合一致，且列的归一化类型 / NOT NULL / 主键 / 唯一 /
 *      默认值 / REFERENCES 目标一致（方言类型映射见 normalizeType）；
 *   3. 索引集合一致（PG trigram 等方言特有索引走 allowlist）；
 *   4. COLUMN_ALTERS 每条登记必须双写 sqlite/pg 定义且表真实存在；
 *   5. scripts/ 里对真实库建表的表必须在双 DDL（或 migrate 建表）中有登记，
 *      脚本独有建表走 allowlist —— category_remaps 原仅 taxonomy-migrate
 *      脚本建表、双 DDL 缺失（#299 补表前状态）正是这类漂移的真实旧错；
 *   6. DDL 列 → COLUMN_ALTERS 登记方向（2026-12-24，92 线规格）：当前 DDL 有、
 *      未登记、又不在基座列清单快照（ddl-baseline-columns.ts）与豁免登记里的列
 *      即红 —— 往双 DDL 加列不登记时存量库永远缺列（title_en 等 12 列旧错），
 *      快照冻结后任何迟加列都不在清单内，效果等价于遍历提交历史判定迟加，
 *      但不依赖 git 历史。范围边界：一期只覆盖 driver.ts 双 DDL 的列，
 *      migrate.ts/migrations 内建表（约 20 表）的列迟加史未覆盖（二期另单）。
 *      落地顺序：本守卫与 12 列登记同批或排其后合并，禁止先于登记单独合入
 *      main 挂红（当前未登记态恰红 12 列为 R7 先红证据）。
 *
 * R7 证伪：文末 replay 用例把真实旧错状态喂给同一套 checker ——
 * category_remaps 无豁免时必须报 script-table 缺口、PG 侧删表/删列必须报
 * 对齐缺口。allowlist 卫生断言保证豁免条目过期（表已补进 DDL）时变红，
 * 逼迫在变基合入时清理登记，豁免只能缩不能悄悄膨胀。
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DDL } from "../src/driver.ts";
import { COLUMN_ALTERS, type ColumnAlter } from "../src/migrate.ts";
import { BASELINE_COLUMNS } from "./ddl-baseline-columns.ts";

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));

/* ------------------------------------------------------------------ */
/* 解析工具                                                            */
/* ------------------------------------------------------------------ */

function stripComments(sql: string): string {
  return sql.replace(/--[^\n]*/g, "");
}

function balancedBody(sql: string, openIdx: number): { body: string; end: number } {
  let depth = 0;
  for (let i = openIdx; i < sql.length; i++) {
    if (sql[i] === "(") depth++;
    else if (sql[i] === ")") {
      depth--;
      if (depth === 0) return { body: sql.slice(openIdx + 1, i), end: i };
    }
  }
  throw new Error("unbalanced parentheses in DDL");
}

function splitTopLevel(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of body) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      parts.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}

export interface ColumnSig {
  type: string;
  notNull: boolean;
  primaryKey: boolean;
  unique: boolean;
  defaultValue: string | null;
  references: string | null;
}

/** 方言类型归一化：只合并语义等价的存储类型对，其余差异如实暴露。 */
function normalizeType(raw: string): string {
  const t = raw.toUpperCase();
  if (/^(BIGINT|INTEGER|BIGSERIAL|SERIAL|INT)\b/.test(t)) return "INT";
  if (/^DOUBLE PRECISION\b/.test(t)) return "REAL";
  if (/^BYTEA\b/.test(t)) return "BLOB";
  if (/^BOOLEAN\b/.test(t)) return "INT"; // SQLite 以 0/1 INTEGER 存布尔
  return t.split(/\s+/)[0];
}

function parseColumnSig(rest: string): ColumnSig {
  const typeMatch = rest.match(/^(DOUBLE PRECISION|[A-Z]+(?:\(\d+\))?)/i);
  const def = rest.match(/\bDEFAULT\s+('[^']*'|\([^)]*\)|\S+)/i);
  // 布尔默认值方言等价：SQLite 1/0 ↔ PG TRUE/FALSE，归一化后比较。
  const defaultValue = def
    ? def[1].replace(/\s+/g, "").replace(/^TRUE$/i, "1").replace(/^FALSE$/i, "0")
    : null;
  const ref = rest.match(/\bREFERENCES\s+"?(\w+)"?\s*\(\s*(\w+)\s*\)(?:\s+ON DELETE\s+(\w+))?/i);
  return {
    type: normalizeType(typeMatch ? typeMatch[1] : ""),
    notNull: /\bNOT NULL\b/i.test(rest),
    primaryKey: /\bPRIMARY KEY\b/i.test(rest),
    unique: /\bUNIQUE\b/i.test(rest),
    defaultValue,
    references: ref ? `${ref[1]}(${ref[2]})${ref[3] ? ` ON DELETE ${ref[3].toUpperCase()}` : ""}` : null,
  };
}

export interface ParsedDdl {
  tables: Map<string, Map<string, ColumnSig>>;
  indexes: Map<string, { unique: boolean; table: string; cols: string; using: string }>;
}

export function parseDdl(sql: string): ParsedDdl {
  const clean = stripComments(sql);
  const tables = new Map<string, Map<string, ColumnSig>>();
  for (const m of clean.matchAll(/CREATE TABLE IF NOT EXISTS\s+"?(\w+)"?\s*\(/g)) {
    const openIdx = m.index + m[0].length - 1;
    const { body } = balancedBody(clean, openIdx);
    const cols = new Map<string, ColumnSig>();
    for (const part of splitTopLevel(body)) {
      const cm = part.trim().match(/^"?(\w+)"?\s+(.+)$/s);
      if (!cm) continue;
      if (/^(PRIMARY|FOREIGN|UNIQUE|CHECK|CONSTRAINT)$/i.test(cm[1])) continue;
      cols.set(cm[1], parseColumnSig(cm[2]));
    }
    tables.set(m[1], cols);
  }
  const indexes = new Map<string, { unique: boolean; table: string; cols: string; using: string }>();
  for (const m of clean.matchAll(/CREATE (UNIQUE )?INDEX IF NOT EXISTS\s+(\w+)\s+ON\s+"?(\w+)"?\s*(USING\s+(\w+)\s*)?\(/g)) {
    const openIdx = m.index + m[0].length - 1;
    const { body } = balancedBody(clean, openIdx);
    indexes.set(m[2], {
      unique: Boolean(m[1]),
      table: m[3],
      cols: body.replace(/\s+/g, "").toLowerCase(),
      using: (m[5] ?? "btree").toLowerCase(),
    });
  }
  return { tables, indexes };
}

/** migrate.ts 里建表（含 ${userTable} 变量版 better-auth user 表）。 */
function migrateCreatedTables(): Set<string> {
  const src = readFileSync(`${REPO_ROOT}packages/store/src/migrate.ts`, "utf8");
  const names = new Set<string>();
  for (const m of src.matchAll(/CREATE TABLE IF NOT EXISTS\s+"?(\w+)"?/g)) names.add(m[1]);
  if (/CREATE TABLE IF NOT EXISTS\s+\$\{userTable\}/.test(src)) names.add("user");
  return names;
}

/** scripts/*.mjs（非测试）里对真实库的建表。 */
function scriptCreatedTables(): Map<string, string> {
  const out = new Map<string, string>();
  for (const file of readdirSync(`${REPO_ROOT}scripts`)) {
    if (!file.endsWith(".mjs")) continue;
    const src = readFileSync(`${REPO_ROOT}scripts/${file}`, "utf8");
    for (const m of src.matchAll(/CREATE TABLE IF NOT EXISTS\s+"?(\w+)"?/g)) {
      out.set(m[1], `scripts/${file}`);
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 豁免登记（每条必须写明理由；过期条目由卫生断言逼清理）                */
/* ------------------------------------------------------------------ */

interface AllowEntry {
  reason: string;
}

/** 仅一侧 DDL 有的表。当前为空：双 DDL 表集合完全一致（含 PG 引号版 "user"）。 */
const TABLE_ALLOWLIST: Record<string, AllowEntry & { presentIn: "sqlite" | "pg" }> = {};

/** 列签名差异豁免，键为 `表.列`。 */
const COLUMN_ALLOWLIST: Record<string, AllowEntry> = {
  "user.created_at": {
    reason: "better-auth 官方字段：PG TIMESTAMP / SQLite INTEGER epoch 毫秒，better-auth adapter 双写（migrateBetterAuthTables 同口径）",
  },
  "user.updated_at": {
    reason: "better-auth 官方字段：PG TIMESTAMP / SQLite INTEGER epoch 毫秒，better-auth adapter 双写",
  },
  "session.expires_at": {
    reason: "better-auth 官方字段：PG TIMESTAMP / SQLite INTEGER epoch 毫秒，better-auth adapter 双写",
  },
  "session.created_at": {
    reason: "better-auth 官方字段：PG TIMESTAMP / SQLite INTEGER epoch 毫秒，better-auth adapter 双写",
  },
  "session.updated_at": {
    reason: "better-auth 官方字段：PG TIMESTAMP / SQLite INTEGER epoch 毫秒，better-auth adapter 双写",
  },
  "session.issued_at": {
    reason: "P2 段二治理扩展列：PG TIMESTAMP / SQLite INTEGER epoch 毫秒，与 session 其余时间列同口径",
  },
  "account.access_token_expires_at": {
    reason: "better-auth 官方字段：PG TIMESTAMP / SQLite INTEGER epoch 毫秒，better-auth adapter 双写",
  },
  "account.refresh_token_expires_at": {
    reason: "better-auth 官方字段：PG TIMESTAMP / SQLite INTEGER epoch 毫秒，better-auth adapter 双写",
  },
  "account.created_at": {
    reason: "better-auth 官方字段：PG TIMESTAMP / SQLite INTEGER epoch 毫秒，better-auth adapter 双写",
  },
  "account.updated_at": {
    reason: "better-auth 官方字段：PG TIMESTAMP / SQLite INTEGER epoch 毫秒，better-auth adapter 双写",
  },
  "verification.expires_at": {
    reason: "better-auth 官方字段：PG TIMESTAMP / SQLite INTEGER epoch 毫秒，better-auth adapter 双写",
  },
  "verification.created_at": {
    reason: "better-auth 官方字段：PG TIMESTAMP / SQLite INTEGER epoch 毫秒，better-auth adapter 双写",
  },
  "verification.updated_at": {
    reason: "better-auth 官方字段：PG TIMESTAMP / SQLite INTEGER epoch 毫秒，better-auth adapter 双写",
  },
};

/** 仅一侧有的索引（PG trigram 全文检索为方言特有能力）。 */
const INDEX_ALLOWLIST: Record<string, AllowEntry & { presentIn: "sqlite" | "pg" }> = {
};

/**
 * 脚本独有建表豁免：表只在 scripts/ 建、双 DDL 与 migrate 均无。
 * 条目在表补进 DDL 后即过期，卫生断言会变红逼清理。
 */
const SCRIPT_TABLE_ALLOWLIST: Record<string, AllowEntry> = {
  // category_remaps 已随 #299 合入进入双 DDL，豁免登记已按卫生断言删除（2026-12-06）。
};

/* ------------------------------------------------------------------ */
/* checker（纯函数，replay 用例喂变异输入证伪）                          */
/* ------------------------------------------------------------------ */

export interface AlignmentInput {
  sqlite: ParsedDdl;
  pg: ParsedDdl;
  migrateTables: Set<string>;
  scriptTables: Map<string, string>;
  tableAllowlist: typeof TABLE_ALLOWLIST;
  columnAllowlist: typeof COLUMN_ALLOWLIST;
  indexAllowlist: typeof INDEX_ALLOWLIST;
  scriptTableAllowlist: typeof SCRIPT_TABLE_ALLOWLIST;
}

export function findAlignmentProblems(input: AlignmentInput): string[] {
  const problems: string[] = [];
  const { sqlite, pg } = input;

  for (const t of sqlite.tables.keys()) {
    if (!pg.tables.has(t) && input.tableAllowlist[t]?.presentIn !== "sqlite") {
      problems.push(`表 ${t} 仅在 DDL_SQLITE，未登记豁免`);
    }
  }
  for (const t of pg.tables.keys()) {
    if (!sqlite.tables.has(t) && input.tableAllowlist[t]?.presentIn !== "pg") {
      problems.push(`表 ${t} 仅在 DDL_PG，未登记豁免`);
    }
  }
  for (const [t, entry] of Object.entries(input.tableAllowlist)) {
    if (!entry.reason.trim()) problems.push(`表豁免 ${t} 缺理由`);
    const inSqlite = sqlite.tables.has(t);
    const inPg = pg.tables.has(t);
    if (inSqlite && inPg) problems.push(`表豁免 ${t} 已过期：双 DDL 均有此表，应删除登记`);
    if (!inSqlite && !inPg) problems.push(`表豁免 ${t} 已过期：双 DDL 均无此表，应删除登记`);
  }

  for (const [t, cols] of sqlite.tables) {
    const pgCols = pg.tables.get(t);
    if (!pgCols) continue;
    for (const [c, sig] of cols) {
      const other = pgCols.get(c);
      if (!other) {
        if (!input.columnAllowlist[`${t}.${c}`]) problems.push(`列 ${t}.${c} 仅在 DDL_SQLITE，未登记豁免`);
        continue;
      }
      if (JSON.stringify(sig) !== JSON.stringify(other) && !input.columnAllowlist[`${t}.${c}`]) {
        problems.push(`列 ${t}.${c} 双 DDL 签名不一致：sqlite=${JSON.stringify(sig)} pg=${JSON.stringify(other)}`);
      }
    }
    for (const c of pgCols.keys()) {
      if (!cols.has(c) && !input.columnAllowlist[`${t}.${c}`]) {
        problems.push(`列 ${t}.${c} 仅在 DDL_PG，未登记豁免`);
      }
    }
  }
  for (const [key, entry] of Object.entries(input.columnAllowlist)) {
    if (!entry.reason.trim()) problems.push(`列豁免 ${key} 缺理由`);
    const [t, c] = key.split(".");
    const a = sqlite.tables.get(t)?.get(c);
    const b = pg.tables.get(t)?.get(c);
    if (!a || !b) problems.push(`列豁免 ${key} 已过期：列已不存在于双 DDL，应删除登记`);
    else if (JSON.stringify(a) === JSON.stringify(b)) problems.push(`列豁免 ${key} 已过期：双 DDL 签名已一致，应删除登记`);
  }

  for (const [name, idx] of sqlite.indexes) {
    const other = pg.indexes.get(name);
    if (!other) {
      if (input.indexAllowlist[name]?.presentIn !== "sqlite") problems.push(`索引 ${name} 仅在 DDL_SQLITE，未登记豁免`);
    } else if (JSON.stringify(idx) !== JSON.stringify(other)) {
      problems.push(`索引 ${name} 双 DDL 定义不一致：sqlite=${JSON.stringify(idx)} pg=${JSON.stringify(other)}`);
    }
  }
  for (const name of pg.indexes.keys()) {
    if (!sqlite.indexes.has(name) && input.indexAllowlist[name]?.presentIn !== "pg") {
      problems.push(`索引 ${name} 仅在 DDL_PG，未登记豁免`);
    }
  }
  for (const [name, entry] of Object.entries(input.indexAllowlist)) {
    if (!entry.reason.trim()) problems.push(`索引豁免 ${name} 缺理由`);
    if (sqlite.indexes.has(name) && pg.indexes.has(name)) problems.push(`索引豁免 ${name} 已过期：双 DDL 均有，应删除登记`);
    if (!sqlite.indexes.has(name) && !pg.indexes.has(name)) problems.push(`索引豁免 ${name} 已过期：双 DDL 均无，应删除登记`);
  }

  const effective = new Set<string>([...sqlite.tables.keys(), ...pg.tables.keys(), ...input.migrateTables]);
  for (const [t, where] of input.scriptTables) {
    if (!effective.has(t) && !input.scriptTableAllowlist[t]) {
      problems.push(`脚本建表 ${t}（${where}）未在双 DDL / migrate 登记，且无豁免`);
    }
  }
  for (const [t, entry] of Object.entries(input.scriptTableAllowlist)) {
    if (!entry.reason.trim()) problems.push(`脚本表豁免 ${t} 缺理由`);
    if (effective.has(t)) problems.push(`脚本表豁免 ${t} 已过期：表已进入 DDL/migrate，应删除登记`);
    if (!input.scriptTables.has(t)) problems.push(`脚本表豁免 ${t} 已过期：脚本已不再建此表，应删除登记`);
  }

  return problems;
}

/**
 * 基座清单冻结后新增列的豁免：每条必须写明为何存量库不需要 ALTER 补列
 * （典型：整表新建的列由 CREATE TABLE IF NOT EXISTS 整表补齐、better-auth 上游列）。
 * 不许往 BASELINE_COLUMNS 里加条目（生成物只缩不增），豁免走这里并在 PR 里自证；
 * 卫生判据同 allowlist：缺理由 / 已登记 / 列不在 DDL / 与基座清单重复均变红。
 */
const POST_BASELINE_EXEMPTIONS: Record<string, AllowEntry> = {
  // "表.列": { reason: "整表新建于 <PR/日期>，存量库由 CREATE TABLE IF NOT EXISTS 整表补齐" },
};

export interface UnregisteredColumnInput {
  sqlite: ParsedDdl;
  pg: ParsedDdl;
  alters: readonly ColumnAlter[];
  baseline: Record<string, readonly string[]>;
  exemptions: Record<string, AllowEntry>;
}

/**
 * DDL 列 → 登记方向判据（92 线规格三类 + 附带）：
 * A 迟加列：DDL 有、未登记、不在基座清单与豁免 → 红并点名给修法；
 * B 基座列：清单内放行，清单卫生（已登记/不在 DDL/重复/未排序）变红逼清理；
 * C 启动显式读列不许进清单 —— 一期以清单生成时排除已知 12 列落实（见
 *   ddl-baseline-columns.ts 头注释），二期静态扫描另单；
 * 附带：登记类型对账（列在 DDL 中时登记定义归一化须与 DDL 签名一致）、
 *   登记 NOT NULL 必须带 DEFAULT（否则 ALTER 在非空表上直接失败）、重复登记。
 */
export function findUnregisteredColumnProblems(input: UnregisteredColumnInput): string[] {
  const problems: string[] = [];
  const registered = new Set<string>();
  for (const alter of input.alters) {
    const key = `${alter.table}.${alter.column}`;
    if (registered.has(key)) problems.push(`COLUMN_ALTERS 重复登记 ${key}`);
    registered.add(key);
    for (const [dialect, parsed, def] of [
      ["sqlite", input.sqlite, alter.sqlite],
      ["pg", input.pg, alter.pg],
    ] as const) {
      const sig = parseColumnSig(def);
      if (sig.notNull && sig.defaultValue === null) {
        problems.push(`登记 ${key}（${dialect}）NOT NULL 无 DEFAULT，ALTER 补列在非空表上会失败：${def}`);
      }
      const ddlSig = parsed.tables.get(alter.table)?.get(alter.column);
      if (ddlSig && (sig.type !== ddlSig.type || sig.notNull !== ddlSig.notNull || sig.defaultValue !== ddlSig.defaultValue)) {
        problems.push(
          `登记 ${key}（${dialect}）定义与 DDL 签名不一致：登记=${def}，DDL 类型=${ddlSig.type} notNull=${ddlSig.notNull} default=${ddlSig.defaultValue}`,
        );
      }
    }
  }

  const baselineKeys = new Set<string>();
  const baselineTables = Object.keys(input.baseline);
  if (JSON.stringify(baselineTables) !== JSON.stringify([...baselineTables].sort())) {
    problems.push("基座清单表名未字典序排序");
  }
  for (const [t, cols] of Object.entries(input.baseline)) {
    if (JSON.stringify(cols) !== JSON.stringify([...cols].sort())) {
      problems.push(`基座清单 ${t} 列名未字典序排序`);
    }
    for (const c of cols) {
      const key = `${t}.${c}`;
      if (baselineKeys.has(key)) problems.push(`基座清单重复条目 ${key}`);
      baselineKeys.add(key);
      if (registered.has(key)) problems.push(`基座清单条目 ${key} 已过期：已登记 COLUMN_ALTERS，应删除清单条目`);
      if (!input.sqlite.tables.get(t)?.has(c)) problems.push(`基座清单条目 ${key} 已过期：列不在当前 DDL，应删除清单条目`);
    }
  }

  for (const [key, entry] of Object.entries(input.exemptions)) {
    if (!entry.reason.trim()) problems.push(`列豁免 ${key} 缺理由`);
    const [t, c] = key.split(".");
    if (registered.has(key)) problems.push(`列豁免 ${key} 已过期：已登记 COLUMN_ALTERS，应删除豁免`);
    if (!input.sqlite.tables.get(t)?.has(c)) problems.push(`列豁免 ${key} 已过期：列不在当前 DDL，应删除豁免`);
    if (baselineKeys.has(key)) problems.push(`列豁免 ${key} 与基座清单重复，应只保留一处`);
  }

  for (const [t, cols] of input.sqlite.tables) {
    for (const c of cols.keys()) {
      const key = `${t}.${c}`;
      if (!registered.has(key) && !baselineKeys.has(key) && !input.exemptions[key]) {
        problems.push(
          `列 ${key} 未登记 COLUMN_ALTERS 且不在基座清单/豁免：存量库将缺列，请在 migrate.ts COLUMN_ALTERS 登记双写定义，或按 POST_BASELINE_EXEMPTIONS 格式登记豁免并写明理由`,
        );
      }
    }
  }

  return problems;
}

function realUnregisteredInput(): UnregisteredColumnInput {
  return {
    sqlite: parseDdl(DDL.sqlite),
    pg: parseDdl(DDL.pg),
    alters: COLUMN_ALTERS,
    baseline: BASELINE_COLUMNS,
    exemptions: POST_BASELINE_EXEMPTIONS,
  };
}

function realInput(): AlignmentInput {
  return {
    sqlite: parseDdl(DDL.sqlite),
    pg: parseDdl(DDL.pg),
    migrateTables: migrateCreatedTables(),
    scriptTables: scriptCreatedTables(),
    tableAllowlist: TABLE_ALLOWLIST,
    columnAllowlist: COLUMN_ALLOWLIST,
    indexAllowlist: INDEX_ALLOWLIST,
    scriptTableAllowlist: SCRIPT_TABLE_ALLOWLIST,
  };
}

/* ------------------------------------------------------------------ */
/* 断言                                                                */
/* ------------------------------------------------------------------ */

describe("双后端 DDL 对齐守卫", () => {
  it("双 DDL 表/列/索引对齐，脚本建表均有登记", () => {
    expect(findAlignmentProblems(realInput())).toEqual([]);
  });

  it("COLUMN_ALTERS 每条双写方言定义且表真实存在", () => {
    const input = realInput();
    const effective = new Set<string>([...input.sqlite.tables.keys(), ...input.pg.tables.keys(), ...input.migrateTables]);
    const problems: string[] = [];
    for (const alter of COLUMN_ALTERS) {
      if (!alter.sqlite.trim() || !alter.pg.trim()) problems.push(`${alter.table}.${alter.column} 方言定义缺失`);
      if (!effective.has(alter.table)) problems.push(`${alter.table}.${alter.column} 的表不存在于双 DDL/migrate`);
    }
    expect(problems).toEqual([]);
  });

  it("R7 replay：category_remaps 无豁免时必须报脚本建表缺口（#299 补表前真实旧错）", () => {
    const input = realInput();
    // #299 合入后 category_remaps 已在双 DDL 里：replay 须同时把双 DDL 回退到补表前
    // （摘掉该表），才复现「脚本建表而 DDL 无登记」的旧错。
    const sqliteTables = new Map(input.sqlite.tables);
    sqliteTables.delete("category_remaps");
    const pgTables = new Map(input.pg.tables);
    pgTables.delete("category_remaps");
    const problems = findAlignmentProblems({
      ...input,
      scriptTableAllowlist: {},
      sqlite: { ...input.sqlite, tables: sqliteTables },
      pg: { ...input.pg, tables: pgTables },
    });
    expect(problems.some((p) => p.includes("category_remaps"))).toBe(true);
  });

  it("R7 replay：PG 侧删一张表必须报对齐缺口", () => {
    const input = realInput();
    const pgTables = new Map(input.pg.tables);
    pgTables.delete("sites");
    const problems = findAlignmentProblems({ ...input, pg: { ...input.pg, tables: pgTables } });
    expect(problems.some((p) => p.includes("表 sites 仅在 DDL_SQLITE"))).toBe(true);
  });

  it("R7 replay：PG 侧删一列必须报列缺口，改列类型必须报签名不一致", () => {
    const input = realInput();
    const pgTables = new Map(input.pg.tables);
    const sites = new Map(pgTables.get("sites"));
    sites.delete("url");
    pgTables.set("sites", sites);
    const missing = findAlignmentProblems({ ...input, pg: { ...input.pg, tables: pgTables } });
    expect(missing.some((p) => p.includes("列 sites.url 仅在 DDL_SQLITE"))).toBe(true);

    const pgTables2 = new Map(input.pg.tables);
    const sites2 = new Map(pgTables2.get("sites"));
    sites2.set("url", { ...sites2.get("url")!, type: "INT" });
    pgTables2.set("sites", sites2);
    const drifted = findAlignmentProblems({ ...input, pg: { ...input.pg, tables: pgTables2 } });
    expect(drifted.some((p) => p.includes("列 sites.url 双 DDL 签名不一致"))).toBe(true);
  });

  it("DDL 列均已登记 COLUMN_ALTERS 或在基座清单/豁免内（迟加列守卫）", () => {
    expect(findUnregisteredColumnProblems(realUnregisteredInput())).toEqual([]);
  });

  it("R7 replay：摘掉一条真实登记必须报该列未登记", () => {
    const input = realUnregisteredInput();
    const alters = input.alters.filter((a) => !(a.table === "sites" && a.column === "slug"));
    const problems = findUnregisteredColumnProblems({ ...input, alters });
    expect(problems.some((p) => p.includes("列 sites.slug 未登记 COLUMN_ALTERS"))).toBe(true);
  });

  it("R7 replay：往 DDL 注入一列假新列必须报红", () => {
    const input = realUnregisteredInput();
    const tables = new Map(input.sqlite.tables);
    const sites = new Map(tables.get("sites"));
    sites.set("fake_late_column", { type: "TEXT", notNull: false, primaryKey: false, unique: false, defaultValue: null, references: null });
    tables.set("sites", sites);
    const problems = findUnregisteredColumnProblems({ ...input, sqlite: { ...input.sqlite, tables } });
    expect(problems.some((p) => p.includes("列 sites.fake_late_column 未登记 COLUMN_ALTERS"))).toBe(true);
  });

  it("R7 replay：基座清单塞一条已登记列必须报过期", () => {
    const input = realUnregisteredInput();
    const baseline = { ...input.baseline, sites: [...(input.baseline.sites ?? []), "slug"].sort() };
    const problems = findUnregisteredColumnProblems({ ...input, baseline });
    expect(problems.some((p) => p.includes("基座清单条目 sites.slug 已过期"))).toBe(true);
  });

  it("R7 replay：豁免缺理由必须报红", () => {
    const input = realUnregisteredInput();
    const problems = findUnregisteredColumnProblems({
      ...input,
      exemptions: { "sites.url": { reason: "" } },
    });
    expect(problems.some((p) => p.includes("列豁免 sites.url 缺理由"))).toBe(true);
  });

  it("R7 replay：登记类型与 DDL 不一致、NOT NULL 无默认、重复登记必须报红", () => {
    const input = realUnregisteredInput();
    const wrongType = input.alters.map((a) =>
      a.table === "sites" && a.column === "slug" ? { ...a, sqlite: "INTEGER" } : a,
    );
    expect(
      findUnregisteredColumnProblems({ ...input, alters: wrongType })
        .some((p) => p.includes("登记 sites.slug（sqlite）定义与 DDL 签名不一致")),
    ).toBe(true);

    const noDefault = [...input.alters, { table: "sites", column: "url", sqlite: "TEXT NOT NULL", pg: "TEXT NOT NULL" }];
    const problems = findUnregisteredColumnProblems({ ...input, alters: noDefault });
    expect(problems.some((p) => p.includes("登记 sites.url（sqlite）NOT NULL 无 DEFAULT"))).toBe(true);

    const dup = [...input.alters, input.alters[0]];
    expect(
      findUnregisteredColumnProblems({ ...input, alters: dup })
        .some((p) => p.includes("COLUMN_ALTERS 重复登记")),
    ).toBe(true);
  });
});
