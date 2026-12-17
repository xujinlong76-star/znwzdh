/**
 * docs 索引生成器（scripts/gen-docs-index.mjs）的判红自测。
 *
 * 2026-12-03 深研 M-14 的真实旧错回放：ADR-0012 入库时未同批重出
 * docs/docs-index.json，基线 --check 直接红。夹具在临时目录复刻同一形状：
 *   1. 生成后 --check 绿；
 *   2. 新增未登记 .md（模拟 ADR-0012 漏登记）→ --check 判红且点名该文件；
 *   3. 重出索引后恢复绿；
 *   4. 索引登记的文件被删 → --check 判红；
 *   5. 已登记 GIT_TRACKED_DOCS 的文件被标 tracked=false/source=disk-extra
 *      → --check 语义校验判红（PR #867 chatgpt-handoff 误标回放）。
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

  it("已登记清单的文件被标 tracked=false/disk-extra 时 --check 判红（#867 语义校验回放）", () => {
    // docs/INDEX.md 在 GIT_TRACKED_DOCS 清单内，生成后应标 git-tracked
    write("docs/INDEX.md", "# index\n");
    expect(runGen().status).toBe(0);
    const idxPath = join(dir, "docs/docs-index.json");
    const idx = JSON.parse(readFileSync(idxPath, "utf8")) as {
      docs: { path: string; tracked: boolean; source: string }[];
    };
    const entry = idx.docs.find((d) => d.path === "INDEX.md");
    expect(entry).toMatchObject({ tracked: true, source: "git-tracked" });
    // 复刻 #867 旧错：已提交/已登记文件被标成未跟踪 disk-extra
    if (entry) {
      entry.tracked = false;
      entry.source = "disk-extra";
    }
    writeFileSync(idxPath, JSON.stringify(idx, null, 2) + "\n", "utf8");
    const red = runGen(["--check"]);
    expect(red.status).toBe(1);
    expect(red.out).toContain("INDEX.md");
    // 重出索引后恢复绿
    expect(runGen().status).toBe(0);
    expect(runGen(["--check"]).status).toBe(0);
  });
});
