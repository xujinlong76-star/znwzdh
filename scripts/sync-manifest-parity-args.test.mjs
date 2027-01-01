/**
 * sync-manifest-parity 参数 fail-closed 守卫。
 * 拼错 --chek 若被静默忽略，脚本会落入写盘模式覆写两份 plugin-manifest 镜像；
 * 这里在空临时目录里跑：参数错误必须在读任何文件之前以退出码 1 报告
 * （不用 2，check-generated-all 把 2 判为「未装配」本地不红），且不产生文件。
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), "sync-manifest-parity.mjs");
const dir = mkdtempSync(join(tmpdir(), "manifest-parity-args-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(argv) {
  try {
    const out = execFileSync(process.execPath, [SCRIPT, ...argv], {
      cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, out };
  } catch (error) {
    return { status: error.status ?? -1, out: `${error.stdout ?? ""}${error.stderr ?? ""}` };
  }
}

describe("sync-manifest-parity 参数 fail-closed", () => {
  it.each([["--chek"], ["--check", "--check"], ["--check=true"], ["--json"], ["x"]])(
    "未知/拼错/重复参数 %j 退出 1 且不写文件",
    (...argv) => {
      const r = run(argv);
      expect(r.status).toBe(1);
      expect(r.out).toContain("未知参数");
      expect(readdirSync(dir)).toEqual([]);
    },
  );
});
