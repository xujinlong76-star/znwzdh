/**
 * 撤防账（scripts/lib/ci-defused.mjs + scripts/ci-defused-gates.mjs）。
 *
 * 这一组管的是「门禁没跑成」这件事本身：GitHub 默认条件是「上一步红 ⇒ 后面每一步
 * skipped」，而 skipped 不判红 ⇒ 作业结论只说明「没新增红」，不说明「门禁判过没有」。
 * 2026-10-29 起首屏预算常驻红，把 test-web 的 ISR 路由门禁整步跳过连着几天，
 * 每轮结论都写成「前端只有预算问题」——那句结论不成立（`11108bf2` 修的是那一步的守卫，
 * 本文件修的是「其余没跑成的必须显式记账」）。
 *
 * 三件事各自有正反两面，缺一面就是空断言：
 *   - 读数（findDefused）：撤防要点名，红不是撤防，读不出根因要说「读不出来」；
 *   - 接线（defusedWiringProblems / defusedCoverageProblems）：只认代码行不认注释，
 *     豁免条件（continue-on-error）要有一条「必须不报」反向用例；
 *   - 判据本身：下面用 importPatchedLib 逐条把判据拆掉，确认对应用例真的会转红
 *     （否则「必须不报」那几条只是删掉功能也会绿的假断言）。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LIB = join(REPO_ROOT, "scripts/lib/ci-defused.mjs");
const CI_WORKFLOW_LIB = join(REPO_ROOT, "scripts/lib/ci-workflow.mjs");
const CLI = join(REPO_ROOT, "scripts/ci-defused-gates.mjs");
const REAL_CI = join(REPO_ROOT, ".github/workflows/ci.yml");

type Entry = NonNullable<ReturnType<typeof lib.defusedEntryFor>>;
type FindResult = ReturnType<typeof lib.findDefused>;

let dir: string;
let lib: typeof import("../scripts/lib/ci-defused.mjs");
let realCi: string;

/**
 * 真实 ci.yml 里单个作业的片段（按顶层两空格缩进的作业名切）。
 * 夹具全部在**片段**上做增删：被测函数吃的就是片段，整文件替换会牵动别的作业。
 */
function jobBlock(name: string, source = realCi): string {
  const body = source.slice(source.indexOf("\njobs:"));
  const matches = [...body.matchAll(/^ {2}([a-zA-Z0-9_-]+):\s*$/gm)];
  const i = matches.findIndex((m) => m[1] === name);
  expect(i, `夹具里找不到作业 ${name}`).toBeGreaterThan(-1);
  const from = matches[i].index ?? 0;
  const to = i + 1 < matches.length ? (matches[i + 1].index ?? body.length) : body.length;
  return body.slice(from, to);
}

function entryOf(job: string): Entry {
  const entry = lib.defusedEntryFor(job);
  expect(entry, `登记表里没有作业 ${job}`).toBeTruthy();
  return entry as Entry;
}

/** 造一份 steps 读数：登记的 id 默认全 success，按参数改成 failure / skipped / 缺失 */
function conclusionsOf(
  entry: Entry,
  opts: { fail?: string[]; softFail?: string[]; skip?: string[]; absent?: string[]; cancel?: string[] } = {},
) {
  const map: Record<string, { outcome: string; conclusion?: string }> = {};
  for (const step of lib.trackedSteps(entry)) {
    if (opts.absent?.includes(step.id)) continue;
    if (opts.fail?.includes(step.id)) map[step.id] = { outcome: "failure" };
    // `continue-on-error: true` 的步骤：outcome=failure，conclusion=success。
    // runner 按 conclusion 决定要不要跳过后面 ⇒ 它既不是红也不算挡住别人。
    else if (opts.softFail?.includes(step.id)) map[step.id] = { outcome: "failure", conclusion: "success" };
    else if (opts.skip?.includes(step.id)) map[step.id] = { outcome: "skipped" };
    else if (opts.cancel?.includes(step.id)) map[step.id] = { outcome: "cancelled" };
    else map[step.id] = { outcome: "success", conclusion: "success" };
  }
  return map;
}

const REPORTER_LINE = "        run: node scripts/ci-defused-gates.mjs --job";
/** 取 test-web 片段里那一步读数（整步 6 行），供「删除 / 搬家」类夹具复用 */
function reporterStepBlock(block: string, job: string): string {
  const at = block.indexOf(`${REPORTER_LINE} ${job}`);
  expect(at, `${job} 的读数步骤不在片段里`).toBeGreaterThan(-1);
  const start = block.lastIndexOf("      - name: 撤防账", at);
  expect(start).toBeGreaterThan(-1);
  return block.slice(start, at + `${REPORTER_LINE} ${job}`.length + 1);
}

/**
 * 把 lib 源码原样复制进临时目录、打一个补丁再 import 回来——用来证明「每条判据都在
 * 真正起作用」。同目录再拷一份 ci-workflow.mjs，因为被测 lib 用相对路径 import 它。
 */
async function importPatchedLib(needle: string, replacement: string, tag: string) {
  const source = readFileSync(LIB, "utf8");
  expect(source, `变异锚点找不到：${needle.slice(0, 48)}`).toContain(needle);
  const folder = join(dir, `lib-${tag}`);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "ci-workflow.mjs"), readFileSync(CI_WORKFLOW_LIB, "utf8"), "utf8");
  const path = join(folder, "ci-defused.mjs");
  writeFileSync(path, source.replace(needle, replacement), "utf8");
  return (await import(pathToFileURL(path).href)) as typeof lib;
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-defused-"));
  lib = (await import(pathToFileURL(LIB).href)) as typeof lib;
  // 夹具统一按 LF 派生（CI 检出的是 LF）；工作区 CRLF 由下面那条专门的用例证明判定不变
  realCi = readFileSync(REAL_CI, "utf8").replace(/\r\n/g, "\n");
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("撤防账：读数（findDefused）", () => {
  it("全部跑过 ⇒ 一道都不算撤防", () => {
    const entry = entryOf("test-web");
    const res = lib.findDefused({ entry, conclusions: conclusionsOf(entry) }) as FindResult;
    expect(res.defused).toEqual([]);
    expect(res.blocker).toBeNull();
    expect(res.ran).toHaveLength((entry.gates ?? []).length + (entry.env ?? []).length);
  });

  it("上游红 ⇒ 后面每一步的撤防全部点名，根因指向红的那一步", () => {
    const entry = entryOf("test-web");
    const res = lib.findDefused({
      entry,
      conclusions: conclusionsOf(entry, {
        fail: ["web-typecheck"],
        skip: ["web-lint", "web-build", "web-budget", "web-isr"],
      }),
    });
    expect(res.defused.map((d) => d.id)).toEqual(["web-lint", "web-build", "web-budget", "web-isr"]);
    expect(res.blocker?.id).toBe("web-typecheck");
    expect(res.blocker?.kind).toBe("failure");
    // 根因点名要用人看得懂的话，不能只给一个 YAML id
    expect(res.blocker?.label).toContain("tsc");
  });

  it("登记表里的 id 没出现在读数里 ⇒ 也算撤防（改名或删除不许把它从账上抹掉）", () => {
    const entry = entryOf("test-web");
    const res = lib.findDefused({ entry, conclusions: conclusionsOf(entry, { absent: ["web-isr"] }) });
    expect(res.defused.find((d) => d.id === "web-isr")?.outcome).toBe("absent");
    expect(res.defused).toHaveLength(1);
  });

  it("门禁自己判红不是撤防：进 failed，撤防清单里不许有它", () => {
    const entry = entryOf("test-web");
    const res = lib.findDefused({
      entry,
      conclusions: conclusionsOf(entry, { fail: ["web-budget"], skip: ["web-isr"] }),
    });
    expect(res.defused.map((d) => d.id)).toEqual(["web-isr"]);
    expect(res.failed.map((d) => d.id)).toEqual(["web-budget"]);
    expect(res.blocker?.id).toBe("web-budget");
  });

  it("挡住它的步骤没有 id ⇒ 老实说「读不出来」，不猜一个根因", () => {
    const entry = entryOf("test-sqlite");
    const res = lib.findDefused({
      entry,
      conclusions: conclusionsOf(entry, { skip: ["typecheck", "vitest"] }),
    });
    expect(res.defused.map((d) => d.id)).toEqual(["typecheck", "vitest"]);
    expect(res.blocker?.kind).toBe("unknown");
    expect(res.blocker?.id).toBeNull();
    expect(res.blocker?.label).toContain("没有 id");
  });

  it("准备步骤（env）红 ⇒ 根因用它登记的中文名点出来，而不是裸 id", () => {
    const entry = entryOf("test-e2e");
    const res = lib.findDefused({
      entry,
      conclusions: conclusionsOf(entry, { fail: ["e2e-playwright"], skip: ["e2e"] }),
    });
    expect(res.defused.map((d) => d.id)).toEqual(["e2e"]);
    expect(res.blocker?.id).toBe("e2e-playwright");
    expect(res.blocker?.label).toContain("Playwright");
  });

  it("分片 2 上 quarantine-e2e 被矩阵条件跳过 ⇒ 不算撤防、不告警（U-21）", () => {
    // ci.yml 里 quarantine-e2e 的 if: 含 matrix.shard == 1，分片 2 上它 skipped 是设计；
    // 登记表给它标了 shard: 1，读数必须按「不适用」处理，否则每轮固定误报一条 warning。
    const entry = entryOf("test-e2e");
    const res = lib.findDefused({
      entry,
      conclusions: conclusionsOf(entry, { skip: ["quarantine-e2e"] }),
      shard: 2,
    });
    expect(res.defused).toEqual([]);
    expect(res.notApplicable.map((d) => d.id)).toEqual(["quarantine-e2e"]);
    expect(res.blocker).toBeNull();
    expect(res.ran).toContain("e2e");
  });

  it("分片 1 上 quarantine-e2e 被跳过 ⇒ 仍算撤防（防修过头，U-21）", () => {
    // 分片 1 是它该跑的分片：skipped 说明上游把它挡住了，必须照旧点名。
    // 同一份读数在分片 2 上是不适用、在分片 1 上是撤防——分片号是唯一的区分。
    const entry = entryOf("test-e2e");
    const res = lib.findDefused({
      entry,
      conclusions: conclusionsOf(entry, { skip: ["quarantine-e2e"] }),
      shard: 1,
    });
    expect(res.defused.map((d) => d.id)).toEqual(["quarantine-e2e"]);
    expect(res.notApplicable).toEqual([]);
    expect(res.blocker?.kind).toBe("unknown");
  });

  it("作业被取消 ⇒ 撤防与取消都看得见，措辞不能写成「判红」", () => {
    const entry = entryOf("test-web");
    const res = lib.findDefused({
      entry,
      conclusions: conclusionsOf(entry, {
        cancel: ["web-install"],
        skip: ["web-typecheck", "web-lint", "web-build", "web-budget", "web-isr"],
      }),
    });
    expect(res.defused).toHaveLength(6);
    // 取消的那一步本身，加上被它连带跳过的 5 道门禁——两者都在账上，但状态不同
    expect(res.defused.filter((d) => d.outcome === "cancelled").map((d) => d.id)).toEqual(["web-install"]);
    expect(res.defused.filter((d) => d.outcome === "skipped")).toHaveLength(5);
    expect(res.failed).toEqual([]);
    expect(res.blocker?.kind).toBe("cancelled");
  });

  it("读数里混着没登记的 id（pkg-build）时，它红也能当根因点名", () => {
    const entry = entryOf("test-sqlite");
    // pkg-build 是最后一步、且按矩阵合法跳过 ⇒ 不进登记表；这条钉「根因扫描范围比登记表更宽」
    const conclusions = { ...conclusionsOf(entry), "pkg-build": { outcome: "failure" } };
    const res = lib.findDefused({ entry, conclusions });
    expect(res.blocker?.id).toBe("pkg-build");
  });

  it("带 continue-on-error 的步骤（outcome=failure / conclusion=success）不算判红、也不当根因", () => {
    // runner 决定「后面要不要跳过」看的是 conclusion。拿 outcome 当判据会把一步
    // 明明放行过的步骤点成根因——那等于给一个不存在的原因记账。
    const entry = entryOf("test-web");
    const res = lib.findDefused({
      entry,
      conclusions: conclusionsOf(entry, { softFail: ["web-lint"] }),
    });
    expect(res.failed).toEqual([]);
    expect(res.defused).toEqual([]);
    expect(res.blocker).toBeNull();
    expect(res.ran).toContain("web-lint");
  });

  it("软失败后面真有一道 skipped 时，根因不许赖在软失败那一步", () => {
    // 撤防照报（web-isr 确实没跑成），但根因必须说「读不出来」：
    // 账上唯一那些「红」的步骤 conclusion 都是 success，它没挡路，真凶多半是没有 id 的一环。
    const entry = entryOf("test-web");
    const res = lib.findDefused({
      entry,
      conclusions: conclusionsOf(entry, { softFail: ["web-budget"], skip: ["web-isr"] }),
    });
    expect(res.defused.map((d) => d.id)).toEqual(["web-isr"]);
    expect(res.failed).toEqual([]);
    expect(res.blocker?.kind).toBe("unknown");
    expect(res.blocker?.id).toBeNull();
  });
});

