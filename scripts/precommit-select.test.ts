/**
 * pre-commit 选测器自检。
 *
 * 为什么需要它：收窄是「少跑」的策略，**漏选不会报错**——它只会安静地少跑几条测试。
 * 上一轮就踩过两次：① 收窄只影响日志、实际仍跑整棵目录；
 * ② 复数归一阈值写错，`jobs.ts` 收不到 `backup-restore-job.test.ts`。
 * 两次都不报错，只能靠人肉核对「到底跑了哪些文件」才发现。
 * ③ 是这一轮补的另一头：词根命中面过宽不会报错，只会**白跑**（改一个
 *    check-*.mjs 拖进整族 12 个文件，收窄等于没做）。两个方向都要断言。
 *
 * 这里把「哪些改动 → 应该选中哪些文件」固定成断言。选测器是生成物
 * （`.git/hooks/navhub-precommit-tests.mjs`），所以先重装再跑；
 * 用 `NAVHUB_PRECOMMIT_FILES` 注入改动集、`NAVHUB_PRECOMMIT_DRYRUN=1` 只看不跑。
 * U-385（2026-11-21）：选测器不再由 pre-commit 默认调用，改为按需工具，
 * 但生成逻辑与本自检保持不变——“少跑”策略的漏选风险仍在，断言仍须守住。
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const ROOT = process.cwd();
// 生成物在公共钩子目录：linked worktree 里 .git 是文件，join(ROOT, '.git', 'hooks')
// 不存在；--git-path hooks 在主库返回 .git/hooks、在 worktree 返回公共 .git/hooks。
function repoHooksDir(): string {
  try {
    return resolve(execFileSync("git", ["rev-parse", "--git-path", "hooks"], { encoding: "utf-8", cwd: ROOT }).trim());
  } catch {
    return join(ROOT, ".git", "hooks");
  }
}
const PAYLOAD = join(repoHooksDir(), "navhub-precommit-tests.mjs");

beforeAll(() => {
  // 选测器是生成物：先按当前生成源重装，保证测的是最新逻辑
  execFileSync(process.execPath, ["scripts/install-git-hooks.mjs"], { cwd: ROOT, stdio: "ignore" });
  expect(existsSync(PAYLOAD)).toBe(true);
});

/** 返回本次会被交给 vitest 的测试文件（空数组表示 SKIP 或全部被跳过） */
function select(changed: string[], extraEnv: Record<string, string> = {}): string[] {
  /**
   * 口径开关不许从外层继承：`NAVHUB_PRECOMMIT_SCOPE=all` / `NO_GRAPH=1` 会把选测器
   * 挪到另一条分支上，而下面的断言写的是「按图」的取舍——泄漏进来要么假绿要么假红。
   * 同一族泄漏在 `commit-atomicity.test.ts`（2026-10-29，4 例假绿）和
   * `safe-commit.test.ts`（2026-10-30，放行理由漏进来改了守卫分支）各踩过一次。
   * 整族剥而不是点名：`extraEnv` 在剥除之后合并，所以真要走对照臂的用例照样能显式注入。
   */
  const inherited = { ...process.env };
  for (const key of Object.keys(inherited)) {
    if (key.startsWith("NAVHUB_PRECOMMIT_")) delete inherited[key];
  }
  const out = execFileSync(process.execPath, [PAYLOAD], {
    cwd: ROOT,
    encoding: "utf8",
    env: {
      ...inherited,
      NAVHUB_PRECOMMIT_FILES: changed.join(","),
      NAVHUB_PRECOMMIT_DRYRUN: "1",
      ...extraEnv,
    },
  });
  const line = out.split(/\r?\n/).find((l) => l.startsWith("DRYRUN_FILES="));
  // 没打印说明走的是 SKIP 分支（没有任何匹配目标）
  if (!line) return [];
  return JSON.parse(line.slice("DRYRUN_FILES=".length)) as string[];
}

// 与 narrowTests 的 listTestFiles 同口径：递归数某目录下 *.test.ts
// （含子目录），不是只数顶层。词根臂比例式的分母取回退全集时用。
function countTestFiles(dir: string): number {
  let n = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) n += countTestFiles(join(dir, e.name));
    else if (e.name.endsWith(".test.ts")) n += 1;
  }
  return n;
}

