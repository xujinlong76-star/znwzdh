import { describe, expect, it } from "vitest";
import { hasImpl, pairMirrorDrift, planGates } from "./prepush-gates.mjs";

/**
 * pre-push 门禁的**决策**（跑还是跳过），不是它调用的那几个检查。
 *
 * 这层值得单测，因为多会话并行下「跳过」是常态且必须说清楚理由：
 * 把跳过做成静默，等于让门禁看起来通过却没跑；把跳过做成失败，
 * 又会用别人的半成品挡住我的推送。
 *
 * 读 HEAD 的几枚（客户端模块图、core 镜像、测试镜像配对、依赖完整性、mock 卫生、
 * a11y token）是特意做成「不受 dirty 影响」的：它们读 HEAD 的提交内容，
 * 也就是正要推出去的东西，别人的未提交改动根本进不了它们的视野。
 * core 镜像这枚尤其不能按工作区判——2026-10-28 它就是「工作区绿、HEAD 红」的形态。
 * 测试镜像配对同因：`10e38d3a`（mobile-nav）与 `d7cf72d6`（sync-health-card）两次「只提交 overlay 侧守卫」
 * 都过了工作区口径的闸，HEAD 上留下两份自相矛盾的守卫副本，而 CI 先跑 vendor-web 把它盖掉了。
 *
 * 与上面相反的第三类：**脏敏闸门**——`rest-contracts` / `scope-explicit`。
 * 它们检查的是**工作区**，而推送出去的是**提交内容**；两者不一致时跑出来的红与本次
 * 推送无关，只会冤枉人（同一设计哲学见 `scripts/prepush-gates.mjs:38-44`）。
 * 所以它们必须按 dirty 跳过、并说清理由，**绝不能**加进下面这份 `REF_GATES`。
 *
 * `public-asset-size-unpushed` 曾经属于这一类（W48 的 `run: !assetDirty`），2026-11-28
 * 按 P0-5 契约裁决 A 改为 `--unpushed`：它读的是未推送 blob，不是工作区，dirty 与它
 * 无关，因此归入下面这份「无条件跑」名单。这两族的划分依据是**读工作区还是读提交**，
 * 不是「重不重要」——判错了会得到「别人的脏文件挡住我的推送」或「静默跳过」两种事故。
 */
const REF_GATES = ["client-node-imports", "core-mirrors", "test-mirror-pairs", "deps-integrity-prepush", "mock-hygiene-prepush", "a11y-token-changed", "public-asset-size-unpushed", "pg-suite", "frontend-typecheck"];

