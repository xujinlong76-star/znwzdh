/**
 * verify 网关门禁触发面守卫（网关缺口 2，线144 定版 C+A）。
 *
 * 真实历史错误：scripts/verify.mjs 的网关路由策略新鲜度曾是条件 gate，
 * 触发面（apps/api/src/routes/ + packages/core/src/route-policy）小于提取器
 * 输入面（routes/** + apps/api/src/*.ts 顶层）——在顶层 server.ts 新增路由
 * 时本地 --changed 假绿；changedFiles() 只看 git diff，未跟踪新文件不在
 * 清单里，全部条件 gate 对新文件漏触发。
 *
 * 本测试用临时 git 仓 fixture 直接跑真脚本 scripts/verify.mjs --changed：
 *   - G2-1：只改一个已跟踪文档文件，stub 网关生成器写 marker；
 *     无条件 run 时 marker 必须存在（旧版 gate skip → marker 不存在 → 红）。
 *   - G2-2：无已跟踪改动、仅未跟踪 apps/api/src/routes/probe.ts，stub
 *     REST 契约生成器写 marker 作判别探针（网关步已无条件、不能判别
 *     changedFiles）；changedFiles 补未跟踪后 marker 必须存在
 *     （旧版 CHANGED=[]、REST gate skip → marker 不存在 → 红）。
 * 其余缺失 stub 的步骤失败属预期（靠 continue-on-failure 跑到目标步），
 * 不断言整体退出码为 0，只断言 marker 与目标步执行行。
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts", "verify.mjs");

interface FixtureResult {
  dir: string;
  output: string;
}

const fixtures: FixtureResult[] = [];

/** stub 脚本：被执行时写 marker 并 exit 0，证明对应门禁步真的跑了。 */
function markerStub(markerPath: string): string {
  return [
    'import { writeFileSync } from "node:fs";',
    `writeFileSync(${JSON.stringify(markerPath)}, "ran");`,
    "process.exit(0);",
    "",
  ].join("\n");
}

/**
 * 在临时目录建一个最小 git 仓：README + 一个写 marker 的 stub 脚本，
 * 全部已提交——stub 若未跟踪会自己进 changed 清单、污染判别。
 */
function makeRepo(stubName: string, markerName: string): string {
  const dir = mkdtempSync(join(tmpdir(), "navhub-verify-gateway-"));
  const git = (args: string[]) => {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")} 失败：${r.stderr}`);
  };
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "fixture@example.invalid"]);
  git(["config", "user.name", "fixture"]);
  git(["config", "commit.gpgsign", "false"]);
  writeFileSync(join(dir, "README.md"), "# fixture\n");
  mkdirSync(join(dir, "scripts"), { recursive: true });
  writeFileSync(join(dir, "scripts", stubName), markerStub(join(dir, markerName)));
  git(["add", "README.md", "scripts"]);
  git(["commit", "-q", "-m", "fixture"]);
  return dir;
}

/** 在 fixture 仓里跑真 verify.mjs --changed，返回合并输出。 */
function runVerifyChanged(dir: string): string {
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_OPTIONS: "" };
  delete env.VERIFY_BASE;
  const r = spawnSync(process.execPath, [SCRIPT, "--changed"], {
    cwd: dir,
    encoding: "utf8",
    timeout: 120_000,
    env,
  });
  return `${r.stdout ?? ""}${r.stderr ?? ""}`;
}

let g21: FixtureResult;
let g22: FixtureResult;

beforeAll(() => {
  // G2-1：纯文档改动（已跟踪 README 修改），网关步仍必须执行
  const repo1 = makeRepo("gen-hub-route-policy.mjs", "gateway-ran.txt");
  writeFileSync(join(repo1, "README.md"), "# fixture\n\n纯文档改动一行。\n");
  g21 = { dir: repo1, output: runVerifyChanged(repo1) };
  fixtures.push(g21);

  // G2-2：仅未跟踪的新路由文件，REST gate 探针必须被触发
  const repo2 = makeRepo("generate-rest-contract-types.mjs", "rest-ran.txt");
  mkdirSync(join(repo2, "apps", "api", "src", "routes"), { recursive: true });
  writeFileSync(join(repo2, "apps", "api", "src", "routes", "probe.ts"), "export {};\n");
  g22 = { dir: repo2, output: runVerifyChanged(repo2) };
  fixtures.push(g22);
}, 180_000);

afterAll(() => {
  for (const f of fixtures) rmSync(f.dir, { recursive: true, force: true });
});

describe("verify 网关门禁：无条件 check + 未跟踪文件进 changed 清单（缺口2）", () => {
  it("G2-1 纯文档改动下网关步仍执行（marker 落盘、输出有执行行无跳过行）", () => {
    expect(
      existsSync(join(g21.dir, "gateway-ran.txt")),
      "网关生成器没被执行：--changed 仍按触发面 skip 网关步",
    ).toBe(true);
    expect(g21.output).toContain("执行: 网关路由策略新鲜度");
    expect(g21.output).not.toContain("跳过 网关路由策略新鲜度");
  });

  it("G2-2 仅未跟踪新路由文件时条件 gate 仍被触发（REST 探针 marker 落盘）", () => {
    expect(
      existsSync(join(g22.dir, "rest-ran.txt")),
      "REST 探针没被执行：changedFiles 仍漏未跟踪文件",
    ).toBe(true);
    expect(g22.output).toContain("执行: REST 契约一致");
  });
});
