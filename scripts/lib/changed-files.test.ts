/**
 * `scripts/lib/changed-files.mjs` 的回归。
 *
 * 钉的是「git 失败 ≠ 无改动」：旧实现 catch 返回 []，--changed 模式下
 * 条件门禁整批 skip 且退出码 0（假绿）；且未跟踪新文件不在 diff 清单里，
 * 新建文件不触发对应门禁。
 */
import { describe, expect, it } from "vitest";
// @ts-expect-error —— .mjs 无类型声明
import { collectChangedFiles } from "./changed-files.mjs";

describe("collectChangedFiles", () => {
  it("合并已跟踪改动与未跟踪文件，去重保序", () => {
    const exec = (args: string[]) =>
      args[0] === "diff"
        ? "apps/api/src/routes/a.ts\npackages/core/src/b.ts\n"
        : "apps/api/src/routes/new.ts\npackages/core/src/b.ts\n";
    expect(collectChangedFiles(exec, "HEAD")).toEqual([
      "apps/api/src/routes/a.ts",
      "packages/core/src/b.ts",
      "apps/api/src/routes/new.ts",
    ]);
  });

  it("合法空改动返回空数组（防修复过度变成恒全跑）", () => {
    expect(collectChangedFiles(() => "", "HEAD")).toEqual([]);
  });

  it("diff 失败（基准写错/浅克隆缺对象）返回 null 而非空清单", () => {
    const exec = () => {
      throw new Error("fatal: ambiguous argument");
    };
    expect(collectChangedFiles(exec, "no-such-ref")).toBeNull();
  });

  it("ls-files 失败同样返回 null，不拿半份清单冒充完整", () => {
    const exec = (args: string[]) => {
      if (args[0] === "ls-files") throw new Error("fatal: not a git repository");
      return "apps/api/src/routes/a.ts\n";
    };
    expect(collectChangedFiles(exec, "HEAD")).toBeNull();
  });
});
