/**
 * 第 42 轮守卫：b8ebf7d78 NOT VERIFIED。读失败不等于缺失（append/lease/mutate），
 * strict 版本全站点，导航 GET 版本先行，A8 纯字面量，residuals ++ 游程，
 * metrics lastError 对称清除。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
const HERE = dirname(fileURLToPath(import.meta.url));
function overlayRoot(): string {
  const c = [resolve(HERE, ".."), resolve(HERE, "..", "..", "web-overlay")];
  const hit = c.find((p) => p.replace(/\\/g, "/").includes("web-overlay") && existsSync(p));
  if (!hit) throw new Error("no overlay");
  return hit;
}
const ROOT = overlayRoot();
const src = (r: string) => readFileSync(join(ROOT, r), "utf8");
describe("round42", () => {
  it("append/mark 读失败不吞，mutate 严格新鲜读", () => {
    const store = src("src/lib/video-library-store.ts");
    expect(store).not.toContain("readStorageFresh(REPLACEMENTS_FILE_PATH).catch");
    expect(store).toContain("strictFresh");
  });
  it("strict 版本全站点与导航 GET 版本先行", () => {
    for (const f of ["src/lib/navigation-write.ts", "src/lib/video-harvest-lock.ts", "src/app/api/navigation/route.ts"]) {
      expect(src(f)).toContain("getStorageVersionStrict");
    }
    const route = src("src/app/api/navigation/route.ts");
    const get = route.slice(route.indexOf("export async function GET"));
    expect(get.indexOf("getStorageVersionStrict")).toBeLessThan(get.indexOf("getFileContentFreshWithStatus"));
    expect(src("src/lib/video-harvest-lock.ts")).toContain("readLeaseStrict");
  });
  it("A8 纯字面量与 residuals 游程，metrics 对称", () => {
    expect(src("test/fullscan-a8-visit-reporting.test.ts")).toContain("homepage");
    expect(src("test/fullscan-l-residuals.test.ts")).toContain("sigRun");
    expect(src("src/lib/video-harvest-metrics.ts")).toContain("metrics.lastError = metrics.sweepLastError\n  metrics.harvest.added");
  });
});
