import { describe, expect, it } from "vitest";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateLedger } from "./check-plan-status.mjs";

/**
 * check-plan-status fail-closed 守卫（fixall 2026-12-31 12:17 轮，#844）。
 *
 * 旧口径三处同族问题：空台账 {"plans":[]} 报 ✅ exit 0 假绿；证据路径可写
 * 绝对路径 / ../ 逃出仓库拿外部文件冒充落地证据；脏条目（null plan、数字
 * evidence）抛未捕获 TypeError 堆栈而非正常报错通道。
 * 新口径：空 plans / 非对象台账 = shapeError（exit 2）；路径逃逸与脏条目
 * 记入 problems（exit 1），不崩溃。导入本模块不得执行校验（主入口守卫）。
 */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const landed = (evidence) => ({
  plans: [{ source: "docs/X.md", items: [{ id: "P0-1", status: "landed", evidence }] }],
});

describe("validateLedger：check-plan-status fail-closed", () => {
  it("空台账 / 非对象台账 / openActions 非数组 = shapeError，不假绿", () => {
    expect(validateLedger({ plans: [] }, ROOT).shapeError).toContain("plans 为空");
    expect(validateLedger(null, ROOT).shapeError).toContain("缺 plans 数组");
    expect(validateLedger({ plans: [{}], openActions: {} }, ROOT).shapeError).toContain("openActions");
  });

  it("证据路径逃出仓库（绝对路径 / ../）判红，不冒充落地证据", () => {
    for (const ev of ["/etc/hostname", "../outside.txt", "scripts/../../etc/hostname"]) {
      const r = validateLedger(landed([ev]), ROOT);
      expect(r.problems).toHaveLength(1);
      expect(r.problems[0]).toContain("逃出仓库");
    }
  });

  it("脏条目记 problems 不崩溃：null plan / 数字 evidence / 空符号", () => {
    expect(validateLedger({ plans: [null] }, ROOT).problems[0]).toContain("形状非法");
    expect(validateLedger(landed([123]), ROOT).problems[0]).toContain("非空字符串");
    expect(validateLedger(landed(["scripts/check-plan-status.mjs:"]), ROOT).problems[0]).toContain("符号为空");
  });

  it("仓库内真实证据仍命中：文件+符号 / open 计数", () => {
    const r = validateLedger(
      {
        plans: [{
          source: "docs/X.md",
          items: [
            { id: "P0-1", status: "landed", evidence: ["scripts/check-plan-status.mjs:validateLedger"] },
            { id: "P0-2", status: "open" },
          ],
        }],
        openActions: [{ action: "a", owner: "user", requiresUi: true }],
      },
      ROOT,
    );
    expect(r.problems).toEqual([]);
    expect(r.landed).toBe(1);
    expect(r.open).toBe(1);
    expect(r.checkedSymbols).toBe(1);
  });
});
