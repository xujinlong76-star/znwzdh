import { describe, expect, it } from "vitest";
import { resolveIdentity } from "../src/repository/identity.ts";

function fakeRepo(aliases: Map<string, string>) {
  return {
    raw: async (_sql: string, params: unknown[]) => {
      const canonical = aliases.get(String(params[0]));
      return canonical ? [{ canonical }] : [];
    },
  };
}

describe("resolveIdentity", () => {
  it("解析超过五层的合法别名链直到最终身份", async () => {
    const aliases = new Map<string, string>();
    for (let i = 0; i < 9; i++) aliases.set("alias-" + i, "alias-" + (i + 1));
    aliases.set("alias-9", "canonical-user");

    await expect(resolveIdentity(fakeRepo(aliases) as never, "alias-0")).resolves.toBe("canonical-user");
  });

  it("检测别名环并明确失败，不返回中间身份", async () => {
    const aliases = new Map<string, string>([
      ["alias-a", "alias-b"],
      ["alias-b", "alias-c"],
      ["alias-c", "alias-a"],
    ]);

    await expect(resolveIdentity(fakeRepo(aliases) as never, "alias-a")).rejects.toThrow("循环引用");
  });

  it("没有别名时返回原身份", async () => {
    await expect(resolveIdentity(fakeRepo(new Map()) as never, "standalone-user")).resolves.toBe("standalone-user");
  });
});