describe("撤防账：接线（对真实 ci.yml 的作业片段派生夹具）", () => {
  // 9 个阻塞作业全部接线（2026-10-30 第二轮补齐 test-postgres / check-isr-live /
  // docker-smoke / audit；2026-11-06 补 coverage）。没接的只剩 seo-audit-prod
  // （手动/定时，多一处红不阻塞合并）和 ci-passed（只做聚合）——口径见
  // docs/GATES-OPERATIONS.md §2.3。
  const WIRED = [
    "test-sqlite",
    "test-postgres",
    "test-web",
    "test-e2e",
    "check-isr-live",
    "check-web-overlay",
    "docker-smoke",
    "audit",
    "coverage",
  ];

  it("仓库现状：八个接入作业的接线与覆盖面全部通过", () => {
    for (const job of WIRED) {
      expect(lib.defusedWiringProblems(jobBlock(job), entryOf(job)), job).toEqual([]);
      expect(lib.defusedCoverageProblems(jobBlock(job), entryOf(job)), job).toEqual([]);
    }
  });

  it("登记表覆盖的正好是这八个阻塞作业 ⇒ 增删作业必须在这里改口", () => {
    // 覆盖面判据是「按作业」跑的：作业不在 DEFUSED_GATES 里，它里面的门禁 skipped 就无人记账。
    // 把范围钉成一条断言，避免「新作业接了读数步骤但没登记」被反向检查之外的空隙漏掉。
    expect(lib.DEFUSED_GATES.map((e) => e.job).sort()).toEqual([...WIRED].sort());
  });

  it("工作区是 CRLF 时判定不变（autocrlf 检出与 CI 检出必须同口径）", () => {
    const crlf = jobBlock("test-web").replace(/\n/g, "\r\n");
    expect(crlf).toContain("id: web-build\r\n");
    expect(lib.defusedWiringProblems(crlf, entryOf("test-web"))).toEqual([]);
    expect(lib.defusedCoverageProblems(crlf, entryOf("test-web"))).toEqual([]);
  });

  it("登记表覆盖的每道门禁在 YAML 里都有真实 id", () => {
    for (const job of WIRED) {
      for (const gate of entryOf(job).gates ?? []) {
        expect(jobBlock(job), `${job} 缺 id: ${gate.id}`).toMatch(new RegExp(`^\\s*id: ${gate.id}\\s*$`, "m"));
      }
    }
  });

  it("删掉读数步骤 ⇒ 红：登记表只是愿望", () => {
    const block = jobBlock("test-web");
    const weakened = block.replace(reporterStepBlock(block, "test-web"), "");
    expect(weakened).not.toContain("defused-gates");
    expect(lib.defusedWiringProblems(weakened, entryOf("test-web")).join("\n")).toContain("撤防账没接线");
  });

  it("读数步骤的条件退回默认 ⇒ 红：它自己就是最大的那条撤防", () => {
    const weakened = jobBlock("test-web").replace("        id: defused-gates\n        if: ${{ always() }}\n", "        id: defused-gates\n");
    expect(weakened).not.toBe(jobBlock("test-web"));
    expect(lib.defusedWiringProblems(weakened, entryOf("test-web")).join("\n")).toContain("条件不是 always()");
  });

  it("注释里写 always() / toJSON(steps) 不算接线：判定只看代码行", () => {
    // 与「遥测判定先剥 YAML 注释」同一条铁律：注释里解释口径时常提到这些字样，
    // 若判定看注释，删掉真的 if/env 两行还会「绿」
    const block = jobBlock("test-web");
    const weakened = block
      .replace("        id: defused-gates\n        if: ${{ always() }}\n", "        id: defused-gates\n")
      .replace(
        "        env:\n          NAVHUB_STEP_CONCLUSIONS: ${{ toJSON(steps) }}\n",
        "        # 条件应为 if: ${{ always() }}，读数来自 ${{ toJSON(steps) }}\n",
      );
    expect(weakened).toContain("# 条件应为 if:");
    const text = lib.defusedWiringProblems(weakened, entryOf("test-web")).join("\n");
    expect(text).toContain("条件不是 always()");
    expect(text).toContain("没有把 toJSON(steps)");
  });

  it("读数步骤没把 steps 上下文传进来 ⇒ 红：账每次都会报「读不到」却没人看", () => {
    const weakened = jobBlock("test-web").replace(
      "        env:\n          NAVHUB_STEP_CONCLUSIONS: ${{ toJSON(steps) }}\n",
      "",
    );
    expect(weakened).not.toContain("NAVHUB_STEP_CONCLUSIONS");
    expect(lib.defusedWiringProblems(weakened, entryOf("test-web")).join("\n")).toContain("toJSON(steps)");
  });

  it("--job 写成别的作业名 ⇒ 红：一步抄错就永远读不到自己的账", () => {
    const weakened = jobBlock("test-web").replace(`${REPORTER_LINE} test-web`, `${REPORTER_LINE} test-sqlite`);
    expect(weakened).toContain(`${REPORTER_LINE} test-sqlite`);
    expect(lib.defusedWiringProblems(weakened, entryOf("test-web")).join("\n")).toContain("--job test-web");
  });

  it("U-21 回归：分片限定门禁的作业漏传 NAVHUB_MATRIX_SHARD ⇒ 红", () => {
    // quarantine-e2e 只在分片 1 跑（登记表 shard: 1）；读数步骤不传本分片号，
    // 脚本在分片 2 上会把「按设计跳过」算成「没跑成」而误报。删掉这一行就该红。
    const weakened = jobBlock("test-e2e").replace(
      "          NAVHUB_MATRIX_SHARD: ${{ matrix.shard }}\n",
      "",
    );
    expect(weakened).not.toContain("NAVHUB_MATRIX_SHARD");
    const text = lib.defusedWiringProblems(weakened, entryOf("test-e2e")).join("\n");
    expect(text).toContain("NAVHUB_MATRIX_SHARD");
  });

  it("U-21 口径：无分片限定门禁的矩阵作业不要求传 shard", () => {
    // test-sqlite 也是矩阵作业（/3），但登记表里没有任何门禁带 shard：
    // 传不传都不影响读数，不逼它接线。反之 test-e2e 有 shard: 1 的门禁才必须传。
    expect(lib.defusedWiringProblems(jobBlock("test-sqlite"), entryOf("test-sqlite"))).toEqual([]);
    expect(jobBlock("test-sqlite")).not.toContain("NAVHUB_MATRIX_SHARD");
  });

  it("登记的门禁 id 被改名 ⇒ 红：账上还在等它，YAML 里已经没有这一步", () => {
    const weakened = jobBlock("test-web").replace("        id: web-budget\n", "");
    expect(weakened).not.toContain("id: web-budget");
    const text = lib.defusedWiringProblems(weakened, entryOf("test-web")).join("\n");
    expect(text).toContain("id: web-budget 在作业里找不到");
  });

  it("读数步骤被挪到门禁前面 ⇒ 红：它打完账以后跑的门禁永远进不了账", () => {
    const block = jobBlock("test-web");
    const reporter = reporterStepBlock(block, "test-web");
    const anchor = "      - run: node scripts/check-bundle-budget.mjs\n";
    expect(block).toContain(anchor);
    const moved = block.replace(reporter, "").replace(anchor, `${reporter}${anchor}`);
    expect(lib.defusedWiringProblems(block, entryOf("test-web"))).toEqual([]);
    expect(lib.defusedWiringProblems(moved, entryOf("test-web")).join("\n")).toContain("排在读数步骤之后");
  });

  it("新加一道门禁不给 id ⇒ 覆盖面红：skipped 时报不出名字", () => {
    const injected = jobBlock("check-web-overlay").replace(
      "      - run: node scripts/check-extensions.mjs\n",
      "      - run: node scripts/check-brand-newgate.mjs\n      - run: node scripts/check-extensions.mjs\n",
    );
    expect(injected).toContain("check-brand-newgate.mjs");
    expect(lib.defusedCoverageProblems(injected, entryOf("check-web-overlay")).join("\n")).toContain("没有 id");
  });

  it("给了 id 但没登进登记表 ⇒ 覆盖面红：撤防又变回无声", () => {
    const injected = jobBlock("check-web-overlay").replace(
      "      - run: node scripts/check-extensions.mjs\n",
      "      - run: node scripts/check-brand-newgate.mjs\n        id: gate-brand\n      - run: node scripts/check-extensions.mjs\n",
    );
    expect(injected).toContain("id: gate-brand");
    expect(lib.defusedCoverageProblems(injected, entryOf("check-web-overlay")).join("\n")).toContain(
      "没登进 check-web-overlay 的撤防登记表",
    );
  });

  it("html-budget 形状的步骤没登记 ⇒ 覆盖面红（2026-11-29 盲区补齐）", () => {
    // web-html-budget 是 `node scripts/html-budget.mjs` 形状：此前 GATE_STEP_RE
    // 只认 check-*.mjs，判据根本看不见它；扩正则后，从登记表里删掉它必须当场红。
    const base = entryOf("test-web");
    const entry = { ...base, gates: (base.gates ?? []).filter((g) => g.id !== "web-html-budget") };
    expect(base.gates?.some((g) => g.id === "web-html-budget"), "前置：登记表里应有 web-html-budget").toBe(true);
    expect(lib.defusedCoverageProblems(jobBlock("test-web"), entry).join("\n")).toContain(
      "没登进 test-web 的撤防登记表",
    );
  });

  it("pnpm check:* 形状的步骤没登记 ⇒ 覆盖面红（2026-11-29 盲区补齐）", () => {
    // gate-generated 是 `pnpm check:generated` 形状：此前 GATE_STEP_RE 没有
    // pnpm check:* 分支，判据看不见它；扩正则后，从登记表里删掉它必须当场红。
    const base = entryOf("check-web-overlay");
    const entry = { ...base, gates: (base.gates ?? []).filter((g) => g.id !== "gate-generated") };
    expect(base.gates?.some((g) => g.id === "gate-generated"), "前置：登记表里应有 gate-generated").toBe(true);
    expect(lib.defusedCoverageProblems(jobBlock("check-web-overlay"), entry).join("\n")).toContain(
      "没登进 check-web-overlay 的撤防登记表",
    );
  });

  it("补进登记表 ⇒ 覆盖面转绿（证明判据不是「凡新步骤都红」）", () => {
    const base = entryOf("check-web-overlay");
    const entry = { ...base, gates: [...(base.gates ?? []), { id: "gate-brand", label: "品牌新门禁" }] };
    const injected = jobBlock("check-web-overlay").replace(
      "      - run: node scripts/check-extensions.mjs\n",
      "      - run: node scripts/check-brand-newgate.mjs\n        id: gate-brand\n      - run: node scripts/check-extensions.mjs\n",
    );
    expect(lib.defusedCoverageProblems(injected, entry)).toEqual([]);
  });

  it("continue-on-error 的门禁不逼登记（反向豁免：它红了也挡不住别人）", () => {
    // 豁免分支只能靠合成夹具走通：2026-11-01 撤掉后端 lint 的 continue-on-error 后，
    // 真实工作流里已经没有允许失败的步骤了（那个方向由下面「再出现软门禁」那组守）。
    // 先在真实片段上确认「硬门禁 + 已登记」这件事不报，再在夹具上走豁免分支。
    const block = jobBlock("test-sqlite");
    expect(block).toMatch(/- run: pnpm run lint:backend\n        id: backend-lint\n/);
    expect(block).not.toMatch(/- run: pnpm run lint:backend\n(?:\s*id:\s*\S+\n)?\s*continue-on-error:/);
    expect(lib.defusedCoverageProblems(block, entryOf("test-sqlite"))).toEqual([]);

    const exempt = jobBlock("check-web-overlay").replace(
      "      - run: node scripts/check-extensions.mjs\n",
      "      - run: node scripts/check-brand-soft.mjs\n        continue-on-error: true\n      - run: node scripts/check-extensions.mjs\n",
    );
    expect(exempt).toContain("check-brand-soft.mjs");
    expect(lib.defusedCoverageProblems(exempt, entryOf("check-web-overlay"))).toEqual([]);
  });
});

