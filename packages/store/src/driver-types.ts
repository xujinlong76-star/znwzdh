/** 数据库驱动核心接口类型（自 driver.ts 拆分，行数棘轮治理）。 */
export type Dialect = "sqlite" | "pg" | "libsql";

export type DbRow = Record<string, unknown>;

export type DbOrm =
  | import("drizzle-orm/better-sqlite3").BetterSQLite3Database
  | import("drizzle-orm/node-postgres").NodePgDatabase;

export interface SqliteRunner {
  exec(sql: string): unknown;
  prepare(sql: string): {
    run(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    get(...params: unknown[]): unknown;
  };
  readonly inTransaction?: boolean;
  close(): void;
}

export interface PgRunner {
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[]; rowCount: number | null }>;
  end(): Promise<void>;
  connect?(): Promise<{
    query(sql: string, params?: unknown[]): Promise<{ rows: unknown[]; rowCount: number | null }>;
    release(): void;
  }>;
}

export interface Db {
  readonly dialect: Dialect;
  readonly orm: DbOrm;
  readonly sqlite?: SqliteRunner;
  readonly pg?: PgRunner;
  close(): Promise<void>;
}
