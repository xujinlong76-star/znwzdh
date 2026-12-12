/**
 * 第 41 轮守卫：00a9379c6 fresh review NOT VERIFIED。
 * P1 append/mark 新鲜读、租约与导航写版本先行；P2 A8 字面量真修复、
 * residuals throw/展开引号/片段闭合、metrics lastError 清除与 clearedAt 导入、
 * persist 在途重调度、版本 null 不静默关 CAS。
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

describe("P1 CAS 新鲜读与同型站点", () => {
  it("append/mark 用 readStorageFresh，租约/导航版本先行", () => {
    const store = src("src/lib/video-library-store.ts");
    const append = store.slice(store.indexOf("appendReplacementHistory"), store.indexOf("readReplacementHistory"));
    expect(append).toContain("readStorageFresh");
    const mark = store.slice(store.indexOf("markReplacementRolledBack"));
    expect(mark).toContain("readStorageFresh");
    expect(src("src/lib/video-harvest-lock.ts")).not.toContain("Promise.all([");
    const nav = src("src/lib/navigation-write.ts");
    const navFn = nav.slice(nav.indexOf("loadNavigationForWrite"));
    expect(navFn.indexOf("getStorageVersion")).toBeLessThan(navFn.indexOf("getFileContentFreshWithStatus"));
  });
  it("版本查询失败不静默关 CAS（区分不支持与失败）", () => {
    expect(src("src/lib/github.ts")).toContain("getStorageVersionStrict");
  });
});

describe("P2 守卫与 metrics", () => {
  it("A8 字面量外部链接进扫描，residuals throw 进本地集", () => {
    const a8 = src("test/fullscan-a8-visit-reporting.test.ts");
    expect(a8).toContain("!literalExternal");
    const r = src("test/fullscan-l-residuals.test.ts");
    expect(r).toContain("REGEX_WORDS_LOCAL = new Set(['return', 'typeof', 'case', 'in', 'of', 'new', 'delete', 'void', 'do', 'else', 'yield', 'await', 'instanceof', 'throw'])");
  });
  it("metrics lastError 成功清除且导入 clearedAt，persist 在途重调度", () => {
    const m = src("src/lib/video-harvest-metrics.ts");
    expect(m).toContain("persisted.harvestErrorClearedAt");
    expect(m).toContain("metrics.lastError = metrics.sweepLastError");
    expect(src("src/lib/video-metrics-store.ts")).toContain("reschedule");
  });
});
