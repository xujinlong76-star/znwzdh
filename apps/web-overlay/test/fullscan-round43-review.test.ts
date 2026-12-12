import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
const HERE = dirname(fileURLToPath(import.meta.url));
const c = [resolve(HERE, ".."), resolve(HERE, "..", "..", "web-overlay")];
const ROOT = c.find((p) => p.replace(/\\/g, "/").includes("web-overlay") && existsSync(p))!;
const src = (r: string) => readFileSync(join(ROOT, r), "utf8");
describe("round43", () => {
  it("github mocks 提供 getStorageVersionStrict", () => {
    const bad: string[] = [];
    for (const f of readdirSync(join(ROOT, "test"))) {
      if (!f.endsWith(".test.ts") || f === "fullscan-round43-review.test.ts") continue;
      const t = readFileSync(join(ROOT, "test", f), "utf8");
      const oldName = 'getStorage' + 'Version:'; const newName = 'getStorage' + 'VersionStrict:';
      if (t.includes(oldName) && !t.includes(newName)) bad.push(f);
    }
    expect(bad).toEqual([]);
  });
  it("租约 version null 先查活租约并建档，degraded 如实透出", () => {
    const lock = src("src/lib/video-harvest-lock.ts");
    expect(lock.indexOf("current.owner !== owner")).toBeLessThan(lock.indexOf("version === null"));
    expect(src("src/lib/video-harvest-service.ts")).toContain("leaseDegraded");
  });
  it("append/mutate 损坏读不覆盖", () => {
    expect(src("src/lib/video-library-store.ts")).toContain("历史文件损坏");
  });
});
