/**
 * MCP 工具描述平替宣称收窄守卫（283 ISSUES①，2026-12-24 第292线）。
 *
 * 先红后绿：旧 get_alternatives 描述写「推导目标站点的最佳平替」，
 * 与 261 落地的 B/C 分级口径不齐——B 向量路只宣称「同类替代」、
 * C 启发式路只宣称「同类站点」，永不冒充 A 级策展对标平替；
 * broken/巡检 dead 档剔除，usableClaim 仅 active+fresh+ok。
 * 描述若含「最佳平替」或缺分级/门槛限定，本守卫即红。
 * heal_broken_site 同型：同分类 active 候选未做新鲜巡检可用宣称，
 * 描述不得称「健康替代品」。
 */
import { describe, expect, it } from "vitest";
import { MCP_TOOL_DEFS } from "../src/mcp-schemas.ts";

function desc(name: string): string {
  const tool = MCP_TOOL_DEFS.find((t) => t.name === name);
  expect(tool, `tool ${name} must exist`).toBeDefined();
  return tool!.description;
}

describe("MCP get_alternatives 描述与 B/C 分级口径对齐", () => {
  it("不宣称最佳平替/对标平替，明确非 A 级", () => {
    const d = desc("get_alternatives");
    expect(d).not.toContain("最佳平替");
    expect(d).not.toContain("最佳替代");
    expect(d).toContain("非 A 级");
  });

  it("写明 B 同类替代 / C 同类站点分级与 tier/claimLabel 字段", () => {
    const d = desc("get_alternatives");
    expect(d).toContain("B 级");
    expect(d).toContain("同类替代");
    expect(d).toContain("C 级");
    expect(d).toContain("同类站点");
    expect(d).toContain("tier");
    expect(d).toContain("claimLabel");
  });

  it("写明 broken/dead 剔除与 usableClaim/carryoverUsable 条件", () => {
    const d = desc("get_alternatives");
    expect(d).toContain("broken");
    expect(d).toContain("dead");
    expect(d).toContain("healthGate");
    expect(d).toContain("usableClaim");
    expect(d).toContain("active");
    expect(d).toContain("carryoverUsable");
  });

  it("heal_broken_site 不宣称健康替代品，只称同类替代候选", () => {
    const d = desc("heal_broken_site");
    expect(d).not.toContain("健康替代品");
    expect(d).toContain("同类替代候选");
  });
});
