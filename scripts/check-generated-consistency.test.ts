/**
 * `scripts/check-generated-consistency.mjs` 的守卫自检（GOV-28 / R3-97）。
 *
 * 为什么需要：这道门禁同时接在 verify.mjs 与 ci.yml verify-gates 上，负责在
 * metrics.json / docs-index.json / FILE_INDEX 三份生成物**各自 --check 全绿**
 * 时抓出它们互相矛盾（2026-12-07 实测三份差 6 小时无人发现）。但脚本本身
 * 一直没有单元测试：四类判据（docsMd / testFiles / check 脚本数 / FILE_INDEX
 * 合计）从未被证明「改坏会红」，只能等真实事故才验证——这正是伪守卫的形状。
 *
 * 本测试用最小 fixture 走真实脚本（NAVHUB_CONSISTENCY_ROOT 注入根路径），
 * 先建一份四类全一致的基线证绿，再逐个把每一类改成真实历史漂移形态证红，
 * 并断言红输出点名该类——保证判据不是靠另一类的红顶着。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(REPO_ROOT, "scripts/check-generated-consistency.mjs");

let dir: string;
let docsDir: string;

/** 写一份「四类全一致」的生成物基线；返回可改写的三份对象 */
function writeConsistent() {
  const metrics = {
    docsMd: 2,
    testFiles: 1,
    scriptsIndex: { topLevelCheckMjs: 1 },
  };
  const docsIndex = {
    counts: { docsMdDisk: 2, scriptsCheckMjs: 1 },
    docs: [{}, {}],
    scripts: { checkMjs: [{}, {}] }, // 长度 2 会被下面改成 1 之前先设为 1
  };
  // 让三份 check 脚本数一致：docsIndex.scripts.checkMjs 长度必须是 1
  docsIndex.scripts.checkMjs = [{}];
  const fileIndex = [
    "# 代码文件索引",
    "## 总览",
    "## `根级文件`",
    "| `a.test.ts` | 10 |",
    "| `b.md` | 20 |",
    "| `binary.bin` | 30 |",
    // listedN 必须等于上面逐条行数（3），binaryN=0，total=3+0+1=4（+1 是 FILE_INDEX 自身）
    "| **合计** | **4** | **3** | **0** |",
  ].join("\n");
  writeFileSync(join(docsDir, "metrics.json"), JSON.stringify(metrics), "utf8");
  writeFileSync(join(docsDir, "docs-index.json"), JSON.stringify(docsIndex), "utf8");
  writeFileSync(join(docsDir, "CODEBASE_FILE_INDEX.md"), fileIndex, "utf8");
  return { metrics, docsIndex, fileIndex };
}

function run(root: string) {
  try {
    const out = execFileSync(process.execPath, [SCRIPT], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, NAVHUB_CONSISTENCY_ROOT: root },
    });
    return { status: 0, out };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    return { status: err.status ?? -1, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "navhub-consistency-"));
  docsDir = join(dir, "docs");
  mkdirSync(docsDir);
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("check-generated-consistency：判据真的会红，不是摆设", () => {
  it("四类全一致 ⇒ 绿：证明 fixture 本身成立（不是空断言）", () => {
    writeConsistent();
    const res = run(dir);
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("✅");
  });

  it("docsMd 漂移（metrics 改大）⇒ 红并点名 docsMd", () => {
    const { metrics } = writeConsistent();
    metrics.docsMd = 3;
    writeFileSync(join(docsDir, "metrics.json"), JSON.stringify(metrics), "utf8");
    const res = run(dir);
    expect(res.status).not.toBe(0);
    expect(res.out).toContain("docsMd");
  });

  it("testFiles 漂移（metrics 改小）⇒ 红并点名 testFiles", () => {
    const { metrics } = writeConsistent();
    metrics.testFiles = 2; // FILE_INDEX 里只有 a.test.ts 一条 → 1
    writeFileSync(join(docsDir, "metrics.json"), JSON.stringify(metrics), "utf8");
    const res = run(dir);
    expect(res.status).not.toBe(0);
    expect(res.out).toContain("testFiles");
  });

  it("check 脚本数漂移（docs-index 改大）⇒ 红并点名 check 脚本数", () => {
    const { docsIndex } = writeConsistent();
    docsIndex.counts.scriptsCheckMjs = 2;
    writeFileSync(join(docsDir, "docs-index.json"), JSON.stringify(docsIndex), "utf8");
    const res = run(dir);
    expect(res.status).not.toBe(0);
    expect(res.out).toContain("check 脚本数");
  });

  it("FILE_INDEX 合计 total 与 listed+binary+1 不自洽 ⇒ 红并点名合计", () => {
    const { fileIndex } = writeConsistent();
    const broken = fileIndex.replace("**4** | **3**", "**9** | **3**");
    expect(broken).not.toBe(fileIndex);
    writeFileSync(join(docsDir, "CODEBASE_FILE_INDEX.md"), broken, "utf8");
    const res = run(dir);
    expect(res.status).not.toBe(0);
    expect(res.out).toContain("FILE_INDEX 合计");
  });

  it("check 脚本数三处对拍：只改 docs-index.scripts.checkMjs 长度也红", () => {
    const { docsIndex } = writeConsistent();
    docsIndex.scripts.checkMjs = [{}, {}]; // 长度 2 ≠ metrics 的 1
    writeFileSync(join(docsDir, "docs-index.json"), JSON.stringify(docsIndex), "utf8");
    const res = run(dir);
    expect(res.status).not.toBe(0);
    expect(res.out).toContain("check 脚本数");
  });
});
