/**
 * E2E 隔离台账校验（scripts/check-quarantine.mjs）的坏夹具自测。
 *
 * 判红方向逐个证明会红（夹具经 --ledger/--today 注入，不碰真实台账）：
 *   1. 隔离窗口 >14 天 → 红；2. 形状非法（缺标记/字段为空/日期非法/重名）→ 红；
 *   3. --strict 下已过到期日 → 红，默认档同夹具只提醒不红（两档口径分离）；
 *   4. 合法条目（窗口内、未过期）→ 绿；空台账 → 绿；台账缺失 → exit 2。
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

const HEAD =
  "| 唯一ID | 测试名 | 文件:行 | project | 首次 flake 日期 | 首败 run | 失败签名 | 分类 | 最终结果 | 证据 | 归属人 | 修复提交 | 回归 | 到期日 | 关闭依据 |";
const SEP = "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|";
function row(over: Partial<Record<string, string>> = {}) {
  const f = {
    id: "Q-20261201-01",
    name: "[quarantine] 首页检索",
    fileLine: "e2e/home-search.spec.ts:42",
    project: "desktop-chrome",
    first: "2026-12-01",
    run: "50025524275",
    sig: "Timeout 30000ms exceeded",
    cat: "C 环境资源竞争",
    final: "待定",
    evidence: "junit-quarantine-1",
    owner: "Tessa",
    fix: "待定",
    regression: "待定",
    due: "2026-12-15",
    close: "待定",
    ...over,
  };
  return `| ${f.id} | ${f.name} | ${f.fileLine} | ${f.project} | ${f.first} | ${f.run} | ${f.sig} | ${f.cat} | ${f.final} | ${f.evidence} | ${f.owner} | ${f.fix} | ${f.regression} | ${f.due} | ${f.close} |`;
}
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
    const p = ledger("ok.md", [row()]);
    expect(run(p, ["--today=2026-12-03"]).status).toBe(0);
  });

  it("隔离窗口 15 天 → 红", () => {
    const p = ledger("window.md", [row({ due: "2026-12-16" })]);
    const r = run(p, ["--today=2026-12-03"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("隔离窗口 15 天");
  });

  it("字段为空 → 红", () => {
    const p = ledger("blank.md", [row({ owner: "" })]);
    const r = run(p);
    expect(r.status).toBe(1);
    expect(r.out).toContain("归属人");
  });

  it("非法日历日（2026-02-30）→ 红", () => {
    const p = ledger("baddate.md", [row({ first: "2026-02-30", due: "2026-03-10" })]);
    expect(run(p).status).toBe(1);
  });

  it("测试名重复 → 红", () => {
    const p = ledger("dup.md", [row(), row()]);
    const r = run(p);
    expect(r.status).toBe(1);
    expect(r.out).toContain("测试名重复");
  });

  it("缺解析标记 → 红", () => {
    const p = ledger("nomarker.md", [], false);
    expect(run(p).status).toBe(1);
  });

  it("已过期：默认档只提醒（绿），--strict 判红", () => {
    const p = ledger("expired.md", [row({ first: "2026-11-01", due: "2026-11-15" })]);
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

describe("P0-34-A Agent 5：字段扩展与双向交叉", () => {
  it("分类非法 / project 非法 / 首败 run 无 id → 红", () => {
    expect(run(ledger("badcat.md", [row({ cat: "Z 未知" })])).status).toBe(1);
    expect(run(ledger("badproj.md", [row({ project: "firefox" })])).status).toBe(1);
    expect(run(ledger("badrun.md", [row({ run: "昨天那轮" })])).status).toBe(1);
  });

  function e2eDir(name: string, files: Record<string, string>) {
    const d = join(dir, name);
    mkdirSync(d, { recursive: true });
    for (const [file, source] of Object.entries(files)) writeFileSync(join(d, file), source, "utf8");
    return d;
  }

  it("tag 无账 → 红；账无 tag → 红；双向对上 → 绿", () => {
    const spec = "test('[quarantine] 首页检索', { tag: '@quarantine' }, async () => {});";
    const d = e2eDir("e2e-cross", { "home-search.spec.ts": spec });
    const noLedger = run(ledger("cross-empty.md", []), ["--cross", `--e2e-dir=${d}`]);
    expect(noLedger.status).toBe(1);
    expect(noLedger.out).toContain("未登记");
    const ok = run(ledger("cross-ok.md", [row()]), ["--cross", `--e2e-dir=${d}`, "--today=2026-12-03"]);
    expect(ok.status).toBe(0);
    const d2 = e2eDir("e2e-notag", { "home-search.spec.ts": "test('[quarantine] 首页检索', async () => {});" });
    // 标题含 [quarantine] 前缀即标记；换成无前缀标题测账无 tag
    const d3 = e2eDir("e2e-notag2", { "home-search.spec.ts": "test('首页检索', async () => {});" });
    void d2;
    const noTag = run(ledger("cross-notag.md", [row({ name: "首页检索" })]), ["--cross", `--e2e-dir=${d3}`, "--today=2026-12-03"]);
    expect(noTag.status).toBe(1);
    expect(noTag.out).toContain("没有 @quarantine 标记");
  });

  it("--verify-list：0 条空跑绿、台账>0 但 list 缺标题红、list 文件缺失 exit 2", () => {
    const emptyList = join(dir, "list-empty.log");
    writeFileSync(emptyList, "Listing tests:\nTotal: 0 tests in 0 files\n", "utf8");
    expect(run(ledger("vl-empty.md", []), [`--verify-list=${emptyList}`]).status).toBe(0);
    const missingTitle = join(dir, "list-other.log");
    writeFileSync(missingTitle, "  [desktop-chrome] › other.spec.ts:1:1 › 别的用例\nTotal: 1 test in 1 file\n", "utf8");
    const bad = run(ledger("vl-bad.md", [row()]), [`--verify-list=${missingTitle}`, "--today=2026-12-03"]);
    expect(bad.status).toBe(1);
    expect(bad.out).toContain("不在 --list 输出里");
    expect(run(ledger("vl-nofile.md", []), [`--verify-list=${join(dir, "nope.log")}`]).status).toBe(2);
  });
});
