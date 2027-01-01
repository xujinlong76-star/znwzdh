/**
 * `scripts/check-ci-gate.mjs` 的三项守卫（第 5 项 2026-10-25 run47，第 6 项 2026-10-29，
 * 第 7 项 2026-10-30）。
 *
 * 第 5 项管「后端 lint 到底哪边说了算」：CI 那一步若带 continue-on-error，退出码会被吞掉，
 * 所以同一份断言必须在被 ci-passed 聚合的阻塞作业里再跑一遍。2026-11-01 那一步已经硬化
 * （规则早就是 error、脚本带 --max-warnings 0），这条配对判据因此改成防守型：只在有人
 * 重新把 flag 加回来时才执勤。检查本身仍然**两个方向都会动**，夹具由真实 ci.yml 派生：
 *   1. 现状（那步是硬门禁）⇒ 绿，✅ 行写「后端 lint 步骤本身即为阻塞」；
 *   2. 现状 + 第二通道文件消失 ⇒ 仍然绿 —— 证明它不是「无论如何都要第二通道」的死规则；
 *   3. 把 continue-on-error 加回来 + 第二通道文件消失 ⇒ 红，话说清缺的是哪条通道；
 *      同一份 YAML 只要第二通道还在就不再报第 5 项（但第 7 项会催登记表标 soft）。
 *
 * 第 6 项管「一次根因只留一处红」，见下面 describe 的注释。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(REPO_ROOT, "scripts/check-ci-gate.mjs");
const REAL_CI = join(REPO_ROOT, ".github/workflows/ci.yml");
const GATE_TEST = join(REPO_ROOT, "apps/api/test/backend-lint-gate.test.ts");

let dir: string;

/** 跑脚本并返回 { status, out }：非零退出码在这里是被断言的结果，不是异常 */
function runGate(ciPath: string, gatePath: string) {
  try {
    const out = execFileSync(process.execPath, [SCRIPT], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, NAVHUB_CI_PATH: ciPath, NAVHUB_LINT_GATE_TEST: gatePath },
    });
    return { status: 0, out };
  } catch (error) {
    const e = error as { status?: number; stdout?: string; stderr?: string };
    return { status: e.status ?? -1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

function writeFixture(name: string, source: string): string {
  const path = join(dir, name);
  writeFileSync(path, source, "utf8");
  return path;
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "navhub-ci-gate-"));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("check-ci-gate 第 5 项：后端 lint 的阻塞通道", () => {
  /** 合成夹具：把真实 ci.yml 里那一步重新写成「允许失败」——只加一行，别的位置保持原样 */
  function softenedCi(): string {
    const source = readFileSync(REAL_CI, "utf8");
    // 工作区里 ci.yml 是 CRLF（检出时由 core.autocrlf 转换）：插行必须跟着同一行尾，
    // 否则夹具变成混行尾，判据读的就不再是「工作流改一行」那个真实形状。
    const eol = source.includes("\r\n") ? "\r\n" : "\n";
    const softened = source.replace(
      /(- run: pnpm run lint:backend\r?\n\s*id: backend-lint\r?\n)/,
      (_m, head: string) => `${head}        continue-on-error: true${eol}`,
    );
    expect(softened, "夹具没改到东西：ci.yml 里那一步的形状变了").not.toBe(source);
    return softened;
  }

  it("仓库现状：那一步本身就是阻塞 ⇒ 第 5 项不逼第二通道，✅ 行把口径说清", () => {
    const source = readFileSync(REAL_CI, "utf8");
    expect(source).not.toMatch(
      /- run: pnpm run lint:backend\s*\n(?:\s*id:\s*[A-Za-z0-9_-]+\s*\n)?\s*continue-on-error:\s*true/,
    );
    const res = runGate(REAL_CI, GATE_TEST);
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("后端 lint 步骤本身即为阻塞");
    expect(res.out).not.toContain("同口径断言");
  });

  it("不是死规则：现状下第二通道文件消失也照样绿（那一步的退出码没人吞）", () => {
    const res = runGate(REAL_CI, join(dir, "does-not-exist.test.ts"));
    expect(res.status, res.out).toBe(0);
    expect(res.out).not.toContain("同口径断言");
  });

  it("重新引入 continue-on-error 且没有第二通道 ⇒ 红：CI 全绿、本地必红的形状回来了", () => {
    const fixture = writeFixture("ci-lint-soft-again.yml", softenedCi());
    const res = runGate(fixture, join(dir, "does-not-exist.test.ts"));
    expect(res.status, res.out).not.toBe(0);
    expect(res.out).toContain("continue-on-error");
    expect(res.out).toContain("backend-lint-gate.test.ts");
  });

  it("同一份软化 YAML 只要第二通道还在 ⇒ 第 5 项闭嘴，改由第 7 项催登记表标 soft", () => {
    // 两条判据各管一头、互不顶班：第 5 项问「红有没有第二处会报」，第 7 项问「账说的是不是真话」。
    // 现状是两侧都硬 ⇒ 两条都不报；把 flag 加回来则两条各自亮起来。
    const fixture = writeFixture("ci-lint-soft-with-gate.yml", softenedCi());
    const res = runGate(fixture, GATE_TEST);
    expect(res.out).not.toContain("同口径断言");
    expect(res.status, res.out).not.toBe(0);
    expect(res.out).toContain("请补 soft: true");
  });
});

/**
 * 第 6 项：级联红收敛（2026-10-29，run 40835496871）。
 *
 * typecheck 一红 → 测试步骤被跳过 → junit 不存在 → 红灯光谱/台账/上传三步仍按
 * `!cancelled()` 跑，各自再判一次红。四处红淹没一个根因，所以「读产物的收尾步骤
 * 必须以生产者 outcome 为条件」必须是可执行断言，而不是 ci.yml 里一段会被顺手删掉的注释。
 *
 * 这一组还钉住一个**反向**坑：判定不能把生产者步骤自己当消费者。HEAD 上就是这么坏的
 * （步骤注释里写了「与 upload-artifact 的口径一致」，门禁对着干净的 ci.yml 报红），
 * 所以「现状绿」和「注释里出现 upload-artifact 依然绿」是两条独立断言。
 * 判定的三个分支（锚点自我排除 / 注释剥离 / ignore 豁免）在真实 ci.yml 上各只走一条路，
 * 因此它们本身的正反面在 scripts/lib/ci-workflow.test.ts 用合成片段逐个钉。
 */
describe("check-ci-gate 第 6 项：级联红收敛", () => {
  it("仓库现状：读产物的收尾步骤都带 outcome 守卫 ⇒ 绿", () => {
    const source = readFileSync(REAL_CI, "utf8");
    expect(source).toContain("!cancelled() && steps.vitest.outcome != 'skipped'");
    // E2E 例外（R3-04/CI-32，2026-12-08）：取证步骤用 if: always()，不再挂 outcome 守卫——
    // 超时取消时 !cancelled()/outcome 均为假，junit/trace 会随 job 一起丢。
    const e2eBlock = source.slice(source.indexOf("  test-e2e:"), source.indexOf("  docker-smoke:"));
    expect(e2eBlock).toContain("if: ${{ always() }}\n        run: node scripts/junit-summary.mjs junit-e2e-");
    expect(e2eBlock).toContain("if: ${{ always() }}\n        run: node scripts/ci-red-ledger.mjs --from junit-e2e-");
    // test-web 的账读的是 next build 产物（2026-10-29 泛化）：锚点是 web-build
    expect(source).toContain("id: web-build");
    expect(source).toContain("!cancelled() && steps.web-build.outcome != 'skipped'");
    // ISR 门禁挂在同一个锚点上，但用更严的 == 'success'（2026-10-30）
    expect(source).toContain("!cancelled() && steps.web-build.outcome == 'success'");
    const res = runGate(REAL_CI, GATE_TEST);
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("级联红已按产物生产者 outcome 收敛");
  });

  it("ISR 那一步的条件被删 ⇒ 红：预算常驻红会把整步 skipped，撤防不报错", () => {
    // 2026-10-29 起首屏预算红是常驻的（视频线在途），默认条件 ⇒ 下一步 `check-isr-routes`
    // 每轮 skipped，而 skipped 不判红：作业结论里只看见预算那一步，看不出 ISR 门禁
    // 已经连续几天没判过任何东西。登记表把它的锚点补上之后，删条件必须当场红。
    const source = readFileSync(REAL_CI, "utf8");
    const guardLine = /[ \t]*if: \$\{\{ !cancelled\(\) && steps\.web-build\.outcome == 'success' \}\}\r?\n/;
    expect(source).toMatch(guardLine);
    const weakened = source.replace(guardLine, "");
    expect(weakened).not.toMatch(guardLine);
    const res = runGate(writeFixture("ci-web-isr-unguarded.yml", weakened), GATE_TEST);
    expect(res.status).not.toBe(0);
    expect(res.out).toContain("test-web");
    expect(res.out).toContain("node scripts/check-isr-routes.mjs");
  });

  it("test-web 的守卫退回 if: always() ⇒ 红，账步骤与它的上传各点名一次", () => {
    const source = readFileSync(REAL_CI, "utf8");
    const guard = `!cancelled() && steps.web-build.outcome != 'skipped'`;
    expect(source.split(guard).length - 1).toBe(2);
    const weakened = source.replaceAll(guard, "always()");
    const res = runGate(writeFixture("ci-web-unguarded.yml", weakened), GATE_TEST);
    expect(res.status).not.toBe(0);
    // lint 一红 → build 被跳过 → `.next` 不存在：这两步各自再判一次红就是三处红，
    // 所以两处都得点名，不能只报第一条。
    expect(res.out).toContain("首屏预算账");
    expect(res.out).toContain("bundle-budget-report");
  });

  it("web-build 这个锚点被改名 ⇒ 红：test-web 的守卫静默失效必须看得见", () => {
    const orphaned = readFileSync(REAL_CI, "utf8").replace(/^(\s*)id: web-build\s*\r?\n/m, "");
    expect(orphaned).not.toContain("id: web-build");
    const res = runGate(writeFixture("ci-web-no-build-id.yml", orphaned), GATE_TEST);
    expect(res.status).not.toBe(0);
    expect(res.out).toContain("test-web");
    expect(res.out).toContain("级联判据挂在它上面");
  });

  it("SQLite 的守卫被删回 !cancelled() ⇒ 红，并点名「红灯光谱」", () => {
    const source = readFileSync(REAL_CI, "utf8");
    // ci.yml 的注释正文里也写了 steps.vitest.outcome（解释判据），所以只能比对完整守卫串
    const guard = `!cancelled() && steps.vitest.outcome != 'skipped'`;
    expect(source.split(guard).length - 1).toBeGreaterThan(0);
    const weakened = source.replaceAll(guard, "!cancelled()");
    expect(weakened).not.toContain(guard);
    const res = runGate(writeFixture("ci-sqlite-unguarded.yml", weakened), GATE_TEST);
    expect(res.status).not.toBe(0);
    expect(res.out).toContain("test-sqlite");
    expect(res.out).toContain("红灯光谱");
    expect(res.out).toContain("一次根因多处红");
  });

  it("E2E 的守卫被删 ⇒ 红（分片作业同样不许把缺产物当第二次红）", () => {
    // R3-04 之后 E2E 的守卫就是 always()：把它退回裸 !cancelled()（无 outcome 条件）
    // 同样必须红。只动 test-e2e 作业内 6 处取证步骤的 always()，不动撤防账那步的 always()。
    const source = readFileSync(REAL_CI, "utf8");
    const readers = [
      "run: node scripts/junit-summary.mjs junit-e2e-",
      "run: node scripts/ci-red-ledger.mjs --from junit-e2e-",
      "run: node scripts/test-telemetry.mjs --junit=junit-e2e-",
      "name: junit-e2e-",
      "name: playwright-report-",
      "name: test-results-e2e-",
    ];
    let weakened = source;
    for (const needle of readers) {
      const at = weakened.indexOf(needle);
      expect(at, `夹具里找不到取证步骤：${needle}`).toBeGreaterThan(-1);
      const ifAt = weakened.lastIndexOf("if: ${{ always() }}", at);
      expect(ifAt, `取证步骤没有 always() 守卫：${needle}`).toBeGreaterThan(-1);
      weakened =
        weakened.slice(0, ifAt) + "if: ${{ !cancelled() }}" + weakened.slice(ifAt + "if: ${{ always() }}".length);
    }
    expect(weakened).not.toBe(source);
    const res = runGate(writeFixture("ci-e2e-unguarded.yml", weakened), GATE_TEST);
    expect(res.status).not.toBe(0);
    expect(res.out).toContain("test-e2e");
  });

  it("测试步骤 id 消失 ⇒ 红：守卫挂在一个不存在的步骤上等于没有守卫", () => {
    const orphaned = readFileSync(REAL_CI, "utf8").replace(
      /^(\s*)id: vitest\s*\n/m,
      "",
    );
    // 行锚断言：coverage 作业有 `id: vitest-coverage`，子串包含会误报
    expect(orphaned).not.toMatch(/^[ \t]*id: vitest[ \t]*\r?\n/m);
    const res = runGate(writeFixture("ci-no-vitest-id.yml", orphaned), GATE_TEST);
    expect(res.status).not.toBe(0);
    expect(res.out).toContain("级联判据挂在它上面");
  });

  it("步骤注释里出现 upload-artifact / junit-summary ⇒ 不误判成遥测步骤", () => {
    const source = readFileSync(REAL_CI, "utf8");
    // 注释跟在产出 junit 的步骤正文之后 ⇒ 它属于那个步骤的切片，判定必须先看代码行
    const annotated = source.replace(
      /(        run: pnpm test --shard=[^\n]*\n)/,
      "$1        # 口径同 upload-artifact 与 scripts/junit-summary.mjs：缺 junit 就是遥测链路断了\n",
    );
    expect(annotated).not.toBe(source);
    const res = runGate(writeFixture("ci-comment.yml", annotated), GATE_TEST);
    expect(res.status, res.out).toBe(0);
  });

  it("给一个没登记的作业加上 error 上传 ⇒ 红：覆盖面漏了不该等事故才发现", () => {
    // 现状里三个带 error 上传的作业（test-sqlite / test-web / test-e2e）全在登记表里，
    // 所以「登记表齐全」这件事从来没被证明过。把同一个形状搬到 check-web-overlay
    // （它没有规则）——此前门禁一路绿灯，现在必须点名。
    // 2026-12-11 扩展删除后注入锚点改用同作业的 check-upstream-ref 步骤。
    const withReader = readFileSync(REAL_CI, "utf8").replace(
      /(      - run: node scripts\/check-upstream-ref\.mjs(\r?\n))/,
      (_match, line: string, eol: string) =>
        line +
        [
          "      - uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7",
          "        with:",
          "          name: overlay-drift-report",
          "          path: overlay-drift.json",
          "          if-no-files-found: error",
        ].join(eol) +
        eol,
    );
    expect(withReader).toContain("overlay-drift-report");
    const res = runGate(writeFixture("ci-unregistered-reader.yml", withReader), GATE_TEST);
    expect(res.status).not.toBe(0);
    expect(res.out).toContain("check-web-overlay");
    expect(res.out).toContain("没在级联登记表里登记");
  });
});

/**
 * 第 7 项：撤防账的接线（2026-10-30）。
 *
 * 默认条件是「上一步红 ⇒ 后面每一步 skipped」，而 skipped 不判红 ⇒ 作业结论只说明
 * 「没新增红」，不说明「门禁判过没有」。实战吃过的一次：10-29 起首屏预算常驻红，
 * test-web 的 ISR 路由门禁被整步跳过连着几天，结论一直写成「前端只有预算问题」。
 * `11108bf2` 补的是那一步的守卫；本项钉的是「其余没跑成的步骤必须点名」这件事
 * **还接在线上**——读数步骤在不在、条件是不是 always()、登记表里的 id 真不真存在、
 * 门禁形状的步骤有没有 id。
 *
 * 只钉接线、不判运行结果：把「有门禁没跑成」变成第二处红，等于把第 6 项刚压下去的
 * 级联红请回来。所以这里没有「撤防发生 ⇒ 脚本红」的用例，那类账是运行期的 ::warning。
 */
describe("check-ci-gate 第 7 项：撤防账接线", () => {
  /** 夹具一律用 LF 派生（CI 检出的那份文件就是 LF）；CRLF 由上面第 5/6 项读真实文件覆盖 */
  function source(): string {
    return readFileSync(REAL_CI, "utf8").replace(/\r\n/g, "\n");
  }

  /**
   * 按 run 里的字样定位它所属的整步（步骤起始行固定 6 空格 + "- "，到下一步或下一作业为止），
   * 交给 fn 改写。在**单步**范围内增删行，才不会牵动别的作业——撤防账是逐作业判定的。
   * 步骤尾部要一起取：ci.yml 里 `id:` 常常写在 `run:` 之后（YAML 键序不固定）。
   */
  function editStep(runNeedle: string, fn: (step: string[]) => string[], src = source()): string {
    const lines = src.split("\n");
    const at = lines.findIndex((l) => l.includes(runNeedle));
    expect(at, `夹具里找不到步骤：${runNeedle}`).toBeGreaterThan(-1);
    let start = at;
    while (start > 0 && !/^ {6}- /.test(lines[start])) start -= 1;
    let end = lines.length;
    for (let i = at + 1; i < lines.length; i += 1) {
      if (/^ {6}- /.test(lines[i]) || /^ {2}\S/.test(lines[i])) {
        end = i;
        break;
      }
    }
    return [...lines.slice(0, start), ...fn(lines.slice(start, end)), ...lines.slice(end)].join("\n");
  }

  it("仓库现状：12 个接入作业各有读数步骤 ⇒ 绿，✅ 行把记账范围说出来", () => {
    const res = runGate(REAL_CI, GATE_TEST);
    expect(res.status, res.out).toBe(0);
    // 29 道：数字是「有读数步骤盯着的门禁」，加一道就要同步这里，否则范围被夸大/缩小都没人看见。
    // 2026-11-01 后端 lint 硬化时它仍在册（登记表管「该跑的有没有跑成」，不管那步软硬），所以这里没变。
    // 2026-11-06 coverage 作业接入：+2 道门禁（vitest-coverage / coverage-threshold）→ 28。
    // 2026-11-06 E2E 隔离接线：+1 道（quarantine-e2e，不阻塞但必须进读数）→ 29。
    // 2026-11-07 九维评审 1-2：check-web-overlay 新增 gate-config-parity（四条构建路径配置同源）→ 30。
    // 2026-11-09：test-web 新增 web-no-explicit-any（显式 any 棘轮进 CI）→ 31。
    // 2026-11-21：check-web-overlay 新增 gate-hub-id（Batch 1 W2b hubId 校验）→ 32。
    // 任务 #10：补登已有 raw palette 门禁（+1）、聚合生成链 gate-generated（+1）、
    // Docker 启动/迁移 docker-runtime（+1）；独立 core mirror 检查被聚合入口覆盖（-1）→ 34。
    // W48：test-web +2（no-raw-palette / public-asset-size）、docker-smoke +1、check-web-overlay +1、
    // 独立 gate-core-mirrors -1（被 gate-generated 聚合覆盖）⇒ 35。
    // W199：test-web 再加 web-pseudo-guards、web-comment-only 两道（+2）⇒ 37。
    // #487（2026-12-07）：verify-gates 作业接入：+4 道（boundaries / docs-metrics /
    // file-index / docs-index）⇒ 41。
    // 2026-12-11 扩展删除：gate-extensions 步骤保留并改为 check-extensions
    // 断言已删扩展不回潮，登记表同步补登（±0）⇒ 41。
    // M3-4：响应式 PR 与 MCP HTTP 各补 1 道；仅响应式作业依赖 test-web 的类型判定。
    expect(res.out).toContain("撤防账已接线（12 个作业 / 54 道门禁有读数步骤；其中 6 个作业带可信度声明）");
    expect(source().split("run: node scripts/ci-defused-gates.mjs").length - 1).toBe(12);
  });

  it("删掉 test-web 的读数步骤 ⇒ 红：登记表只是愿望", () => {
    const weakened = editStep("ci-defused-gates.mjs --job test-web", () => []);
    expect(weakened).not.toContain("--job test-web");
    const res = runGate(writeFixture("ci-web-no-reporter.yml", weakened), GATE_TEST);
    expect(res.status).not.toBe(0);
    expect(res.out).toContain("test-web");
    expect(res.out).toContain("撤防账没接线");
  });

  it("读数步骤的条件退回默认 ⇒ 红：它自己就是最大的那条撤防", () => {
    const weakened = editStep("ci-defused-gates.mjs --job test-e2e", (step) =>
      step.filter((l) => !/^ {8}if: \$\{\{ always\(\) \}\}$/.test(l)),
    );
    expect(weakened).not.toBe(source());
    const res = runGate(writeFixture("ci-e2e-reporter-not-always.yml", weakened), GATE_TEST);
    expect(res.status).not.toBe(0);
    expect(res.out).toContain("test-e2e");
    expect(res.out).toContain("条件不是 always()");
  });

  it("steps 上下文没传进来 ⇒ 红：账每次只会报「读不到」，却没人看", () => {
    const weakened = editStep("ci-defused-gates.mjs --job test-sqlite", (step) =>
      step.filter((l) => !/NAVHUB_STEP_CONCLUSIONS| {8}env:/.test(l)),
    );
    expect(weakened).not.toContain(
      "NAVHUB_STEP_CONCLUSIONS: ${{ toJSON(steps) }}\n        run: node scripts/ci-defused-gates.mjs --job test-sqlite",
    );
    const res = runGate(writeFixture("ci-sqlite-no-steps-context.yml", weakened), GATE_TEST);
    expect(res.status).not.toBe(0);
    expect(res.out).toContain("test-sqlite");
    expect(res.out).toContain("toJSON(steps)");
  });

  it("登记表里的 id 被改名 ⇒ 红：账还在等它，YAML 里已经没有这一步", () => {
    const renamed = editStep("node scripts/check-bundle-budget.mjs", (step) =>
      step.map((l) => (l === "        id: web-budget" ? "        id: web-budget-v2" : l)),
    );
    expect(renamed).not.toContain("id: web-budget\n");
    const res = runGate(writeFixture("ci-web-budget-renamed.yml", renamed), GATE_TEST);
    expect(res.status).not.toBe(0);
    expect(res.out).toContain("id: web-budget 在作业里找不到");
  });

  it("新加一道门禁不给 id ⇒ 红：它被上游跳过时报不出名字", () => {
    // 注入锚点用仍在的已登记门禁步骤（2026-12-11 扩展删除后改 check-upstream-ref）。
    const injected = source().replace(
      "      - run: node scripts/check-upstream-ref.mjs\n",
      "      - run: node scripts/check-brand-newgate.mjs\n      - run: node scripts/check-upstream-ref.mjs\n",
    );
    expect(injected).toContain("check-brand-newgate.mjs");
    const res = runGate(writeFixture("ci-overlay-gate-no-id.yml", injected), GATE_TEST);
    expect(res.status).not.toBe(0);
    expect(res.out).toContain("check-brand-newgate.mjs");
    expect(res.out).toContain("没有 id");
  });

  it("新接入作业的准备步骤 id 被删 ⇒ 红：登记表失去对象，账会把「没跑成」记成「读不到」", () => {
    // 上一轮只有 test-web 的 web-budget 被点名过；这轮把同样口径套到新接的 4 个作业上，
    // 挑 check-isr-live 的 isr-hub（中枢启动）——它是 env 准备步骤，不是门禁：
    // 删掉 id 后 `toJSON(steps)` 里没这个键，撤防账就再也说不出「预览站没起来」这句话。
    const weakened = editStep('nohup node apps/api/src/main.ts > "$RUNNER_TEMP/hub.log"', (step) =>
      step.filter((l) => !/^ {8}id: isr-hub$/.test(l)),
    );
    expect(weakened).not.toContain("id: isr-hub");
    const res = runGate(writeFixture("ci-isr-hub-id-gone.yml", weakened), GATE_TEST);
    expect(res.status).not.toBe(0);
    expect(res.out).toContain("check-isr-live");
    expect(res.out).toContain("id: isr-hub 在作业里找不到");
  });

  it("未登记的作业跑读数脚本 ⇒ 红：接线跑在账前面，那一步每轮都白跑", () => {
    // 2ca11031 那轮用 test-postgres 当「暂未登记的作业」；它现已接线，改用今天唯一
    // 刻意不登记的 seo-audit-prod（手动/定时作业，多一处红不阻塞合并）。
    // 把 test-web 那一步的形状搬过去 ⇒ 必须点名，而不是让「脚本自己发的 ::warning」
    // 成为唯一线索（注解这轮 REST 实测读不到，能机器读的是作业日志）。
    const withRogue = editStep("node scripts/seo-audit.mjs", (step) => [
      ...step,
      "      - name: 撤防账（没跑成的门禁要点名）",
      "        id: defused-gates",
      "        if: ${{ always() }}",
      "        env:",
      "          NAVHUB_STEP_CONCLUSIONS: ${{ toJSON(steps) }}",
      "        run: node scripts/ci-defused-gates.mjs --job seo-audit-prod",
    ]);
    expect(withRogue).toContain("--job seo-audit-prod");
    const res = runGate(writeFixture("ci-seo-rogue-reporter.yml", withRogue), GATE_TEST);
    expect(res.status).not.toBe(0);
    expect(res.out).toContain("seo-audit-prod");
    expect(res.out).toContain("DEFUSED_GATES 里没有它");
  });

  it("注释里出现 ci-defused-gates.mjs ⇒ 不误判成「已接线」（判定只看代码行）", () => {
    // 与第 6 项「遥测判定先剥 YAML 注释」同一条铁律：解释口径的注释常提到脚本名。
    // 反向也要成立——否则「给某作业写一行注释」就能骗过门禁。
    // 钉在未登记的作业上：登记表里有它的话，这条断言就成了空断言。
    const annotated = editStep("node scripts/seo-audit.mjs", (step) => [
      "      # 撤防账见 scripts/ci-defused-gates.mjs（本作业刻意不登记）",
      ...step,
    ]);
    expect(annotated).toContain("# 撤防账见 scripts/ci-defused-gates.mjs");
    const res = runGate(writeFixture("ci-seo-comment-only.yml", annotated), GATE_TEST);
    expect(res.status, res.out).toBe(0);
  });
});


describe("CI workflow cancellation safety", () => {
  it("keeps in-progress runs alive so the required always() aggregate can report failures", () => {
    const source = readFileSync(REAL_CI, "utf8");
    expect(source).toContain("cancel-in-progress: false");
    const weakened = source.replace("cancel-in-progress: false", "cancel-in-progress: true");
    const res = runGate(writeFixture("ci-cancel-in-progress.yml", weakened), GATE_TEST);
    expect(res.status).not.toBe(0);
    expect(res.out).toContain("cancel-in-progress: false");
  });
});

/**
 * Playwright --with-deps 回退守卫（2026-12-22，PR #1269 复核 ISSUE-1/2）。
 *
 * 自托管 runner 的 apt 源经代理 403 时，`playwright install --with-deps` 的 apt 阶段
 * 判红、E2E/响应式整步没跑成；回退只装浏览器本体让测试照常真跑，依赖真缺失时
 * 浏览器启动失败、测试步照样判红。这条回退若被顺手删掉，403 一回来整步又没跑；
 * 若被改成 `|| true`，浏览器没装上也判绿——真假绿。两种退化都必须当场红，
 * 且回退触发时必须发 ::warning:: 注解，不能静默藏在日志里。
 *
 * 扫描面是 .github/workflows/ 全部 *.yml/*.yaml：以后任何 workflow 新增
 * --with-deps 安装点而没带同型回退，同样被拦，不靠人记得来登记。
 */
describe("Playwright --with-deps 回退守卫", () => {
  const WORKFLOWS_DIR = join(REPO_ROOT, ".github/workflows");

  /** 找出 source 里所有违规的 --with-deps 安装行（注释行不算，续行先拼接） */
  function violations(source: string): string[] {
    const joined = source.replace(/\\\r?\n[ \t]*/g, " ");
    const bad: string[] = [];
    for (const raw of joined.split(/\r?\n/)) {
      const line = raw.trim();
      if (line.startsWith("#")) continue;
      if (!line.includes("playwright install") || !line.includes("--with-deps")) continue;
      const fallback = line.slice(line.indexOf("--with-deps"));
      const ok =
        /\|\|\s*\{\s*echo "::warning::[^"]*";\s*pnpm exec playwright install chromium;\s*\}/.test(
          fallback,
        ) && !/\|\|\s*true\b/.test(line);
      if (!ok) bad.push(line);
    }
    return bad;
  }

  function installLines(source: string): number {
    return source
      .replace(/\\\r?\n[ \t]*/g, " ")
      .split(/\r?\n/)
      .filter(
        (l) =>
          !l.trim().startsWith("#") &&
          l.includes("playwright install") &&
          l.includes("--with-deps"),
      ).length;
  }

  it("全仓 workflow 的 --with-deps 安装行都带 ::warning:: 回退且无 || true", () => {
    const files = readdirSync(WORKFLOWS_DIR).filter((f) => /\.ya?ml$/.test(f));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const source = readFileSync(join(WORKFLOWS_DIR, file), "utf8");
      expect(violations(source), `${file} 有 --with-deps 安装行缺回退/带 || true`).toEqual([]);
    }
  });

  it("已知 4 处安装点都在（ci.yml×2、diy-layout-e2e.yml、responsive-nightly.yml）", () => {
    const count = (file: string) =>
      installLines(readFileSync(join(WORKFLOWS_DIR, file), "utf8"));
    expect(count("ci.yml")).toBe(2);
    expect(count("diy-layout-e2e.yml")).toBe(1);
    expect(count("responsive-nightly.yml")).toBe(1);
  });

  it("变异证伪：删回退、改 || true、回退无 warning 都被抓，合规行不误报", () => {
    const good =
      'pnpm exec playwright install --with-deps chromium || { echo "::warning::playwright --with-deps 失败，回退只装浏览器（系统依赖可能缺失）"; pnpm exec playwright install chromium; }';
    expect(violations(good)).toEqual([]);
    expect(violations("pnpm exec playwright install --with-deps chromium")).toHaveLength(1);
    expect(
      violations("pnpm exec playwright install --with-deps chromium || true"),
    ).toHaveLength(1);
    expect(
      violations(
        "pnpm exec playwright install --with-deps chromium || pnpm exec playwright install chromium",
      ),
    ).toHaveLength(1);
    // 注释里提到 --with-deps 不算安装点
    expect(violations("# playwright install --with-deps 说明")).toEqual([]);
  });
});
/**
 * 第 8 项（2026-12-16）：verify-gates 登记的每道门禁必须自带 if: always()。
 * 2026-12-16 CI 健康核查发现 file-line-ratchet / boundaries / generated-consistency
 * 三步没有 always()：首步一红就整步 skipped、当轮没有结论（只有撤防账事后点名）。
 * docs-metrics / file-index / docs-index 已由 b469debb5 补上，本组把「全部登记门禁
 * 都独立出结论」钉成可执行判据，新增门禁登进表后自动受管。
 */
