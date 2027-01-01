/**
 * Keyset（游标）分页共享工具（M12）。
 *
 * 硬性约束（R20）：列名只允许下面白名单里的逐字常量，非法列名直接抛错。
 * 列名是拼进 SQL 的、不能走绑定参数；此前只靠「调用方只传字面量」的不成文
 * 约定，一旦后续调用方把请求参数（如 ?sort=）传进 KeysetKey.column 就是
 * SQL 注入。新增排序键时，先把列名登记进 KEYSET_COLUMN_ALLOWLIST，
 * 并确认它与 ORDER BY 的键逐项一致（含决胜键 id）。
 *
 * 为什么不用正则放行「看起来像列名」的字符串：`s.title) OR 1=1 --` 这类
 * 注入同样「看起来像列名」；白名单逐字比对是唯一不会漏的口径。
 * 表达式列（如 LOWER(COALESCE(s.title, ''))）也在白名单里逐字登记，
 * 不接受「同类表达式」泛化。
 *
 * 为什么不用 OFFSET：`LIMIT ? OFFSET ?` 必须先扫过并丢弃 offset 行——页越深越贵，
 * 且两页之间有写入时同一行会跨页重复或被跳过。Keyset 用上一页末行的排序键做
 * `WHERE (sort, id) > (?, ?)` 形式的谓词，定位直接走排序索引，与页深无关，
 * 写并发下也不会重读/漏读同一行。
 *
 * 游标格式：排序键值数组的 base64url(JSON)。不透明——调用方只负责原样回传，
 * 不解析、不构造。值只能是 string | number（排序键列在库里都是这两类；
 * 含 null / 长度不符 / 非法 base64 一律视为无效游标，由调用方回 400）。
 *
 * 谓词生成：对 n 个排序键做字典序展开（混合升/降序也适用）：
 *   (k1 op1 v1)
 *   OR (k1 = v1 AND k2 op2 v2)
 *   OR (k1 = v1 AND k2 = v2 AND k3 op3 v3) ...
 * 其中 ASC 用 `>`、DESC 用 `<`。调用方必须保证谓词里的键与 ORDER BY 的键
 * **逐项一致**（含决胜键 id），否则游标页边界会丢行或重行——各 listing 函数
 * 的注释里标了自己的键表。
 */
import type { Site } from "@navhub/core";
export type KeysetDirection = "ASC" | "DESC";

/** 全仓合法的 keyset 排序键（逐字登记；新增键须同步登记并配测试）。 */
export const KEYSET_COLUMN_ALLOWLIST: ReadonlySet<string> = new Set([
  "id",
  "sort",
  "title",
  "created_at",
  "updated_at",
  "confidence",
  "category_id",
  "s.popularity_score",
  "s.sort",
  "s.trend_score",
  "s.id",
  "f.created_at",
  "f.id",
  "LOWER(COALESCE(s.title, ''))",
]);

/** 非法列名直接抛错：调用方传错列名是编程错误，必须炸出来而不是静默查错数据。 */
export class InvalidKeysetColumnError extends Error {
  constructor(column: string) {
    super(`非法的 keyset 排序列：${column}（只允许 KEYSET_COLUMN_ALLOWLIST 登记的列）`);
    this.name = "InvalidKeysetColumnError";
  }
}

/** 校验一列 keyset 键：列名在白名单内且方向为 ASC/DESC，否则抛错。 */
export function assertKeysetKey(key: KeysetKey): void {
  if (!KEYSET_COLUMN_ALLOWLIST.has(key.column)) {
    throw new InvalidKeysetColumnError(key.column);
  }
  if (key.direction !== "ASC" && key.direction !== "DESC") {
    throw new InvalidKeysetColumnError(`${key.column}（方向非法：${String(key.direction)}）`);
  }
}

/**
 * 游标值在该位的合法类型域（与列的 PG 类型对齐）：
 * string=TEXT；float=DOUBLE PRECISION/REAL（有限数）；int32=INTEGER；
 * bigint=BIGINT 时间戳/自增 id（JS 安全整数）。逐位不符即无效游标（400），
 * 不让错类型绑定参数进 SQL——PG 会 22P02/22003 打成 500，SQLite 会静默错页。
 */
export type KeysetValueType = "string" | "float" | "int32" | "bigint";

export interface KeysetKey {
  /** 列或表达式（如 `LOWER(COALESCE(s.title, ''))`）；调用方保证它与 ORDER BY 同款。 */
  column: string;
  direction: KeysetDirection;
  valueType: KeysetValueType;
}

export type KeysetValue = string | number;

/** 游标无效时抛出的错误：路由层据此回 400（不要让它冒泡成 500）。 */
export class InvalidKeysetCursorError extends Error {
// 默认报错信息「分页游标无效」
  constructor(message = "分页游标无效") {
    super(message);
    this.name = "InvalidKeysetCursorError";
  }
}

const CURSOR_MAX_BYTES = 4096;

/** 把一行的排序键值编成不透明游标。 */
export function encodeKeysetCursor(values: ReadonlyArray<KeysetValue | null>): string {
  return Buffer.from(JSON.stringify(values), "utf8").toString("base64url");
}

