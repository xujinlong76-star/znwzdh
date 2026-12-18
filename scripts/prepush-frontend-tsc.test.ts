import { describe, expect, it, vi } from "vitest";
import { frontendTouched, isFrontendPath, runFrontendTypecheckInTree } from "./prepush-gates.mjs";

/**
 * frontend-typecheck 闸门的触发判据：本次推送的改动文件里有没有「能影响前端类型」的。
 *
 * 口径依据（2026-12-02 首页事故 c50273db9 后左移）：
 *   - apps/web-overlay 是前端事实源、apps/web 是它的镜像，两侧都算；
 *   - packages/core 被 overlay tsconfig 以源码路径映射（@navhub/core -> packages/core/src），
 *     overlay 源码还 import 了 @navhub/store / @navhub/api 的符号，包边界对类型是透的，
 *     所以 packages/ 整棵都算触发（多跑一次 tsc 的代价远小于漏拦一次直推事故）；
 *   - tsconfig 与依赖清单（package.json / pnpm-lock.yaml）能改变类型解析结果，算触发；
 *   - mirror 与 tsc 判据脚本本身改了，检查口径就变了，算触发。
 * 拿不到推送范围（baseline 为 null）时按「涉及」处理：未知比较对象时收紧不放宽，
 * 与 prepush-gates 里 core 镜像那枚的基线语义同款。
 */
describe("isFrontendPath：哪些路径算前端类型相关", () => {
  it("overlay 与镜像两侧的源码都算", () => {
    expect(isFrontendPath("apps/web-overlay/src/app/page.tsx")).toBe(true);
    expect(isFrontendPath("apps/web/src/app/page.tsx")).toBe(true);
    expect(isFrontendPath("apps/web-overlay/test/site-description.test.ts")).toBe(true);
  });

  it("packages 整棵算：core 有 tsconfig 源码映射，store/api 亦被前端 import", () => {
    expect(isFrontendPath("packages/core/src/index.ts")).toBe(true);
    expect(isFrontendPath("packages/store/src/repository/sites.ts")).toBe(true);
    expect(isFrontendPath("packages/ai/src/index.ts")).toBe(true);
  });

  it("tsconfig 与依赖清单算：它们改变类型解析结果", () => {
    expect(isFrontendPath("tsconfig.base.json")).toBe(true);
    expect(isFrontendPath("apps/web-overlay/tsconfig.json")).toBe(true);
    expect(isFrontendPath("package.json")).toBe(true);
    expect(isFrontendPath("pnpm-lock.yaml")).toBe(true);
    expect(isFrontendPath("pnpm-workspace.yaml")).toBe(true);
  });

  it("mirror 与 tsc 判据脚本算：检查口径本身变了", () => {
    expect(isFrontendPath("scripts/generate-web-mirror.mjs")).toBe(true);
    expect(isFrontendPath("scripts/vendor-web.mjs")).toBe(true);
    expect(isFrontendPath("scripts/check-frontend-typecheck.mjs")).toBe(true);
  });

  it("后端与文档不算：纯后端推送不该被前端 tsc 拖住", () => {
    expect(isFrontendPath("apps/api/src/routes/sites.ts")).toBe(false);
    expect(isFrontendPath("apps/mcp/src/http-server.ts")).toBe(false);
    expect(isFrontendPath("docs/specs/x.md")).toBe(false);
    expect(isFrontendPath("README.md")).toBe(false);
    expect(isFrontendPath("scripts/prepush-gates.mjs")).toBe(false);
  });
});

describe("frontendTouched：推送范围 -> 跑不跑 tsc", () => {
  it("范围里有前端文件 -> 跑", () => {
    expect(frontendTouched(["apps/api/src/routes/sites.ts", "packages/core/src/x.ts"])).toBe(true);
    expect(frontendTouched(["apps/web-overlay/src/app/page.tsx"])).toBe(true);
  });

  it("范围里没有前端文件 -> 不跑", () => {
    expect(frontendTouched(["docs/a.md", "apps/api/src/routes/sites.ts"])).toBe(false);
    expect(frontendTouched([])).toBe(false);
  });

  it("拿不到范围（null）-> 按跑处理：未知比较对象时收紧不放宽", () => {
    expect(frontendTouched(null)).toBe(true);
    expect(frontendTouched(undefined)).toBe(true);
  });
});

describe("HEAD 物化后的依赖接线", () => {
  it("先 vendor 固定上游底座，再用同一临时树运行原零容忍 tsc", () => {
    const run = vi.fn();
    runFrontendTypecheckInTree("/tmp/isolated-head", run);
    expect(run.mock.calls).toEqual([
      [process.execPath, ["scripts/vendor-web.mjs"], { cwd: "/tmp/isolated-head", stdio: "inherit" }],
      [process.execPath, ["scripts/check-frontend-typecheck.mjs"], { cwd: "/tmp/isolated-head", stdio: "inherit" }],
    ]);
  });

  it("vendor 失败时不运行残缺底座的 tsc，也不吞掉错误", () => {
    const run = vi.fn(() => { throw new Error("vendor failed"); });
    expect(() => runFrontendTypecheckInTree("/tmp/isolated-head", run)).toThrow("vendor failed");
    expect(run).toHaveBeenCalledTimes(1);
  });
});