describe("planGates：干净就查，脏就跳过并说明", () => {
  it("工作区干净时所有闸门都跑", () => {
    const plan = planGates({ contractDirty: false, scopeDirty: false });
    // 钉**语义**不钉枚数与全量清单：闸门本来就要增（2026-10-29 加两枚时被这条拦下）。
    // 要钉的是「每枚都跑、且都不带跳过理由」，以及两枚脏敏闸门的 id 仍在。
    expect(plan.length).toBeGreaterThanOrEqual(5);
    expect(plan.map((gate) => [gate.id, gate.run])).toContainEqual(["rest-contracts", true]);
    expect(plan.map((gate) => [gate.id, gate.run])).toContainEqual(["scope-explicit", true]);
    expect(plan.every((gate) => gate.run)).toBe(true);
    expect(plan.every((gate) => gate.skipReason === "")).toBe(true);
  });

  it("相关路径有未提交改动时跳过，并给出原因与兜底", () => {
    // 只剩两枚脏敏闸门（rest-contracts / scope-explicit）：public-asset-size 自
    // 2026-11-28 改 --unpushed 后读未推送 blob，已归入 REF_GATES，不再按 dirty 跳过。
    const plan = planGates({ contractDirty: true, scopeDirty: true });
    for (const gate of plan) {
      if (REF_GATES.includes(gate.id)) continue;
      expect(gate.run).toBe(false);
      expect(gate.skipReason).toContain("有未提交改动");
      expect(gate.skipReason).toContain("与本次推送无关");
    }
    expect(plan[0]!.skipReason).toContain("rest-contracts.generated.ts");
    expect(plan[1]!.skipReason).toContain("apps/api/src");
  });

  it("两枚闸门互不牵连：一边脏不影响另一边", () => {
    const plan = planGates({ contractDirty: true, scopeDirty: false });
    expect(plan.find((gate) => gate.id === "rest-contracts")!.run).toBe(false);
    expect(plan.find((gate) => gate.id === "scope-explicit")!.run).toBe(true);
  });

  it("读 HEAD/未推送 blob 的闸门无条件跑：前两道再脏也不能把它们带成静默跳过", () => {
    const plan = planGates({ contractDirty: true, scopeDirty: true });
    for (const id of REF_GATES) {
      const gate = plan.find((g) => g.id === id)!;
      expect(gate.run).toBe(true);
      expect(gate.skipReason).toBe("");
    }
  });

  it("默认参数是「干净」：不传也按跑处理（调用方漏传不会静默跳过）", () => {
    expect(planGates().every((gate) => gate.run)).toBe(true);
  });

  it("计划里的每枚闸门都有执行体和修复提示（漏一个就是闸门自己崩在推送现场）", () => {
    for (const gate of planGates()) {
      expect([gate.id, hasImpl(gate.id)]).toEqual([gate.id, true]);
    }
  });

  it("每枚闸门都有中文标题：钩子输出靠它定位是哪道闸拦的", () => {
    for (const gate of planGates()) {
      expect(gate.title.length).toBeGreaterThan(3);
    }
  });

  it("public-asset-size-unpushed 的 runner 与 fixHint 都齐（漏一个钩子就 TypeError 或打印 undefined）", () => {
    expect(hasImpl("public-asset-size-unpushed")).toBe(true);
  });

  it("体积门禁无条件跑：契约与 scope 全脏也不带它跳过（读的是未推送 blob，不是工作区）", () => {
    // P0-5 契约裁决 A（2026-11-28）：`run: true` 是刻意的，与 core-mirrors 同族。
    // W48 曾用 `run: !assetDirty` 的脏跳过语义，被契约明确否决——
    // 别人改过 public/ 我就永远得不到这道检查。这里反向钉死「无条件跑」。
    const g = planGates({ contractDirty: true, scopeDirty: true }).find(
      (x) => x.id === "public-asset-size-unpushed",
    );
    expect(g).toBeDefined();
    expect(g!.run).toBe(true);
    expect(g!.skipReason).toBe("");
    expect(REF_GATES).toContain("public-asset-size-unpushed");
  });

  it("体积门禁默认参数下也跑（调用方漏传不会静默跳过）", () => {
    const g = planGates({}).find((x) => x.id === "public-asset-size-unpushed");
    expect(g).toBeDefined();
    expect(g!.run).toBe(true);
    expect(g!.skipReason).toBe("");
  });

  it("体积门禁的 id 已按契约改名：旧的 public-asset-size 不再出现在计划里", () => {
    // 防「gates.json 登记了新 id、planGates 里还是旧 id」的单向不匹配。
    const ids = planGates().map((x) => x.id);
    expect(ids).not.toContain("public-asset-size");
    expect(ids).toContain("public-asset-size-unpushed");
  });

  it("pg-suite 无条件跑：它是读源码/真库的判据，不受工作区脏状态影响", () => {
    // W101：PG 跨方言是唯一不随 build 修复消失的稳定红，绝不能像旧脏敏闸门那样跳过。
    const g = planGates({ contractDirty: true, scopeDirty: true }).find((x) => x.id === "pg-suite");
    expect(g).toBeDefined();
    expect(g!.run).toBe(true);
    expect(g!.skipReason).toBe("");
    expect(REF_GATES).toContain("pg-suite");
    expect(hasImpl("pg-suite")).toBe(true);
  });

  it("frontend-typecheck 在计划里且默认跑：2026-12-02 首页 Map.reduce 事故后左移的闸门（W308）", () => {
    // 事故：c50273db9 把 Map 当数组 .reduce 直推 main，tsc 本可拦 TS2339；
    // typecheck.mjs 默认跳过 web-overlay、旧 prepush 也不含前端类型。
    // 默认参数（拿不到推送范围时）必须按「跑」处理，未知比较对象时收紧不放宽。
    const g = planGates().find((x) => x.id === "frontend-typecheck");
    expect(g).toBeDefined();
    expect(g!.run).toBe(true);
    expect(g!.skipReason).toBe("");
    expect(hasImpl("frontend-typecheck")).toBe(true);
  });

  it("frontend-typecheck 读 HEAD 物化树：工作区再脏也不能把它带成跳过（W308 语义保留）", () => {
    // 它物化 HEAD 到临时 worktree 跑 tsc，别人的未提交改动进不了视野（REF 族）。
    const g = planGates({ contractDirty: true, scopeDirty: true }).find((x) => x.id === "frontend-typecheck");
    expect(g).toBeDefined();
    expect(g!.run).toBe(true);
    expect(g!.skipReason).toBe("");
    expect(REF_GATES).toContain("frontend-typecheck");
  });

  it("frontend-typecheck 仅在推送涉及前端路径时跑：不涉及则跳过并说明", () => {
    const g = planGates({ frontendTouched: false }).find((x) => x.id === "frontend-typecheck");
    expect(g).toBeDefined();
    expect(g!.run).toBe(false);
    expect(g!.skipReason).toContain("未涉及前端路径");
  });
});