// mock 卫生兜底：isolate:false 下同 worker 的后续文件会看到本文件留下的
// 跨模块 mock 与 process.env 改写，这里统一清掉。
afterAll(() => {
  vi.resetModules();
});

// 选测器要现场遍历依赖图并 spawn 子进程，全量套件里磁盘 IO 竞争激烈时
// 单用例实测会越过 vitest 默认的 30s（单跑约 6~13s）。断言口径不放宽，只放宽预算。
describe("pre-commit 选测：改动 → 测试文件", { timeout: 120_000 }, () => {
  it("改 routes/backup.ts：backup 自己的测试在，且按图把经 server 引导的测试也带上", () => {
    const files = select(["apps/api/src/routes/backup.ts"]);
    expect(files).toContain("apps/api/test/backup-async-api.test.ts");
    // 图的口径是「谁（传递地）引用了它」：routes/backup.ts ← server.ts ← 引导整个服务的
    // api 测试。名字与 backup 无关的用例因此也会入选——它们确实在启动期加载这条路由，
    // 旧词根口径只选 3 个（把这类漏选当成了「收窄成功」）。
    expect(files).toContain("apps/api/test/plugins-api.test.ts");
    // 反向的取舍：backup-restore-job.test.ts 只 import jobs.ts，不 import 本路由，
    // 所以改路由不再顺带跑它（词根只作回退，见下一条用例）。任务执行器的改动仍由
    // 改 jobs.ts 选中它（本文件第 6 条用例钉住）。
    expect(files.length).toBeGreaterThan(50);
    // 但仍小于整棵 apps/api/test：收窄还在，只是依据从名字换成了依赖。
    // 总数取目录实时计数——写死的快照每新增一个 api 测试就假红一次
    // （本次提交新增 assets-icon-fallback.test.ts 后，选中数正好顶穿了旧的 128）。
    const apiTestTotal = readdirSync(join(ROOT, "apps/api/test")).filter((f) => f.endsWith(".test.ts")).length;
    expect(files.length).toBeLessThan(apiTestTotal);
  });

  it("NAVHUB_PRECOMMIT_NO_GRAPH=1 只走旧词根口径（test-impact --diff 的对照臂）", () => {
    // 回放工具拿它当「旧启发式会选什么」的真值，而不是在 CLI 里再实现一份词根逻辑。
    // 两边一旦漂移，这个开关会先红。
    const withGraph = select(["apps/api/src/routes/backup.ts"]);
    const noGraph = select(["apps/api/src/routes/backup.ts"], { NAVHUB_PRECOMMIT_NO_GRAPH: "1" });
    expect(withGraph).toContain("apps/api/test/plugins-api.test.ts");
    expect(noGraph).not.toContain("apps/api/test/plugins-api.test.ts");
    expect(noGraph).toContain("apps/api/test/backup-async-api.test.ts");
    expect(noGraph.length).toBeGreaterThan(0);
    expect(noGraph.length).toBeLessThan(withGraph.length);
  });

  it("改 check-bundle-budget.mjs：通用词根不许把同前缀族整族拖进来", () => {
    // 曾经的过度匹配：词根 check 命中 scripts 下 11/N 个测试文件名，「按名字收窄」
    // 于是选出 12 个——离整棵只差一点，收窄等于没做。判据是词根的**广度**，
    // 不是把 check 这类词手工加进黑名单（那样下一个动词会再踩一次）。
    // 图优先时同前缀族经 import 边入选，词根广度走不到；强制走词根回退臂，
    // 这条才真正钉住词根广度（≤3）。
    const files = select(["scripts/check-bundle-budget.mjs"], { NAVHUB_PRECOMMIT_NO_GRAPH: "1" });
    expect(files).toContain("scripts/check-bundle-budget.test.ts");
    expect(files.some((f) => /typecheck|check-syntax|check-large-files|check-committed-refs/.test(f))).toBe(false);
    expect(files.length).toBeLessThanOrEqual(3);
  });

  it("收窄是量级上的收窄，不是日志上的一句「已收窄」", () => {
    const narrowed = select(["scripts/check-bundle-budget.mjs"]);
    const whole = select(["scripts/check-bundle-budget.mjs"], { NAVHUB_PRECOMMIT_SCOPE: "all" });
    expect(whole.length).toBeGreaterThan(20);
    expect(narrowed.length * 4).toBeLessThan(whole.length);
  });

  it("专属词根没有对应测试时，退回同前缀族，而不是整棵（只准变准，不准变宽）", () => {
    // 若把层级写成「sharp 命中不了 → 整棵」，改一个 qq 无对应测试的 check-qq 脚本
    // 反而比修之前跑得更久。这条钉住「本次改动只会更准」这个不变量。
    // 图优先时本文件自身因字面量成图边入选，词根分层走不到；强制走词根回退臂。
    const narrowed = select(["scripts/check-qq-no-such-script.mjs"], { NAVHUB_PRECOMMIT_NO_GRAPH: "1" });
    const whole = select(["scripts/check-qq-no-such-script.mjs"], { NAVHUB_PRECOMMIT_SCOPE: "all" });
    expect(narrowed.length).toBeGreaterThan(0);
    expect(narrowed.length).toBeLessThan(whole.length);
  });

  it("目录名当词根时的噪声：改选测器自己不再整棵跑，但内容相关的测试要收到", () => {
    // scripts 这个词出现在 54/65 个测试文件的内容里（到处都是 scripts/ 路径），
    // 它一混进内容层就「整族都提到」，把真正相关的 install 一起淹掉 → 退回整棵。
    // 内容层用同一条判别力规则后：既收窄了，又保住只有内容层才能找到的耦合
    // （precommit-select 就是用 execFileSync 跑生成物来断言的）。
    const files = select(["scripts/install-git-hooks.mjs"]);
    expect(files).toContain("scripts/precommit-select.test.ts");
    // 后续随门禁扩展自然增长：pre-push-check、check-no-raw-palette 与
    // precommit-generated-b2 都是 install-git-hooks 的真实消费者，不是词根噪声；
    // 仍必须显著小于整棵 scripts（与下一条词根臂同口径：上限 16 + 比例式 < 1/4）。
    expect(files).toContain("scripts/check-hooks-fresh.test.ts");
    expect(files).toContain("scripts/pre-push-check.test.ts");
    expect(files).toContain("scripts/check-no-raw-palette.test.ts");
    expect(files).toContain("scripts/precommit-generated-b2.test.ts");
    expect(files).toContain("apps/web/test/ci-gate.test.ts");
    expect(files).toContain("apps/web/test/overlay-drift-gate.test.ts");
    const scriptsTotal = countTestFiles(join(ROOT, "scripts"));
    expect(files.length).toBeLessThanOrEqual(16);
    expect(files.length * 4).toBeLessThan(scriptsTotal);
  });

  it("目录名当词根时的噪声（词根臂）：不回整棵，内容相关测试仍在", () => {
    // 图臂的 ≤10 只量图可达集（今天恰好 10 个，零余量）；词根回退臂
    // （NAVHUB_PRECOMMIT_NO_GRAPH=1）今天实测 11 个，此前无任何断言。
    // 其中 4 个是 install 子串带进来的噪声——内容里含 install 字串
    // （web-install / self-installer / pnpm install 等），与
    // install-git-hooks.mjs 本身无关；其余 7 个与图臂重合，是真消费者。
    // 判据沿用同文件「收窄是量级上的收窄」的比例式，但分母必须是词根臂
    // 自己的回退全集——scripts/ 递归总数（现 65，含 lib/），而不是全仓
    // SCOPE=all 的 778：分母取 778 时，连「退回整棵 scripts」（65 个，
    // 65×4=260 < 778）都放得过，界等于不存在。现值 11×4=44 < 65，
    // 上限 16 个；门禁扩展加真消费者时不假红，词根泄漏回整棵时才红。
    const files = select(["scripts/install-git-hooks.mjs"], { NAVHUB_PRECOMMIT_NO_GRAPH: "1" });
    const scriptsTotal = countTestFiles(join(ROOT, "scripts"));
    expect(files).toContain("scripts/precommit-select.test.ts");
    expect(files).toContain("scripts/check-hooks-fresh.test.ts");
    expect(files.length).toBeGreaterThan(0);
    expect(files.length * 4).toBeLessThan(scriptsTotal);
  });

  it("改 src/jobs.ts：必须带上 backup-restore-job（复数归一回归）", () => {
    // 曾经的 bug：单数形式要求 ≥4 字符，jobs → job 只有 3 字符被拒，
    // 于是「改任务执行器」却不跑「任务执行器最直接的测试」。
    // 图优先时 backup-restore-job 经 import 边入选，stemHit 走不到；
    // 强制走词根回退臂，这条才真正钉住复数归一阈值（>=3）。
    const files = select(["apps/api/src/jobs.ts"], { NAVHUB_PRECOMMIT_NO_GRAPH: "1" });
    expect(files).toContain("apps/api/test/backup-restore-job.test.ts");
    expect(files).toContain("apps/api/test/jobs.test.ts");
  });

  it("改恢复页面：带上页面守卫与两个全仓门禁", () => {
    const files = select(["apps/web-overlay/src/app/admin/data/restore/page.tsx"]);
    expect(files).toContain("apps/web/test/restore-page-guard.test.ts");
    // 全仓扫描门禁：任何 UI 改动都要跑，否则 a11y 回归会从钩子溜过去
    expect(files).toContain("apps/web/test/field-names.test.ts");
    expect(files).toContain("apps/web/test/keyboard-activation.test.ts");
  });

  it("e2e 用例不进 vitest（只选中「引用它」的 vitest 测试）", () => {
    // e2e 由 Playwright 跑，选测器不把它交给 vitest；但图会选中测试里提到这个 spec 的
    // vitest 用例（precommit-select 自己就内嵌了这个路径）——那是真的依赖，不是误选。
    const files = select(["e2e/admin-restore-async.spec.ts"]);
    expect(files.length).toBeGreaterThan(0);
    expect(files.every((f) => f.endsWith(".test.ts"))).toBe(true);
    expect(files.some((f) => f.startsWith("e2e/"))).toBe(false);
  });

  it("图能解释的改动按图收窄：未引用的文件也不会把整棵拖进来", () => {
    // zzz-unrelated 没有任何测试 import 它；图仍会命中「扫描 apps/api/src 目录」的测试。
    // 旧口径靠名字收窄 → 一个词根都命中不了 → 退回整棵 128 个。
    const files = select(["apps/api/src/routes/zzz-unrelated.ts"]);
    expect(files.length).toBeGreaterThan(0);
    expect(files.length).toBeLessThan(20);
    expect(files).toContain("apps/api/test/backend-lint-gate.test.ts");
    expect(files).not.toContain("apps/api/test/backup-async-api.test.ts");
  });

  it("非代码文件也查图：JSON 落在目录扫描守卫上，不再整棵兜底", () => {
    // 旧实现只在暂存集含代码后缀时才建图，apps/api/src/**.json 一律退回整棵 apps/api/test。
    // 图里真读这个目录的门禁（backend-lint-gate）就是消费者，按图收窄才是准的。
    const files = select(["apps/api/src/xqzv-config.json"]);
    expect(files).toContain("apps/api/test/backend-lint-gate.test.ts");
    expect(files.length).toBeLessThan(20);
  });

  it("图与词根都给不出线索时回退整棵（宁可多跑，不可漏跑）", () => {
    // 对照臂：关掉图、词干 xqzv-config 又命中不了任何测试 → 退回整棵 apps/api/test
    const files = select(["apps/api/src/xqzv-config.json"], { NAVHUB_PRECOMMIT_NO_GRAPH: "1" });
    expect(files.length).toBeGreaterThan(100);
  });

  it("只改没有被任何测试引用的文档：一个测试都不跑（SKIP）", () => {
    // 路径拆成两段写：整体字面量会让本文件自己成为该文档的消费者（图里出现一条边），
    // 断言就变成「选中自己」，测不出 SKIP 分支。
    const doc = "doc" + "s/zzz-unreferenced.md";
    expect(select([doc])).toEqual([]);
  });

  it("只改台账：选中的是读它的那条校验测试", () => {
    // 2026-10-31 修：旧闸要求暂存集里有代码后缀才建图，于是「只改台账 / ci.yml」
    // 恰恰是唯一不查图的提交——e3b4c6f5 补的非代码边在最该生效的场景里是死代码。
    // 两条路径都拆段写：整体字面量会让本文件自己成为台账测试的图消费者（2 跳），
    // 断言就会多出自己，测不出「只选到校验测试」。
    const ledgerPath = "docs/ci-" + "red-ledger.json";
    const ledgerTest = "scripts/ci-" + "red-ledger.test.ts";
    expect(select([ledgerPath])).toEqual([ledgerTest]);
  });

  it("只改 CI 接线：图把守卫 ci.yml 的测试都选上（旧实现这里是 SKIP）", () => {
    const files = select([".github/workflows/ci.yml"]);
    expect(files).toContain("scripts/check-ci-gate.test.ts");
    expect(files).toContain("apps/web/test/ci-gate.test.ts");
  });
});

