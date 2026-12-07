/**
 * `scripts/check-pr-test-evidence.mjs` 的自测：正例/反例各覆盖，判据逐条动。
 *
 * 覆盖：
 *   1. 非 PR 上下文（无 env、无事件文件）→ 跳过 exit 0；
 *   2. 有效正文（有「测试证据」节 + 有实测内容的代码块；无已勾选框也通过——
 *      复选框是人工承诺，不作机读判据）→ exit 0；
 *   3. 缺「测试证据」节 → exit 1；
 *   4. 代码块只剩模板占位行 → exit 1；
 *   5. GITHUB_EVENT_PATH（pull_request 事件）取正文 → 与 2 同判据；
 *   6. GITHUB_EVENT_PATH 是 push 事件（无 pull_request.body）→ 跳过 exit 0。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(REPO_ROOT, "scripts/check-pr-test-evidence.mjs");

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

function runWithBody(body: string) {
  return runScript({ NAVHUB_PR_BODY: body, GITHUB_EVENT_PATH: "" });
}

const VALID = [
  "## 变更摘要",
  "",
  "修了一个缺陷。",
  "",
  "## 测试证据",
  "",
  "- [ ] 本地已跑 `pnpm verify`；若未跑，在下方写明跳过的原因",
  "- [ ] 新增/修改的**守卫类**测试做过反向验证",
  "",
  "```",
  "vitest run apps/api/test/foo.test.ts",
  "Test Files  1 passed (1) / Tests  3 passed (3)",
  "```",
  "",
  "## 风险与回滚",
  "",
  "- **风险等级**：低",
].join("\n");

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "navhub-pr-evidence-"));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("check-pr-test-evidence：上下文与跳过", () => {
  it("无 NAVHUB_PR_BODY 且无 GITHUB_EVENT_PATH → 跳过 exit 0", () => {
    const r = runScript({ GITHUB_EVENT_PATH: "" });
    delete process.env.NAVHUB_PR_BODY;
    const r2 = runScript({ GITHUB_EVENT_PATH: "" });
    expect(r2.status).toBe(0);
    expect(r2.out).toContain("跳过");
    expect(r.status).toBe(0);
  });

  it("GITHUB_EVENT_PATH 是 push 事件（无 pull_request.body）→ 跳过 exit 0", () => {
    const eventFile = join(dir, "push-event.json");
    writeFileSync(eventFile, JSON.stringify({ ref: "refs/heads/main" }), "utf8");
    const r = runScript({ GITHUB_EVENT_PATH: eventFile });
    expect(r.status).toBe(0);
    expect(r.out).toContain("跳过");
  });
});

describe("check-pr-test-evidence：正文判据", () => {
  it("有效正文 → exit 0", () => {
    const r = runWithBody(VALID);
    expect(r.status).toBe(0);
    expect(r.out).toContain("含测试证据");
  });

  it("缺「测试证据」节 → exit 1", () => {
    const r = runWithBody("## 变更摘要\n\n修了一个缺陷。\n");
    expect(r.status).toBe(1);
    expect(r.out).toContain("缺「## 测试证据」");
  });

  it("有节、有实测内容、无已勾选框 → exit 0（复选框不作机读判据）", () => {
    const r = runWithBody(
      ["## 测试证据", "", "- [ ] 本地已跑 `pnpm verify`", "", "```", "vitest run foo.test.ts", "Tests 3 passed (3)", "```"].join("\n"),
    );
    expect(r.status).toBe(0);
    expect(r.out).toContain("含测试证据");
  });

  it("代码块只剩模板占位行 → exit 1", () => {
    const r = runWithBody(
      [
        "## 测试证据",
        "",
        "- [x] 本地已跑 `pnpm verify`",
        "",
        "```",
        "（贴 3–10 行关键输出，不要贴整段日志）",
        "```",
      ].join("\n"),
    );
    expect(r.status).toBe(1);
    expect(r.out).toContain("仅");
  });

  it("GITHUB_EVENT_PATH 的 pull_request.body 同判据 → 有效 exit 0，缺节 exit 1", () => {
    const good = join(dir, "pr-event-good.json");
    writeFileSync(good, JSON.stringify({ pull_request: { body: VALID } }), "utf8");
    expect(runScript({ GITHUB_EVENT_PATH: good }).status).toBe(0);
    const bad = join(dir, "pr-event-bad.json");
    writeFileSync(bad, JSON.stringify({ pull_request: { body: "## 变更摘要\n\n无测试证据。\n" } }), "utf8");
    const r = runScript({ GITHUB_EVENT_PATH: bad });
    expect(r.status).toBe(1);
    expect(r.out).toContain("缺「## 测试证据」");
  });
});
