/**
 * 门禁清单的双向对照（scripts/check-gates-registry.mjs）。
 *
 * 这一条的性质：登记与接线**任意一侧漂移都不报错**，只会让人以为被保护着（或让下一个人
 * 把没有登记的命令顺手删掉）。所以每个方向都要用真实文件派生坏夹具，证明它确实会红：
 *   1. 登记了、模板里没有 → 红（以为在拦，其实没跑）；
 *   2. 模板里有、没登记 → 红（下一次重构会把它无声删掉）；
 *   3. pre-push 内层 runner 缺一枚 → 红；
 *   4. 登记为阻塞的 CI 作业不在 needs 里 / 新作业没登记 → 红；
 *   5. 清单本身坏了（重名）→ rc 2，不把「读不了清单」当成「没有门禁」。
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { classifyTestFile } from "./lib/gates-registry.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(REPO_ROOT, "scripts/check-gates-registry.mjs");
const REAL_REGISTRY = join(REPO_ROOT, "scripts/gates.json");
const REAL_HOOKS = join(REPO_ROOT, "scripts/install-git-hooks.mjs");
const REAL_CI = join(REPO_ROOT, ".github/workflows/ci.yml");
const REAL_PREPUSH = join(REPO_ROOT, "scripts/prepush-gates.mjs");

let dir: string;

function run(opts: { registry?: string; hooks?: string; ci?: string; prepush?: string } = {}) {
  const args = [SCRIPT];
  if (opts.registry) args.push("--registry", opts.registry);
  if (opts.hooks) args.push("--hooks", opts.hooks);
  if (opts.ci) args.push("--ci", opts.ci);
  if (opts.prepush) args.push("--prepush", opts.prepush);
  try {
    const out = execFileSync(process.execPath, args, {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, out };
  } catch (error) {
    const e = error as { status?: number; stdout?: string; stderr?: string };
    return { status: e.status ?? -1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

function writeFixture(name: string, content: string): string {
  const path = join(dir, name);
  writeFileSync(path, content, "utf8");
  return path;
}

/** 读真实文件 → 必须真的替换成功 → 落成夹具（否则用例会对着未变更的原文假绿） */
function derive(name: string, sourcePath: string, from: string | RegExp, to: string): string {
  const original = readFileSync(sourcePath, "utf8");
  const changed = original.replace(from, to);
  expect(changed, `${name}：派生没有命中，夹具等于原文`).not.toBe(original);
  return writeFixture(name, changed);
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "navhub-gates-registry-"));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("门禁清单：现状与双向对照", () => {
  it("仓库现状：三个方向都对得上 ⇒ rc 0", () => {
    const res = run();
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("门禁清单一致");
    // 钉**形状**不钉数值：门禁本来就会增减，把「12 枚」「9 个」写死等于
    // 每加一枚门禁都要回来改测试——2026-10-29 加两枚时实测被自己拦下。
    expect(res.out).toMatch(/pre-commit \d+ 枚/);
    expect(res.out).toMatch(/pre-push 外层 \d+ 枚 \+ 内层 \d+ 枚/);
    expect(res.out).toMatch(/CI \d+ 个作业/);
    expect(res.out).toContain("登记的测试文件全部存在");
    expect(res.out).toMatch(/\d+ 枚无专属测试，已声明理由/);
  });

  it("登记的测试文件不存在 ⇒ 红（写了 test 却没东西验证这枚门禁）", () => {
    const registry = JSON.parse(readFileSync(REAL_REGISTRY, "utf8"));
    const target = registry.gates.find((g: { name: string }) => g.name === "syntax");
    target.test = "scripts/does-not-exist.test.ts";
    const path = writeFixture("registry-missing-test.json", JSON.stringify(registry, null, 2));
    const res = run({ registry: path });
    expect(res.status, res.out).toBe(1);
    expect(res.out).toContain("门禁「syntax」登记的测试文件不存在");
    expect(res.out).toContain("does-not-exist.test.ts");
  });

  it("既没有 test 也没有 whyNoTest ⇒ rc 2（裸门禁不许入库）", () => {
    const registry = JSON.parse(readFileSync(REAL_REGISTRY, "utf8"));
    const target = registry.gates.find((g: { name: string }) => g.name === "syntax");
    delete target.test;
    const path = writeFixture("registry-no-test.json", JSON.stringify(registry, null, 2));
    const res = run({ registry: path });
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("缺 test");
  });

  it("test 与 whyNoTest 同时写 ⇒ rc 2（要么补测试，要么删掉 test）", () => {
    const registry = JSON.parse(readFileSync(REAL_REGISTRY, "utf8"));
    // 2026-12-11 扩展删除后 whyNoTest 样本改用 upstream-ref（同为 whyNoTest 门禁）。
    const target = registry.gates.find((g: { name: string }) => g.name === "upstream-ref");
    target.test = "scripts/check-syntax.test.ts";
    const path = writeFixture("registry-test-and-why.json", JSON.stringify(registry, null, 2));
    const res = run({ registry: path });
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("同时写了 test 与 whyNoTest");
  });

  it("登记了但 pre-commit 模板没接线 ⇒ 红（以为在拦，其实没跑）", () => {
    const hooks = derive("hooks-missing-syntax.mjs", REAL_HOOKS, /node scripts\/check-syntax\.mjs --staged \|\| exit 1\n/, "");
    const res = run({ hooks });
    expect(res.status, res.out).toBe(1);
    expect(res.out).toContain("check-syntax.mjs --staged");
    expect(res.out).toContain("以为在拦，其实没跑");
  });

  it("模板里多了一条未登记的命令 ⇒ 红", () => {
    // 2026-12-11 扩展删除后锚点改用仍在模板里的 check-upstream-ref 行。
    const hooks = derive(
      "hooks-extra-command.mjs",
      REAL_HOOKS,
      "node scripts/check-upstream-ref.mjs || exit 1",
      "node scripts/check-upstream-ref.mjs || exit 1\nnode scripts/check-qq.mjs || exit 1",
    );
    const res = run({ hooks });
    expect(res.status, res.out).toBe(1);
    expect(res.out).toContain("未登记的命令「scripts/check-qq.mjs」");
  });

  it("pre-push 外层命令没接线 ⇒ 红（含参数区分：staged 与 unpushed 是两枚）", () => {
    const hooks = derive(
      "hooks-missing-unpushed.mjs",
      REAL_HOOKS,
      /node scripts\/check-large-files\.mjs --unpushed \|\| exit 1\n/,
      "",
    );
    const res = run({ hooks });
    expect(res.status, res.out).toBe(1);
    expect(res.out).toContain("check-large-files.mjs --unpushed");
    // 同一脚本的 --staged 那枚仍在，不应被误报
    expect(res.out).not.toContain("check-large-files.mjs --staged");
  });

  it("pre-push 内层 runner 缺一枚 ⇒ 红（计划里没有 = 它不会跑）", () => {
    const prepush = writeFixture(
      "prepush-without-core-mirrors.mjs",
      'export function planGates() { return [{ id: "rest-contracts" }, { id: "scope-explicit" }, { id: "client-node-imports" }, { id: "test-mirror-pairs" }]; }\n',
    );
    const res = run({ prepush });
    expect(res.status, res.out).toBe(1);
    expect(res.out).toContain("「core-mirrors」");
    expect(res.out).toContain("planGates() 里没有");
  });

  it("登记为阻塞的 CI 作业不在 ci-passed.needs 里 ⇒ 红", () => {
    const ci = derive(
      "ci-needs-without-e2e.yml",
      REAL_CI,
      "test-e2e, test-responsive-pr, docker-smoke",
      "test-responsive-pr, docker-smoke",
    );
    const res = run({ ci });
    expect(res.status, res.out).toBe(1);
    expect(res.out).toContain("test-e2e");
    expect(res.out).toContain("不在 ci-passed.needs");
  });

  it("ci.yml 新增作业但清单没登记 ⇒ 红（新作业要先回答该不该拦合并）", () => {
    const original = readFileSync(REAL_CI, "utf8");
    const ci = writeFixture(
      "ci-extra-job.yml",
      original +
        "\n  test-qq:\n    name: 未登记作业\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hi\n",
    );
    const res = run({ ci });
    expect(res.status, res.out).toBe(1);
    expect(res.out).toContain("作业 test-qq 未在清单登记");
  });

  it("清单登记了不存在的 CI 作业 ⇒ 红", () => {
    const registry = JSON.parse(readFileSync(REAL_REGISTRY, "utf8"));
    registry.gates.push({ name: "ghost-job", when: "ci", job: "test-ghost", blocks: true, why: "夹具", test: "apps/web/test/ci-gate.test.ts" });
    const path = writeFixture("registry-ghost-job.json", JSON.stringify(registry, null, 2));
    const res = run({ registry: path });
    expect(res.status, res.out).toBe(1);
    expect(res.out).toContain("test-ghost");
    expect(res.out).toContain("在 ci.yml 里不存在");
  });

  it("清单本身坏了（重名）⇒ rc 2，不把「读不了清单」当成「没有门禁」", () => {
    const registry = JSON.parse(readFileSync(REAL_REGISTRY, "utf8"));
    registry.gates.push({ ...registry.gates[0] });
    const path = writeFixture("registry-duplicate-name.json", JSON.stringify(registry, null, 2));
    const res = run({ registry: path });
    expect(res.status, res.out).toBe(2);
    expect(res.out).toContain("name 重复");
  });
});

