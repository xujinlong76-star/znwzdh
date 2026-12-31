/**
 * 依赖审计例外到期校验守卫（C-5）：--emit-ignore 不得绕过过期判红。
 *
 * 背景：--emit-ignore 分支曾在 problems 检查之前 exit 0，过期/非法/重复例外
 * 仍生成 --ignore 放行，与文件头退出码契约（1 过期/形状非法）矛盾；
 * braces 例外 2026-12-31 到期即为真实触发点。fixture 驱动，不依赖真实清单。
 */
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SCRIPT = resolve("scripts/check-audit-exceptions.mjs");

function fixture(exceptions: unknown[]): string {
  const root = mkdtempSync(join(tmpdir(), "audit-exceptions-"));
  mkdirSync(join(root, "scripts"), { recursive: true });
  copyFileSync(SCRIPT, join(root, "scripts/check-audit-exceptions.mjs"));
  writeFileSync(
    join(root, "scripts/audit-exceptions.json"),
    JSON.stringify({ exceptions }, null, 2),
  );
  return root;
}

const VALID = {
  ghsa: "GHSA-aaaa-bbbb-cccc",
  package: "demo",
  reason: "dev-only",
  owner: "工程化",
  expiresAt: "2027-03-31",
  reviewCadenceDays: 90,
};

function run(root: string, args: string[]) {
  const res = spawnSync(process.execPath, [join(root, "scripts/check-audit-exceptions.mjs"), ...args], {
    encoding: "utf8",
  });
  return { code: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
}

describe("check-audit-exceptions --emit-ignore fail-closed", () => {
  it("过期例外 emit 判红且 stdout 不输出 --ignore", () => {
    const root = fixture([VALID]);
    try {
      const r = run(root, ["--today=2099-01-01", "--emit-ignore"]);
      expect(r.code).toBe(1);
      expect(r.stdout).not.toContain("--ignore");
      expect(r.stderr).toContain("到期");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("有效期内 emit 正常输出 --ignore 且 exit 0", () => {
    const root = fixture([VALID]);
    try {
      const r = run(root, ["--today=2026-12-01", "--emit-ignore"]);
      expect(r.code).toBe(0);
      expect(r.stdout.trim()).toBe("--ignore GHSA-aaaa-bbbb-cccc");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("重复 GHSA id emit 判红", () => {
    const root = fixture([VALID, { ...VALID }]);
    try {
      const r = run(root, ["--today=2026-12-01", "--emit-ignore"]);
      expect(r.code).toBe(1);
      expect(r.stdout).not.toContain("--ignore");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("未知参数（含 --help）fail-closed exit 2，不生成 --ignore", () => {
    const root = fixture([VALID]);
    try {
      for (const args of [["--help"], ["--emit-ignroe"], ["--today=2026-12-01", "--bogus"]]) {
        const r = run(root, args);
        expect(r.code).toBe(2);
        expect(r.stdout).not.toContain("--ignore");
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
