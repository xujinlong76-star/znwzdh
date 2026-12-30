import { describe, expect, it } from "vitest";
import { parseSpeculativeIntent } from "@/lib/speculative";

// web-overlay 镜像与 core semver.ts 同口径（#844 搭车 #1671）：
// 预发布 §11 逐段比较 + ^/~ 预发布门控，防镜像漂移回 localeCompare 整串比较。
describe("投机 semver 镜像：预发布比较与范围门控", () => {
  const copy = (input: string) => parseSpeculativeIntent(input)?.copyValue;

  it("数字预发布标识按数值比（alpha.2 < alpha.10、beta.2 < beta.11）", () => {
    expect(copy("1.0.0-alpha.2 vs 1.0.0-alpha.10")).toContain("<");
    expect(copy("1.0.0-beta.2 vs 1.0.0-beta.11")).toContain("<");
    expect(copy("1.0.0-alpha vs 1.0.0-alpha.1")).toContain("<");
  });

  it("^/~ 不含低于基准的预发布版，基准带预发布同三段时放行", () => {
    expect(copy("^1.2.3 vs 1.2.3-alpha")).toBe("false");
    expect(copy("~1.2.3 vs 1.2.3-alpha")).toBe("false");
    expect(copy("^1.2.3 vs 1.5.0-beta")).toBe("false");
    expect(copy("^1.2.3-alpha vs 1.2.3-beta")).toBe("true");
    expect(copy("^1.2.3 vs 1.5.0")).toBe("true");
  });
});