describe("选测器把 git 环境与夹具测试隔离", () => {
  // 事故（2026-10-29）：safe-commit 的 GIT_INDEX_FILE 被 vitest 子进程继承，夹具仓库里的
  // `git add` 写进了本次提交的临时索引 → 钩子判「本次提交不含测试文件」，提交被自己拦下。
  // 生成物是 .git/hooks 下的脚本，只能对生成源与产物同时钉：漏掉任何一侧，重装即失守。
  it("生成源里给 vitest 子进程剥掉了 GIT_INDEX_FILE / GIT_DIR / GIT_WORK_TREE", () => {
    const src = readFileSync(join(ROOT, "scripts", "install-git-hooks.mjs"), "utf8");
    for (const name of ["GIT_INDEX_FILE", "GIT_DIR", "GIT_WORK_TREE"]) {
      expect(src, `生成源没有剥 ${name}`).toContain(`delete childEnv.${name};`);
    }
    const payload = readFileSync(PAYLOAD, "utf8");
    for (const name of ["GIT_INDEX_FILE", "GIT_DIR", "GIT_WORK_TREE"]) {
      expect(payload, `生成物没有剥 ${name}（重装没生效？）`).toContain(`delete childEnv.${name};`);
    }
  });

  it("失败归因接线：生成源与产物都把红按「依赖本次提交」归属（failure-scope）", () => {
    // 判据本体在 scripts/lib/failure-scope.mjs（有独立单测）。这里钉接线：
    // 改生成源却忘重装时，生成物里就没有这段，失败会按旧行为一律拦——不是安全问题，
    // 但「本地判定不可信」这条能力会悄悄失效。两处都断言，重装漏了当场红。
    const src = readFileSync(join(ROOT, "scripts", "install-git-hooks.mjs"), "utf8");
    expect(src).toContain("classifyFailures");
    expect(src).toContain("failure-scope.mjs");
    const payload = readFileSync(PAYLOAD, "utf8");
    expect(payload).toContain("classifyFailures");
    expect(payload).toContain("failure-scope.mjs");
    // 未知形状不许静默降级：解析不出失败文件时 fallback 必须落在 blocked
    expect(payload).toContain('blocked: [{ file: "(未能定位失败文件)"');
  });

  it("外层带着 SCOPE=all / NO_GRAPH=1 跑，夹具仍按「图口径」那一档判", { timeout: 60_000 }, () => {
    // 剥除失效的自证：这两枚开关真泄漏进子进程时，选出来的集合会换一档
    // （all → 整棵；NO_GRAPH → 旧词根，比图口径少），下面这条相等就会红。
    const baseline = select(["apps/api/src/routes/backup.ts"]);
    expect(baseline.length, "基线本身要有内容，否则相等是空的").toBeGreaterThan(50);
    const names = ["NAVHUB_PRECOMMIT_SCOPE", "NAVHUB_PRECOMMIT_NO_GRAPH"];
    const prev = names.map((n) => process.env[n]);
    process.env.NAVHUB_PRECOMMIT_SCOPE = "all";
    process.env.NAVHUB_PRECOMMIT_NO_GRAPH = "1";
    try {
      expect(select(["apps/api/src/routes/backup.ts"])).toEqual(baseline);
      // 显式注入仍然有效：剥的是继承，不是夹具自己的对照臂
      const forced = select(["apps/api/src/routes/backup.ts"], { NAVHUB_PRECOMMIT_NO_GRAPH: "1" });
      expect(forced).not.toEqual(baseline);
      expect(forced.length).toBeLessThan(baseline.length);
    } finally {
      names.forEach((n, i) => {
        if (prev[i] === undefined) delete process.env[n];
        else process.env[n] = prev[i];
      });
    }
  });
});
