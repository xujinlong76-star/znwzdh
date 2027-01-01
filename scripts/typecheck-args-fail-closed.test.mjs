/**
 * typecheck-attribution / typecheck-video-scope 假绿守卫。
 * 此前两脚本未知/重复参数一律忽略照跑：拼错 --lst 落入全量门禁、
 * 空格形式 --cmd xxx 回落默认命令；命令/tsc 执行失败且输出无 TS 错误行时
 * 还报「无错误 / OK」exit 0。这里钉死 fail-closed 口径。
 */
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isTscRunFailure, parseAttributionArgs } from "./typecheck-attribution.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

function run(script, argv) {
  try {
    const out = execFileSync(process.execPath, [resolve(HERE, script), ...argv], {
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, out };
  } catch (error) {
    return { status: error.status ?? -1, out: `${error.stdout ?? ""}${error.stderr ?? ""}` };
  }
}

describe("typecheck-attribution fail-closed", () => {
  it("默认与合法参数解析", () => {
    expect(parseAttributionArgs([]).json).toBe(false);
    expect(parseAttributionArgs(["--json", "--cmd=tsc --noEmit"])).toEqual({
      json: true, cmd: "tsc --noEmit",
    });
  });

  it.each([
    ["--bogus"], ["--cmd", "tsc --noEmit"], ["--json", "--json"],
    ["--cmd=tsc", "--cmd=tsc"], ["--cmd="], ["positional"],
  ])("非法参数 %j 抛错", (...argv) => {
    expect(() => parseAttributionArgs(argv)).toThrow();
  });

  it("未知参数子进程退出 2，不跑默认命令", () => {
    const r = run("typecheck-attribution.mjs", ["--bogus"]);
    expect(r.status).toBe(2);
    expect(r.out).toContain("未知参数");
  });

  it("命令失败且无 TS 错误行退出 1，不报无错误", () => {
    const r = run("typecheck-attribution.mjs", ['--cmd=node -e "process.exit(3)"']);
    expect(r.status).toBe(1);
    expect(r.out).toContain("拒绝报「无错误」");
    expect(r.out).not.toContain("✅");
  });

  it("命令成功且无错误退出 0", () => {
    const r = run("typecheck-attribution.mjs", ['--cmd=node -e "console.log(1)"']);
    expect(r.status).toBe(0);
    expect(r.out).toContain("无错误");
  });

  it("isTscRunFailure 只在失败且零错误时为真", () => {
    expect(isTscRunFailure(1, 0)).toBe(true);
    expect(isTscRunFailure(1, 3)).toBe(false);
    expect(isTscRunFailure(0, 0)).toBe(false);
  });
});

describe("typecheck-video-scope fail-closed", () => {
  it.each([["--lst"], ["--bogus"], ["--list", "--list"], ["positional"]])(
    "非法参数 %j 退出 2", (...argv) => {
      const r = run("typecheck-video-scope.mjs", argv);
      expect(r.status).toBe(2);
    },
  );

  it("--list 退出 0 且含 SCOPE_EXTRA 条目（存在性校验通过）", () => {
    const r = run("typecheck-video-scope.mjs", ["--list"]);
    expect(r.status).toBe(0);
    expect(r.out).toContain("src/lib/cron-auth.ts");
  });
});
