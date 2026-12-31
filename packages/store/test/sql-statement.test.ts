import { describe, expect, it } from "vitest";
import { isWriteStatement } from "../src/sql-statement.ts";

describe("isWriteStatement 语句分类（保守判定：宁慢勿丢）", () => {
  it("WITH 开头的写语句判写（claimNextJob 形态）", () => {
    expect(
      isWriteStatement(
        "WITH next AS (SELECT id FROM jobs FOR UPDATE SKIP LOCKED) UPDATE jobs SET status='running' RETURNING jobs.*",
      ),
    ).toBe(true);
    expect(isWriteStatement("WITH t AS (SELECT 1) DELETE FROM x")).toBe(true);
  });

  it("WITH 开头的读语句也保守判写（首关键字判不出主语句）", () => {
    expect(isWriteStatement("WITH t AS (SELECT 1) SELECT * FROM t")).toBe(true);
  });

  it("EXPLAIN ANALYZE 判写，普通 EXPLAIN 判读", () => {
    expect(isWriteStatement("EXPLAIN ANALYZE UPDATE t SET x=1")).toBe(true);
    expect(isWriteStatement("EXPLAIN (ANALYZE, BUFFERS) DELETE FROM t")).toBe(true);
    expect(isWriteStatement("EXPLAIN SELECT 1")).toBe(false);
    expect(isWriteStatement("EXPLAIN (COSTS OFF) SELECT 1")).toBe(false);
  });

  it("已知读/写首关键字不变", () => {
    expect(isWriteStatement("SELECT 1")).toBe(false);
    expect(isWriteStatement("VALUES (1)")).toBe(false);
    expect(isWriteStatement("  insert into t values(1)")).toBe(true);
    expect(isWriteStatement("UPDATE t SET x=1")).toBe(true);
  });
});
