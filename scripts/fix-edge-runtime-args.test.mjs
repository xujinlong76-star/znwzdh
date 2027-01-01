import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * fix-edge-runtime 参数 fail-closed 守卫。
 * 背景：旧实现用 argv.includes("--check")，拼错 --chek 被静默忽略，
 * 本想只读校验却直接批量改写源码。以下用例在临时目录实跑脚本锁定：
 * 未知/多余参数 exit 1 且零改写；--check 只读；无参迁移行为不变。
 */
const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "fix-edge-runtime.mjs");
const EDGE_SRC = "export const runtime = 'edge'\n";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "fix-edge-args-"));
  const dir = join(root, "apps", "web-overlay", "src");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "route.ts");
  writeFileSync(file, EDGE_SRC);
  return { root, file };
}

function run(root, args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: root,
    encoding: "utf8",
  });
}

describe("fix-edge-runtime 参数", () => {
  it("拼错 --chek exit 1 且不改写源码", () => {
    const { root, file } = fixture();
    const r = run(root, ["--chek"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/参数错误/);
    expect(readFileSync(file, "utf8")).toBe(EDGE_SRC);
  });

  it("多余参数 exit 1 且不改写源码", () => {
    const { root, file } = fixture();
    const r = run(root, ["--check", "--force"]);
    expect(r.status).toBe(1);
    expect(readFileSync(file, "utf8")).toBe(EDGE_SRC);
  });

  it("--check 只读：有残留 exit 1 且不改写", () => {
    const { root, file } = fixture();
    const r = run(root, ["--check"]);
    expect(r.status).toBe(1);
    expect(readFileSync(file, "utf8")).toBe(EDGE_SRC);
  });

  it("无参迁移行为不变", () => {
    const { root, file } = fixture();
    const r = run(root, []);
    expect(r.status).toBe(0);
    expect(readFileSync(file, "utf8")).toContain(
      "export const runtime = 'nodejs'",
    );
  });
});