describe("撤防账：判据自证（逐条拆掉，对应用例必须转红）", () => {
  it("拆掉「absent 也算撤防」那半 ⇒ 改名删除就从账上消失", async () => {
    const patched = await importPatchedLib("if (value === undefined) {", "if (false) {", "absent");
    const entry = entryOf("test-web");
    const res = patched.findDefused({ entry, conclusions: conclusionsOf(entry, { absent: ["web-isr"] }) });
    expect(res.defused.map((d) => d.id)).not.toContain("web-isr");
  });

  it("拆掉「读不出根因也要说」的兜底 ⇒ 无 id 上游红时读数变成「没原因」", async () => {
    const patched = await importPatchedLib("if (!blocker && gateCount > 0) {", "if (false) {", "unknown-blocker");
    const entry = entryOf("test-sqlite");
    const res = patched.findDefused({ entry, conclusions: conclusionsOf(entry, { skip: ["typecheck", "vitest"] }) });
    expect(res.blocker).toBeNull();
  });

  it("拆掉 continue-on-error 豁免 ⇒ 允许失败的步骤被当成撤防盲区", async () => {
    const patched = await importPatchedLib("if (/continue-on-error:\\s*true/.test(step)) continue;", "", "coe-exempt");
    const exempt = jobBlock("check-web-overlay").replace(
      "      - run: node scripts/check-extensions.mjs\n",
      "      - run: node scripts/check-brand-soft.mjs\n        continue-on-error: true\n      - run: node scripts/check-extensions.mjs\n",
    );
    expect(lib.defusedCoverageProblems(exempt, entryOf("check-web-overlay"))).toEqual([]);
    // 豁免拆掉后必须点名那道步骤：证明上面那条「不报」是判据在起作用，不是漏判
    expect(patched.defusedCoverageProblems(exempt, entryOf("check-web-overlay")).join("\n")).toContain(
      "check-brand-soft.mjs",
    );
  });

  it("拆掉 html-budget / pnpm check:* 分支 ⇒ 两步重新变盲区（上面两条转绿即自证）", async () => {
    // 判据被拆掉后：真实作业片段里已登记的两步不再被认作门禁 ⇒ 覆盖面空；
    // 再注入一道同形状未登记步骤也不报——证明上面两条「没登记就红」是判据在起作用，不是漏判。
    const patchedHtml = await importPatchedLib("(?:check-[a-z0-9-]+|html-budget)", "check-[a-z0-9-]+", "no-html-budget");
    expect(patchedHtml.defusedCoverageProblems(jobBlock("test-web"), entryOf("test-web"))).toEqual([]);
    const injectedHtml = jobBlock("test-web").replace(
      "      - run: node scripts/check-bundle-budget.mjs\n",
      "      - run: node scripts/html-budget.mjs --dist --max-kb=512\n        id: web-html-budget-extra\n      - run: node scripts/check-bundle-budget.mjs\n",
    );
    expect(lib.defusedCoverageProblems(injectedHtml, entryOf("test-web")).join("\n")).toContain(
      "没登进 test-web 的撤防登记表",
    );
    expect(patchedHtml.defusedCoverageProblems(injectedHtml, entryOf("test-web"))).toEqual([]);

    const patchedCheck = await importPatchedLib("|(?:pnpm (?:run )?check:[a-z0-9-]+)", "", "no-pnpm-check");
    expect(patchedCheck.defusedCoverageProblems(jobBlock("check-web-overlay"), entryOf("check-web-overlay"))).toEqual(
      [],
    );
    const injectedCheck = jobBlock("check-web-overlay").replace(
      "      - run: node scripts/check-extensions.mjs\n",
      "      - run: pnpm check:generated\n        id: gate-generated-extra\n      - run: node scripts/check-extensions.mjs\n",
    );
    expect(lib.defusedCoverageProblems(injectedCheck, entryOf("check-web-overlay")).join("\n")).toContain(
      "没登进 check-web-overlay 的撤防登记表",
    );
    expect(patchedCheck.defusedCoverageProblems(injectedCheck, entryOf("check-web-overlay"))).toEqual([]);
  });

  it("拆掉「读数步骤必须在门禁之后」⇒ 搬到家门口也算通过", async () => {
    const patched = await importPatchedLib("if (at > reporter) {", "if (false) {", "order");
    const block = jobBlock("test-web");
    const reporter = reporterStepBlock(block, "test-web");
    const anchor = "      - run: node scripts/check-bundle-budget.mjs\n";
    const moved = block.replace(reporter, "").replace(anchor, `${reporter}${anchor}`);
    expect(patched.defusedWiringProblems(moved, entryOf("test-web")).join("\n")).not.toContain("排在读数步骤之后");
  });

  it("拆掉 always() 判据 ⇒ 撤防账只在平安的时候才出也没人管", async () => {
    const patched = await importPatchedLib(
      "if (!/if:\\s*(?:\\$\\{\\{\\s*)?always\\(\\)/.test(reporterBlock)) {",
      "if (false) {",
      "always",
    );
    const weakened = jobBlock("test-web").replace(
      "        id: defused-gates\n        if: ${{ always() }}\n",
      "        id: defused-gates\n",
    );
    expect(patched.defusedWiringProblems(weakened, entryOf("test-web")).join("\n")).not.toContain("条件不是 always()");
  });

  it("run: | 多行脚本里的门禁也要登记（test-e2e 的 Playwright 正是这种写法）", () => {
    const block = jobBlock("check-web-overlay");
    const injected = block.replace(
      "      - run: node scripts/check-extensions.mjs\n",
      [
        "      - name: 品牌批量门禁",
        "        run: |",
        "          node scripts/check-brand-a.mjs",
        "          node scripts/check-brand-b.mjs",
        "      - run: node scripts/check-extensions.mjs",
      ].join("\n") + "\n",
    );
    const problems = lib.defusedCoverageProblems(injected, entryOf("check-web-overlay"));
    expect(problems.join("\n")).toContain("check-brand-a.mjs");
  });

  it("拆掉「块标量要看整步」⇒ 多行脚本里的门禁成了盲区（上面那条转绿即自证）", async () => {
    const patched = await importPatchedLib(
      "const haystack = isBlockScalar ? step : inline;",
      "const haystack = inline;",
      "block-scalar",
    );
    const injected = jobBlock("check-web-overlay").replace(
      "      - run: node scripts/check-extensions.mjs\n",
      ["      - name: 品牌批量门禁", "        run: |", "          node scripts/check-brand-a.mjs", "      - run: node scripts/check-extensions.mjs"].join("\n") + "\n",
    );
    // 判据被拆掉后：块标量只剩 `run: |` 那一行，认不出这是道门禁 ⇒ 盲区重新无声
    expect(patched.defusedCoverageProblems(injected, entryOf("check-web-overlay"))).toEqual([]);
  });

  it("拆掉「先看代码行再判接线」⇒ 注释里的 always() 被当成真接线", async () => {
    const patched = await importPatchedLib(
      "const steps = splitJobSteps(stripYamlCommentLines(jobBlock));",
      "const steps = splitJobSteps(jobBlock);",
      "strip-comments",
    );
    // 与上面「注释里写 always()/toJSON(steps) 不算接线」同一条夹具：判据拆掉后必须变成假绿
    const block = jobBlock("test-web");
    const weakened = block
      .replace("        id: defused-gates\n        if: ${{ always() }}\n", "        id: defused-gates\n")
      .replace(
        "        env:\n          NAVHUB_STEP_CONCLUSIONS: ${{ toJSON(steps) }}\n",
        "        # 条件应为 if: ${{ always() }}，读数来自 ${{ toJSON(steps) }}\n",
      );
    expect(lib.defusedWiringProblems(weakened, entryOf("test-web")).join("\n")).toContain("条件不是 always()");
    expect(patched.defusedWiringProblems(weakened, entryOf("test-web"))).toEqual([]);
  });

  it("拆掉「conclusion 优先」⇒ 允许失败的步骤被点成根因", async () => {
    const patched = await importPatchedLib(
      'return String(stepValue.conclusion ?? stepValue.outcome ?? "").trim() || null;',
      'return String(stepValue.outcome ?? stepValue.conclusion ?? "").trim() || null;',
      "outcome-first",
    );
    const entry = entryOf("test-web");
    const conclusions = conclusionsOf(entry, { softFail: ["web-budget"], skip: ["web-isr"] });
    // 判据在位时：web-budget 的 conclusion=success ⇒ 它不挡路，根因只能报「读不出来」
    expect(lib.findDefused({ entry, conclusions }).blocker?.kind).toBe("unknown");
    // 判据拆掉后：同一份读数里它成了根因——一个不存在的原因被写进账
    expect(patched.findDefused({ entry, conclusions }).blocker?.id).toBe("web-budget");
  });
});

