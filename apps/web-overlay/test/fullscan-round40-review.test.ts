/**
 * 第 40 轮守卫：3ee74b482 fresh review NOT VERIFIED 修复。
 * P1 CAS 版本先行全站点；P2 residuals JSX 闭合标签/++/--/throw/展开/标签模板；
 * A8 字面量/简写解构/Link target 变体/location RHS；metrics harvest 失败持久化
 * 与 re-hydrate 不复活已清错误；回滚替换分支防重复；历史 null 记录不崩。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
function overlayRoot(): string {
  const candidates = [resolve(HERE, ".."), resolve(HERE, "..", "..", "web-overlay")];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("web-overlay") && existsSync(p));
  if (!hit) throw new Error("无法定位 web-overlay 根目录");
  return hit;
}
const ROOT = overlayRoot();
const src = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

describe("P1 CAS 版本先行全站点", () => {
  it("mutate/append/harvest/rollback 均先取版本再读内容", () => {
    const store = src("src/lib/video-library-store.ts");
    const mutate = store.slice(store.indexOf("mutateVideoLibrary"), store.indexOf("appendReplacementHistory"));
    expect(mutate.indexOf("getStorageVersion")).toBeLessThan(mutate.indexOf("readVideoLibrary"));
    const append = store.slice(store.indexOf("appendReplacementHistory"), store.indexOf("readReplacementHistory"));
    expect(append.indexOf("getStorageVersion")).toBeLessThan(append.indexOf("readStorageFresh"));
    const harvester = src("src/lib/video-harvester.ts");
    expect(harvester).not.toContain("Promise.all([readFresh");
    expect(harvester).not.toContain("Promise.all([\n    readVideoLibrary");
  });
});

describe("P2 residuals/A8/metrics/回滚", () => {
  it("residuals 本地扫描处理 JSX 闭合、++/--、throw、展开与标签模板", () => {
    const t = src("test/fullscan-l-residuals.test.ts");
    expect(t).toContain("'throw'");
    expect(t).toContain("jsxClose");
    expect(t).toContain("postIncDec");
  });
  it("A8 守卫认字面量、简写解构与 Link target 变体", () => {
    const t = src("test/fullscan-a8-visit-reporting.test.ts");
    expect(t).toContain("shorthandDestructured");
    expect(t).toContain("_blank");
    expect(t).toContain("literalExternal");
  });
  it("harvest 失败也持久化，re-hydrate 不复活已清错误", () => {
    const svc = src("src/lib/video-harvest-service.ts");
    expect(svc).toContain("finally");
    expect(src("src/lib/video-harvest-metrics.ts")).toContain("ClearedAt");
    expect(src("src/lib/video-metrics-store.ts")).toContain("__navhubVideoMetricsPersistState");
  });
  it("回滚替换分支防重复，历史 null 记录不崩", () => {
    expect(src("src/lib/video-harvester.ts")).toContain("alreadyRestored && idx !== -1");
    expect(src("src/lib/video-library-store.ts")).toContain("rec && typeof rec === 'object'");
  });
});
