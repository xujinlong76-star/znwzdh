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

function runScript(env: Record<string, string>) {
  try {
    const out = execFileSync(process.execPath, [SCRIPT], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ...env },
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
    const env: Record<string, string> = { ...process.env as Record<string, string> };
    delete (env as Record<string, string | undefined>).NAVHUB_PR_FILES;
    delete (env as Record<string, string | undefined>).NAVHUB_PR_FILES_FILE;
    delete (env as Record<string, string | undefined>).GITHUB_EVENT_PATH;
    const r = runScript(env);
    expect(r.status).toBe(0);
    expect(r.out).toContain("跳过");
  });

  it("GITHUB_EVENT_PATH 是 push 事件（无 pull_request）→ 跳过 exit 0", () => {
    const eventFile = join(dir, "push-event.json");
    writeFileSync(eventFile, JSON.stringify({ ref: "refs/heads/main" }), "utf8");
    const env: Record<string, string> = { ...process.env as Record<string, string>, GITHUB_EVENT_PATH: eventFile };
    delete (env as Record<string, string | undefined>).NAVHUB_PR_FILES;
    delete (env as Record<string, string | undefined>).NAVHUB_PR_FILES_FILE;
    const r = runScript(env);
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

/**
 * 真实历史错误样本证伪（2026-12-17）：不硬编码生成物路径，直接从 git 现场读
 * 已知『三生成物全 CONFLICT』的合并提交 diff，喂给守卫必须判红。
 * 这证明守卫不是只对人造夹具有效，而是真能拦住历史上反复发生的那类错误。
 */
describe("check-generated-not-in-pr：真实历史错误样本证伪", () => {
  const REAL_CONFLICT_MERGES = [
    { sha: "21cbd6c3f", label: "20 冲突合并（三生成物全 CONFLICT）" },
    { sha: "d07140b96", label: "9 冲突合并" },
    { sha: "b154b43d2", label: "9 冲突合并（依赖批）" },
  ];
  for (const { sha, label } of REAL_CONFLICT_MERGES) {
    it(`${sha} ${label} → 守卫判红 exit 1`, () => {
      let paths: string[];
      try {
        const out = execFileSync("git", ["diff", "--name-only", sha + "^", sha], {
          cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
        });
        paths = out.split(/\r?\n/).filter(Boolean);
      } catch (err) {
        // 不可达就让测试失败（假绿比假红更危险）；CI fetch-depth:0 下这三个 commit 必可达。
        throw new Error(`${sha} 历史样本不可达，无法证伪守卫：${(err as Error).message}`);
      }
      const gen = paths.filter((x) => /^docs\/(CODEBASE_FILE_INDEX\.md|docs-index\.json|metrics\.json)$/.test(x));
      expect(gen.length, `${sha} 应含三份生成物`).toBeGreaterThan(0);
      const r = runWithFiles(paths);
      expect(r.status, `${sha} 守卫应判红`).toBe(1);
      expect(r.out).toMatch(/PR 带了文档生成物/);
    });
  }
});

describe("check-generated-not-in-pr：GITHUB_EVENT_PATH 真实 PR 事件路径证伪", () => {
  it("通过 GITHUB_EVENT_PATH 传入 pull_request 事件（base...head 包含生成物）→ 守卫必须判红 exit 1", () => {
    const eventFile = join(dir, "pr-event-21cbd6c3f.json");
    const payload = {
      pull_request: {
        base: { sha: "ae7a1c69d510b00af63c715e69138ce9130fc525" },
        head: { sha: "23216eba1f8447f5f4d1ca09fc413dae7bde159c" },
      },
    };
    writeFileSync(eventFile, JSON.stringify(payload), "utf8");
    const env: Record<string, string> = {
      ...process.env as Record<string, string>,
      GITHUB_EVENT_PATH: eventFile,
    };
    delete (env as Record<string, string | undefined>).NAVHUB_PR_FILES;
    delete (env as Record<string, string | undefined>).NAVHUB_PR_FILES_FILE;
    try {
      const out = execFileSync(process.execPath, [SCRIPT], {
        cwd: REPO_ROOT,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env,
      });
      expect.fail(`预期守卫因 PR 带生成物而 exit 1，但实际 exit 0 输出：${out}`);
    } catch (error) {
      const e = error as { status?: number; stdout?: string; stderr?: string };
      expect(e.status).toBe(1);
      const combined = `${e.stdout ?? ""}${e.stderr ?? ""}`;
      expect(combined).toMatch(/PR 带了文档生成物/);
      expect(combined).toMatch(/docs\/CODEBASE_FILE_INDEX\.md/);
    }
  });
});
