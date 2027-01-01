/**
 * 厚度棘轮判据自证（`scripts/lib/ci-defused-thickness.mjs`）。
 *
 * 两类真实数据都进来了：
 *  - 齐账的一轮（run 41025959764 的逐作业读数）⇒ 棘轮上线不得自造第一红；
 *  - 账确实薄的一轮（run 40983034925：`test-sqlite` 报 2 道，而 `backend-lint` 是 2026-10-30 才登记的）
 *    ⇒ 必须靠 `comparable` 闸门只提示不判红，否则「读历史轮」每轮都假告。
 */
import { describe, expect, it } from "vitest";
import { DEFUSED_GATES } from "./lib/ci-defused.mjs";
import { renderThickness, thicknessFindings } from "./lib/ci-defused-thickness.mjs";

const REG = { registry: DEFUSED_GATES };

/** 一条读到账的行（矩阵分片靠 name 区分，job 是登记表 key） */
function row(over: Record<string, unknown>) {
  return { found: true, error: "", broken: "", gateTotal: 3, ran: 3, defused: 0, ...over };
}

describe("撤防账厚度棘轮：写侧报的道数必须等于登记表期望", () => {
  it("真实齐账轮 ⇒ 一条发现都没有（上线时不许自己造红）", () => {
    const rows = [
      row({ job: "test-sqlite", name: "测试（SQLite 默认方言，分片 1/3）", gateTotal: 3, ran: 3 }),
      row({ job: "test-sqlite", name: "测试（SQLite 默认方言，分片 2/3）", gateTotal: 3, ran: 3 }),
      row({ job: "test-postgres", gateTotal: 2, ran: 2 }),
      // 2026-11-09：test-web 增了 web-no-explicit-any，期望 5 → 6
      // 任务 #10：补登已有 web-no-raw-palette 门禁，期望 6 → 7
      // W48：补登 web-public-asset-size（prepush + CI 双侧），期望 7 → 8
      // W179：加 web-pseudo-guards（+1）；W199：加 web-comment-only（+1）⇒ 期望 10
      row({ job: "test-web", gateTotal: 12, ran: 8, defused: 4 }),
      // 2026-11-06：test-e2e 增了 quarantine-e2e，期望 1 → 2
      // 2026-12-17 P0-34-A Agent 5 补登记 flaky/红灯台账/遥测/隔离对账 +5，期望 2 → 7
      row({ job: "test-e2e", gateTotal: 7, ran: 7 }),
      row({ job: "check-isr-live", gateTotal: 4, ran: 4 }),
      // 2026-11-07：check-web-overlay 增了 check-web-config-parity，期望 7 → 8
      // 2026-11-21：check-web-overlay 增了 check-hub-id（Batch 1 W2b hubId 校验），期望 8 → 9
      // 任务 #10：check:generated 聚合入口替换独立 core mirror 检查，期望仍为 9
      row({ job: "check-web-overlay", gateTotal: 9, ran: 9 }),
      // 任务 #10：Docker 作业增加启动 / health / 首页 / 空库迁移冒烟，期望 2 → 3
      row({ job: "docker-smoke", gateTotal: 3, ran: 3 }),
      row({ job: "audit", gateTotal: 2, ran: 2 }),
    ];
    expect(thicknessFindings(rows, REG).findings).toEqual([]);
  });

  it("薄账 ⇒ 点名差几道并给本地核对命令（撤防为 0 也要能发现）", () => {
    const out = thicknessFindings([row({ job: "test-sqlite", gateTotal: 2, ran: 2, defused: 0 })], REG);
    expect(out.findings).toHaveLength(1);
    expect(out.findings[0]).toMatchObject({ kind: "thin", expected: 3, reported: 2, delta: 1 });
    expect(out.findings[0].message).toContain("比登记表薄 1 道");
    expect(out.findings[0].message).toContain("node scripts/check-ci-gate.mjs");
  });

  it("分片 2 上不适用的门禁不计入期望：写侧报 4 道、登记表认 7 道不是账变薄（U-21）", () => {
    // test-e2e 登记 7 道；分片 2 上 quarantine-e2e/list/check 不适用，
    // 写侧只报 4 道——差的那 3 道是「本分片不跑」，不是账变薄。
    const rows = [
      row({
        job: "test-e2e",
        name: "浏览器 E2E 自动化测试（Playwright，分片 2/2）",
        gateTotal: 4,
        ran: 4,
        notApplicable: ["quarantine-e2e", "quarantine-list", "quarantine-check"],
      }),
    ];
    expect(thicknessFindings(rows, REG).findings).toEqual([]);
    // 对照：同一行去掉 notApplicable ⇒ 差的那 3 道就是账变薄，必须点名
    const thin = thicknessFindings(
      [row({ job: "test-e2e", name: "浏览器 E2E 自动化测试（Playwright，分片 2/4）", gateTotal: 4, ran: 4 })],
      REG,
    );
    expect(thin.findings).toHaveLength(1);
    expect(thin.findings[0]).toMatchObject({ kind: "thin", expected: 7, reported: 4, delta: 3 });
    expect(thin.findings[0].message).toContain("比登记表薄 3 道");
  });

  it("厚账 ⇒ 说「新门禁进了 ci.yml 没进登记表」，不许反写成薄账", () => {
    // 登记表 test-web 现为 12 道，报 13 道才是厚账——夹具跟着期望走，不然这条测的是「齐账」
    const out = thicknessFindings([row({ job: "test-web", gateTotal: 13, ran: 13 })], REG);
    expect(out.findings[0].kind).toBe("fat");
    expect(out.findings[0].message).toContain("没进登记表");
  });

  it("账自身对不上（跑过 + 没跑成 ≠ 报的总数）⇒ 判成「读到的数不可信」", () => {
    const out = thicknessFindings([row({ job: "audit", gateTotal: 2, ran: 1, defused: 0 })], REG);
    const un = out.findings.find((f) => f.kind === "unbalanced");
    expect(un, JSON.stringify(out.findings)).toBeTruthy();
    expect(un!.message).toContain("读到的数不可信");
    // 道数与期望仍齐 ⇒ 只报形状不符，不重复报一条薄账
    expect(out.findings.some((f) => f.kind === "thin")).toBe(false);
  });

  it("矩阵分片逐实例比，不按登记表唯一计数比（26 道 ≠ 按实例求和）", () => {
    const rows = [
      row({ job: "test-sqlite", name: "片 1/3", gateTotal: 2, ran: 2 }),
      row({ job: "test-sqlite", name: "片 2/3", gateTotal: 2, ran: 2 }),
    ];
    const out = thicknessFindings(rows, REG);
    expect(out.findings).toHaveLength(2);
    expect(out.findings.map((f) => f.name)).toEqual(["片 1/3", "片 2/3"]);
  });

  it("没读到账 / 日志取不到 / 不在登记表的作业 ⇒ 一律不出声（那些话归分档那一档说）", () => {
    const out = thicknessFindings(
      [
        { job: "audit", found: false, wired: false, gateTotal: 0, ran: 0, defused: 0 },
        { job: "docker-smoke", found: false, error: "terminated", gateTotal: 0, ran: 0, defused: 0 },
        { job: "ci-passed", found: true, gateTotal: 0, ran: 0, defused: 0 },
        { job: "", found: true, gateTotal: 0, ran: 0, defused: 0 },
      ],
      REG,
    );
    expect(out.findings).toEqual([]);
  });

  it("comparable=false ⇒ 发现照算但 counted 为空，文本行换成 [口径] 前缀", () => {
    const rows = [row({ job: "test-sqlite", gateTotal: 2, ran: 2 })];
    const out = thicknessFindings(rows, { ...REG, comparable: false });
    expect(out.findings).toHaveLength(1);
    expect(out.counted).toEqual([]);
    const line = renderThickness(out)[0];
    expect(line.startsWith("[口径]")).toBe(true);
    expect(line).toContain("只提示不判红");
    // 反向：同一份数据判成可比时必须进 counted（闸门不许把话吞掉）
    const cmp = thicknessFindings(rows, { ...REG, comparable: true });
    expect(cmp.counted).toHaveLength(1);
    expect(renderThickness(cmp)[0].startsWith("账厚度不符")).toBe(true);
  });

  it("消融：基准退回「比 ran 与期望」⇒ web 真红那轮会被多造一条假薄账", () => {
    // 真实形状：test-web 12 道里 8 道跑过、4 道被上游红跳过——道数没错，是门禁没跑成。
    const rows = [row({ job: "test-web", ran: 8, defused: 4, gateTotal: 12 })];
    expect(thicknessFindings(rows, REG).findings).toEqual([]);
    const naive = rows.filter((r) => r.ran !== REG.registry.find((e) => e.job === r.job)!.gates.length);
    expect(naive).toHaveLength(1);
  });

  it("登记表唯一合计为 54（改登记表要连带改这里的期望）", () => {
    // 2026-11-06：26 → 29。增量为三处，逐一说明，避免「数字对不上就随手改大」：
    //   +1 coverage 作业的 2 道（vitest-coverage / coverage-threshold）→ +2
    //   +1 test-e2e 的 quarantine-e2e（E2E 隔离用例取证，不阻塞但必须进读数）→ +1
    // 2026-11-07：29 → 30（check-web-overlay 的 check-web-config-parity +1）。
    // 2026-11-09：30 → 31（test-web 的 web-no-explicit-any +1，显式 any 棘轮进 CI）。
    // 2026-11-21：31 → 32（check-web-overlay 的 check-hub-id +1，Batch 1 W2b hubId 校验进 CI）。
    // 任务 #10：32 → 34。raw palette 是补登已有门禁（+1）、gate-generated 聚合入口（+1）、
    // docker-runtime 启动与迁移冒烟（+1）；原独立 gate-core-mirrors 被聚合入口覆盖（-1）。
    // W48（ci.yml 改动后账没同步）：34 → 35。test-web +2（web-no-raw-palette、
    // web-public-asset-size）、docker-smoke +1（docker-runtime）、check-web-overlay +1
    // （gate-generated）、独立 gate-core-mirrors -1（被聚合覆盖）⇒ +2+1+1-1 = +1 → 35。
    // W179：web-pseudo-guards +1；W199：web-comment-only +1 ⇒ 37。
    // #487（2026-12-07）：verify-gates 作业接入：+4 道（boundaries / docs-metrics /
    // file-index / docs-index）⇒ 41。
    // 2026-12-16：42 → 45。第260轮撤防登记表补 web-sites-budget / web-html-budget /
    // generated-consistency 三门禁（test-web 10 → 12、verify-gates 5 → 6）。
    // 2026-12-17 P0-34-A Agent 5：45 → 52（#1019 pr-generated-artifacts +1，test-e2e 补登记 flaky-summary /
    // e2e-red-ledger / test-telemetry / quarantine-list / quarantine-check +5，
    // verify-gates 新增 quarantine-ledger +1）。
    // M3-4：52 → 54。响应式 PR 矩阵与 MCP HTTP /health 各 1 道，准备步骤不计入。
    expect(DEFUSED_GATES.reduce((s, e) => s + (e.gates ?? []).length, 0)).toBe(54);
  });
});