describe("撤防账：CLI（ci-defused-gates.mjs）", () => {
  /**
   * 用 spawnSync 而不是 execFileSync：账失效与「作业没登记」这两条走的是 stderr，
   * 而 execFileSync 成功时只回 stdout ⇒ 「rc 是 0 但话没说出来」这类回归测不到。
   */
  function runCli(args: string[], env: Record<string, string>) {
    const res = spawnSync(process.execPath, [CLI, ...args], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env: { ...process.env, ...env },
    });
    return { status: res.status ?? -1, out: `${res.stdout ?? ""}${res.stderr ?? ""}` };
  }

  it("全绿输入 ⇒ 打印「全部跑过」，不发警告注解", () => {
    const res = runCli(["--job", "test-web"], {
      NAVHUB_STEP_CONCLUSIONS: JSON.stringify(conclusionsOf(entryOf("test-web"))),
    });
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("9 道门禁全部跑过");
    expect(res.out).not.toContain("::warning");
  });

  it("全绿也留痕：Step Summary 与 ::notice 都要有（否则「没接线」和「跑过且全绿」同形）", () => {
    // 2026-10-30 直证：tip 2ca11031 那一轮 13 个作业的注解池总数为 0，
    // 也就是说绿色路径跨机器读不到任何东西——账出没出过，只能靠人信一次。
    const summaryPath = join(dir, "summary-green.md");
    const res = runCli(
      ["--job", "test-web"],
      {
        NAVHUB_STEP_CONCLUSIONS: JSON.stringify(conclusionsOf(entryOf("test-web"))),
        GITHUB_STEP_SUMMARY: summaryPath,
      },
    );
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("::notice title=CI 门禁撤防::");
    expect(res.out).toContain("9 道门禁全部跑过");
    const summary = readFileSync(summaryPath, "utf8").replace(/\r\n/g, "\n");
    expect(summary).toContain("撤防账 · test-web");
    expect(summary).toContain("`web-isr`"); // 跑过的门禁 id 逐个列出来，才算「判过」的证据
    expect(summary).toContain("门禁真的判过");
  });

  it("全绿 + --strict ⇒ 仍是 0：严格档只把真撤防当失败，不罚平安的那一轮", () => {
    const res = runCli(["--job", "audit", "--strict"], {
      NAVHUB_STEP_CONCLUSIONS: JSON.stringify(conclusionsOf(entryOf("audit"))),
    });
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("2 道门禁全部跑过");
  });

  it("有撤防 ⇒ rc 仍然 0（只报不拦），但注解与 Step Summary 都点名", () => {
    const summaryPath = join(dir, "summary.md");
    const res = runCli(
      ["--job", "test-web"],
      {
        NAVHUB_STEP_CONCLUSIONS: JSON.stringify(
          conclusionsOf(entryOf("test-web"), {
            fail: ["web-typecheck"],
            skip: ["web-lint", "web-build", "web-budget", "web-isr"],
          }),
        ),
        GITHUB_STEP_SUMMARY: summaryPath,
      },
    );
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("::warning title=CI 门禁撤防::");
    expect(res.out).toContain("web-budget");
    expect(res.out).toContain("根因");
    const summary = readFileSync(summaryPath, "utf8").replace(/\r\n/g, "\n");
    expect(summary).toContain("撤防账 · test-web");
    expect(summary).toContain("skipped 不判红");
    expect(summary).toContain("`web-isr`");
    // 带守卫的门禁要把「为什么它可能合法地不跑」写在同一行，否则读数会被当成新 bug
    expect(summary).toContain("半份产物");
  });

  it("准备步骤没跑成不计入「门禁没跑成」：两个数分开报，读数不夸大", () => {
    const res = runCli(["--job", "test-sqlite"], {
      NAVHUB_STEP_CONCLUSIONS: JSON.stringify({
        "sqlite-install": { outcome: "success" },
        "sqlite-vendor": { outcome: "skipped" },
        typecheck: { outcome: "failure" },
        // 后端 lint 现在与 typecheck 同一种门禁（跑过就是跑过，红了就是红了），
        // 这里让它干净跑过，钉的只是「门禁数」与「准备步骤数」互不串门
        "backend-lint": { outcome: "success", conclusion: "success" },
        vitest: { outcome: "skipped" },
      }),
    });
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("3 道门禁里 1 道没跑成");
    expect(res.out).toContain("另有 1 个准备步骤没跑成：vendor 重建 apps/web");
    // 门禁 id 列表里只许出现 vitest：准备步骤（sqlite-vendor）不是判定，不能混进去夸大门禁撤防数
    expect(res.out).toContain("没跑成的步骤 id：sqlite-vendor、vitest");
  });

  it("读不到 steps 上下文 ⇒ 说「账失效」而不是「没有撤防」", () => {
    const res = runCli(["--job", "test-web"], { NAVHUB_STEP_CONCLUSIONS: "" });
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("撤防账失效");
    expect(res.out).toContain("::warning");
  });

  it("传了未登记的作业 ⇒ 红字说清「这一步在跑一件没人记账的事」，不静默", () => {
    // 今天唯一真没登记的是 seo-audit-prod：手动/定时作业，多一处红不阻塞合并（口径同第 6 项
    // 的覆盖面收窄）。用一个真实存在但刻意不登记的作业名，而不是随手编一个——
    // 将来谁给它接上读数步骤，这条会立刻变成「已登记」的失败，逼人来把口径改掉。
    const res = runCli(["--job", "seo-audit-prod"], {
      NAVHUB_STEP_CONCLUSIONS: JSON.stringify({ typecheck: { outcome: "skipped" } }),
    });
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("没有撤防登记表");
    expect(res.out).toContain("::warning");
  });

  it("--strict 才转非零：CI 故意不开，开了就是把撤防变成第二处红", () => {
    const conclusions = JSON.stringify(conclusionsOf(entryOf("test-web"), { fail: ["web-budget"], skip: ["web-isr"] }));
    expect(runCli(["--job", "test-web"], { NAVHUB_STEP_CONCLUSIONS: conclusions }).status).toBe(0);
    const strict = runCli(["--job", "test-web", "--strict"], { NAVHUB_STEP_CONCLUSIONS: conclusions });
    expect(strict.status).not.toBe(0);
    expect(strict.out).toContain("把撤防当失败看待");
  });
});

/**
 * 读侧：把作业日志正文里的那行账读回来（`parseDefusedTrace` / `renderDefusedTable`）。
 *
 * 为什么单独一组：账写在作业里，跨机器只有 `/actions/jobs/{id}/logs` 读得到正文
 * （`/jobs/{id}/summary` 要 actions:read；同一轮 13 个作业的 annotations 返回 0 条——
 * 2026-10-30 run 41010267114 直证）。而 `explain-ci-failure.mjs` 原先只给**失败作业**
 * 取日志 ⇒ 绿色作业那句「5 道门禁全部跑过」从来没被读出来过。
 *
 * 夹具一律用 **CLI 自己的 stdout**（再套一层 Actions 的行首时间戳与 ANSI），
 * 这样写侧改措辞时读侧立刻红，而不是测试里供着一份早已不真实的字符串。
 */
/** 直接跑真实 CLI（Step Summary 置空），回退出码与合并输出——判据自证要走的正是 CI 里那条命令 */
function runCliRaw(job: string, conclusions: unknown, args: string[] = []) {
  const res = spawnSync(process.execPath, [CLI, "--job", job, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: {
      ...process.env,
      GITHUB_STEP_SUMMARY: "",
      NAVHUB_STEP_CONCLUSIONS: JSON.stringify(conclusions),
    },
  });
  return { status: res.status ?? -1, out: `${res.stdout ?? ""}${res.stderr ?? ""}` };
}

/**
 * backend-lint 硬化：2026-11-01 撤掉那一步的 continue-on-error，登记表同步摘掉 soft 与 note。
 *
 * 为什么这一组一条没减：撤防账「判据取 conclusion 不取 outcome」这条口径原本靠这道门禁执勤——
 * 它是本仓唯一的软门禁，也就是唯一的活体样本。现在 YAML 与登记表两侧都是 0 个软门禁，样本没了，
 * 执勤的是**两个方向的一致性**：
 *   - 谁重新引入 continue-on-error 而登记表不标 soft ⇒ 接线红（读数会把被吞掉的退出码讲成门禁判红）；
 *   - 谁摘掉 soft 而那步还软 ⇒ 接线红（账里那句「红了不判红」成了假话）。
 * 所以下面的夹具一律是合成的（把真实片段加回 / 摘掉那一行），只有「现状」那两条钉真实文件，
 * 钉的是两侧确实都为 0。把现状改成「有几处算几处」等于给下一轮埋雷：真要重新引入软门禁，
 * 必须同批改 scripts/lib/ci-defused.mjs 的登记、docs/GATES-OPERATIONS.md §2.3 和这两条断言。
 */