/**
 * 解游标；无效（非字符串、超长、非法 base64、非数组、元素非 string/number、
 * 元素为 null）返回 null，不抛错——调用方决定是 400 还是忽略。
 */
export function decodeKeysetCursor(cursor: unknown): KeysetValue[] | null {
  if (typeof cursor !== "string" || cursor.length === 0 || cursor.length > CURSOR_MAX_BYTES) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return null;
  // JSON 的 1e999 解析为 Infinity，typeof 仍是 number——非有限数一律无效。
  if (parsed.some((v) => (typeof v !== "string" && typeof v !== "number") || (typeof v === "number" && !Number.isFinite(v)))) return null;
  return parsed as KeysetValue[];
}

/**
 * 按游标值生成 keyset 谓词；键数与值数不符返回 null（调用方按无效游标处理）。
 * 返回的 sql 不带前导 AND，调用方拼进 WHERE；params 按出现顺序绑定。
 *
 * 占位符：默认 `?`（走 repo.raw 时由 toPgSql 统一翻成 $n）；直接调
 * `pg.query` 的调用方传 `placeholderStart`（已占用的参数个数），谓词里用
 * `$n` 连续编号，params 顺序与编号一致。
 */
export function buildKeysetPredicate(
  keys: ReadonlyArray<KeysetKey>,
  values: ReadonlyArray<KeysetValue>,
  opts: { placeholderStart?: number } = {},
): { sql: string; params: unknown[] } | null {
  if (keys.length === 0 || keys.length !== values.length) return null;
  // R20：列名进 SQL 前先过白名单——非法列名直接抛错，不拼进 SQL。
  for (const key of keys) assertKeysetKey(key);
  let next = opts.placeholderStart ?? 0;
  const ph = (): string => (opts.placeholderStart === undefined ? "?" : `$${++next}`);
  const terms: string[] = [];
  const params: unknown[] = [];
  for (let i = 0; i < keys.length; i++) {
    const parts: string[] = [];
    for (let j = 0; j < i; j++) {
      parts.push(`${keys[j]!.column} = ${ph()}`);
      params.push(values[j]);
    }
    const op = keys[i]!.direction === "ASC" ? ">" : "<";
    parts.push(`${keys[i]!.column} ${op} ${ph()}`);
    params.push(values[i]);
    terms.push(`(${parts.join(" AND ")})`);
  }
  return { sql: `(${terms.join(" OR ")})`, params };
}

function valueMatchesType(value: KeysetValue, valueType: KeysetValueType): boolean {
  switch (valueType) {
    case "string":
      return typeof value === "string";
    case "float":
      return typeof value === "number" && Number.isFinite(value);
    case "int32":
      return typeof value === "number" && Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;
    case "bigint":
      return typeof value === "number" && Number.isSafeInteger(value);
  }
}

/**
 * 解析调用方传进来的 cursor 参数：缺省返回 undefined（走 OFFSET 老路）；
 * 传了但解不出、键数不对、或逐位类型/数值域不符，抛 InvalidKeysetCursorError。
 */
export function parseKeysetCursor(cursor: unknown, keys: ReadonlyArray<KeysetKey>): KeysetValue[] | undefined {
  if (cursor === undefined || cursor === null || cursor === "") return undefined;
  const values = decodeKeysetCursor(cursor);
  if (!values || values.length !== keys.length || values.some((v, i) => !valueMatchesType(v, keys[i]!.valueType))) {
    throw new InvalidKeysetCursorError();
  }
  return values;
}

/**
 * 站点列表排序键（M12 keyset）：必须与 listSites 的 ORDER BY 逐项一致
 * （popularity_score DESC, sort ASC, trend_score DESC, id ASC），含 id 决胜键。
 * 游标必须复现 ORDER BY 的全序，否则跨页会丢行；分片回退路径的 JS 归并
 * 同样按这四键排序（见 sites.ts ranked.sort 与游标定位）。
 *
 * 2026-12-01 方案 A：知名度压过手工序成为第一键（sort 只做决胜/兜底）。
 * weight 退出键表：它与 trend_score 同源（health.ts setTrendScores 双写），
 * 两键同排等于热度双计（01 机制报告 §1.3）。
 * 自 repository/sites.ts 抽出（文件行数棘轮），键与顺序逐字不变。
 */
export const SITE_KEYSET_KEYS: KeysetKey[] = [
  { column: "s.popularity_score", direction: "DESC", valueType: "float" },
  { column: "s.sort", direction: "ASC", valueType: "int32" },
  { column: "s.trend_score", direction: "DESC", valueType: "float" },
  { column: "s.id", direction: "ASC", valueType: "string" },
];

/** 取一行的 keyset 键值：路由层据此给末行编 nextCursor（见 encodeKeysetCursor）。 */
export function siteKeysetValues(site: Site): [number, number, number, string] { return [site.popularityScore ?? 0, site.sort, site.trendScore ?? 0, site.id]; }
