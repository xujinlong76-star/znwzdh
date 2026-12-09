/**
 * E2E 隔离台账校验（scripts/check-quarantine.mjs）的坏夹具自测。
 *
 * 判红方向逐个证明会红（夹具经 --ledger/--today 注入，不碰真实台账）：
 *   1. 隔离窗口 >14 天 → 红；2. 形状非法（缺标记/字段为空/日期非法/重名）→ 红；
 *   3. --strict 下已过到期日 → 红，默认档同夹具只提醒不红（两档口径分离）；
 *   4. 合法条目（窗口内、未过期）→ 绿；空台账 → 绿；台账缺失 → exit 2。
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(REPO_ROOT, "scripts/check-quarantine.mjs");

let dir: string;

function run(ledger: string, extra: string[] = []) {
  // spawnSync 双收 stdout+stderr：提醒走 stderr，execFileSync 成功时只回 stdout 会丢
  const r = spawnSync(process.execPath, [SCRIPT, `--ledger=${ledger}`, ...extra], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  return { status: r.status ?? -1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

const HEAD = "| 测试名 | 首次 flake 日期 | 失败签名 | 归属人 | 到期日 |";
const SEP = "|---|---|---|---|---|";
function ledger(name: string, rows: string[], markers = true) {
  const body = markers
    ? ["<!-- QUARANTINE_TABLE_START -->", HEAD, SEP, ...rows, "<!-- QUARANTINE_TABLE_END -->"].join("\n")
    : [HEAD, SEP, ...rows].join("\n");
  const p = join(dir, name);
  writeFileSync(p, `# 台账夹具\n\n${body}\n`, "utf8");
  return p;
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "check-quarantine-"));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("check-quarantine 坏夹具自测", () => {
  it("空台账 → 绿", () => {
    expect(run(ledger("empty.md", [])).status).toBe(0);
  });

  it("窗口内合法条目 → 绿", () => {
    const p = ledger("ok.md", ["| [quarantine] 首页检索 | 2026-12-01 | Timeout 30000ms exceeded | Tessa | 2026-12-15 |"]);
    expect(run(p, ["--today=2026-12-03"]).status).toBe(0);
  });

  it("隔离窗口 15 天 → 红", () => {
    const p = ledger("window.md", ["| [quarantine] 首页检索 | 2026-12-01 | Timeout | Tessa | 2026-12-16 |"]);
    const r = run(p, ["--today=2026-12-03"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("隔离窗口 15 天");
  });

  it("字段为空 → 红", () => {
    const p = ledger("blank.md", ["| [quarantine] 首页检索 | 2026-12-01 | Timeout |  | 2026-12-15 |"]);
    const r = run(p);
    expect(r.status).toBe(1);
    expect(r.out).toContain("归属人");
  });

  it("非法日历日（2026-02-30）→ 红", () => {
    const p = ledger("baddate.md", ["| [quarantine] 首页检索 | 2026-02-30 | Timeout | Tessa | 2026-03-10 |"]);
    expect(run(p).status).toBe(1);
  });

  it("测试名重复 → 红", () => {
    const row = "| [quarantine] 首页检索 | 2026-12-01 | Timeout | Tessa | 2026-12-15 |";
    const p = ledger("dup.md", [row, row]);
    const r = run(p);
    expect(r.status).toBe(1);
    expect(r.out).toContain("测试名重复");
  });

  it("缺解析标记 → 红", () => {
    const p = ledger("nomarker.md", [], false);
    expect(run(p).status).toBe(1);
  });

  it("已过期：默认档只提醒（绿），--strict 判红", () => {
    const p = ledger("expired.md", ["| [quarantine] 首页检索 | 2026-11-01 | Timeout | Tessa | 2026-11-15 |"]);
    const soft = run(p, ["--today=2026-12-03"]);
    expect(soft.status).toBe(0);
    expect(soft.out).toContain("已过到期日");
    const strict = run(p, ["--today=2026-12-03", "--strict"]);
    expect(strict.status).toBe(1);
    expect(strict.out).toContain("--strict");
  });

  it("台账文件不存在 → exit 2", () => {
    expect(run(join(dir, "nope.md")).status).toBe(2);
  });
});