describe("apps/web 镜像的环境缺失分类（未 vendor 的检出）", () => {
  // apps/web 是生成镜像（generate-web-mirror.mjs 从 apps/web-overlay 合并式拷贝）：
  // 它登记的测试文件是 overlay 测试的镜像副本，未跑 mirror:web 的检出里必然缺失。
  // 那是环境前置，不是清单缺陷——必须报成一条环境缺失，而不是 N 条「登记文件不存在」假红。
  it("镜像源在位、目标缺失 ⇒ mirror-env-missing（环境前置，不是清单缺陷）", () => {
    const dir = mkdtempSync(join(tmpdir(), "navhub-gates-mirror-"));
    mkdirSync(join(dir, "apps/web-overlay/test"), { recursive: true });
    writeFileSync(join(dir, "apps/web-overlay/test/ci-gate.test.ts"), "x", "utf8");
    expect(classifyTestFile("apps/web/test/ci-gate.test.ts", dir)).toBe("mirror-env-missing");
    rmSync(dir, { recursive: true, force: true });
  });

  it("镜像目标在位 ⇒ exists", () => {
    const dir = mkdtempSync(join(tmpdir(), "navhub-gates-mirror-"));
    mkdirSync(join(dir, "apps/web/test"), { recursive: true });
    writeFileSync(join(dir, "apps/web/test/ci-gate.test.ts"), "x", "utf8");
    expect(classifyTestFile("apps/web/test/ci-gate.test.ts", dir)).toBe("exists");
    rmSync(dir, { recursive: true, force: true });
  });

  it("镜像源与目标都不在 ⇒ missing（真缺失仍要红，不 blanket 跳过）", () => {
    const dir = mkdtempSync(join(tmpdir(), "navhub-gates-mirror-"));
    expect(classifyTestFile("apps/web/test/ghost.test.ts", dir)).toBe("missing");
    rmSync(dir, { recursive: true, force: true });
  });

  it("apps/web 整树未 vendor、仅 overlay 源在位 ⇒ mirror-env-missing", () => {
    // 真实未 vendor 检出的形状：apps/web 镜像整树不在，overlay 事实源在位。
    const dir = mkdtempSync(join(tmpdir(), "navhub-gates-mirror-"));
    mkdirSync(join(dir, "apps/web-overlay/test"), { recursive: true });
    writeFileSync(join(dir, "apps/web-overlay/test/ci-gate.test.ts"), "x", "utf8");
    expect(existsSync(join(dir, "apps/web/test/ci-gate.test.ts"))).toBe(false);
    expect(classifyTestFile("apps/web/test/ci-gate.test.ts", dir)).toBe("mirror-env-missing");
    rmSync(dir, { recursive: true, force: true });
  });

  it("非 apps/web 路径按存在性直判（不受镜像语义影响）", () => {
    const dir = mkdtempSync(join(tmpdir(), "navhub-gates-mirror-"));
    expect(classifyTestFile("scripts/check-syntax.test.ts", dir)).toBe("missing");
    mkdirSync(join(dir, "scripts"), { recursive: true });
    writeFileSync(join(dir, "scripts/check-syntax.test.ts"), "x", "utf8");
    expect(classifyTestFile("scripts/check-syntax.test.ts", dir)).toBe("exists");
    rmSync(dir, { recursive: true, force: true });
  });

  it("仓库现状：未 vendor 的检出不把镜像测试报成 N 项假缺失", () => {
    const registry = JSON.parse(readFileSync(REAL_REGISTRY, "utf8"));
    const mirrorTests = registry.gates.flatMap((g: { test?: string | string[] }) =>
      (Array.isArray(g.test) ? g.test : g.test ? [g.test] : [])
        .map(String)
        .filter((t) => t.startsWith("apps/web/")),
    );
    expect(mirrorTests.length, "仓库确实登记了 apps/web 镜像测试").toBeGreaterThan(0);
    const anyMissing = mirrorTests.some((t) => !existsSync(join(REPO_ROOT, t)));
    const res = run();
    expect(res.status, res.out).toBe(0);
    if (anyMissing) {
      expect(res.out).toContain("环境缺失");
      expect(res.out).not.toContain("登记的测试文件不存在");
    }
  });
});

