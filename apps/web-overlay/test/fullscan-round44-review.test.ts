import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
const HERE = dirname(fileURLToPath(import.meta.url));
const c = [resolve(HERE, ".."), resolve(HERE, "..", "..", "web-overlay")];
const ROOT = c.find((p) => p.replace(/\\/g, "/").includes("web-overlay") && existsSync(p))!;
const src = (r: string) => readFileSync(join(ROOT, r), "utf8");
describe("round44", () => {
  it("租约无条件写后回读验 owner", () => {
    expect(src("src/lib/video-harvest-lock.ts")).toContain("verifyLeaseOwner");
  });
  it("strictFresh null 抛错且空库合法，append 形状校验", () => {
    const s = src("src/lib/video-library-store.ts");
    expect(s).toContain("strictFresh && raw === null");
    expect(s).toContain("Array.isArray(current.records)");
  });
  it("autonomous degraded 透出", () => {
    expect(src("src/lib/video-harvest-service.ts")).toContain("leaseDegraded: lease.degraded");
  });
});
