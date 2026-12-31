import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * tag-descriptions 参数 fail-closed 守卫：
 * --db 缺值 / --db=<path> 等号形式 / 未知参数混入 --apply 时，
 * 必须 exit 2 且不开库，绝不回落默认库 data/navhub.db 静默批量写。
 */
const SCRIPT = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "tag-descriptions.mjs",
);

function run(args) {
  return spawnSync(
    process.execPath,
    ["--experimental-strip-types", SCRIPT, ...args],
    { encoding: "utf8", timeout: 30_000 },
  );
}

describe("tag-descriptions 参数 fail-closed", () => {
  it("--apply --db 缺值：exit 2，不回落默认库", () => {
    const r = run(["--apply", "--db"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("--db 缺少路径值");
    expect(r.stdout).not.toContain("APPLY");
  });

  it("--db=<path> 等号形式：exit 2，未知参数", () => {
    const r = run(["--db=/tmp/other.db", "--apply"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("未知参数");
  });

  it("未知参数混入 --apply：exit 2，不真写", () => {
    const r = run(["--aply", "--apply"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("未知参数：--aply");
  });

  it("--db --apply：--apply 不被吞为路径，exit 2", () => {
    const r = run(["--db", "--apply"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("--db 缺少路径值");
  });

  it("--help 单独使用：exit 0 打印用法，不开库", () => {
    const r = run(["--help"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("用法：");
  });

  it("--help 与 --apply 组合：exit 2", () => {
    const r = run(["--help", "--apply"]);
    expect(r.status).toBe(2);
  });
});
