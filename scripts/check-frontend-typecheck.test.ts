/**
 * 前端类型门禁参数 fail-closed（scripts/check-frontend-typecheck.mjs）。
 * 旧解析：未知参数静默忽略、重复 --max 只取首个、Number() 放行 1.5/1e9/0x10，
 * 拼错 flag 会以默认阈值继续跑并可能报绿。参数错误必须在跑 tsc 前 exit 2。
 * 合法参数用例不在此跑（会真跑 tsc，耗时且依赖本地 node_modules）。
 */
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(REPO_ROOT, "scripts/check-frontend-typecheck.mjs");

function runArgs(args: string[]) {
  try {
    const out = execFileSync(process.execPath, [SCRIPT, ...args], {
      cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, out };
  } catch (error) {
    const e = error as { status?: number; stdout?: string; stderr?: string };
    return { status: e.status ?? -1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

describe("check-frontend-typecheck 参数 fail-closed", () => {
  it("未知/拼错参数 ⇒ rc 2，不以默认阈值照跑", () => {
    for (const args of [["--mxa=0"], ["--jsonn"], ["--max"], ["extra"]]) {
      const res = runArgs(args);
      expect(res.status, res.out).toBe(2);
      expect(res.out).toContain("未知参数");
    }
  });

  it("--max 非负整数以外（小数/科学计数/十六进制/负数/空/超安全整数）⇒ rc 2", () => {
    for (const v of ["1.5", "1e9", "0x10", "-1", "", "99999999999999999999", " 3", "+3"]) {
      const res = runArgs([`--max=${v}`]);
      expect(res.status, res.out).toBe(2);
      expect(res.out).toContain("--max 需要一个 >=0 的整数");
    }
  });

  it("重复参数 ⇒ rc 2，不取首个/后写覆盖", () => {
    for (const args of [["--max=0", "--max=999"], ["--json", "--json"], ["--list", "--list"]]) {
      const res = runArgs(args);
      expect(res.status, res.out).toBe(2);
      expect(res.out).toContain("参数重复");
    }
  });
});
