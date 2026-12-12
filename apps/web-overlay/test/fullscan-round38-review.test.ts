/**
 * 第 38 轮 fresh review（绑定 942e91c41，NOT VERIFIED）修复守卫。
 * 覆盖 residuals 漏检、历史回滚同源、采集/巡检客户端取消与重试、
 * lastError 分面、A8 安全闸与守卫盲区、平台/SEO/降级清单如实展示。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
function overlayRoot(): string {
  const candidates = [resolve(HERE, ".."), resolve(HERE, "..", "..", "web-overlay")];
  const hit = candidates.find((p) => p.replace(/\\/g, "/").includes("/web-overlay") && existsSync(p));
  if (!hit) throw new Error("无法定位 web-overlay 根目录");
  return hit;
}
const ROOT = overlayRoot();
const src = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const repoSrc = (rel: string) => readFileSync(resolve(ROOT, "..", "..", rel), "utf8");

describe("residuals 扫描口径", () => {
  it("括号配对从每个 [ 本地扫描，不用文件头引号状态预计算", () => {
    const t = src("test/fullscan-l-residuals.test.ts");
    expect(t).toContain("findBracketMatch");
    expect(t).not.toContain("括号配对预计算（单遍栈");
  });
});

describe("替换历史同源与分页", () => {
  it("回滚查合并历史并同步标记独立文件", () => {
    const h = src("src/lib/video-harvester.ts");
    expect(h).toContain("readReplacementHistory");
    expect(h).toContain("markReplacementRolledBack");
    const store = src("src/lib/video-library-store.ts");
    expect(store).toContain("export async function markReplacementRolledBack");
  });
  it("历史弹窗分页渲染", () => {
    const d = src("src/app/admin/videos/components/ReplacementHistoryDialog.tsx");
    // 已改服务端分页：只渲染当前页，不再客户端 slice 展开
    expect(d).toContain("/api/videos/history?page=${targetPage}&pageSize=${pageSize}");
    expect(d).toContain("history.map((record)");
  });
  it("防循环窗口读合并历史而非仅内联 100 条", () => {
    const h = src("src/lib/video-harvester.ts");
    expect(h).toContain("mergedReplacementHistory");
  });
});

describe("采集/巡检客户端健壮性", () => {
  it("HarvestModal 可取消、轮询重试、重开清旧报告", () => {
    const m = src("src/app/admin/videos/components/HarvestModal.tsx");
    expect(m).toContain("AbortController");
    expect(m).toContain("pollFailures");
    expect(m).toContain("setReport(null)");
    expect(m).toContain("setMode('idle')");
    expect(m).toContain("AbortSignal.any([controller.signal");
  });
  it("HealthSweepPanel 有页数上限、无进展守卫与取消", () => {
    const p = src("src/app/admin/videos/components/HealthSweepPanel.tsx");
    expect(p).toContain("MAX_SWEEP_PAGES");
    expect(p).toContain("seenCursors");
    expect(p).toContain("AbortController");
    expect(p).toContain("巡检无进展");
  });
  it("lastError 按采集/巡检分面且成功清除，状态接口先 hydrate", () => {
    const metrics = src("src/lib/video-harvest-metrics.ts");
    expect(metrics).toContain("harvestLastError");
    expect(metrics).toContain("sweepLastError");
    expect(metrics).toContain("metrics.sweepLastError = null");
    expect(metrics).toContain("metrics.harvestLastError = null");
    const route = src("src/app/api/videos/health-sweep/route.ts");
    expect(route).toContain("hydrateVideoMetrics");
    expect(route).toContain("sweepLastError");
  });
});

describe("A8 安全闸与守卫盲区", () => {
  it("不安全 href 不上报", () => {
    expect(src("src/components/site-outbound-link.tsx")).toContain("safeHref(href, '')");
    expect(src("src/components/ecosystem-graph.tsx")).toContain("safeWindowOpen");
    expect(src("src/components/graph/knowledge-star-map-modal.tsx")).toContain("safeWindowOpen");
    expect(src("src/components/reader/site-archive-reader-modal.tsx")).toContain("safeHref(");
    expect(src("src/components/user-center/submission-feedback-view.tsx")).toContain("safeHref(");
  });
  it("守卫扫 ts、Link、location.href 与任意 href 变量", () => {
    const t = src("test/fullscan-a8-visit-reporting.test.ts");
    expect(t).toContain("listSourceFiles");
    expect(t).toContain('extractTags(text, "Link")');
    expect(t).toContain("location\\.href");
    expect(t).toContain("hrefVariable");
  });
});

describe("jobs stream 与游标", () => {
  it("可见性缓存淘汰、拒绝不缓存且有 catch，游标密钥域分离", () => {
    const jobs = repoSrc("apps/api/src/routes/jobs.ts");
    expect(jobs).toContain("AUDIT_VISIBILITY_CACHE_MAX");
    expect(jobs).toContain("auditVisibility.delete(jobId)");
    expect(jobs).toContain(".catch(() =>");
    expect(jobs).toContain("navhub:jobs-cursor:v1:");
  });
});

describe("如实展示与有界清单", () => {
  it("平台计数未知时不标尚无入库", () => {
    const m = src("src/app/admin/videos/components/HarvestModal.tsx");
    expect(m).toContain("platformCounts === undefined");
    expect(m).toContain("库内数量读取中");
  });
  it("IndexNow 截断 500 条时如实提示", () => {
    const seo = src("src/lib/video-seo.ts");
    expect(seo).toContain("truncated");
    const panel = src("src/app/admin/videos/components/VideoSeoGovernancePanel.tsx");
    expect(panel).toContain("indexNowTruncated");
  });
  it("degradedKeywords 有界", () => {
    const h = src("src/lib/video-harvester.ts");
    expect(h).toContain("DEGRADED_KEYWORDS_LIMIT");
    expect(h).toContain("degradedKeywords.slice(0, DEGRADED_KEYWORDS_LIMIT)");
  });
});