describe("撤防账：backend-lint 硬化后（YAML 与登记表必须同口径）", () => {
  /** soft 这一档今天全仓没人用（硬化后就没了），读它要显式承认「登记表里可能没这个键」 */
  const isSoft = (g: unknown) => Boolean((g as { soft?: boolean }).soft);
  /** 合成夹具只动一行：把真实片段里那一步重新写成「允许失败」 */
  const softBlock = () =>
    jobBlock("test-sqlite").replace(
      "        id: backend-lint\n",
      "        id: backend-lint\n        continue-on-error: true\n",
    );
  /** 反向合成夹具：YAML 不动，登记表把那一道标成 soft */
  const softEntry = (entry: Entry) => ({
    ...entry,
    gates: (entry.gates ?? []).map((g) => ({ ...g, soft: true })),
  });

  it("现状：那一步不带 continue-on-error，登记表也不标 soft ⇒ 接线与覆盖面都不报", () => {
    const block = jobBlock("test-sqlite");
    const entry = entryOf("test-sqlite");
    expect(block).toMatch(/- run: pnpm run lint:backend\n        id: backend-lint\n/);
    expect(block).not.toMatch(
      /- run: pnpm run lint:backend\s*\n(?:\s*id:\s*[A-Za-z0-9_-]+\s*\n)?\s*continue-on-error:/,
    );
    expect(isSoft(entry.gates?.find((g) => g.id === "backend-lint"))).toBe(false);
    expect(lib.defusedWiringProblems(block, entry)).toEqual([]);
    expect(lib.defusedCoverageProblems(block, entry)).toEqual([]);
  });

  it("现状：9 个登记作业 / 33 道门禁里一个软门禁都没有（YAML 与登记表两侧都数得到）", () => {
    // 两侧各数一次而不是只数一侧：只数登记表会漏「YAML 悄悄加回 flag」，只数 YAML 会漏
    // 「登记表凭空标 soft」。今天两个都是 0 —— 这正是硬化要钉住的形状。
    for (const entry of lib.DEFUSED_GATES) {
      expect(entry.gates?.filter(isSoft) ?? [], `${entry.job} 的登记表里还有 soft`).toEqual([]);
      const flagged = jobBlock(entry.job).split("\n").filter((line) => /^\s*continue-on-error\s*:/.test(line));
      expect(flagged, `${entry.job} 的 YAML 里还有 continue-on-error`).toEqual([]);
    }
    // 全文件再兜一遍：ci.yml 里唯一出现这个词的地方是解释历史的注释（第 834 行），不是 YAML 键
    expect(realCi.split("\n").filter((line) => /^\s*continue-on-error\s*:/.test(line))).toEqual([]);
  });

  it("它红了 ⇒ 就是判红、就是根因，后面那步按撤防点名（硬化前这里写的是「跑过 + 软门禁 1 道」）", () => {
    const entry = entryOf("test-sqlite");
    // 现在 runner 真会因为这道红而跳过后面的步骤：conclusion 也是 failure
    const conclusions = conclusionsOf(entry, { fail: ["backend-lint"], skip: ["vitest"] });
    const read = lib.findDefused({ entry, conclusions });
    expect(read.failed.map((f: { id: string }) => f.id)).toEqual(["backend-lint"]);
    expect(read.defused.map((d: { id: string }) => d.id)).toEqual(["vitest"]);
    expect(read.blocker?.id).toBe("backend-lint");
    expect(read.ran).not.toContain("backend-lint");

    const res = runCliRaw("test-sqlite", conclusions);
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("3 道门禁里 1 道没跑成");
    expect(res.out).toContain("根因：后端 eslint（lint:backend）（id: backend-lint）判红");
    // 硬化后不该再有任何「软门禁」字样：那句话现在会说谎（这道门禁既判红也挡路）
    expect(res.out).not.toContain("软门禁");
    expect(res.out).toContain("::warning title=CI 门禁撤防::");
  });

  it("合成的放行形状（outcome=failure / conclusion=success）仍算跑过、不当根因", () => {
    // 本仓今天没有这种步骤 ⇒ 只能合成。判据不能等事故：谁重新引入 continue-on-error，
    // 读数必须仍然按 conclusion 判「挡没挡路」，否则会把一步明明放行的红点成根因。
    const entry = entryOf("test-sqlite");
    const conclusions = { ...conclusionsOf(entry), "backend-lint": { outcome: "failure", conclusion: "success" } };
    const read = lib.findDefused({ entry, conclusions });
    expect(read.failed).toEqual([]);
    expect(read.defused).toEqual([]);
    expect(read.ran).toContain("backend-lint");
    expect(read.blocker).toBeNull();
    // 登记表没标 soft ⇒ 账里不能出现「软门禁」这句免责； YAML 真带 flag 时该红的是接线判据（下面两条）
    const res = runCliRaw("test-sqlite", conclusions);
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("3 道门禁全部跑过");
    expect(res.out).not.toContain("软门禁");
    expect(runCliRaw("test-sqlite", conclusions, ["--strict"]).status).toBe(0);
  });

  it("判据退回 outcome 优先 ⇒ 同一份读数把放行的一步写成判红与根因（上面那条不是「反正都绿」）", async () => {
    const patched = await importPatchedLib(
      'return String(stepValue.conclusion ?? stepValue.outcome ?? "").trim() || null;',
      'return String(stepValue.outcome ?? stepValue.conclusion ?? "").trim() || null;',
      "outcome-first-live",
    );
    const entry = entryOf("test-sqlite");
    const conclusions = { ...conclusionsOf(entry), "backend-lint": { outcome: "failure", conclusion: "success" } };
    const read = patched.findDefused({ entry, conclusions });
    expect(read.failed.map((f: { id: string }) => f.id)).toEqual(["backend-lint"]);
    expect(read.blocker?.id).toBe("backend-lint");
    // 真判据在位时同一份输入既没有 failed 也没有根因（上一条已证，这里钉住「差的就是这条判据」）
    expect(lib.findDefused({ entry, conclusions }).failed).toEqual([]);
  });

  it("被上游红跳过 ⇒ 照常点名，且不再附送「红了不算红」那句", () => {
    const entry = entryOf("test-sqlite");
    const conclusions = conclusionsOf(entry, {
      fail: ["typecheck"],
      skip: ["sqlite-vendor", "backend-lint", "vitest"],
    });
    const res = runCliRaw("test-sqlite", conclusions);
    expect(res.status, res.out).toBe(0);
    expect(res.out).toContain("3 道门禁里 2 道没跑成");
    expect(res.out).toContain("没跑成的步骤 id：sqlite-vendor、backend-lint、vitest");
    expect(res.out).toContain("根因：根 typecheck（packages/* + apps/api）（id: typecheck）判红");
    expect(res.out).not.toContain("软门禁");
  });

  it("重新引入 continue-on-error 而登记表不标 soft ⇒ 接线红：读数会把吞掉的退出码讲成门禁判红", () => {
    const softened = softBlock();
    expect(softened).toMatch(/- run: pnpm run lint:backend\n        id: backend-lint\n        continue-on-error: true/);
    expect(lib.defusedWiringProblems(softened, entryOf("test-sqlite")).join("\n")).toContain("请补 soft: true");
    // 对照：同一段 YAML 只差那一行 ⇒ 报的确实是这条判据，不是别处
    expect(lib.defusedWiringProblems(jobBlock("test-sqlite"), entryOf("test-sqlite"))).toEqual([]);
  });

  it("工作流去掉 continue-on-error 而登记表还标 soft ⇒ 接线红：账里那句「红了不算红」成了假话", () => {
    // 现状 YAML 已经没有那一行了，所以这个方向只能反过来合成：动登记表，不动 YAML
    const entry = softEntry(entryOf("test-sqlite"));
    expect(lib.defusedWiringProblems(jobBlock("test-sqlite"), entry).join("\n")).toContain(
      "登记为软门禁，但作业里已经没有 continue-on-error 了",
    );
  });

  it("拆掉 soft 一致性判据 ⇒ 对应那种谎言不再被报（两个方向各拆一次）", async () => {
    // 只拆一边：把 `softInYaml` 改成常量会同时翻转两个分支，消融就成了自证不了的把戏
    const blindRegistry = await importPatchedLib("if (gate.soft && !softInYaml) {", "if (false) {", "soft-vs-hard");
    const blindYaml = await importPatchedLib("if (!gate.soft && softInYaml) {", "if (false) {", "hard-vs-soft");
    const entry = entryOf("test-sqlite");
    const block = jobBlock("test-sqlite");
    const softened = softBlock();
    const marked = softEntry(entry);

    expect(lib.defusedWiringProblems(block, marked).join("\n")).toContain("已经没有 continue-on-error 了");
    expect(blindRegistry.defusedWiringProblems(block, marked)).toEqual([]);
    expect(lib.defusedWiringProblems(softened, entry).join("\n")).toContain("请补 soft: true");
    expect(blindYaml.defusedWiringProblems(softened, entry)).toEqual([]);
    // 对照：判据在位时现状两边都不报——报的确实只是那两个被改坏的形状
    expect(lib.defusedWiringProblems(block, entry)).toEqual([]);
  });
});

