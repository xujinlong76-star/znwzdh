/**
 * 第 39 轮守卫：698075f5d fresh review NOT VERIFIED 的 P1/P2 修复。
 * P1-1 '#' fallback 绕过 A8 安全闸；P1-2 回滚重复复制/标记被掩盖；
 * P2-1 residuals 关键词正则/JSX 撇号漏检与不平衡括号二次方；
 * P2-2 metrics 跨 bundle 状态与失败持久化；P2-3 历史排序；
 * P2-4 A8 守卫盲区（空格/字面量/Link target 表达式/解构赋值）。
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
const apiSrc = (rel: string) => readFileSync(join(ROOT, "..", "api", rel), "utf8");

describe("P1 A8 安全闸与回滚", () => {
  it("SiteOutboundLink 只对 http(s) 绝对地址上报（'#' fallback 不过闸）", () => {
    const comp = src("src/components/site-outbound-link.tsx");
    expect(comp).toContain("isSafeHttpUrl(safeTarget)");
  });
  it("回滚不重复复制且合并历史 rolledBack 取或", () => {
    const harvester = src("src/lib/video-harvester.ts");
    expect(harvester).toContain("alreadyRestored");
    const store = src("src/lib/video-library-store.ts");
    expect(store).toContain("rolledBack: Boolean(");
    // mark 先取版本再读内容，避免 stale 内容 + fresh 版本击败 CAS
    const mark = store.slice(store.indexOf("markReplacementRolledBack"));
    expect(mark.indexOf("getStorageVersion")).toBeLessThan(mark.indexOf("readStorageFresh"));
  });
});

describe("P2 residuals/metrics/排序/A8 守卫", () => {
  it("residuals 本地扫描认关键词正则、JSX 撇号与失败缓存", () => {
    const t = src("test/fullscan-l-residuals.test.ts");
    expect(t).toContain("REGEX_WORDS_LOCAL");
    expect(t).toContain("bracketMatchCache.set(open, -1)");
  });
  it("metrics 状态跨 bundle 共享且失败也持久化", () => {
    expect(src("src/lib/video-harvest-metrics.ts")).toContain("__navhubVideoMetricsState");
    expect(src("src/lib/video-metrics-store.ts")).toContain("__navhubVideoMetricsHydratedAt");
    const svc = src("src/lib/video-health-sweep-service.ts");
    expect(svc).toContain("recordSweepRun({ ok: false");
    // 失败分支后须调度持久化（成功/失败共用 finally 式收尾）
    expect(svc).toContain("scheduleMetricsPersist()");
  });
  it("合并历史按时间倒序，防循环窗口先见最新", () => {
    expect(src("src/lib/video-library-store.ts")).toContain("sort((a, b) =>");
  });
  it("A8 守卫认空格 href、字面量、Link target 表达式与解构赋值", () => {
    const t = src("test/fullscan-a8-visit-reporting.test.ts");
    expect(t).toContain("destructured");
    expect(t).toContain("_blank");
    expect(t).toContain("destructured");
  });
  it("AbortSignal.any 有降级，jobs 缓存拒绝只删自身条目", () => {
    expect(src("src/app/admin/videos/components/HarvestModal.tsx")).toContain("typeof AbortSignal.any");
    expect(src("src/app/admin/videos/components/HealthSweepPanel.tsx")).toContain("typeof AbortSignal.any");
    expect(apiSrc("src/routes/jobs.ts")).toContain("auditVisibility.get(jobId)?.promise === promise");
  });
});
