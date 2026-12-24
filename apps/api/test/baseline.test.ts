/**
 * 冷启动基线导入（DEV_BACKLOG A1）。
 *
 * 锁的是三条纪律：
 *  1. 空库才灌：导航看站点数、视频看 KV 文档是否存在，各自独立设闸；
 *  2. 幂等：灌过之后再跑只跳过、不覆盖、不产生副本，运营改过的数据不动；
 *  3. 结论有账：每次检查都把结果写成 baseline-import.json 标记文档，
 *     文件缺失/导入失败如实记 status，不静默装作灌好了。
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { countNavigationDoc, collectFileSites, normalizeUrlForCompare, runBaselineImport } from "../src/baseline.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { buildNavigationData, countVideoDocItems, readKv, readStoragePath, writeNavigationData } from "../src/storage.ts";

const dir = mkdtempSync(join(tmpdir(), "navhub-baseline-"));
const contentDir = join(dir, "content");
import { mkdirSync } from "node:fs";
mkdirSync(contentDir, { recursive: true });

const NAV_FIXTURE = {
  navigationItems: [
    {
      id: "reg-ai-tools",
      title: "AI 工具",
      enabled: true,
      subCategories: [
        {
          id: "reg-chat-assistants",
          title: "对话助手",
          parentId: "reg-ai-tools",
          enabled: true,
          items: [
            { id: "nav-fix-1", title: "示例甲", href: "https://example-a.com", description: "甲站", enabled: true, tags: ["对话"] },
            { id: "nav-fix-2", title: "示例乙", href: "https://example-b.com", description: "乙站", enabled: true, tags: [] },
          ],
        },
      ],
      items: [{ id: "nav-fix-3", title: "示例丙", href: "https://example-c.com", description: "丙站", enabled: true, tags: [] }],
    },
  ],
};

const VIDEOS_FIXTURE = {
  navigationItems: [
    {
      id: "cat_fix",
      title: "示例分类",
      enabled: true,
      items: [
        { id: "video_fix_1", title: "视频一", href: "https://www.bilibili.com/video/BV1fix1" },
        { id: "video_fix_2", title: "视频二", href: "https://www.bilibili.com/video/BV1fix2" },
      ],
      subCategories: [
        {
          id: "cat_fix_sub",
          title: "子分类",
          items: [{ id: "video_fix_3", title: "视频三", href: "https://www.bilibili.com/video/BV1fix3" }],
        },
      ],
    },
  ],
};

writeFileSync(join(contentDir, "navigation.json"), JSON.stringify(NAV_FIXTURE));
writeFileSync(join(contentDir, "videos.json"), JSON.stringify(VIDEOS_FIXTURE));

function makeCtx(dbName: string): Promise<AppContext> {
  return createContext(
    loadConfig({
      mode: "lite" as const,
      embedding: { model: "m", endpoint: "https://hf-mirror.com", dtype: "q8" as const, cacheDir: join(dir, "models"), dim: 512, enabled: false },
      sqlitePath: join(dir, dbName),
      corsOrigins: ["*"],
    }),
  );
}

const prevBaselineDir = process.env.NAVHUB_BASELINE_DIR;
const prevBaselineImport = process.env.NAVHUB_BASELINE_IMPORT;

beforeAll(() => {
  process.env.NAVHUB_BASELINE_DIR = contentDir;
  delete process.env.NAVHUB_BASELINE_IMPORT;
});

afterAll(() => {
  if (prevBaselineDir === undefined) delete process.env.NAVHUB_BASELINE_DIR;
  else process.env.NAVHUB_BASELINE_DIR = prevBaselineDir;
  if (prevBaselineImport === undefined) delete process.env.NAVHUB_BASELINE_IMPORT;
  else process.env.NAVHUB_BASELINE_IMPORT = prevBaselineImport;
  rmSync(dir, { recursive: true, force: true });
});

describe("countNavigationDoc", () => {
  it("顶级 items 与二级 items 都计数，类目含两级", () => {
    expect(countNavigationDoc(NAV_FIXTURE)).toEqual({ categories: 2, sites: 3 });
    expect(countNavigationDoc(null)).toEqual({ categories: 0, sites: 0 });
    expect(countNavigationDoc({})).toEqual({ categories: 0, sites: 0 });
  });
});

describe("normalizeUrlForCompare / collectFileSites", () => {
  it("只去尾斜杠，路径不同仍算不同", () => {
    expect(normalizeUrlForCompare("https://example.com/")).toBe("https://example.com");
    expect(normalizeUrlForCompare("https://example.com")).toBe("https://example.com");
    expect(normalizeUrlForCompare("https://example.com/a/")).toBe("https://example.com/a");
    expect(normalizeUrlForCompare("https://example.com/a")).not.toBe("https://example.com/b");
  });

  it("顶级与二级站点都抽出，id/title/href 齐全", () => {
    const sites = collectFileSites(NAV_FIXTURE);
    expect(sites.map((s) => s.id).sort()).toEqual(["nav-fix-1", "nav-fix-2", "nav-fix-3"]);
    expect(sites.find((s) => s.id === "nav-fix-1")).toMatchObject({ title: "示例甲", href: "https://example-a.com" });
  });
});

describe("runBaselineImport：已有库的 URL 漂移修复", () => {
  const syncDir = join(dir, "sync-content");
  mkdirSync(syncDir, { recursive: true });
  const syncNavPath = join(syncDir, "navigation.json");
  const syncVideosPath = join(syncDir, "videos.json");

  const syncFixture = (hrefA: string) => ({
    navigationItems: [
      {
        id: "reg-sync",
        title: "同步类目",
        enabled: true,
        items: [
          { id: "sync-1", title: "搬家站", href: hrefA, description: "搬家站描述", enabled: true, tags: [] },
          { id: "sync-2", title: "不动站", href: "https://stable.example.com", description: "不动站描述", enabled: true, tags: [] },
        ],
      },
    ],
  });

  let ctx: AppContext;
  beforeAll(async () => {
    // 库里先有 v1 数据：sync-1 是旧址，另有一条文件里没有的运营站
    writeFileSync(syncNavPath, JSON.stringify(syncFixture("https://old-a.example.com")));
    writeFileSync(syncVideosPath, JSON.stringify(VIDEOS_FIXTURE));
    ctx = await makeCtx("sync.db");
    // 一次快照写两个类目：v1 的两个文件站 + 一条文件里没有的运营站
    await writeNavigationData(ctx, {
      navigationItems: [
        ...(syncFixture("https://old-a.example.com") as any).navigationItems,
        {
          id: "reg-sync-ops",
          title: "运营类目",
          enabled: true,
          items: [{ id: "ops-9", title: "运营站", href: "https://ops9.example.com", description: "运营手工维护", enabled: true, tags: [] }],
        },
      ],
    } as never);
  });
  afterAll(async () => {
    await ctx.close();
  });

  it("文件改了 URL：只修对上 id 的那条，不动标题/描述（新增站走 newSitesSync 插入）", async () => {
    // v2：sync-1 换新址；另加一个文件新增站 sync-9（58q8 ② 起由新增同步插入）
    const v2 = syncFixture("https://new-a.example.com") as any;
    v2.navigationItems[0].items.push({
      id: "sync-9",
      title: "文件新增站",
      href: "https://new9.example.com",
      description: "新增",
      enabled: true,
      tags: [],
    });
    writeFileSync(syncNavPath, JSON.stringify(v2));

    const result = await runBaselineImport(ctx, () => undefined, { dirs: [syncDir] });
    expect(result.navigation.status).toBe("skipped_existing");
    expect(result.urlSync.status).toBe("synced");
    expect(result.urlSync.checked).toBe(3);
    expect(result.urlSync.updated).toBe(1);
    expect(result.urlSync.repairs).toEqual([
      { id: "sync-1", title: "搬家站", from: "https://old-a.example.com", to: "https://new-a.example.com" },
    ]);

    expect(result.newSitesSync.status).toBe("synced");
    expect(result.newSitesSync.inserted).toBe(1); // sync-9 被新增同步插入

    const snapshot = await buildNavigationData(ctx);
    expect(countNavigationDoc(snapshot).sites).toBe(4); // 2 文件站 + 1 运营站 + 1 新增站
    const moved = (snapshot.navigationItems ?? [])
      .flatMap((c: any) => [...(c.items ?? []), ...((c.subCategories ?? []).flatMap((s: any) => s.items ?? []))])
      .find((i: any) => i.id === "sync-1") as any;
    expect(moved.href).toBe("https://new-a.example.com");
    expect(moved.title).toBe("搬家站");
    expect(moved.description).toBe("搬家站描述");
    const titles = (snapshot.navigationItems ?? [])
      .flatMap((c: any) => [...(c.items ?? []), ...((c.subCategories ?? []).flatMap((s: any) => s.items ?? []))])
      .map((i: any) => i.id);
    expect(titles).toContain("sync-9"); // 文件新增站经 newSitesSync 插入
    expect(titles).toContain("ops-9"); // 文件外运营站不删

    // 结论标记里有 urlSync 账
    const marker = (await readStoragePath(ctx, "baseline-import.json")) as any;
    expect(marker?.urlSync?.updated).toBe(1);
    expect(marker?.urlSync?.repairs?.[0]?.id).toBe("sync-1");
  });

  it("再跑一次：零改动（幂等）；仅尾斜杠之差不算漂移", async () => {
    const again = await runBaselineImport(ctx, () => undefined, { dirs: [syncDir] });
    expect(again.urlSync.status).toBe("synced");
    expect(again.urlSync.updated).toBe(0);

    // sync-2 的 href 只加一个尾斜杠：应不触发改写，库里保持原值
    const v3 = syncFixture("https://new-a.example.com") as any;
    v3.navigationItems[0].items[1].href = "https://stable.example.com/";
    writeFileSync(syncNavPath, JSON.stringify(v3));
    const slash = await runBaselineImport(ctx, () => undefined, { dirs: [syncDir] });
    expect(slash.urlSync.updated).toBe(0);
    const snapshot = await buildNavigationData(ctx);
    const stable = (snapshot.navigationItems ?? [])
      .flatMap((c: any) => [...(c.items ?? []), ...((c.subCategories ?? []).flatMap((s: any) => s.items ?? []))])
      .find((i: any) => i.id === "sync-2") as any;
    expect(stable.href).toBe("https://stable.example.com");
  });
});

describe("runBaselineImport：已有库的文件新增站点同步（58q8 ②）", () => {
  const freshDir = join(dir, "fresh-sync-content");
  mkdirSync(freshDir, { recursive: true });
  const freshNavPath = join(freshDir, "navigation.json");
  writeFileSync(join(freshDir, "videos.json"), JSON.stringify(VIDEOS_FIXTURE));

  const v1 = {
    navigationItems: [
      {
        id: "reg-fresh",
        title: "新增同步类目",
        enabled: true,
        items: [
          { id: "fresh-old", title: "存量站", href: "https://fresh-old.example.com", description: "存量", enabled: true, tags: [] },
          { id: "fresh-del", title: "将被删站", href: "https://fresh-del.example.com", description: "删站", enabled: true, tags: [] },
        ],
      },
    ],
  };

  let ctx: AppContext;
  beforeAll(async () => {
    writeFileSync(freshNavPath, JSON.stringify(v1));
    ctx = await makeCtx("fresh-sync.db");
    await writeNavigationData(ctx, v1 as never);
    // 管理员删掉 fresh-del（软删进回收站）
    await ctx.repo.softDeleteSites(["fresh-del"]);
    // 存量站改个运营标题：同步不得覆盖
    await ctx.repo.updateSite("fresh-old", { title: "运营改名站" });
  });
  afterAll(async () => {
    await ctx.close();
  });

  it("文件新增站插入且进最新收录；软删不复活；存量不覆盖；新类目补建", async () => {
    const v2 = {
      navigationItems: [
        {
          id: "reg-fresh",
          title: "新增同步类目",
          enabled: true,
          items: [
            { id: "fresh-old", title: "存量站", href: "https://fresh-old.example.com", description: "存量", enabled: true, tags: [] },
            { id: "fresh-del", title: "将被删站", href: "https://fresh-del.example.com", description: "删站", enabled: true, tags: [] },
            { id: "fresh-new", title: "文件新站", href: "https://fresh-new.example.com", description: "新站", enabled: true, tags: ["新站"] },
            { id: "fresh-dup", title: "存量站变体", href: "https://www.fresh-old.example.com/", description: "变体", enabled: true, tags: [] },
          ],
        },
        {
          id: "reg-fresh-new-cat",
          title: "文件新类目",
          enabled: true,
          subCategories: [
            {
              id: "reg-fresh-new-sub",
              title: "文件新子类目",
              enabled: true,
              items: [
                { id: "fresh-sub-new", title: "子类目新站", href: "https://fresh-sub.example.com", description: "子类目新站", enabled: true, tags: [] },
              ],
            },
          ],
        },
      ],
    };
    writeFileSync(freshNavPath, JSON.stringify(v2));

    const before = Date.now();
    const result = await runBaselineImport(ctx, () => undefined, { dirs: [freshDir] });
    expect(result.newSitesSync.status).toBe("synced");
    expect(result.newSitesSync.inserted).toBe(2); // fresh-new + fresh-sub-new
    expect(result.newSitesSync.skippedDeleted).toBe(1); // fresh-del 不复活
    expect(result.newSitesSync.skippedDedupe).toBe(1); // fresh-dup 与存量同键
    expect(result.newSitesSync.categoriesCreated).toBe(2); // 新类目 + 新子类目

    const newest = await ctx.repo.newestSites(2);
    expect(newest.map((s) => s.id).sort()).toEqual(["fresh-new", "fresh-sub-new"]);
    expect(newest[0]?.createdAt).toBeGreaterThanOrEqual(before);

    const old = await ctx.repo.getSite("fresh-old");
    expect(old?.title).toBe("运营改名站"); // 存量运营修改不被文件覆盖
    expect(await ctx.repo.getSite("fresh-del")).toBeNull(); // 软删仍不在活行
    const subNew = await ctx.repo.getSite("fresh-sub-new");
    expect(subNew?.categoryId).toBe("reg-fresh-new-sub");
    expect(subNew?.source).toBe("seed");

    const marker = (await readStoragePath(ctx, "baseline-import.json")) as any;
    expect(marker?.newSitesSync?.inserted).toBe(2);
  });

  it("再跑一次零插入（幂等）；NAVHUB_BASELINE_NEW_SITES_SYNC=0 时跳过", async () => {
    const again = await runBaselineImport(ctx, () => undefined, { dirs: [freshDir] });
    expect(again.newSitesSync.status).toBe("synced");
    expect(again.newSitesSync.inserted).toBe(0);

    process.env.NAVHUB_BASELINE_NEW_SITES_SYNC = "0";
    try {
      const off = await runBaselineImport(ctx, () => undefined, { dirs: [freshDir] });
      expect(off.newSitesSync.status).toBe("skipped_disabled");
      expect(off.newSitesSync.inserted).toBe(0);
    } finally {
      delete process.env.NAVHUB_BASELINE_NEW_SITES_SYNC;
    }
  });
});

describe("runBaselineImport：URL 同步可一键关闭", () => {
  const offDir = join(dir, "sync-off-content");
  mkdirSync(offDir, { recursive: true });
  const prevUrlSync = process.env.NAVHUB_BASELINE_URL_SYNC;

  let ctx: AppContext;
  beforeAll(async () => {
    process.env.NAVHUB_BASELINE_URL_SYNC = "0";
    writeFileSync(
      join(offDir, "navigation.json"),
      JSON.stringify({
        navigationItems: [
          {
            id: "reg-off",
            title: "关闭类目",
            enabled: true,
            items: [{ id: "off-1", title: "旧址站", href: "https://new-off.example.com", description: "新址", enabled: true, tags: [] }],
          },
        ],
      }),
    );
    writeFileSync(join(offDir, "videos.json"), JSON.stringify(VIDEOS_FIXTURE));
    ctx = await makeCtx("sync-off.db");
    await writeNavigationData(ctx, {
      navigationItems: [
        {
          id: "reg-off",
          title: "关闭类目",
          enabled: true,
          items: [{ id: "off-1", title: "旧址站", href: "https://old-off.example.com", description: "新址", enabled: true, tags: [] }],
        },
      ],
    } as never);
  });
  afterAll(async () => {
    if (prevUrlSync === undefined) delete process.env.NAVHUB_BASELINE_URL_SYNC;
    else process.env.NAVHUB_BASELINE_URL_SYNC = prevUrlSync;
    await ctx.close();
  });

  it("NAVHUB_BASELINE_URL_SYNC=0：URL 保持旧址", async () => {
    const result = await runBaselineImport(ctx, () => undefined, { dirs: [offDir] });
    expect(result.urlSync.status).toBe("skipped_disabled");
    expect(result.urlSync.updated).toBe(0);
    const snapshot = await buildNavigationData(ctx);
    const row = (snapshot.navigationItems ?? [])
      .flatMap((c: any) => [...(c.items ?? []), ...((c.subCategories ?? []).flatMap((s: any) => s.items ?? []))])
      .find((i: any) => i.id === "off-1") as any;
    expect(row.href).toBe("https://old-off.example.com");
  });
});

describe("runBaselineImport：空库导入与幂等", () => {
  let ctx: AppContext;
  beforeAll(async () => {
    ctx = await makeCtx("fresh.db");
  });
  afterAll(async () => {
    await ctx.close();
  });

  it("空库首次：导航与视频都导入，条数与文件一致", async () => {
    const result = await runBaselineImport(ctx, () => undefined, { dirs: [contentDir] });
    expect(result.navigation.status).toBe("imported");
    expect(result.navigation.count).toBe(3);
    expect(result.navigation.categories).toBe(2);
    expect(result.videos.status).toBe("imported");
    expect(result.videos.count).toBe(3);
    expect(result.markerWritten).toBe(true);

    // 注意：快照总类目数不做精确断言——createContext 的迁移会先行补入几个
    // 分类法类目（如 reg-prompt-engineering），那是既有行为、与基线无关；
    // 基线要钉住的是「文件里的类目与站点都真进了库」。
    const snapshot = await buildNavigationData(ctx);
    expect(countNavigationDoc(snapshot).sites).toBe(3);
    const aiTools = (snapshot.navigationItems ?? []).find((c: any) => c.id === "reg-ai-tools") as any;
    expect(aiTools).toBeTruthy();
    expect((aiTools.items ?? []).map((i: any) => i.id)).toContain("nav-fix-3");
    const chatSub = (aiTools.subCategories ?? []).find((c: any) => c.id === "reg-chat-assistants") as any;
    expect((chatSub?.items ?? []).map((i: any) => i.id).sort()).toEqual(["nav-fix-1", "nav-fix-2"]);
    const videos = await readKv(ctx, "videos");
    expect(countVideoDocItems(videos)).toBe(3);
  });

  it("结论标记落库且口径一致", async () => {
    const marker = (await readStoragePath(ctx, "baseline-import.json")) as any;
    expect(marker?.navigation?.status).toBe("imported");
    expect(marker?.videos?.status).toBe("imported");
    expect(marker?.videos?.count).toBe(3);
  });

  it("再跑一次：全部跳过，条数不变、不产生副本", async () => {
    const result = await runBaselineImport(ctx, () => undefined, { dirs: [contentDir] });
    expect(result.navigation.status).toBe("skipped_existing");
    expect(result.navigation.count).toBe(3);
    expect(result.videos.status).toBe("skipped_existing");
    expect(result.videos.count).toBe(3);

    const snapshot = await buildNavigationData(ctx);
    expect(countNavigationDoc(snapshot).sites).toBe(3);
  });
});

describe("runBaselineImport：已有数据的库只跳过导航、视频照常", () => {
  let ctx: AppContext;
  beforeAll(async () => {
    ctx = await makeCtx("existing.db");
    // 模拟运营已手工维护的库：先经正规通道写一个站进去
    await writeNavigationData(ctx, {
      navigationItems: [
        {
          id: "reg-ops",
          title: "运营类目",
          enabled: true,
          items: [{ id: "ops-1", title: "运营站", href: "https://ops.example.com", description: "运营手工维护", enabled: true, tags: [] }],
        },
      ],
    } as never);
  });
  afterAll(async () => {
    await ctx.close();
  });

  it("导航 skipped_existing 且原数据不被覆盖（文件新站经新增同步补入）", async () => {
    const result = await runBaselineImport(ctx, () => undefined, { dirs: [contentDir] });
    expect(result.navigation.status).toBe("skipped_existing");
    expect(result.navigation.count).toBe(1);
    expect(result.videos.status).toBe("imported");
    // 58q8 ②：文件里的 3 个站对已有库是新增，同步补入；运营站原样保留
    expect(result.newSitesSync.inserted).toBe(3);

    const snapshot = await buildNavigationData(ctx);
    const counts = countNavigationDoc(snapshot);
    expect(counts.sites).toBe(4); // 运营站 1 + 文件新增 3
    const titles = (snapshot.navigationItems ?? []).map((c: any) => c.title);
    expect(titles).toContain("运营类目");
    expect(titles).toContain("AI 工具");
    const ops = await ctx.repo.getSite("ops-1");
    expect(ops?.title).toBe("运营站"); // 原数据不被基线覆盖
  });
});

describe("runBaselineImport：基线文件缺失时如实记账、不抛错", () => {
  let ctx: AppContext;
  const emptyDir = join(dir, "empty-content");
  mkdirSync(emptyDir, { recursive: true });

  beforeAll(async () => {
    process.env.NAVHUB_BASELINE_DIR = emptyDir;
    ctx = await makeCtx("missing.db");
  });
  afterAll(async () => {
    process.env.NAVHUB_BASELINE_DIR = contentDir;
    await ctx.close();
  });

  it("两份都记 missing_file，库保持空", async () => {
    const result = await runBaselineImport(ctx, () => undefined, { dirs: [emptyDir] });
    expect(result.navigation.status).toBe("missing_file");
    expect(result.videos.status).toBe("missing_file");
    const snapshot = await buildNavigationData(ctx);
    expect(countNavigationDoc(snapshot).sites).toBe(0);
    expect(await readKv(ctx, "videos")).toBeNull();
  });
});
