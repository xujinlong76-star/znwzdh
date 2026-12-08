/**
 * check-frontend-typecheck.mjs 的回归测试（假 tsc 驱动，不跑真实 tsc）。
 *
 * 守三件事：
 *   1. tsc 被 OOM kill（SIGKILL、无 error TS 行）时不得印 ✅，须 exit 2
 *      （2026-12-05 436 轮发现：脚本先印 ✅ 再 exit 2，造成假绿）；
 *   2. 正常路径不变：有错误行 exit 1、无错误 exit 0 且印 ✅；
 *   3. --json 的 ok 与 tsc 是否跑完一致（未跑完时 ok 为 false）。
 *
 * 假 tsc 经 NAVHUB_TSC_BIN 注入（仅测试接缝）；脚本以 `node <tsc> --noEmit -p …`
 * 调用它，参数忽略即可。
 */
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SCRIPT = resolve("scripts/check-frontend-typecheck.mjs");

function fakeTsc(body: string): string {
  const dir = mkdtempSync(join(tmpdir(), "navhub-tsc-"));
  const p = join(dir, "tsc.cjs");
  writeFileSync(p, body);
  return p;
}

function runChecker(
  tscBin: string,
  extraArgs: string[] = [],
): { code: number; stdout: string; stderr: string } {
  const res = spawnSync(process.execPath, [SCRIPT, ...extraArgs], {
    encoding: "utf8",
    env: { ...process.env, NAVHUB_TSC_BIN: tscBin },
  });
  return { code: res.status ?? -1, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
}

describe("check-frontend-typecheck：tsc 未完成不得印通过", () => {
  it("tsc 被 SIGKILL（模拟 OOM）：不印 ✅，exit 2", () => {
    const bin = fakeTsc(`process.kill(process.pid, "SIGKILL");\n`);
    const r = runChecker(bin);
    expect(r.code).toBe(2);
    expect(r.stdout).not.toContain("✅");
    expect(r.stderr).toContain("tsc 未完成");
    expect(r.stderr).toContain("SIGKILL");
  });

  it("tsc 被 SIGKILL 时 --json 的 ok 为 false 且带 exitCode/signal", () => {
    const bin = fakeTsc(`process.kill(process.pid, "SIGKILL");\n`);
    const r = runChecker(bin, ["--json"]);
    expect(r.code).toBe(2);
    expect(r.stdout).not.toContain("✅");
    const json = JSON.parse(r.stdout);
    expect(json.ok).toBe(false);
    expect(json.count).toBe(0);
    expect(json.signal).toBe("SIGKILL");
    expect(typeof json.exitCode).toBe("number");
  });

  it("tsc 报 2 个类型错误：exit 1，不印 ✅", () => {
    const bin = fakeTsc(
      `console.log("src/a.ts(1,1): error TS2307: Cannot find module 'x'.");\n` +
        `console.log("src/b.ts(2,3): error TS2322: Type 'string' is not assignable.");\n` +
        `process.exit(2);\n`,
    );
    const r = runChecker(bin);
    expect(r.code).toBe(1);
    expect(r.stdout).not.toContain("✅");
    expect(r.stderr).toContain("前端类型错误 2 个");
  });

  it("tsc 正常通过：exit 0，印 ✅", () => {
    const bin = fakeTsc(``);
    const r = runChecker(bin);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("✅ 前端 tsc 通过：错误 0 个");
  });
});
