// 自 repository.ts 抽出（file-line-ratchet 止增殖）：better-auth Drizzle 句柄类型与编译期守卫，行为不变。
// ADR-0012 P2 段二：访问器接口层用 drizzle 双驱动精确实例类型（type-only，零运行时依赖）。
// 不用 any：apps 侧 drizzleAdapter 接线要靠这里做编译期静态保护。
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { betterAuthSchema } from "./schema.ts";

/**
 * better-auth drizzleAdapter 接线所需的既有 Drizzle 实例句柄（ADR-0012 P2 段二）。
 *
 * `orm` 用 drizzle 双驱动真实实例类型的联合（带 betterAuthSchema 作 TSchema），
 * **不是 any**：apps 侧接线时表名/列名/provider 写错可在编译期报错。
 * 运行时实例由 driver.ts 的 `drizzle(raw)` / `drizzle(pool)` 构造（未传 schema 参数），
 * 但 drizzle 的 schema 仅参与类型推导与关系查询，表定义本身来自 schema.ts 的表对象，
 * 故此处把 TSchema 精确化为 betterAuthSchema 不影响适配器实际读写。
 */
export type BetterAuthDrizzleOrm =
  | BetterSQLite3Database<typeof betterAuthSchema>
  | NodePgDatabase<typeof betterAuthSchema>;

export interface BetterAuthOrmHandle {
  /** driver.ts 每次开库构造的 Drizzle 实例（与 Db.orm 同一引用，精确类型） */
  readonly orm: BetterAuthDrizzleOrm;
  /** 仓库方言：'sqlite' | 'pg' */
  readonly dialect: string;
  /** better-auth drizzleAdapter 的 provider 口径：'sqlite' | 'postgres' */
  readonly provider: "sqlite" | "postgres";
}

/**
 * 编译期守卫：直接钉住接口字段 `BetterAuthOrmHandle["orm"]` 非 any。
 * 一旦有人把 orm 字段改回 any（或被 any 污染），`IsAny<any>` → true，
 * `_AssertOrmNotAny` → never，下面赋值立即类型错误 → typecheck 门禁 exit 1。
 * 放在 src 目录下（store tsconfig 的 include 覆盖 src 全部 ts），根 typecheck 一定扫描到。
 */
type IsAny<T> = 0 extends (1 & T) ? true : false;
type _AssertOrmNotAny = IsAny<BetterAuthOrmHandle["orm"]> extends false ? true : never;
const _ormTypeGuard: _AssertOrmNotAny = true;
void _ormTypeGuard;

