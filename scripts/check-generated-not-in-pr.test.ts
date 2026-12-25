/**
 * `scripts/check-generated-not-in-pr.mjs` 的自测：PR 阶段禁带文档生成物的判据逐条覆盖。
 *
 * 覆盖：
 *   1. 非 PR 上下文（无 NAVHUB_PR_FILES / 无 GITHUB_EVENT_PATH）→ 跳过 exit 0；
 *   2. PR 含 docs/metrics.json → exit 1 且点名；
 *   3. PR 含 docs/CODEBASE_FILE_INDEX.md → exit 1；
 *   4. PR 含 docs/docs-index.json → exit 1；
 *   5. PR 只含普通文件 → exit 0；
 *   6. 前缀/子串不误报（docs/metrics.json.bak、archive/docs/metrics.json）→ exit 0；
 *   7. GITHUB_EVENT_PATH 是 push 事件（无 pull_request）→ 跳过 exit 0；
 *   8. NAVHUB_PR_FILES 为空列表 → exit 0。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(REPO_ROOT, "scripts/check-generated-not-in-pr.mjs");

let dir: string;

function runScript(env: Record<string, string | undefined>) {
  // 值 undefined = 从子进程环境里删掉该键（不能只 delete 副本：
  // 合并 process.env 会把 CI 注入的 GITHUB_EVENT_PATH 等加回来，
  // 「非 PR 上下文」用例在 PR CI 里就测成了真实 PR diff）。
  const merged: Record<string, string | undefined> = { ...process.env, ...env };
  for (const k of Object.keys(env)) if (env[k] === undefined) delete merged[k];
  try {
    const out = execFileSync(process.execPath, [SCRIPT], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: merged,
    });
    return { status: 0, out: String(out) };
  } catch (error) {
    const e = error as { status?: number; stdout?: string; stderr?: string };
    return { status: e.status ?? -1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

function runWithFiles(files: string[]) {
  return runScript({ NAVHUB_PR_FILES: files.join("\n"), GITHUB_EVENT_PATH: "" });
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "navhub-pr-gen-artifacts-"));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("check-generated-not-in-pr：上下文与跳过", () => {
  it("非 PR 上下文（无 NAVHUB_PR_FILES、无 GITHUB_EVENT_PATH）→ 跳过 exit 0", () => {
    const r = runScript({
      NAVHUB_PR_FILES: undefined,
      NAVHUB_PR_FILES_FILE: undefined,
      GITHUB_EVENT_PATH: undefined,
    });
    expect(r.status).toBe(0);
    expect(r.out).toContain("跳过");
  });

  it("GITHUB_EVENT_PATH 是 push 事件（无 pull_request）→ 跳过 exit 0", () => {
    const eventFile = join(dir, "push-event.json");
    writeFileSync(eventFile, JSON.stringify({ ref: "refs/heads/main" }), "utf8");
    const r = runScript({
      NAVHUB_PR_FILES: undefined,
      NAVHUB_PR_FILES_FILE: undefined,
      GITHUB_EVENT_PATH: eventFile,
    });
    expect(r.status).toBe(0);
    expect(r.out).toContain("跳过");
  });

  it("NAVHUB_PR_FILES 为空列表 → exit 0", () => {
    const r = runScript({ NAVHUB_PR_FILES: "", GITHUB_EVENT_PATH: "" });
    expect(r.status).toBe(0);
  });
});

describe("check-generated-not-in-pr：PR 含文档生成物必须拦下", () => {
  it("PR 含 docs/metrics.json → exit 1 且点名", () => {
    const r = runWithFiles(["apps/api/src/foo.ts", "docs/metrics.json"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("docs/metrics.json");
  });

  it("PR 含 docs/CODEBASE_FILE_INDEX.md → exit 1", () => {
    const r = runWithFiles(["docs/CODEBASE_FILE_INDEX.md"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("docs/CODEBASE_FILE_INDEX.md");
  });

  it("PR 含 docs/docs-index.json → exit 1", () => {
    const r = runWithFiles(["docs/docs-index.json", "README.md"]);
    expect(r.status).toBe(1);
    expect(r.out).toContain("docs/docs-index.json");
  });

  it("PR 只含普通文件 → exit 0", () => {
    const r = runWithFiles(["apps/api/src/foo.ts", "docs/specs/SPEC-x.md", "README.md"]);
    expect(r.status).toBe(0);
  });

  it("前缀/子串不误报：docs/metrics.json.bak、archive/docs/metrics.json → exit 0", () => {
    const r = runWithFiles(["docs/metrics.json.bak", "archive/docs/metrics.json", "docs/metrics.json.md"]);
    expect(r.status).toBe(0);
  });
});

describe("check-generated-not-in-pr：--staged 本地暂存闸（方案 B2 左移）", () => {
  function initTempRepo() {
    const repo = mkdtempSync(join(tmpdir(), "navhub-staged-gen-"));
    execFileSync("git", ["init", "-q"], { cwd: repo });
    return repo;
  }

  function runStaged(cwd: string, env: Record<string, string | undefined> = {}) {
    const merged: Record<string, string | undefined> = { ...process.env, ...env };
    for (const k of Object.keys(env)) if (env[k] === undefined) delete merged[k];
    try {
      const out = execFileSync(process.execPath, [SCRIPT, "--staged"], {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env: merged,
      });
      return { status: 0, out: String(out) };
    } catch (error) {
      const e = error as { status?: number; stdout?: string; stderr?: string };
      return { status: e.status ?? -1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
    }
  }

  it("暂存含 docs/metrics.json / docs-index.json / CODEBASE_FILE_INDEX.md → exit 1 并点名", () => {
    const repo = initTempRepo();
    try {
      execFileSync("node", ["-e", "require('fs').mkdirSync('docs',{recursive:true}); require('fs').writeFileSync('docs/metrics.json','{}')"], { cwd: repo });
      execFileSync("git", ["add", "docs/metrics.json"], { cwd: repo });
      const r = runStaged(repo, { NAVHUB_PR_FILES: undefined, GITHUB_EVENT_PATH: undefined });
      expect(r.status).toBe(1);
      expect(r.out).toContain("docs/metrics.json");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("暂存仅含普通文件或空暂存 → exit 0", () => {
    const repo = initTempRepo();
    try {
      const empty = runStaged(repo, { NAVHUB_PR_FILES: undefined, GITHUB_EVENT_PATH: undefined });
      expect(empty.status).toBe(0);
      execFileSync("node", ["-e", "require('fs').writeFileSync('normal.ts','export const x = 1;\\n')"], { cwd: repo });
      execFileSync("git", ["add", "normal.ts"], { cwd: repo });
      const ok = runStaged(repo, { NAVHUB_PR_FILES: undefined, GITHUB_EVENT_PATH: undefined });
      expect(ok.status).toBe(0);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("--staged 下 git 不可用时失败关闭 → exit 2", () => {
    const repo = initTempRepo();
    try {
      const r = runStaged(repo, { PATH: "", NAVHUB_PR_FILES: undefined, GITHUB_EVENT_PATH: undefined });
      expect(r.status).toBe(2);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
