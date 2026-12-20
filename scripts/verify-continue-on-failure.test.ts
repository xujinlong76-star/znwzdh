/**
 * verify 门禁「首个红即退出」覆盖缺口守卫。
 *
 * 真实历史错误：scripts/verify.mjs 的 run() 在第一个门禁非零退出时直接
 * process.exit()——后面的门禁一个都不跑，一个红把全部后续守卫藏起来。
 * 2026-12-16 实测：docs/CODEBASE_FILE_INDEX.md 漂移（FILE_INDEX 合计
 * 12272 vs git ls-files 12276）让 verify-gates 在「文档文件索引一致性」
 * 处红，其后的「跨生成物一致性」等步骤根本没有执行。
 *
 * 本测试用 fixture cwd 直接跑真脚本 scripts/verify.mjs：
 *   - 第 1 个门禁（scripts/check-syntax.mjs）故意 exit 1；
 *   - 第 2 个门禁（scripts/check-deps-integrity.mjs）写 marker 并 exit 0；
 *   - 断言：第 2 个门禁仍被执行（marker 存在）、退出码非 0、汇总列出失败项。
 * 旧实现（run() 直接 process.exit）会在第 1 个门禁处退出 → marker 不存在 → 红。
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts", "verify.mjs");

let dir: string;
let status: number | null;
let output: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "navhub-verify-continue-"));
  mkdirSync(join(dir, "scripts"), { recursive: true });
  // 第 1 个门禁：语法解析，故意失败
  writeFileSync(join(dir, "scripts", "check-syntax.mjs"), "process.exit(1);\n");
  // 第 2 个门禁：依赖完整性，写 marker 证明它被执行了
  const marker = join(dir, "ran-after-failure.txt");
  writeFileSync(
    join(dir, "scripts", "check-deps-integrity.mjs"),
    [
      'import { writeFileSync } from "node:fs";',
      `writeFileSync(${JSON.stringify(marker)}, "ok");`,
      "process.exit(0);",
      "",
    ].join("\n"),
  );
  const r = spawnSync(process.execPath, [SCRIPT], {
    cwd: dir,
    encoding: "utf8",
    timeout: 120_000,
    env: { ...process.env, NODE_OPTIONS: "" },
  });
  status = r.status;
  output = `${r.stdout ?? ""}${r.stderr ?? ""}`;
}, 180_000);

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("verify 门禁：首个红不得吞掉后续门禁（守卫先红覆盖缺口）", () => {
  it("第一个门禁失败后，第二个门禁仍被执行（marker 落盘）", () => {
    expect(
      existsSync(join(dir, "ran-after-failure.txt")),
      "第 2 个门禁没被执行：run() 仍在首个红处提前退出",
    ).toBe(true);
  });

  it("退出码非 0（失败没有被继续执行吞成绿）", () => {
    expect(status).not.toBe(0);
  });

  it("汇总列出失败的门禁（不能只报通过/跳过）", () => {
    expect(output).toContain("语法解析");
    expect(output).toMatch(/失败/);
  });
});
