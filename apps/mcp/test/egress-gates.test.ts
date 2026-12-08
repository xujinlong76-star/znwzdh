/**
 * apps/mcp 出口门工具名提取（toolCallNames）smoke 测试。
 *
 * toolCallNames 是 apps/mcp 唯一的纯函数导出（egress-gates.ts），
 * 不依赖 AppContext / 网络 / 数据库，可直接做单元层覆盖；
 * http.ts 启动与 /health 真进程冒烟已有 CI 覆盖（见 R3-103 说明）。
 */
import { describe, expect, it } from "vitest";
import { toolCallNames } from "../src/egress-gates.ts";

describe("toolCallNames", () => {
  it("单条 tools/call 提取工具名", () => {
    expect(
      toolCallNames({ jsonrpc: "2.0", method: "tools/call", params: { name: "search_sites" } }),
    ).toEqual(["search_sites"]);
  });

  it("批量 body 提取全部工具名", () => {
    expect(
      toolCallNames([
        { method: "tools/call", params: { name: "a" } },
        { method: "tools/call", params: { name: "b" } },
        { method: "ping" },
      ]),
    ).toEqual(["a", "b"]);
  });

  it("非 tools/call 一律不计数", () => {
    expect(
      toolCallNames([
        { method: "initialize" },
        { method: "tools/list" },
        { method: "ping" },
        { id: 1, result: {} },
      ]),
    ).toEqual([]);
  });

  it("非对象条目与缺失 name 被跳过", () => {
    expect(
      toolCallNames([
        null,
        "tools/call",
        42,
        { method: "tools/call" },
        { method: "tools/call", params: {} },
        { method: "tools/call", params: { name: 7 } },
        { method: "tools/call", params: { name: "ok" } },
      ]),
    ).toEqual(["ok"]);
  });

  it("空体返回空数组", () => {
    expect(toolCallNames(undefined)).toEqual([]);
    expect(toolCallNames([])).toEqual([]);
    expect(toolCallNames(null)).toEqual([]);
  });
});
