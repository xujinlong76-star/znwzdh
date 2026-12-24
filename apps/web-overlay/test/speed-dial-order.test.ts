import { describe, expect, it } from "vitest";
import { computeSpeedDialSites } from "@/lib/speed-dial-order";
import type { DialSite } from "@/lib/number-dial";

const site = (id: string, groupKey?: string): DialSite => ({
  id,
  title: `站点${id}`,
  href: `https://${id}.example.com/`,
  groupKey,
});

describe("computeSpeedDialSites 兜底补位（A16）", () => {
  it("无钉选无足迹时按类目轮转，不连取首类目前 9 站", () => {
    const allSites = [
      ...Array.from({ length: 9 }, (_, i) => site(`a${i}`, "ai")),
      ...Array.from({ length: 9 }, (_, i) => site(`b${i}`, "dev")),
      ...Array.from({ length: 9 }, (_, i) => site(`c${i}`, "design")),
    ];
    const out = computeSpeedDialSites({ allSites });
    expect(out).toHaveLength(9);
    // 轮转：前三位分属三类目，而不是 a0..a8
    expect(out.slice(0, 3).map((s) => s.id)).toEqual(["a0", "b0", "c0"]);
    expect(out.filter((s) => s.groupKey === "ai")).toHaveLength(3);
  });

  it("钉选优先于轮转补位且不重复", () => {
    const allSites = [site("a0", "ai"), site("a1", "ai"), site("b0", "dev")];
    const out = computeSpeedDialSites({ allSites, speedDialPinnedIds: ["a1"] });
    expect(out.map((s) => s.id)).toEqual(["a1", "a0", "b0"]);
  });

  it("无 groupKey 时退回顺序补位", () => {
    const allSites = [site("x"), site("y"), site("z")];
    const out = computeSpeedDialSites({ allSites });
    expect(out.map((s) => s.id)).toEqual(["x", "y", "z"]);
  });
});