describe("撤防账：从日志读回（parseDefusedTrace / renderDefusedTable）", () => {
  function cliText(job: string, overrides: Record<string, { outcome: string; conclusion?: string }> = {}, env: Record<string, string> = {}) {
    const res = spawnSync(process.execPath, [CLI, "--job", job], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_STEP_SUMMARY: "",
        NAVHUB_STEP_CONCLUSIONS: JSON.stringify(conclusionsOf(entryOf(job), overrides)),
        ...env,
      },
    });
    return `${res.stdout ?? ""}${res.stderr ?? ""}`;
  }
  /** GitHub 原始日志每行前面是 UTC 时间戳，中间还夹着 ANSI 色码 ⇒ 判据只按「包含」切 */
  function asRawLog(text: string) {
    return text
      .split(/\r?\n/)
      .map((l, i) => `${i % 2 === 0 ? "\x1b[36m" : ""}2026-10-30T05:12:3${i % 10}.4567890Z ${l}`)
      .join("\n");
  }

  it("绿色一轮的日志 ⇒ 读出 9 道全跑过、0 道撤防、准备步骤 2 个在册", () => {
    const t = lib.parseDefusedTrace(asRawLog(cliText("test-web")));
    expect(t.found).toBe(true);
    expect(t.job).toBe("test-web");
    expect(t.gateTotal).toBe(9);
    expect(t.defused).toBe(0);
    expect(t.ran).toBe(9);
    expect(t.envTotal).toBe(2);
    expect(t.green).toBe(true);
    expect(t.ids).toEqual([]);
    expect(t.blocker).toBeNull();
  });

  it("有撤防的日志 ⇒ 读出没跑成的门禁 id 列表与根因步骤（不是只有一句「没跑成」）", () => {
    const log = asRawLog(
      cliText("test-web", {
        fail: ["web-typecheck"],
        skip: ["web-lint", "web-build", "web-budget", "web-isr"],
      }),
    );
    const t = lib.parseDefusedTrace(log);
    expect(t.found).toBe(true);
    expect(t.gateTotal).toBe(9);
    expect(t.defused).toBe(4);
    // 9 道减 4 道没跑成 = web-typecheck（判红）+ web-no-explicit-any / web-no-raw-palette /
    // web-public-asset-size / web-html-budget（跑过）
    expect(t.ran).toBe(5);
    expect(t.ids).toEqual(["web-lint", "web-build", "web-budget", "web-isr"]);
    expect(t.blocker).toBe("web-typecheck");
    expect(t.blockerKind).toBe("判红");
    expect(t.green).toBe(false);
  });

  it("折叠掉注解行、只剩 stdout 那份时同样读得出（含带全角括号的登记名）", () => {
    const full = cliText("test-sqlite", {
      fail: ["typecheck"],
      skip: ["sqlite-vendor", "vitest"],
    });
    const onlyStdout = full
      .split(/\r?\n/)
      .filter((l) => !l.includes("title=CI 门禁撤防::"))
      .join("\n");
    const t = lib.parseDefusedTrace(onlyStdout);
    expect(t.found).toBe(true);
    // 3 道：typecheck、backend-lint、vitest（2026-11-01 起三道都是硬门禁，这里都跑过了）
    expect(t.gateTotal).toBe(3);
    expect(t.defused).toBe(1);
    // 准备步骤（sqlite-vendor）不混进门禁 id：数字只数门禁，id 列表也必须只数门禁
    expect(t.ids).toEqual(["vitest"]);
    expect(t.envIds).toEqual(["sqlite-vendor"]);
    // 登记名是「根 typecheck（packages/* + apps/api）」——label 里带全角括号，
    // 贪婪的 `[^（]+` 会把根因整个读丢
    expect(t.blocker).toBe("typecheck");
    expect(t.blockerLabel).toContain("根 typecheck");
    expect(t.envTotal).toBeNull();
  });

  it("账失效 / 作业没登记 / 根本没有账：三种「读不到」各自说清是哪一种", () => {
    const invalid = lib.parseDefusedTrace(cliText("test-web", {}, { NAVHUB_STEP_CONCLUSIONS: "" }));
    expect(invalid.found).toBe(false);
    expect(invalid.broken).toContain("账失效");
    expect(invalid.job).toBe("test-web");

    const rows = lib.renderDefusedTable([
      { name: "audit", conclusion: "success", ...invalid },
      { name: "seo-audit-prod", conclusion: "success", ...lib.parseDefusedTrace("Run pnpm build\nBuild complete") },
    ]);
    expect(rows[0]).toContain("账失效");
    // 「没接线」与「跑过且全绿」不许同形：读不到必须明说，且不许出现「全部跑过」字样
    expect(rows[1]).toContain("没有撤防账");
    expect(rows.join("\n")).not.toContain("全部跑过");
  });

  it("只有 ::warning 注解那一行时也读得出", () => {
    const full = cliText("test-web", { fail: ["web-typecheck"], skip: ["web-lint", "web-build", "web-budget", "web-isr"] });
    const only = full
      .split(/\r?\n/)
      .filter((l) => l.includes("title=CI 门禁撤防::"))
      .join("\n");
    const t = lib.parseDefusedTrace(only);
    expect(t.found).toBe(true);
    expect(t.defused).toBe(4);
    expect(t.ids).toEqual(["web-lint", "web-build", "web-budget", "web-isr"]);
    expect(t.blocker).toBe("web-typecheck");
  });

  /**
   * run 41010267114 的 test-web 日志**逐字**抄下来的那一段（8 行，含行首时间戳）。
   *
   * 为什么必须供一份真日志而不是继续用 CLI 派生夹具：真日志到这里已经不是我写出去的样子了——
   * runner 把 `::warning title=CI 门禁撤防::正文` 改写成 `##[warning]正文`（**title 整段被吃掉**），
   * 又给每行前面加了 `...Z ` 时间戳。上一版按原文找注解、按「行首是 `·`」找逐步骤行，
   * 两条在真日志上都命中不了 ⇒ 数字读得出、id 却写成「未列出」，而 42 条夹具全绿。
   */
  const REAL_WEB_LOG = [
    "2026-10-30T05:47:20.1829048Z ##[endgroup]",
    "2026-10-30T05:47:20.2193330Z [撤防账] test-web：5 道门禁里 4 道没跑成",
    "2026-10-30T05:47:20.2195016Z   · Web eslint（id: web-lint）— 被跳过",
    "2026-10-30T05:47:20.2195789Z   · next build（id: web-build）— 被跳过",
    "2026-10-30T05:47:20.2196379Z   · 首屏预算硬门禁（id: web-budget）— 被跳过",
    "2026-10-30T05:47:20.2197207Z   · ISR 路由硬门禁（id: web-isr）— 被跳过｜守卫是 web-build.outcome == 'success'（build 真失败时 .next 是半份产物，读了只判假红）⇒ 它 skipped 说明根因在 build",
    "2026-10-30T05:47:20.2198490Z   根因：Web tsc --noEmit（id: web-typecheck）判红——默认条件下排在它后面的每一步都会被跳过",
    "2026-10-30T05:47:20.2219023Z ##[warning]test-web 5 道门禁里 4 道没跑成；没跑成的步骤 id：web-lint、web-build、web-budget、web-isr；根因：Web tsc --noEmit（id: web-typecheck）判红——默认条件下排在它后面的每一步都会被跳过",
    "2026-10-30T05:47:20.2345147Z Post job cleanup.",
  ].join("\n");

  it("真日志形状（##[warning] + 行首时间戳）⇒ id 列表和根因都读得出，不落「未列出」", () => {
    const t = lib.parseDefusedTrace(REAL_WEB_LOG);
    expect(t.found).toBe(true);
    expect(t.job).toBe("test-web");
    expect(t.gateTotal).toBe(5);
    expect(t.defused).toBe(4);
    expect(t.ran).toBe(1);
    expect(t.ids).toEqual(["web-lint", "web-build", "web-budget", "web-isr"]);
    expect(t.blocker).toBe("web-typecheck");
    expect(t.blockerLabel).toBe("Web tsc --noEmit");
    expect(t.blockerKind).toBe("判红");
    const line = lib.renderDefusedTable([{ name: "前端门禁", conclusion: "failure", ...t }]).join("\n");
    expect(line).toContain("1/5 道跑过，4 道没跑成（web-lint、web-build、web-budget、web-isr）");
    expect(line).not.toContain("未列出");
  });

  it("绿色那行带软门禁标记 ⇒ 读侧也说破「红了不判红」，不把「跑过」读成「后端 lint 过了」", () => {
    // 写侧在 softNote 里说破了，读侧丢掉就等于把这句话吞回去。
    // 夹具是**硬化前**（2026-10-30 那轮，backend-lint 还是软门禁）的真实日志文本：
    // explain-ci-failure 读的是历史 run 的日志，那种行以后还会被读到，判据不能跟着工作流一起删。
    const log = [
      "2026-10-30T06:12:00.1110000Z [撤防账] test-sqlite：3 道门禁全部跑过（软门禁 1 道：红了不判红、也不挡路）",
      "2026-10-30T06:12:00.1120000Z ##[notice]test-sqlite 3 道门禁全部跑过（软门禁 1 道：红了不判红、也不挡路）（在册准备步骤 2 个）",
    ].join("\n");
    const t = lib.parseDefusedTrace(log);
    expect(t.green).toBe(true);
    expect(t.gateTotal).toBe(3);
    expect(t.softTotal).toBe(1);
    const line = lib
      .renderDefusedTable([{ name: "测试（SQLite 分片 1/3）", conclusion: "success", ...t }])
      .join("\n");
    expect(line).toContain("3 道门禁全部跑过（软门禁 1 道：红了不判红、也不挡路）（准备步骤 2 个在册）");
  });

  it("分片备注读得回来：分片 2 的绿账带「不适用」⇒ 厚度棘轮扣期望的那道有出处（U-21）", () => {
    // 写侧在分片 2 上报的是「1 道门禁全部跑过（分片 2 不适用：quarantine-e2e）」——
    // 夹具是 CLI 在 NAVHUB_MATRIX_SHARD=2 下的逐字输出形状（stdout 头行 + runner 改写后的
    // ##[notice] 注解行），读侧丢掉括号里那句，厚度棘轮就会把分片 2 的账误判成薄 1 道。
    const log = [
      "2026-11-17T07:22:00.1110000Z [撤防账] test-e2e：1 道门禁全部跑过（分片 2 不适用：quarantine-e2e）｜可信度：本作业不判整前端类型——它只重建/运行前端产物、不做整前端 tsc，全量判定只在 test-web 的 web-typecheck",
      "2026-11-17T07:22:00.1120000Z ##[notice]test-e2e 1 道门禁全部跑过（分片 2 不适用：quarantine-e2e）｜可信度：本作业不判整前端类型——它只重建/运行前端产物、不做整前端 tsc，全量判定只在 test-web 的 web-typecheck（在册准备步骤 3 个）",
    ].join("\n");
    const t = lib.parseDefusedTrace(log);
    expect(t.found).toBe(true);
    expect(t.job).toBe("test-e2e");
    expect(t.green).toBe(true);
    expect(t.gateTotal).toBe(1);
    expect(t.ran).toBe(1);
    expect(t.defused).toBe(0);
    expect(t.envTotal).toBe(3);
    expect(t.notApplicable).toEqual(["quarantine-e2e"]);
    // 对照：同一形状、不带分片备注的绿账 ⇒ notApplicable 为空，旧快照行为不变
    const plain = lib.parseDefusedTrace(
      [
        "2026-11-17T07:22:00.1110000Z [撤防账] test-e2e：2 道门禁全部跑过｜可信度：本作业不判整前端类型——它只重建/运行前端产物、不做整前端 tsc，全量判定只在 test-web 的 web-typecheck",
        "2026-11-17T07:22:00.1120000Z ##[notice]test-e2e 2 道门禁全部跑过｜可信度：本作业不判整前端类型——它只重建/运行前端产物、不做整前端 tsc，全量判定只在 test-web 的 web-typecheck（在册准备步骤 3 个）",
      ].join("\n"),
    );
    expect(plain.found).toBe(true);
    expect(plain.gateTotal).toBe(2);
    expect(plain.notApplicable).toEqual([]);
  });

  it("拆掉「读回软门禁数目」⇒ 绿色那行把软门禁吞掉（就是补这一条之前的形状）", async () => {
    const patched = await importPatchedLib(
      "const softTotal = Number(/软门禁\\s*(\\d+)\\s*道/.exec(whole)?.[1] ?? 0);",
      "const softTotal = 0;",
      "soft-count",
    );
    const log =
      "2026-10-30T06:12:00.1120000Z ##[notice]test-sqlite 3 道门禁全部跑过（软门禁 1 道：红了不判红、也不挡路）（在册准备步骤 2 个）";
    expect(lib.parseDefusedTrace(log).softTotal).toBe(1);
    expect(patched.parseDefusedTrace(log).softTotal).toBe(0);
    const line = patched
      .renderDefusedTable([
        { name: "测试（SQLite 分片 1/3）", conclusion: "success", ...patched.parseDefusedTrace(log) },
      ])
      .join("\n");
    expect(line).not.toContain("软门禁");
  });

  it("真日志里只剩改写后的注解那一行（stdout 那份没有）⇒ 照样读得出", () => {
    const annotationOnly = REAL_WEB_LOG.split(/\r?\n/)
      .filter((l) => l.includes("##[warning]"))
      .join("\n");
    const t = lib.parseDefusedTrace(annotationOnly);
    expect(t.found).toBe(true);
    expect(t.ids).toEqual(["web-lint", "web-build", "web-budget", "web-isr"]);
    expect(t.blocker).toBe("web-typecheck");
  });

  it("真日志里只剩带时间戳的 stdout（注解那行没有）⇒ 逐步骤行也得自己顶上", () => {
    const stdoutOnly = REAL_WEB_LOG.split(/\r?\n/)
      .filter((l) => !l.includes("##[warning]"))
      .join("\n");
    const t = lib.parseDefusedTrace(stdoutOnly);
    expect(t.found).toBe(true);
    expect(t.defused).toBe(4);
    expect(t.ids).toEqual(["web-lint", "web-build", "web-budget", "web-isr"]);
    expect(t.blocker).toBe("web-typecheck");
  });

  it("全绿那行的真实形状是 ##[notice]（title 同样被吃掉）⇒ 计数与在册准备步骤数都读得出", () => {
    const rendered = cliText("test-web")
      .split(/\r?\n/)
      .filter((l) => l.includes("::notice title=CI 门禁撤防::"))
      .map((l) => l.replace("::notice title=CI 门禁撤防::", "##[notice]"))
      .join("\n");
    // 这条夹具是「CLI 原文 → runner 改写」的等价变换，措辞仍跟着写侧走
    expect(rendered).toMatch(/^##\[notice\]test-web 9 道门禁全部跑过（在册准备步骤 2 个）$/);
    const t = lib.parseDefusedTrace(`${rendered}\n2026-10-30T05:47:20.2345147Z Post job cleanup.`);
    expect(t.found).toBe(true);
    expect(t.green).toBe(true);
    expect(t.gateTotal).toBe(9);
    expect(t.envTotal).toBe(2);
  });

  it("拆掉「剥行首时间戳」⇒ 真日志的逐步骤行全部落空（就是这次踩到的形状）", async () => {
    const patched = await importPatchedLib(
      'const lines = text.split(/\\r?\\n/).map((l) => l.replace(LOG_TIMESTAMP, ""));',
      "const lines = text.split(/\\r?\\n/);",
      "strip-timestamp",
    );
    const stdoutOnly = REAL_WEB_LOG.split(/\r?\n/)
      .filter((l) => !l.includes("##[warning]"))
      .join("\n");
    expect(lib.parseDefusedTrace(stdoutOnly).ids).toHaveLength(4);
    // 不剥时间戳 ⇒ `·` 行首锚点落在 `2026-…Z` 上：数字还在，id 列表空掉
    expect(patched.parseDefusedTrace(stdoutOnly).ids).toEqual([]);
  });

  it("拆掉「认改写后的 ##[warning] 前缀」⇒ 只剩注解那行时整份账读不出来", async () => {
    const patched = await importPatchedLib(
      'else if (RENDERED_ANNOTATION.test(l) && l.includes("道门禁")) body = l.replace(RENDERED_ANNOTATION, "");',
      'else if (false) body = "";',
      "rendered-annotation",
    );
    const annotationOnly = REAL_WEB_LOG.split(/\r?\n/)
      .filter((l) => l.includes("##[warning]"))
      .join("\n");
    expect(lib.parseDefusedTrace(annotationOnly).found).toBe(true);
    expect(patched.parseDefusedTrace(annotationOnly).found).toBe(false);
  });

  it("拆掉「按登记表分开门禁与准备步骤」⇒ 准备步骤冒充门禁没跑成", async () => {
    // 反向自证：不筛的话 ids 会比 defused 数字长，读的人以为门禁红了其实是 vendor 没跑成
    const patched = await importPatchedLib(
      "const gateIds = entry ? ids.filter((id) => !envSet.has(id)) : ids;",
      "const gateIds = ids;",
      "env-split",
    );
    const log = cliText("test-sqlite", { fail: ["typecheck"], skip: ["sqlite-vendor", "vitest"] });
    expect(lib.parseDefusedTrace(log).ids).toEqual(["vitest"]);
    expect(patched.parseDefusedTrace(log).ids).toContain("sqlite-vendor");
  });

  it("拆掉「根因用惰性匹配」⇒ 带全角括号的登记名读不出根因", async () => {
    const patched = await importPatchedLib(
      "const hit = /根因：(.+?)（id:\\s*([A-Za-z0-9_-]+)）(判红|被取消)/.exec(text);",
      "const hit = /根因：[^（]+（id:\\s*([A-Za-z0-9_-]+)）(判红|被取消)/.exec(text);",
      "blocker-greedy",
    );
    const log = cliText("test-sqlite", { fail: ["typecheck"], skip: ["sqlite-vendor", "vitest"] });
    expect(lib.parseDefusedTrace(log).blocker).toBe("typecheck");
    expect(patched.parseDefusedTrace(log).blocker).toBeNull();
  });
});

