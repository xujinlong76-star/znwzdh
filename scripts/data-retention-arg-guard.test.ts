/**
 * `scripts/data-retention.mjs` 数值参数守卫。
 *
 * 这个脚本会**删数据**（--apply），参数脏值必须 fail-closed：
 *
 *   1. --events-days 等保留天数收到 abc/-5/NaN/Infinity/缺失时，
 *      此前静默回退默认天数——运维以为自定义保留期已生效，实际按默认删；
 *   2. --max-scan NaN/0.5 此前直达 retention 的 LIMIT 拼 SQL 直接崩，
 *      --batch/--max-days/--max-groups 同族；
 *   3. 合法值必须放行到开库阶段（用不存在的 --db 证明已过参数校验）。
 *
 * 全部用例都不带 --apply、不碰真实库：坏值在开库前退出，
 * 合法值指向不存在的 SQLite 文件，在开库处失败。
 */
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SCRIPT = resolve(process.cwd(), "scripts", "data-retention.mjs");
const MISSING_DB = join(process.cwd(), "scripts", "__no_such_retention_db__.db");

function run(args: string[]): { code: number; out: string } {
  const env = { ...process.env };
  delete env.NAVHUB_DATABASE_URL;
  delete env.NAVHUB_SQLITE_PATH;
  delete env.GIT_INDEX_FILE;
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  try {
    const out = execFileSync(process.execPath, [SCRIPT, ...args], {
      encoding: "utf8",
      stdio: "pipe",
      env,
    });
    return { code: 0, out };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return {
      code: typeof e.status === "number" ? e.status : 1,
      out: `${e.stdout ?? ""}${e.stderr ?? ""}`,
    };
  }
}

const DAY_FLAGS = ["--events-days", "--audit-days", "--search-days", "--archive-days"];
const INT_FLAGS = ["--batch", "--max-scan", "--max-days", "--max-groups"];
const BAD_VALUES = ["abc", "NaN", "Infinity", "-Infinity", "-5", "0", "", "30abc", "1e999"];

describe("保留天数脏值：fail-closed，不静默回退默认", () => {
  for (const flag of DAY_FLAGS) {
    it.each(BAD_VALUES)(`${flag} %s 退出 1 并点名参数`, (v) => {
      const { code, out } = run([flag, v, "--db", MISSING_DB]);
      expect(code).toBe(1);
      expect(out).toContain(flag);
      expect(out).toContain("需要正数");
    });

    it(`${flag} 缺失值退出 1`, () => {
      const { code, out } = run([flag]);
      expect(code).toBe(1);
      expect(out).toContain(flag);
    });
  }
});

describe("整数上限脏值：fail-closed，不进 LIMIT", () => {
  for (const flag of INT_FLAGS) {
    it.each([...BAD_VALUES, "0.5", "2.5"])(`${flag} %s 退出 1 并点名参数`, (v) => {
      const { code, out } = run([flag, v, "--db", MISSING_DB]);
      expect(code).toBe(1);
      expect(out).toContain(flag);
      expect(out).toContain("需要正整数");
    });
  }
});

describe("合法值放行到开库阶段", () => {
  it("保留天数/上限全合法时不在参数校验处退出", () => {
    const { code, out } = run([
      "--events-days", "90",
      "--audit-days", "365",
      "--batch", "500",
      "--max-scan", "10000",
      "--max-days", "7",
      "--max-groups", "100",
      "--db", MISSING_DB,
    ]);
    // 库不存在（或缺 better-sqlite3）在开库处失败，证明参数已放行
    expect(code).toBe(1);
    expect(out).not.toContain("需要正数");
    expect(out).not.toContain("需要正整数");
  });

  it("--help 仍退出 0", () => {
    const { code, out } = run(["--help"]);
    expect(code).toBe(0);
    expect(out).toContain("--events-days");
  });
});
