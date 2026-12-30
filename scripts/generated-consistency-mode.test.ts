/**
 * check-generated-consistency 模式解析守卫（regen 解耦）。
 * 独立成文件，避免在无 symlink 权限的 Windows 环境被 P0-34-A 符号链接夹具阻塞。
 */
import { describe, expect, it } from "vitest";
import { parseConsistencyMode } from "./check-generated-consistency.mjs";

describe("parseConsistencyMode 模式解析（regen 解耦）", () => {
  it("无 flag = full（源侧 + 三件套交叉全量）", () => {
    expect(parseConsistencyMode(["node", "check-generated-consistency.mjs"])).toBe("full");
  });

  it("--source-only = source-only（只查 manifest + 登记，PR 阶段）", () => {
    expect(parseConsistencyMode(["node", "x.mjs", "--source-only"])).toBe("source-only");
  });

  it("--generated-only = generated-only（只查三件套交叉，regen 回推门槛）", () => {
    expect(parseConsistencyMode(["node", "x.mjs", "--generated-only"])).toBe("generated-only");
  });

  it("--source-only 与 --generated-only 同给抛错（互斥，不静默取一）", () => {
    expect(() => parseConsistencyMode(["node", "x.mjs", "--source-only", "--generated-only"])).toThrow(
      /互斥/,
    );
  });

  it("--generated-only 与 --write-migration-manifest 同给抛错（防静默不写）", () => {
    expect(() =>
      parseConsistencyMode(["node", "x.mjs", "--generated-only", "--write-migration-manifest"]),
    ).toThrow(/互斥/);
  });

  it("--source-only 与 --write-migration-manifest 同给合法（PR 内更新 manifest 的既有用法）", () => {
    expect(
      parseConsistencyMode(["node", "x.mjs", "--source-only", "--write-migration-manifest"]),
    ).toBe("source-only");
  });
});