describe("生成物两接线点：步骤级接线坐标登记（check:generated / generated-consistency）", () => {
  // gates.json 的 when=ci 门禁按**作业**登记（validateRegistry 禁止 ci 门禁带 script），
  // 而这两处接线是**作业内步骤**：check-web-overlay 作业的 gate-generated（pnpm check:generated，
  // 六条生成链聚合纯校验）与 verify-gates 作业的 generated-consistency
  // （node scripts/check-generated-consistency.mjs）。作业级登记已闭环，步骤级坐标的
  // 事实源是 scripts/lib/ci-defused.mjs 的撤防表（gate-generated / generated-consistency），
  // gates.json 侧按既有惯例（public-asset-size / pseudo-guards 等条目）在宿主条目 why 里
  // 注明步骤级坐标。本块钉三处一致：ci.yml 步骤在场 ⇔ ci-defused 登记 ⇔ gates.json 注明。
  const REAL_DEFUSED = join(REPO_ROOT, "scripts/lib/ci-defused.mjs");

  /** 从 ci.yml 取某个作业的步骤块（按两级缩进的 job 头切分） */
  function jobBlock(source: string, jobName: string): string {
    const lines = source.split(/\r?\n/).map((l) => l.replace(/\r$/, ""));
    let start = -1;
    for (let i = 0; i < lines.length; i++) {
      if (/^  [a-zA-Z0-9_-]+:$/.test(lines[i]) && lines[i].slice(2, -1) === jobName) {
        start = i;
        break;
      }
    }
    expect(start, `ci.yml 里找不到作业 ${jobName}`).toBeGreaterThanOrEqual(0);
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) {
      if (/^  [a-zA-Z0-9_-]+:$/.test(lines[i])) {
        end = i;
        break;
      }
    }
    return lines.slice(start, end).join("\n");
  }

  /** 三处一致断言；任一处漂移即抛（供正反用例共用） */
  function assertGeneratedWiring(ci: string, defused: string, registry: { gates?: Array<{ name: string; why?: string }> }) {
    const overlayJob = jobBlock(ci, "check-web-overlay");
    if (!overlayJob.includes("id: gate-generated") || !overlayJob.includes("pnpm check:generated")) {
      throw new Error("check-web-overlay 作业缺 check:generated 步骤（id gate-generated）——接线被删而清单仍绿");
    }
    const verifyJob = jobBlock(ci, "verify-gates");
    if (!verifyJob.includes("id: generated-consistency") || !verifyJob.includes("check-generated-consistency.mjs")) {
      throw new Error("verify-gates 作业缺 generated-consistency 步骤——接线被删而清单仍绿");
    }
    if (!defused.includes('id: "gate-generated"')) {
      throw new Error('ci-defused.mjs 撤防表缺 gate-generated 登记——步骤 skipped 时账上没有它');
    }
    if (!defused.includes('id: "generated-consistency"')) {
      throw new Error('ci-defused.mjs 撤防表缺 generated-consistency 登记——步骤 skipped 时账上没有它');
    }
    const gates = registry.gates ?? [];
    const overlayGate = gates.find((g) => g.name === "check-web-overlay");
    if (!overlayGate?.why?.includes("gate-generated")) {
      throw new Error("gates.json 的 check-web-overlay 条目 why 缺 gate-generated 步骤级坐标注记");
    }
    const verifyGate = gates.find((g) => g.name === "verify-gates");
    if (!verifyGate?.why?.includes("generated-consistency")) {
      throw new Error("gates.json 的 verify-gates 条目 why 缺 generated-consistency 步骤级坐标注记");
    }
  }

  it("三处一致：ci.yml 步骤在场 + ci-defused 登记 + gates.json 注明 ⇒ 不抛（登记后绿）", () => {
    const ci = readFileSync(REAL_CI, "utf8");
    const defused = readFileSync(REAL_DEFUSED, "utf8");
    const registry = JSON.parse(readFileSync(REAL_REGISTRY, "utf8"));
    expect(() => assertGeneratedWiring(ci, defused, registry)).not.toThrow();
  });

  it("ci.yml 删掉 check:generated 步骤 ⇒ 红（接线被删而守卫仍绿 = 假绿）", () => {
    const ci = readFileSync(derive("ci-without-gate-generated.yml", REAL_CI, /      - run: pnpm check:generated\n        id: gate-generated\n/, ""), "utf8");
    const defused = readFileSync(REAL_DEFUSED, "utf8");
    const registry = JSON.parse(readFileSync(REAL_REGISTRY, "utf8"));
    expect(() => assertGeneratedWiring(ci, defused, registry)).toThrow("check:generated 步骤");
  });

  it("ci.yml 删掉 generated-consistency 步骤 ⇒ 红", () => {
    const ci = readFileSync(derive("ci-without-generated-consistency.yml", REAL_CI, /        id: generated-consistency\n        run: node scripts\/check-generated-consistency\.mjs\n/, ""), "utf8");
    const defused = readFileSync(REAL_DEFUSED, "utf8");
    const registry = JSON.parse(readFileSync(REAL_REGISTRY, "utf8"));
    expect(() => assertGeneratedWiring(ci, defused, registry)).toThrow("generated-consistency 步骤");
  });

  it("ci-defused 撤防表漏登 generated-consistency ⇒ 红（步骤 skipped 时账上没有它）", () => {
    const ci = readFileSync(REAL_CI, "utf8");
    const defused = readFileSync(derive("ci-defused-without-consistency.mjs", REAL_DEFUSED, /        id: "generated-consistency",\n        label: "生成物一致性（check-generated-consistency）",\n/, ""), "utf8");
    const registry = JSON.parse(readFileSync(REAL_REGISTRY, "utf8"));
    expect(() => assertGeneratedWiring(ci, defused, registry)).toThrow("generated-consistency 登记");
  });

  it("gates.json 条目漏登步骤级坐标注记 ⇒ 红（构造坏清单：接线在跑但清单不知道它存在）", () => {
    const ci = readFileSync(REAL_CI, "utf8");
    const defused = readFileSync(REAL_DEFUSED, "utf8");
    const registry = JSON.parse(readFileSync(REAL_REGISTRY, "utf8"));
    registry.gates.find((g: { name: string }) => g.name === "check-web-overlay").why = "覆写层门禁（模拟已含 gate-generated 步骤级注记）";
    registry.gates.find((g: { name: string }) => g.name === "verify-gates").why = "门禁接线作业（无步骤级注记的坏清单）";
    expect(() => assertGeneratedWiring(ci, defused, registry)).toThrow("generated-consistency 步骤级坐标注记");
  });
});