describe("check-ci-gate 第 8 项：verify-gates 门禁独立出结论", () => {
  const VG_GATES = ["file-line-ratchet", "boundaries", "generated-consistency"];

  function source(): string {
    return readFileSync(REAL_CI, "utf8").replace(/\r\n/g, "\n");
  }

  /** 删掉指定步骤的 if: always() 行（只动那一步，不碰别的作业） */
  function withoutAlways(src: string, id: string): string {
    const at = src.indexOf(`id: ${id}\n`);
    expect(at, `夹具里找不到步骤：${id}`).toBeGreaterThan(-1);
    const ifAt = src.indexOf("        if: always()\n", at);
    expect(ifAt, `步骤 ${id} 没有 always()`).toBeGreaterThan(at);
    expect(ifAt - at).toBeLessThan(50); // 必须紧邻该步骤，不能误删别处的 always
    return src.slice(0, ifAt) + src.slice(ifAt + "        if: always()\n".length);
  }

  it("仓库现状：三道门禁各有 if: always() ⇒ 绿", () => {
    const src = source();
    for (const id of VG_GATES) expect(src).toContain(`id: ${id}\n        if: always()\n`);
    const res = runGate(REAL_CI, GATE_TEST);
    expect(res.status, res.out).toBe(0);
  });

  it("删掉 generated-consistency 的 always ⇒ 红：单道门禁用例证明判据不是靠另一道顶着", () => {
    const weakened = withoutAlways(source(), "generated-consistency");
    const res = runGate(writeFixture("ci-vg-no-consistency-always.yml", weakened), GATE_TEST);
    expect(res.status).not.toBe(0);
    expect(res.out).toContain("verify-gates");
    expect(res.out).toContain("generated-consistency");
    expect(res.out).toContain("if: always()");
  });

  it("三道门禁的 always 全删 ⇒ 红，且三个都被点名：覆盖面不漏报", () => {
    let weakened = source();
    for (const id of VG_GATES) weakened = withoutAlways(weakened, id);
    const res = runGate(writeFixture("ci-vg-no-always.yml", weakened), GATE_TEST);
    expect(res.status).not.toBe(0);
    for (const id of VG_GATES) expect(res.out).toContain(id);
  });

  it("注释里写 always() 不算接线：只看代码行", () => {
    // 把某一步的 always() 删掉，改为同步骤内一行注释提到 always —— 判据必须先剥注释
    const src = source();
    const at = src.indexOf("id: boundaries\n");
    expect(at).toBeGreaterThan(-1);
    const ifAt = src.indexOf("        if: always()\n", at);
    expect(ifAt - at).toBeLessThan(50);
    const commented =
      src.slice(0, ifAt) +
      "        # 条件应写 if: always()，这里故意只留注释\n" +
      src.slice(ifAt + "        if: always()\n".length);
    const res = runGate(writeFixture("ci-vg-comment-only-always.yml", commented), GATE_TEST);
    expect(res.status).not.toBe(0);
    expect(res.out).toContain("boundaries");
  });
});