/**
 * 可信度声明（run132）：`ignoreBuildErrors` 开着时，「本作业的门禁全跑过」推不出
 * 「前端类型判过」——全仓唯一的整前端 tsc 在 test-web 的 web-typecheck。
 * 2026-10-30 直证：adf13b3a / d544274e 的 `前端门禁=failure`（8 条 error TS，全在
 * HarvestModal.tsx:238-247）那一轮，线上 ISR 抽查、镜像冒烟、E2E 两个分片、覆盖层检查全 success。
 *
 * 四条判据各配一次反向：漏登记、声明过期（作业里其实有了 tsc）、self 贴错作业、
 * 以及「配置恢复构建期类型检查后，自己跑 build 的作业再带声明 ⇒ 过期」。
 * 2026-11-09（S-6）起 ignoreBuildErrors 已关：只 vendor/next start 的作业继续带声明，
 * 自己跑整前端 build 的两道（check-isr-live / docker-smoke）已摘掉。
 */
describe("撤防账：可信度声明（哪些作业的绿不含前端类型判定）", () => {
  // 2026-11-09（S-6）后：只 vendor / next start、仍不判类型的 4 道带声明；
  // check-isr-live 与 docker-smoke 自己跑整前端 build（ignoreBuildErrors 已关），声明被摘掉。
  const DEPENDENTS = ["test-sqlite", "coverage", "test-e2e", "check-web-overlay"];
  const BUILD_OWNERS = ["check-isr-live", "docker-smoke"];

  // cliText 住在上面那个 describe 里（作用域到不了这儿），这里自己起一份：
  // 真跑一次 CI 内那步读数，写侧与读侧走同一段代码，不拿夹具冒充。
  function cliOut(job: string, overrides: Record<string, { outcome: string; conclusion?: string }> = {}) {
    const res = spawnSync(process.execPath, [CLI, "--job", job], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_STEP_SUMMARY: "",
        NAVHUB_STEP_CONCLUSIONS: JSON.stringify(conclusionsOf(entryOf(job), overrides)),
      },
    });
    return `${res.stdout ?? ""}${res.stderr ?? ""}`;
  }

  it("真 ci.yml：4 道只 vendor/运行前端产物又没有整前端 tsc 的作业都带声明，权威作业带 self ⇒ 全部无问题", () => {
    for (const job of DEPENDENTS) {
      expect(lib.reliesOnForeignTypecheck(jobBlock(job), job), job).toBe(true);
      expect(lib.reliesOnForeignTypecheck(jobBlock(job), job, false), job).toBe(true);
      expect(entryOf(job).typeTrust?.dependsOnStepId, job).toBe("web-typecheck");
      expect(
        lib.typeTrustProblems({ jobBlock: jobBlock(job), entry: entryOf(job), ignoreBuildErrors: true }),
        job,
      ).toEqual([]);
      // 构建期恢复类型检查后，只 vendor 的作业仍然不判类型 ⇒ 声明继续有效
      expect(
        lib.typeTrustProblems({ jobBlock: jobBlock(job), entry: entryOf(job), ignoreBuildErrors: false }),
        job,
      ).toEqual([]);
    }
    // 权威作业自己判类型 ⇒ 不需要可信度声明，但必须被 self 钉住
    expect(lib.reliesOnForeignTypecheck(jobBlock("test-web"), "test-web")).toBe(false);
    expect(entryOf("test-web").typeTrust).toEqual({ self: true });
    expect(
      lib.typeTrustProblems({ jobBlock: jobBlock("test-web"), entry: entryOf("test-web"), ignoreBuildErrors: true }),
    ).toEqual([]);
    // 自己跑整前端 build 的作业：ignoreBuildErrors 关掉后 build 期就判类型 ⇒ 不再依赖别处
    for (const job of BUILD_OWNERS) {
      expect(lib.reliesOnForeignTypecheck(jobBlock(job), job, true), job).toBe(true);
      expect(lib.reliesOnForeignTypecheck(jobBlock(job), job, false), job).toBe(false);
      expect(entryOf(job).typeTrust, job).toBeUndefined();
      expect(
        lib.typeTrustProblems({ jobBlock: jobBlock(job), entry: entryOf(job), ignoreBuildErrors: false }),
        job,
      ).toEqual([]);
    }
    // 根本不碰前端产物的作业不许被算进来（audit / test-postgres 的说明注释里满是 next start 字样）
    for (const job of ["audit", "test-postgres"]) {
      expect(lib.reliesOnForeignTypecheck(jobBlock(job), job), job).toBe(false);
      expect(entryOf(job).typeTrust, job).toBeUndefined();
    }
  });

  it("漏登记 ⇒ 点名「绿会被读成类型也过了」", () => {
    const entry = { ...entryOf("docker-smoke"), typeTrust: undefined };
    const problems = lib.typeTrustProblems({ jobBlock: jobBlock("docker-smoke"), entry, ignoreBuildErrors: true });
    expect(problems.join("\n")).toContain("docker-smoke");
    expect(problems.join("\n")).toContain("没带 typeTrust");
  });

  it("作业里其实已经有整前端 tsc 却仍带声明 ⇒ 那句「本作业不判整前端类型」被报成假话", () => {
    const moved = `${jobBlock("docker-smoke")}\n      - run: pnpm --filter navsphere exec tsc --noEmit\n        id: docker-tsc\n`;
    expect(lib.reliesOnForeignTypecheck(moved, "docker-smoke")).toBe(false);
    const entry = {
      ...entryOf("docker-smoke"),
      typeTrust: { dependsOnJob: "test-web", dependsOnStepId: "web-typecheck" },
    };
    const problems = lib.typeTrustProblems({ jobBlock: moved, entry, ignoreBuildErrors: true });
    expect(problems.join("\n")).toContain("成了假话");
  });

  it("self 贴到别的作业 ⇒ 同时报「权威位置不对」和「那作业里没有整前端 tsc」", () => {
    const problems = lib.typeTrustProblems({
      jobBlock: jobBlock("audit"),
      entry: { job: "audit", reporterStepId: "defused-gates", env: [], gates: [], typeTrust: { self: true } },
      ignoreBuildErrors: true,
    });
    expect(problems.length).toBe(2);
    expect(problems.join("\n")).toContain("全仓唯一的整前端 tsc 在 test-web");
    expect(problems.join("\n")).toContain("找不到 pnpm --filter");
  });

  it("权威作业条目丢了 self ⇒ 报「5 道作业的可信度都指向它，权威位置必须被钉住」", () => {
    const entry = { ...entryOf("test-web"), typeTrust: undefined };
    const problems = lib.typeTrustProblems({ jobBlock: jobBlock("test-web"), entry, ignoreBuildErrors: true });
    expect(problems.join("\n")).toContain("typeTrust:{self:true}");
  });

  it("next.config 恢复构建期类型检查后，自己跑整前端 build 的作业再带声明 ⇒ 报「声明已过期」", () => {
    const entry = {
      ...entryOf("check-isr-live"),
      typeTrust: { dependsOnJob: "test-web", dependsOnStepId: "web-typecheck" },
    };
    const problems = lib.typeTrustProblems({
      jobBlock: jobBlock("check-isr-live"),
      entry,
      ignoreBuildErrors: false,
    });
    expect(problems.join("\n")).toContain("ignoreBuildErrors");
    expect(problems.join("\n")).toContain("已过期");
    // 反过来：登记表里真的没有这条声明时，同一份 YAML 不再被判红
    expect(
      lib.typeTrustProblems({ jobBlock: jobBlock("check-isr-live"), entry: entryOf("check-isr-live"), ignoreBuildErrors: false }),
    ).toEqual([]);
  });

  it("写侧与读侧闭环：CLI 那行账自带声明，parseDefusedTrace 能把它读回来", () => {
    const text = cliOut("test-e2e");
    expect(text).toContain("本作业不判整前端类型");
    expect(text).toContain("全量判定只在 test-web 的 web-typecheck");
    const t = lib.parseDefusedTrace(text);
    expect(t.found).toBe(true);
    expect(t.trustNote).toBe(true);
    expect(t.trustDependsOn).toBe("test-web/web-typecheck");
    // 自己跑整前端 build 的作业已摘掉声明 ⇒ 读侧也读不到 trustNote
    expect(lib.parseDefusedTrace(cliOut("check-isr-live")).trustNote).toBe(false);
    // 权威作业自己不写这句（否则读者会以为 test-web 也没判类型）
    const self = lib.parseDefusedTrace(cliOut("test-web"));
    expect(self.trustNote).toBe(false);
    expect(self.trustDependsOn).toBe("");
  });

  it("跨作业连带标注：权威判红时只标注带声明的绿色作业，判绿时一个都不标", () => {
    const rows = [
      { name: "浏览器 E2E", conclusion: "success", ...lib.parseDefusedTrace(cliOut("test-e2e")) },
      { name: "前端门禁", conclusion: "failure", ...lib.parseDefusedTrace(cliOut("test-web")) },
    ];
    const red = lib.renderDefusedTable(rows, { job: "test-web", conclusion: "failure" });
    expect(red[0]).toContain("建立在未做整前端 tsc 的产物上");
    expect(red[1]).not.toContain("未做整前端 tsc");
    const green = lib.renderDefusedTable(rows, { job: "test-web", conclusion: "success" });
    expect(green.join("\n")).not.toContain("未做整前端 tsc");
    // 没传权威（读不到 test-web 那一行）时不许瞎标
    expect(lib.renderDefusedTable(rows).join("\n")).not.toContain("未做整前端 tsc");
  });

  it("拆掉「判据前先剥 YAML 注释」⇒ 只跑 pnpm audit 的作业被算成会构建前端产物", async () => {
    // 本轮真实踩到的形状：audit 的注释里写着「那个作业在 CI 内自建预览（migrate + seed + next start）」
    const patched = await importPatchedLib(
      "const block = stripYamlCommentLines(String(jobBlock ?? \"\"));",
      "const block = String(jobBlock ?? \"\");",
      "trust-strip",
    );
    expect(patched.reliesOnForeignTypecheck(jobBlock("audit"), "audit")).toBe(true);
    expect(lib.reliesOnForeignTypecheck(jobBlock("audit"), "audit")).toBe(false);
  });
});

