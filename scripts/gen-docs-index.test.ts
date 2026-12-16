/**
 * docs 索引生成器（scripts/gen-docs-index.mjs）的判红自测。
 *
 * 2026-12-03 深研 M-14 的真实旧错回放：ADR-0012 入库时未同批重出
 * docs/docs-index.json，基线 --check 直接红。夹具在临时目录复刻同一形状：
 *   1. 生成后 --check 绿；
 *   2. 新增未登记 .md（模拟 ADR-0012 漏登记）→ --check 判红且点名该文件；
 *   3. 重出索引后恢复绿；
 *   4. 索引登记的文件被删 → --check 判红。
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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

function runGen(args: string[] = []) {
  try {
    const out = execFileSync(process.execPath, [join(dir, "scripts/gen-docs-index.mjs"), ...args], {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, out };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    return { status: err.status ?? 1, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
}

function readIndex(root = dir) {
  return JSON.parse(readFileSync(join(root, "docs/docs-index.json"), "utf8"));
}

function walkMdFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile() && e.name.toLowerCase().endsWith(".md")) out.push(full.slice(root.length + 1).split("\\").join("/"));
    }
  };
  walk(root);
  return out.sort();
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
  write("docs/adr/0001-first.md", "# ADR-0001\n");
  // deliverables 动态枚举夹具：一个子目录（含嵌套报告）+ 一个顶层报告
  write("deliverables/alpha/README.md", "# alpha\n");
  write("deliverables/alpha/sub/report.md", "# sub report\n");
  write("deliverables/beta.md", "# beta\n");
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("gen-docs-index", () => {
  it("生成后 --check 绿", () => {
    expect(runGen().status).toBe(0);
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

  it("索引登记的文件被删时 --check 判红", () => {
    rmSync(join(dir, "docs/adr/0001-first.md"));
    const red = runGen(["--check"]);
    expect(red.status).toBe(1);
    expect(red.out).toContain("0001-first.md");
  });

  it("deliverables 计数与清单由磁盘动态枚举（不是硬编码清单）", () => {
    expect(runGen().status).toBe(0);
    const idx = readIndex();
    const delivRoot = join(dir, "deliverables");
    const dirs = readdirSync(delivRoot, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
    const md = walkMdFiles(delivRoot);
    expect(idx.counts.deliverablesTopLevelDirs).toBe(dirs.length);
    expect(idx.counts.deliverablesMdReports).toBe(md.length);
    expect(idx.deliverables.topLevelDirs).toEqual(dirs);
    expect(idx.deliverables.mdReports).toEqual(md);
  });

  it("变异：新增 deliverables 子目录与 .md 报告后 --check 判红并点名（旧硬编码清单会漏报）", () => {
    expect(runGen().status).toBe(0);
    expect(runGen(["--check"]).status).toBe(0);
    write("deliverables/gamma/new-report.md", "# gamma\n");
    const red = runGen(["--check"]);
    expect(red.status).toBe(1);
    expect(red.out).toContain("gamma");
    // 同批重出索引后恢复绿
    expect(runGen().status).toBe(0);
    expect(runGen(["--check"]).status).toBe(0);
    rmSync(join(dir, "deliverables/gamma"), { recursive: true, force: true });
    expect(runGen().status).toBe(0);
  });

  it("docs 已跟踪标记按 git ls-files 动态计算（不是硬编码 87 份常量）", () => {
    // 夹具目录不是 git 仓库：git 不可用时回退磁盘枚举，tracked 全 false 且 notes 写明回退
    expect(runGen().status).toBe(0);
    const idx = readIndex();
    expect(idx.counts.docsMdGitTracked).toBe(0);
    expect(idx.notes.join("")).toContain("git");
  });
});

describe("gen-docs-index（git 已跟踪口径）", () => {
  let gdir: string;
  const gwrite = (rel: string, text: string) => {
    const p = join(gdir, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, text, "utf8");
  };
  const grun = (args: string[] = []) => {
    try {
      const out = execFileSync(process.execPath, [join(gdir, "scripts/gen-docs-index.mjs"), ...args], {
        cwd: gdir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      return { status: 0, out };
    } catch (e) {
      const err = e as { status?: number; stdout?: string; stderr?: string };
      return { status: err.status ?? 1, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
    }
  };

  beforeAll(() => {
    gdir = mkdtempSync(join(tmpdir(), "docs-index-git-test-"));
    mkdirSync(join(gdir, "scripts"), { recursive: true });
    copyFileSync(GENERATOR, join(gdir, "scripts/gen-docs-index.mjs"));
    gwrite("docs/_archive/README.md", "# archive\n");
    gwrite("docs/seo/CURRENT.md", "# seo\n");
    gwrite("scripts/INDEX.md", "# scripts\n");
    gwrite("deliverables/INDEX.md", "# deliverables\n");
    gwrite("docs/adr/0001-first.md", "# ADR-0001\n");
    execFileSync("git", ["init", "-q"], { cwd: gdir });
    execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: gdir });
    execFileSync("git", ["config", "user.name", "t"], { cwd: gdir });
    execFileSync("git", ["add", "docs", "scripts/INDEX.md", "deliverables/INDEX.md"], { cwd: gdir });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: gdir });
    // 提交后才落盘的 .md：git 未跟踪，应标 disk-extra
    gwrite("docs/untracked.md", "# untracked\n");
  });

  afterAll(() => {
    rmSync(gdir, { recursive: true, force: true });
  });

  it("已跟踪 .md 数 = git ls-files 实测，未跟踪 .md 标 disk-extra", () => {
    expect(grun().status).toBe(0);
    const idx = JSON.parse(readFileSync(join(gdir, "docs/docs-index.json"), "utf8"));
    expect(idx.counts.docsMdGitTracked).toBe(3);
    const untracked = idx.docs.find((d: { path: string }) => d.path === "untracked.md");
    expect(untracked?.tracked).toBe(false);
    expect(untracked?.source).toBe("disk-extra");
    const trackedAdr = idx.docs.find((d: { path: string }) => d.path === "adr/0001-first.md");
    expect(trackedAdr?.tracked).toBe(true);
    expect(trackedAdr?.source).toBe("git-tracked");
    expect(grun(["--check"]).status).toBe(0);
  });

  it("变异：新增已跟踪 .md 后 --check 判红并点名", () => {
    gwrite("docs/new-tracked.md", "# new\n");
    execFileSync("git", ["add", "docs/new-tracked.md"], { cwd: gdir });
    execFileSync("git", ["commit", "-q", "-m", "add doc"], { cwd: gdir });
    const red = grun(["--check"]);
    expect(red.status).toBe(1);
    expect(red.out).toContain("new-tracked.md");
  });
});
