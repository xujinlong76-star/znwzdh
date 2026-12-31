import { describe, expect, it } from "vitest";
import { buildJobs, parseArgs, resolvePaths } from "./export-audit-jobs-rollback.mjs";

/**
 * export-audit-jobs-rollback 守卫：--db/--out 缺值不得静默回落 env/默认路径
 * 覆盖写默认队列文件（写错目标假成功）；payload 不合法的未终态任务不得被
 * 静默跳过导出残缺队列（回滚丢任务）。
 */

const argv = (...rest) => ["node", "scripts/export-audit-jobs-rollback.mjs", ...rest];

describe("parseArgs --db/--out 缺值 fail-closed", () => {
  it("--db/--out 为末尾参数（缺值）抛错", () => {
    expect(() => parseArgs(argv("--db"))).toThrow(/--db 缺少路径值/);
    expect(() => parseArgs(argv("--out"))).toThrow(/--out 缺少路径值/);
  });

  it("空串/纯空白（变量未展开）抛错", () => {
    expect(() => parseArgs(argv("--db", ""))).toThrow(/--db 缺少路径值/);
    expect(() => parseArgs(argv("--out", "   "))).toThrow(/--out 缺少路径值/);
  });

  it("后跟另一个参数抛错，不把 --out 当 db 路径吞掉", () => {
    expect(() => parseArgs(argv("--db", "--out", "/tmp/q.json"))).toThrow(/--db 缺少路径值/);
    expect(() => parseArgs(argv("--out", "--db", "/tmp/a.db"))).toThrow(/--out 缺少路径值/);
  });

  it("重复参数与未知参数抛错；正常解析不变", () => {
    expect(() => parseArgs(argv("--db", "/tmp/a.db", "--db", "/tmp/b.db"))).toThrow(/参数重复/);
    expect(() => parseArgs(argv("--bogus"))).toThrow(/未知参数/);
    expect(parseArgs(argv("--db", "/tmp/a.db", "--out", "/tmp/q.json"))).toEqual({
      db: "/tmp/a.db",
      out: "/tmp/q.json",
      help: false,
    });
  });
});

describe("resolvePaths 回落顺序", () => {
  it("显式 --db/--out 只用它们，不被 env 覆盖", () => {
    const p = resolvePaths(
      { db: "/tmp/a.db", out: "/tmp/q.json" },
      { NAVHUB_SQLITE_PATH: "/tmp/env.db", NAVHUB_AUDIT_QUEUE_PATH: "/tmp/env.json" },
      "/repo",
    );
    expect(p).toEqual({ dbPath: "/tmp/a.db", outPath: "/tmp/q.json" });
  });

  it("未给参数时 env 顺序不变（SQLITE_PATH 先于 DB_PATH）", () => {
    const p = resolvePaths(
      { db: null, out: null },
      { NAVHUB_SQLITE_PATH: "/tmp/s.db", NAVHUB_DB_PATH: "/tmp/d.db", NAVHUB_AUDIT_QUEUE_PATH: "/tmp/e.json" },
      "/repo",
    );
    expect(p).toEqual({ dbPath: "/tmp/s.db", outPath: "/tmp/e.json" });
  });
});

const goodRow = {
  id: "job-1",
  payload: JSON.stringify({ slug: "tap-a", urls: ["https://a.example"], attempt: 2 }),
  status: "running",
  error: null,
  created_at: 1000,
  updated_at: 2000,
  next_run_at: null,
};

describe("buildJobs 脏行 fail-closed", () => {
  it("正常行导出为 pending 且形态与旧队列一致", () => {
    expect(buildJobs([goodRow])).toEqual([
      {
        id: "job-1",
        slug: "tap-a",
        idempotencyKey: "",
        urls: ["https://a.example"],
        state: "pending",
        progress: { cursor: 0, total: 1, ok: 0, blocked: 0, suspicious: 0, broken: 0 },
        results: [null],
        createdAt: 1000,
        updatedAt: 2000,
        attempt: 2,
      },
    ]);
  });

  it("payload 不合法整批抛错，不静默跳过导出残缺队列", () => {
    expect(() => buildJobs([{ ...goodRow, payload: "{bad json" }])).toThrow(/payload 不合法/);
    expect(() => buildJobs([{ ...goodRow, payload: JSON.stringify({ slug: "x" }) }])).toThrow(/payload 不合法/);
    expect(() => buildJobs([goodRow, { ...goodRow, id: "job-2", payload: null }])).toThrow(/job-2/);
  });

  it("数值字段脏值不落 NaN/null，抛错", () => {
    expect(() => buildJobs([{ ...goodRow, created_at: "abc" }])).toThrow(/created_at 非有限数/);
    expect(() =>
      buildJobs([{ ...goodRow, payload: JSON.stringify({ slug: "x", urls: [], attempt: "many" }) }]),
    ).toThrow(/attempt 非有限数/);
  });
});