/** 造一份 ls-tree 风格的条目清单（sha + path）。 */
const e = (path: string, sha: string) => ({ path, sha });

describe("pairMirrorDrift：只挑「两侧都受跟踪但 committed blob 不等」", () => {
  it("两侧同名同 sha → 不算漂移", () => {
    expect(
      pairMirrorDrift([
        e("apps/web/test/a.test.ts", "1111111"),
        e("apps/web-overlay/test/a.test.ts", "1111111"),
      ]),
    ).toEqual([]);
  });

  it("两侧同名不同 sha → 报出文件名（这就是 HEAD 上自相矛盾的那两份守卫）", () => {
    expect(
      pairMirrorDrift([
        e("apps/web/test/sync-health-card.test.ts", "aaaaaaa"),
        e("apps/web-overlay/test/sync-health-card.test.ts", "bbbbbbb"),
      ]),
    ).toEqual(["sync-health-card.test.ts"]);
  });

  it("只有 overlay 侧（镜像还没建）不报：root vitest 跑不到它，那是覆盖损失不是红灯", () => {
    expect(pairMirrorDrift([e("apps/web-overlay/test/video-doc-read.test.ts", "ccccccc")])).toEqual([]);
  });

  it("只有 web 侧（历史上只在底座里的测试）不报", () => {
    expect(pairMirrorDrift([e("apps/web/test/legacy-only.test.ts", "ddddddd")])).toEqual([]);
  });

  it("多个漂移按名字排序，输出稳定可断言", () => {
    expect(
      pairMirrorDrift([
        e("apps/web/test/zeta.test.ts", "1"),
        e("apps/web-overlay/test/zeta.test.ts", "2"),
        e("apps/web/test/alpha.test.ts", "3"),
        e("apps/web-overlay/test/alpha.test.ts", "4"),
      ]),
    ).toEqual(["alpha.test.ts", "zeta.test.ts"]);
  });

  it("test 目录之外的路径不参与配对（src 侧是 gitignored 底座，不在闸门视野里）", () => {
    expect(
      pairMirrorDrift([
        e("apps/web/src/components/a.tsx", "1"),
        e("apps/web-overlay/src/components/a.tsx", "2"),
        e("apps/api/test/x.test.ts", "3"),
      ]),
    ).toEqual([]);
  });

  it("子目录也按相对名配对，不只顶层", () => {
    expect(
      pairMirrorDrift([
        e("apps/web/test/fixtures/y.test.ts", "1"),
        e("apps/web-overlay/test/fixtures/y.test.ts", "9"),
      ]),
    ).toEqual(["fixtures/y.test.ts"]);
  });

  it("空清单返回空数组（不能因为 every() 的空真值把「什么都没查」当成通过）", () => {
    expect(pairMirrorDrift([])).toEqual([]);
  });
});