/**
 * 「谁本该有账」这一档（2026-10-30 实测 run 41024897432 补的）。
 *
 * 现象：`--defused` 把 13 个作业里读不到账的 2 个一律算成发现，而那 2 个是结构性无账——
 * `seo-audit-prod` 整作业被 `if:` 挡住、`ci-passed` 是汇总作业。于是文档写的
 * 「退出码 0 = 每个作业的账都读到且没撤防」在任何 push 轮都不可达。
 * 判据不另立名单，直接从 ci.yml 现推：有登记表那步 `id: defused-gates` 的作业才该有账。
 */
describe("接线期望（defusedWiring）：谁本该有账", () => {
  it("登记表里 8 个作业在真实 ci.yml 里都带读数步骤 ⇒ 它们读不到账才是发现", () => {
    const wiring = lib.defusedWiring(realCi);
    for (const entry of lib.DEFUSED_GATES) {
      const w = wiring.find((x) => x.key === entry.job);
      expect(w, `ci.yml 里没有作业 ${entry.job}`).toBeTruthy();
      expect(w!.wired, `${entry.job} 应带 id: ${entry.reporterStepId}`).toBe(true);
    }
  });

  it("结构性无账的两个作业被认成接线外，并各带自己的 if 条件", () => {
    const wiring = lib.defusedWiring(realCi);
    const dispatch = wiring.find((x) => x.key === "seo-audit-prod");
    expect(dispatch, "ci.yml 里没有 seo-audit-prod").toBeTruthy();
    expect(dispatch!.wired).toBe(false);
    expect(dispatch!.cond).toContain("workflow_dispatch");
    const passed = wiring.find((x) => x.key === "ci-passed");
    expect(passed!.wired).toBe(false);
    // 汇总作业的 `if: always()` 不是「被条件跳过」，文案要分开（见 unwiredReason）
    expect(passed!.cond).toBe("always()");
  });

  it("GitHub 渲染后的作业名（矩阵已代入）能对上作业 key；对不上要返回 null", () => {
    const wiring = lib.defusedWiring(realCi);
    expect(lib.matchDefusedWiring(wiring, "测试（SQLite 默认方言，分片 2/3）")?.key).toBe("test-sqlite");
    expect(lib.matchDefusedWiring(wiring, "浏览器 E2E 自动化测试（Playwright，分片 1/2）")?.key).toBe("test-e2e");
    expect(lib.matchDefusedWiring(wiring, "CI 整体通过 (All Checks Passed)")?.key).toBe("ci-passed");
    // 用 key 也能命中（夹具与本地自测给的是作业 key 而不是显示名）
    expect(lib.matchDefusedWiring(wiring, "test-web")?.key).toBe("test-web");
    // 对不上（本地 ci.yml 与被读那一轮不同）必须交回 null，由调用方按缺账保守记
    expect(lib.matchDefusedWiring(wiring, "某个本地 ci.yml 里没有的作业")).toBeNull();
  });

  it("四种「读不到账」各行其话：接线外两种不计入判红，缺账两种照报", () => {
    const out = lib
      .renderDefusedTable([
        {
          name: "运行时线上检查",
          conclusion: "skipped",
          found: false,
          wired: false,
          wiredCond: "github.event_name == 'workflow_dispatch' && vars.NAVHUB_SITE_URL != ''",
        },
        { name: "CI 整体通过", conclusion: "failure", found: false, wired: false, wiredCond: "always()" },
        { name: "前端门禁", conclusion: "success", found: false, wired: true, wiredCond: "" },
        { name: "对不上 ci.yml", conclusion: "success", found: false, wired: null },
      ] as never)
      .join("\n");
    expect(out).toContain("接线外：整作业按条件跳过");
    expect(out).toContain("接线外：汇总作业（if: always() 只合并结果");
    expect(out).toContain("日志里没有撤防账（这一步没接线，或整步没跑）");
    expect(out).toContain("按缺账保守记");
    // 接线外不许写成「没跑成」：那是撤防的形状，会把人引去找根因
    expect(out.split("\n")[0]).not.toContain("没跑成");
  });

  it("拆掉「reporterStepId 取自登记表」⇒ 有账的作业被说成接线外（漏报那一半）", async () => {
    const patched = await importPatchedLib(
      'const reporterStepId = defusedEntryFor(job.name)?.reporterStepId ?? "defused-gates";',
      'const reporterStepId = "never-wired";',
      "wiring-ignores-registry",
    );
    // 登记表换成一个不存在的步骤 id 后，连 test-sqlite 都被判成「本就没有账」
    expect(patched.defusedWiring(realCi).find((x) => x.key === "test-sqlite")!.wired).toBe(false);
    expect(lib.defusedWiring(realCi).find((x) => x.key === "test-sqlite")!.wired).toBe(true);
  });
});
