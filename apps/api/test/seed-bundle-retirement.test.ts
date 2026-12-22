/**
 * 种子组合包退役（2026-12-11 无用功能整删 #43）：retireSeedBundles。
 *
 * 守卫意图：15 个种子组合包定义已删，存量库的组合包行必须被处置且
 * 不丢用户数据——装过组合包的用户，其成员单插件安装必须保留/补齐；
 * 组合包停用中的用户，迁移新补的成员安装同步停用；用户自有插件与
 * 非种子组合包不在退役名单内，绝不误伤。退役幂等，重复运行零动作。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateAndCleanPluginManifest, type PluginManifest } from "@navhub/core";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { retireSeedBundles } from "../src/seed-retirements.ts";

let dir: string;
let ctx: AppContext;

function manifestOf(raw: unknown): PluginManifest {
  const res = validateAndCleanPluginManifest(raw);
  if (!res.ok) throw new Error("fixture 未通过契约校验：" + res.errors.join(" | "));
  return res.manifest;
}

const ACTOR = { actor: "seed", actorKind: "system" };

async function createSeedPlugin(slug: string, manifest: PluginManifest): Promise<void> {
  await ctx.repo.createPlugin(
    { manifest, author: "58q8官方", authorKind: "seed", ownerIdentity: "seed", source: "seed", status: "published", slug },
    ACTOR,
  );
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-bundle-retire-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "test.db"),
    auth: { enabled: false },
    embedding: { enabled: false },
  });
  ctx = await createContext(config);

  // 成员：一个搜索包 + 一个主题（组合包成员口径）
  await createSeedPlugin("retire-member-search", manifestOf({
    manifestVersion: 1,
    kind: "search-pack",
    name: "退役测试搜索包",
    description: "组合包退役测试的成员搜索包",
    version: "1.0.0",
    payload: { engines: [{ name: "测试引擎", prefix: "!rt", searchUrl: "https://search.example.com/?q={q}" }] },
  }));
  await createSeedPlugin("retire-member-theme", manifestOf({
    manifestVersion: 1,
    kind: "theme",
    name: "退役测试主题",
    description: "组合包退役测试的成员主题",
    version: "1.0.0",
    payload: { accent: "violet", tokens: { "--primary": "262 83% 58%" } },
  }));
  // 退役名单内的种子组合包（geek-starter-bundle 在 RETIRED_SEED_BUNDLE_SLUGS 内）
  await createSeedPlugin("geek-starter-bundle", manifestOf({
    manifestVersion: 1,
    kind: "bundle",
    name: "极客起步组合包",
    description: "退役测试用的种子组合包，含搜索包与主题各一",
    version: "1.0.0",
    payload: {
      items: [
        { slug: "retire-member-search", kind: "search-pack" },
        { slug: "retire-member-theme", kind: "theme" },
      ],
    },
  }));
  // 名单外的用户组合包：不得被退役误伤
  await ctx.repo.createPlugin(
    {
      manifest: manifestOf({
        manifestVersion: 1,
        kind: "bundle",
        name: "用户自制组合包",
        description: "用户发布的组合包不在种子退役名单内",
        version: "1.0.0",
        payload: { items: [{ slug: "retire-member-search", kind: "search-pack" }] },
      }),
      author: "某用户",
      authorKind: "user",
      ownerIdentity: "github:some-user",
      source: "user",
      status: "published",
      slug: "user-made-bundle",
    },
    ACTOR,
  );
});

afterAll(async () => {
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("retireSeedBundles", () => {
  it("迁移安装到成员单插件并删除组合包行，用户组合包不动", async () => {
    // 用户装组合包（成员被递归安装 + 组合包行另记一行）
    await ctx.repo.installPlugin("geek-starter-bundle", "user-retire-a", ACTOR);
    // 另一用户只装了组合包行本身的存量形态：手工补一行组合包安装、
    // 删掉其成员安装，模拟「成员安装记录缺失」的存量数据，退役须补齐
    await ctx.repo.installPlugin("geek-starter-bundle", "user-retire-b", ACTOR);
    const theme = await ctx.repo.getPluginBySlug("retire-member-theme");
    await ctx.repo.runCount("DELETE FROM plugin_installs WHERE plugin_id = ? AND identity = ?", [theme!.id, "user-retire-b"]);

    const result = await retireSeedBundles(ctx, ACTOR);
    const detail = result.retired.find((r) => r.slug === "geek-starter-bundle");
    expect(detail).toBeTruthy();
    expect(detail!.installsMigrated).toBe(2);
    expect(detail!.memberInstallsAdded).toBe(1); // 仅 B 的主题是新补的

    // 组合包行已删，用户组合包保留
    expect(await ctx.repo.getPluginBySlug("geek-starter-bundle")).toBeNull();
    expect(await ctx.repo.getPluginBySlug("user-made-bundle")).not.toBeNull();

    // 两名用户的成员安装都在（活跃）
    const search = await ctx.repo.getPluginBySlug("retire-member-search");
    for (const identity of ["user-retire-a", "user-retire-b"]) {
      const searchInstall = await ctx.repo.getPluginInstall(search!.id, identity);
      expect(searchInstall?.removedAt).toBeNull();
      const themeInstall = await ctx.repo.getPluginInstall(theme!.id, identity);
      expect(themeInstall?.removedAt).toBeNull();
    }
    // 组合包安装行已清
    const bundleInstalls = await ctx.repo.raw(
      "SELECT COUNT(*) AS c FROM plugin_installs i JOIN plugins p ON p.id = i.plugin_id WHERE p.slug = ?",
      ["geek-starter-bundle"],
    );
    expect(Number(bundleInstalls[0]?.c ?? 0)).toBe(0);
  });

  it("幂等：再次运行零退役动作", async () => {
    const again = await retireSeedBundles(ctx, ACTOR);
    expect(again.retired).toEqual([]);
    expect(again.skipped).toContain("geek-starter-bundle");
  });
});
