/**
 * fix-line-endings 假成功守卫。
 * 此前指定文件不存在、未知 flag、无参模式 scripts 目录缺失都以退出码 0 结束，
 * 调用方无法区分「已是 LF」与「路径打错」；显式传目录还会未捕获崩溃。
 * 这里在临时目录里跑脚本本体，钉死 fail-closed 口径。
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), "fix-line-endings.mjs");
const dir = mkdtempSync(join(tmpdir(), "fix-line-endings-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(argv, cwd = dir) {
  try {
    const out = execFileSync(process.execPath, [SCRIPT, ...argv], {
      cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, out };
  } catch (error) {
    return { status: error.status ?? -1, out: `${error.stdout ?? ""}${error.stderr ?? ""}` };
  }
}

describe("fix-line-endings fail-closed", () => {
  it("指定文件不存在退出 1", () => {
    const r = run(["nope.mjs"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("不存在");
  });

  it.each([["--help"], ["--bogus"], ["-x"]])("未知参数 %j 退出 1", (...argv) => {
    const r = run(argv);
    expect(r.status).toBe(1);
    expect(r.out).toContain("未知参数");
  });

  it("显式传目录退出 1 不崩溃", () => {
    mkdirSync(join(dir, "sub"), { recursive: true });
    const r = run(["sub"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("不是文件");
  });

  it("无参模式 scripts 目录缺失退出 1", () => {
    const empty = mkdtempSync(join(tmpdir(), "fix-line-endings-empty-"));
    try {
      const r = run([], empty);
      expect(r.status).toBe(1);
      expect(r.out).toContain("scripts");
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it("CRLF 转 LF 退出 0，已 LF 跳过退出 0", () => {
    writeFileSync(join(dir, "a.mjs"), "const a = 1;\r\nconst b = 2;\r\n");
    expect(run(["a.mjs"]).status).toBe(0);
    expect(readFileSync(join(dir, "a.mjs"), "utf8")).toBe("const a = 1;\nconst b = 2;\n");
    expect(run(["a.mjs"]).status).toBe(0);
  });

  it("混合：不存在 + CRLF，CRLF 仍转换且退出 1", () => {
    writeFileSync(join(dir, "b.mjs"), "x\r\ny\r\n");
    const r = run(["nope.mjs", "b.mjs"]);
    expect(r.status).toBe(1);
    expect(readFileSync(join(dir, "b.mjs"), "utf8")).toBe("x\ny\n");
  });
});
