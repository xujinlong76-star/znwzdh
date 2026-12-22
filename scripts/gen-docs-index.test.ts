/**
 * docs 索引生成器（scripts/gen-docs-index.mjs）的判红自测。
 *
 * 2026-12-17 PR #867 重构：tracked/source 只由真实
 * `git ls-files -z -- docs` 决定，source 只取 git-tracked / disk-extra。
 * 夹具因此必须是真实 Git 仓库（git init + git add），覆盖六场景：
 *   1. 未跟踪文档标 tracked=false/source=disk-extra（含 adr/ 下）；
 *   2. 已跟踪文档标 tracked=true/source=git-tracked，计数与 git 实测一致；
 *   3. 新增已跟踪文档未重生成 → --check 判红并点名；
 *   4. 移除跟踪（git rm --cached）后 JSON 仍标已跟踪 → --check 判红；
 *   5. 已登记/已跟踪文件磁盘删除 → --check 判红，生成也直接失败；
 *   6. 重新生成后 --check 通过。
 * 另加 Git 不可用（空 PATH 子进程）时生成与 --check 均失败关闭。
 * 另保留旧错回放：新增未登记 .md（ADR-0012 漏登记）判红、重出恢复绿。
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GENERATOR = join(REPO_ROOT, "scripts/gen-docs-index.mjs");

let dir: string;

function write(rel: string, text: string) {
  const p = join(dir, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text, "utf8");
}

function git(...args: string[]) {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
}

function runGen(args: string[] = [], env: Record<string, string> = {}) {
  try {
    const out = execFileSync(process.execPath, [join(dir, "scripts/gen-docs-index.mjs"), ...args], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, out };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    return { status: err.status ?? 1, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
}

function readIndex() {
  return JSON.parse(readFileSync(join(dir, "docs/docs-index.json"), "utf8")) as {
    counts: { docsMdDisk: number; docsMdGitTracked: number; docsMdUntrackedAdr: number };
    docs: { path: string; tracked: boolean; source: string; status: string }[];
  };
}

function gitTrackedMdCount() {
  return git("ls-files", "-z", "--", "docs")
    .split("\0")
    .filter((f) => f.startsWith("docs/") && f.toLowerCase().endsWith(".md")).length;
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "docs-index-test-"));
  mkdirSync(join(dir, "scripts"), { recursive: true });
  copyFileSync(GENERATOR, join(dir, "scripts/gen-docs-index.mjs"));
  // --check 要求存在的人读文档
  write("docs/_archive/README.md", "# archive\n");
  write("docs/seo/CURRENT.md", "# seo\n");
  write("scripts/INDEX.md", "# scripts\n");
  write("deliverables/INDEX.md", "# deliverables\n");
  write("docs/tracked.md", "# tracked\n");
  write("docs/untracked.md", "# untracked\n");
  write("docs/adr/0001-lite-single-instance-constraint.md", "# ADR-0001\n");
  // 真实 Git 夹具：只暂存一部分，tracked 状态由 git ls-files 决定
  git("init", "-q");
  git("add", "docs/tracked.md", "docs/_archive/README.md", "docs/seo/CURRENT.md");
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("gen-docs-index", () => {
  it("未跟踪/已跟踪由 git ls-files 逐份决定，生成后 --check 绿", () => {
    expect(runGen().status).toBe(0);
    const idx = readIndex();
    const byPath = new Map(idx.docs.map((d) => [d.path, d]));
    expect(byPath.get("tracked.md")).toMatchObject({ tracked: true, source: "git-tracked" });
    expect(byPath.get("untracked.md")).toMatchObject({ tracked: false, source: "disk-extra" });
    expect(byPath.get("adr/0001-lite-single-instance-constraint.md")).toMatchObject({
      tracked: false,
      source: "disk-extra",
      status: "decision",
    });
    expect(idx.counts.docsMdGitTracked).toBe(gitTrackedMdCount());
    expect(idx.counts.docsMdUntrackedAdr).toBe(1);
    expect(idx.counts.docsMdDisk).toBe(idx.docs.length);
    expect(runGen(["--check"]).status).toBe(0);
  });

  it("新增未登记 .md 时 --check 判红并点名（ADR-0012 漏登记旧错回放）", () => {
    write("docs/adr/0012-auth-stack-migration.md", "# ADR-0012\n");
    const red = runGen(["--check"]);
    expect(red.status).toBe(1);
    expect(red.out).toContain("0012-auth-stack-migration.md");
    // 同批重出索引后恢复绿
    expect(runGen().status).toBe(0);
    expect(runGen(["--check"]).status).toBe(0);
  });

  it("新增已跟踪文档未重生成时 --check 判红并点名（#867 误标回放）", () => {
    write("docs/new-tracked.md", "# new tracked\n");
    git("add", "docs/new-tracked.md");
    const red = runGen(["--check"]);
    expect(red.status).toBe(1);
    expect(red.out).toContain("new-tracked.md");
    // 重生成后标为 git-tracked 且恢复绿
    expect(runGen().status).toBe(0);
    const entry = readIndex().docs.find((d) => d.path === "new-tracked.md");
    expect(entry).toMatchObject({ tracked: true, source: "git-tracked" });
    expect(runGen(["--check"]).status).toBe(0);
  });

  it("移除跟踪后 JSON 仍标已跟踪时 --check 判红", () => {
    git("rm", "-q", "--cached", "docs/new-tracked.md");
    const red = runGen(["--check"]);
    expect(red.status).toBe(1);
    expect(red.out).toContain("new-tracked.md");
    // 重生成后降为 disk-extra 且恢复绿
    expect(runGen().status).toBe(0);
    const entry = readIndex().docs.find((d) => d.path === "new-tracked.md");
    expect(entry).toMatchObject({ tracked: false, source: "disk-extra" });
    expect(runGen(["--check"]).status).toBe(0);
  });

  it("已跟踪文件磁盘删除时 --check 判红且生成直接失败", () => {
    rmSync(join(dir, "docs/tracked.md"));
    const red = runGen(["--check"]);
    expect(red.status).toBe(1);
    expect(red.out).toContain("tracked.md");
    // Git 已跟踪但磁盘缺失：生成不得产出与实物矛盾的索引
    const gen = runGen();
    expect(gen.status).toBe(1);
    expect(gen.out).toContain("tracked.md");
    // 恢复文件后重生成恢复绿
    write("docs/tracked.md", "# tracked\n");
    expect(runGen().status).toBe(0);
    expect(runGen(["--check"]).status).toBe(0);
  });

  it("Git 不可用时生成与 --check 均失败关闭（空 PATH 子进程）", () => {
    // 先生成合法索引，确保 --check 不是因为索引文件缺失而失败
    expect(runGen().status).toBe(0);
    const before = readFileSync(join(dir, "docs/docs-index.json"), "utf8");
    // process.execPath 是绝对路径，node 本身可启动；空 PATH 使 git 查找失败
    const gen = runGen([], { PATH: "" });
    expect(gen.status).toBe(1);
    expect(gen.out).toContain("git ls-files");
    expect(gen.out).toContain("执行失败");
    // 失败关闭不得改写既有索引，更不得产出假绿
    expect(readFileSync(join(dir, "docs/docs-index.json"), "utf8")).toBe(before);
    const check = runGen(["--check"], { PATH: "" });
    expect(check.status).toBe(1);
    expect(check.out).toContain("git ls-files");
    expect(check.out).toContain("执行失败");
  });

  it("索引删掉仍被 Git 跟踪的条目时 --check 判红（反向完整性）", () => {
    expect(runGen().status).toBe(0);
    const idx = readIndex() as unknown as { docs: { path: string }[] };
    idx.docs = idx.docs.filter((d) => d.path !== "tracked.md");
    writeFileSync(join(dir, "docs/docs-index.json"), JSON.stringify(idx, null, 2) + "\n", "utf8");
    const red = runGen(["--check"]);
    expect(red.status).toBe(1);
    expect(red.out).toContain("git 已跟踪但索引未登记");
    expect(red.out).toContain("tracked.md");
    // 重生成恢复绿
    expect(runGen().status).toBe(0);
    expect(runGen(["--check"]).status).toBe(0);
  });

  it("生成后 --check 通过且计数与 git 实测一致", () => {
    expect(runGen().status).toBe(0);
    expect(runGen(["--check"]).status).toBe(0);
    const idx = readIndex();
    expect(idx.counts.docsMdGitTracked).toBe(gitTrackedMdCount());
    // 无已跟踪文档被标 disk-extra，source 只取两值（#867 根因不得复发）
    const gitTracked = new Set(
      git("ls-files", "-z", "--", "docs")
        .split("\0")
        .filter((f) => f.startsWith("docs/") && f.toLowerCase().endsWith(".md"))
        .map((f) => f.slice("docs/".length)),
    );
    for (const d of idx.docs) {
      expect(d.tracked).toBe(gitTracked.has(d.path));
      expect(d.source).toBe(gitTracked.has(d.path) ? "git-tracked" : "disk-extra");
    }
    expect(idx.counts.docsMdUntrackedAdr).toBe(
      idx.docs.filter((d) => !d.tracked && d.path.startsWith("adr/")).length,
    );
  });
});
