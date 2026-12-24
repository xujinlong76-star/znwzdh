/**
 * 详情场景错标存量治愈守卫（2026-12-23）：旧兜底 [dev,efficiency] 已被
 * 写进 site_facets.scene / metadata.workspaces，回填只填空缺治不了存量。
 * 钉死：回填识别旧签名并按一级类目重导（无对应场景则清掉，不硬凑）；
 * 人工标注（非旧签名）永不覆盖；读侧 rowToSite 不再注入旧签名。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { backfillDerivedFacets } from "../src/facet-backfill.ts";

const dir = mkdtempSync(join(tmpdir(), "navhub-scene-heal-"));
let ctx: AppContext;

beforeAll(async () => {
  ctx = await createContext(
    loadConfig({
      mode: "lite" as const,
      embedding: { model: "m", endpoint: "https://hf-mirror.com", dtype: "q8" as const, cacheDir: join(dir, "models"), dim: 512, enabled: false },
      sqlitePath: join(dir, "scene.db"),
      corsOrigins: ["*"],
    }),
  );
});

afterAll(async () => {
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("场景错标存量治愈", () => {
  it("旧签名存量按类目重导/清除，人工标注不覆盖，读侧不注入", async () => {
    const social = await ctx.repo.createCategory({ title: "社交媒体", slug: "social-media" });
    const aiRoot = await ctx.repo.createCategory({ title: "AI 工具", slug: "ai-tools" });

    // 存量污染形态1：facets.scene=[dev,efficiency]（快照写回落库）
    const fb = await ctx.repo.createSite({
      url: "https://www.facebook.com/",
      title: "Facebook",
      categoryId: social.id,
      facets: { scene: ["dev", "efficiency"] },
    });
    // 存量污染形态2：metadata.workspaces=[dev,efficiency]、scene 未落库（读侧注入）
    const yt = await ctx.repo.createSite({
      url: "https://www.youtube.com/",
      title: "YouTube",
      categoryId: social.id,
      workspaces: ["dev", "efficiency"],
    });
    // 旧签名但类目有对应场景：重导为 ai
    const aiSite = await ctx.repo.createSite({
      url: "https://ai-tool.example.com/",
      title: "AI 工具站",
      categoryId: aiRoot.id,
      facets: { scene: ["dev", "efficiency"] },
    });
    // 人工标注：非旧签名，永不覆盖
    const manual = await ctx.repo.createSite({
      url: "https://manual-scene.example.com/",
      title: "人工标注站",
      categoryId: social.id,
      facets: { scene: ["content"] },
    });

    // 读侧：旧签名 workspaces 不得注入 scene（治愈前也不许显示开发编程）
    expect((await ctx.repo.getSite(yt.id))?.facets?.scene ?? []).toEqual([]);
    expect((await ctx.repo.getSite(yt.id))?.workspaces ?? []).toEqual([]);

    await backfillDerivedFacets(ctx, await ctx.repo.listAllSites(undefined, {}));

    expect((await ctx.repo.getSite(fb.id))?.facets?.scene ?? []).toEqual([]);
    expect((await ctx.repo.getSite(aiSite.id))?.facets?.scene).toEqual(["ai"]);
    expect((await ctx.repo.getSite(manual.id))?.facets?.scene).toEqual(["content"]);
    // 落库层同样清净（不是只在读侧藏起来）
    expect((await ctx.repo.getSiteFacets(fb.id)).scene ?? []).toEqual([]);
    expect((await ctx.repo.getSiteFacets(aiSite.id)).scene).toEqual(["ai"]);
  });
});
