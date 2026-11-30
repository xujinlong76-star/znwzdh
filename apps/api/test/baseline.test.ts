/**
 * 冷启动基线导入（DEV_BACKLOG A1）。
 *
 * 锁的是四条纪律：
 *  1. 空库才灌：导航看站点数、视频看 KV 文档是否存在，各自独立设闸；
 *  2. 幂等：灌过之后再跑只跳过、不覆盖、不产生副本，运营改过的数据不动；
 *  3. 结论有账：每次检查都把结果写成 baseline-import.json 标记文档，
 *     文件缺失/导入失败如实记 status，不静默装作灌好了。
 *  4. 增量补录只做加法：已有库上文件新增的站只插新行，已入库的行不动；
 *     回收站里的站（管理员删站）不复活；候选超上限时一个都不写。
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { backfillMaxSites, countNavigationDoc, collectFileSites, normalizeUrlForCompare, runBaselineImport } from "../src/baseline.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { buildNavigationData, countVideoDocItems, readKv, readStoragePath, recordPurgedSiteIds, writeNavigationData } from "../src/storage.ts";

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

  it("文件改了 URL：只修对上 id 的那条，不删、不动标题/描述；文件新增站走增量补录", async () => {
    // v2：sync-1 换新址；另加一个文件新增站 sync-9（2026-11-30 起走增量补录进库，
    // 旧纪律「文件新增站不插入」已随 backfillMissingNavigationSites 废止，
    // 区分「管理员删站」与「文件新增」的线是回收站，见下面「增量补录」分组）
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
    expect(result.navigation.count).toBe(4); // 3 存量 + 补录 sync-9
    expect(result.backfill.status).toBe("backfilled");
    expect(result.backfill.sitesInserted).toBe(1);
    expect(result.backfill.categoriesCreated).toBe(0); // sync-9 所属类目已存在
    expect(result.urlSync.status).toBe("synced");
    expect(result.urlSync.checked).toBe(3);
    expect(result.urlSync.updated).toBe(1);
    expect(result.urlSync.repairs).toEqual([
      { id: "sync-1", title: "搬家站", from: "https://old-a.example.com", to: "https://new-a.example.com" },
    ]);

    const snapshot = await buildNavigationData(ctx);
    expect(countNavigationDoc(snapshot).sites).toBe(4); // 2 文件站 + 1 运营站 + 补录 sync-9，不删
    const moved = (snapshot.navigationItems ?? [])
      .flatMap((c: any) => [...(c.items ?? []), ...((c.subCategories ?? []).flatMap((s: any) => s.items ?? []))])
      .find((i: any) => i.id === "sync-1") as any;
    expect(moved.href).toBe("https://new-a.example.com");
    expect(moved.title).toBe("搬家站");
    expect(moved.description).toBe("搬家站描述");
    const titles = (snapshot.navigationItems ?? [])
      .flatMap((c: any) => [...(c.items ?? []), ...((c.subCategories ?? []).flatMap((s: any) => s.items ?? []))])
      .map((i: any) => i.id);
    expect(titles).toContain("sync-9"); // 文件新增站经增量补录进库
    expect(titles).toContain("ops-9"); // 文件外运营站不删

    // 结论标记里有 urlSync 与 backfill 两份账
    const marker = (await readStoragePath(ctx, "baseline-import.json")) as any;
    expect(marker?.urlSync?.updated).toBe(1);
    expect(marker?.urlSync?.repairs?.[0]?.id).toBe("sync-1");
    expect(marker?.backfill?.status).toBe("backfilled");
    expect(marker?.backfill?.sitesInserted).toBe(1);
  });

  it("再跑一次：零改动（幂等）；仅尾斜杠之差不算漂移", async () => {
    const again = await runBaselineImport(ctx, () => undefined, { dirs: [syncDir] });
    expect(again.urlSync.status).toBe("synced");
    expect(again.urlSync.updated).toBe(0);
    expect(again.backfill.status).toBe("none_missing");
    expect(again.backfill.sitesInserted).toBe(0);
    expect(again.navigation.count).toBe(4);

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

  it("导航 skipped_existing：存量站不被覆盖，文件新增站走增量补录", async () => {
    const result = await runBaselineImport(ctx, () => undefined, { dirs: [contentDir] });
    expect(result.navigation.status).toBe("skipped_existing");
    expect(result.navigation.count).toBe(4); // 存量 ops-1 + 补录 3 个文件站
    expect(result.backfill.status).toBe("backfilled");
    expect(result.backfill.sitesInserted).toBe(3);
    expect(result.backfill.categoriesCreated).toBe(2);
    expect(result.videos.status).toBe("imported");

    const snapshot = await buildNavigationData(ctx);
    const counts = countNavigationDoc(snapshot);
    expect(counts.sites).toBe(4);
    const titles = (snapshot.navigationItems ?? []).map((c: any) => c.title);
    expect(titles).toContain("运营类目");
    // 存量站原值不动
    const ops = (snapshot.navigationItems ?? [])
      .flatMap((c: any) => [...(c.items ?? []), ...((c.subCategories ?? []).flatMap((s: any) => s.items ?? []))])
      .find((i: any) => i.id === "ops-1") as any;
    expect(ops.title).toBe("运营站");
    expect(ops.href).toBe("https://ops.example.com");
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

describe("backfillMaxSites", () => {
  it("缺省 100，非法值回退 100", () => {
    expect(backfillMaxSites({})).toBe(100);
    expect(backfillMaxSites({ NAVHUB_BASELINE_BACKFILL_MAX: "abc" })).toBe(100);
    expect(backfillMaxSites({ NAVHUB_BASELINE_BACKFILL_MAX: "-1" })).toBe(100);
    expect(backfillMaxSites({ NAVHUB_BASELINE_BACKFILL_MAX: "5" })).toBe(5);
    expect(backfillMaxSites({ NAVHUB_BASELINE_BACKFILL_MAX: "0" })).toBe(0);
  });
});

describe("runBaselineImport：文件新增站增量补录", () => {
  const bfDir = join(dir, "backfill-content");
  mkdirSync(bfDir, { recursive: true });
  const bfNavPath = join(bfDir, "navigation.json");
  const bfVideosPath = join(bfDir, "videos.json");

  // v1：库里先有 2 站（bf-1、bf-2），均在既有类目 reg-bf 下
  const bfFixtureV1 = {
    navigationItems: [
      {
        id: "reg-bf",
        title: "补录类目",
        enabled: true,
        items: [
          { id: "bf-1", title: "存量一", href: "https://bf1.example.com", description: "存量", enabled: true, tags: [] },
          { id: "bf-2", title: "存量二", href: "https://bf2.example.com", description: "存量", enabled: true, tags: [] },
        ],
      },
    ],
  };
  // v2：bf-9 进既有类目（带标签），bf-10 进全新二级类目 reg-bf-new
  const bfFixtureV2 = () => ({
    navigationItems: [
      {
        id: "reg-bf",
        title: "补录类目",
        enabled: true,
        items: [
          ...bfFixtureV1.navigationItems[0].items,
          { id: "bf-9", title: "新增站", href: "https://bf9.example.com", description: "新增", enabled: true, tags: ["新站"] },
        ],
        subCategories: [
          {
            id: "reg-bf-new",
            title: "新增二级",
            parentId: "reg-bf",
            enabled: true,
            items: [{ id: "bf-10", title: "新类目站", href: "https://bf10.example.com", description: "新类目", enabled: true, tags: [] }],
          },
        ],
      },
    ],
  });

  let ctx: AppContext;
  beforeAll(async () => {
    writeFileSync(bfNavPath, JSON.stringify(bfFixtureV1));
    writeFileSync(bfVideosPath, JSON.stringify(VIDEOS_FIXTURE));
    ctx = await makeCtx("backfill.db");
    await writeNavigationData(ctx, bfFixtureV1 as never);
  });
  afterAll(async () => {
    await ctx.close();
  });

  it("文件新增 2 站 + 1 新二级类目：只插新行，标签与分面随新行补齐", async () => {
    writeFileSync(bfNavPath, JSON.stringify(bfFixtureV2()));
    const result = await runBaselineImport(ctx, () => undefined, { dirs: [bfDir] });
    expect(result.navigation.status).toBe("skipped_existing");
    expect(result.backfill.status).toBe("backfilled");
    expect(result.backfill.sitesInserted).toBe(2);
    expect(result.backfill.categoriesCreated).toBe(1);
    expect(result.backfill.checked).toBe(4);
    expect(result.navigation.count).toBe(4);

    const snapshot = await buildNavigationData(ctx);
    expect(countNavigationDoc(snapshot).sites).toBe(4);
    const top = (snapshot.navigationItems ?? []).find((c: any) => c.id === "reg-bf") as any;
    expect((top.subCategories ?? []).map((c: any) => c.id)).toContain("reg-bf-new");
    const sub = (top.subCategories ?? []).find((c: any) => c.id === "reg-bf-new") as any;
    expect((sub.items ?? []).map((i: any) => i.id)).toEqual(["bf-10"]);

    // 标签与分面只随新行补齐：bf-9 的标签进了库，分面 pricing/platform 已推导
    const rows = await ctx.repo.listAllSites(100, {});
    const bf9 = rows.find((r: any) => r.id === "bf-9") as any;
    expect(bf9.tags).toContain("新站");
    expect(bf9.facets?.pricing?.length).toBeGreaterThan(0);
    expect(bf9.facets?.platform).toContain("web");
    // 存量行不动
    const bf1 = rows.find((r: any) => r.id === "bf-1") as any;
    expect(bf1.title).toBe("存量一");
  });

  it("再跑一次：无差集，零写入", async () => {
    const again = await runBaselineImport(ctx, () => undefined, { dirs: [bfDir] });
    expect(again.backfill.status).toBe("none_missing");
    expect(again.backfill.sitesInserted).toBe(0);
    expect(again.navigation.count).toBe(4);
  });

  it("回收站里的站不复活：管理员删站后文件仍有它，补录跳过", async () => {
    await ctx.repo.softDeleteSites(["bf-1"]);
    const result = await runBaselineImport(ctx, () => undefined, { dirs: [bfDir] });
    expect(result.backfill.status).toBe("none_missing");
    expect(result.backfill.skippedDeleted).toEqual([{ id: "bf-1", title: "存量一" }]);
    expect(result.backfill.sitesInserted).toBe(0);
    expect(result.navigation.count).toBe(3);
    const snapshot = await buildNavigationData(ctx);
    const ids = (snapshot.navigationItems ?? [])
      .flatMap((c: any) => [...(c.items ?? []), ...((c.subCategories ?? []).flatMap((s: any) => s.items ?? []))])
      .map((i: any) => i.id);
    expect(ids).not.toContain("bf-1");
  });
});

describe("runBaselineImport：增量补录超上限时一个都不写", () => {
  const capDir = join(dir, "backfill-cap-content");
  mkdirSync(capDir, { recursive: true });
  const capNavPath = join(capDir, "navigation.json");
  const capVideosPath = join(capDir, "videos.json");
  const prevCap = process.env.NAVHUB_BASELINE_BACKFILL_MAX;

  const capV1 = {
    navigationItems: [
      {
        id: "reg-cap",
        title: "上限类目",
        enabled: true,
        items: [{ id: "cap-1", title: "存量", href: "https://cap1.example.com", description: "存量", enabled: true, tags: [] }],
      },
    ],
  };
  const capV2 = () => ({
    navigationItems: [
      {
        id: "reg-cap",
        title: "上限类目",
        enabled: true,
        items: [
          ...capV1.navigationItems[0].items,
          { id: "cap-9", title: "新增甲", href: "https://cap9.example.com", description: "新增", enabled: true, tags: [] },
          { id: "cap-10", title: "新增乙", href: "https://cap10.example.com", description: "新增", enabled: true, tags: [] },
        ],
      },
    ],
  });

  let ctx: AppContext;
  beforeAll(async () => {
    process.env.NAVHUB_BASELINE_BACKFILL_MAX = "1";
    writeFileSync(capNavPath, JSON.stringify(capV1));
    writeFileSync(capVideosPath, JSON.stringify(VIDEOS_FIXTURE));
    ctx = await makeCtx("backfill-cap.db");
    await writeNavigationData(ctx, capV1 as never);
  });
  afterAll(async () => {
    if (prevCap === undefined) delete process.env.NAVHUB_BASELINE_BACKFILL_MAX;
    else process.env.NAVHUB_BASELINE_BACKFILL_MAX = prevCap;
    await ctx.close();
  });

  it("文件新增 2 站、上限 1：skipped_too_many，库不动", async () => {
    writeFileSync(capNavPath, JSON.stringify(capV2()));
    const result = await runBaselineImport(ctx, () => undefined, { dirs: [capDir] });
    expect(result.backfill.status).toBe("skipped_too_many");
    expect(result.backfill.sitesInserted).toBe(0);
    expect(result.backfill.pendingInsert).toBe(2);
    expect(result.backfill.checked).toBe(3);
    expect(result.navigation.count).toBe(1);
    const snapshot = await buildNavigationData(ctx);
    expect(countNavigationDoc(snapshot).sites).toBe(1);
  });
});

describe("runBaselineImport：增量补录复审修复（M1/M2/M3/M5）", () => {
  const mDir = join(dir, "backfill-review-content");
  mkdirSync(mDir, { recursive: true });
  const mNavPath = join(mDir, "navigation.json");
  const mVideosPath = join(mDir, "videos.json");
  writeFileSync(mVideosPath, JSON.stringify(VIDEOS_FIXTURE));

  const item = (id: string, title: string, href: string) => ({ id, title, href, description: title, enabled: true, tags: [] });

  it("M1a 墓碑：手动 purge 的站不复活（purgeSite + recordPurgedSiteIds 走生产路径）", async () => {
    const ctx = await makeCtx("backfill-m1a.db");
    try {
      const v1 = { navigationItems: [{ id: "reg-m1a", title: "墓碑类目", enabled: true, items: [item("m1a-1", "待删", "https://m1a1.example.com"), item("m1a-2", "留存", "https://m1a2.example.com")] }] };
      writeFileSync(mNavPath, JSON.stringify(v1));
      await writeNavigationData(ctx, v1 as never);
      await ctx.repo.softDeleteSites(["m1a-1"]);
      await ctx.repo.purgeSite("m1a-1");
      await recordPurgedSiteIds(ctx, ["m1a-1"]);
      const v2 = { navigationItems: [{ id: "reg-m1a", title: "墓碑类目", enabled: true, items: [...v1.navigationItems[0].items, item("m1a-9", "新增", "https://m1a9.example.com")] }] };
      writeFileSync(mNavPath, JSON.stringify(v2));
      const result = await runBaselineImport(ctx, () => undefined, { dirs: [mDir] });
      expect(result.backfill.status).toBe("backfilled");
      expect(result.backfill.sitesInserted).toBe(1);
      expect(result.backfill.skippedPurged).toEqual([{ id: "m1a-1", title: "待删" }]);
      expect(result.backfill.skippedDeleted).toEqual([]);
      expect(result.navigation.count).toBe(2);
      const snapshot = await buildNavigationData(ctx);
      const ids = (snapshot.navigationItems ?? []).flatMap((c: any) => [...(c.items ?? []), ...((c.subCategories ?? []).flatMap((s: any) => s.items ?? []))]).map((i: any) => i.id);
      expect(ids).toEqual(expect.arrayContaining(["m1a-2", "m1a-9"]));
      expect(ids).not.toContain("m1a-1");
    } finally {
      await ctx.close();
    }
  });

  it("M1b audit 兜底：改动前只有 site.purge 审计行的站也不复活", async () => {
    const ctx = await makeCtx("backfill-m1b.db");
    try {
      const v1 = { navigationItems: [{ id: "reg-m1b", title: "审计类目", enabled: true, items: [item("m1b-1", "已删", "https://m1b1.example.com"), item("m1b-2", "留存", "https://m1b2.example.com")] }] };
      writeFileSync(mNavPath, JSON.stringify(v1));
      await writeNavigationData(ctx, v1 as never);
      await ctx.repo.softDeleteSites(["m1b-1"]);
      await ctx.repo.purgeSite("m1b-1");
      // 只写审计，不写墓碑：模拟改动之前的手动 purge
      await ctx.repo.audit({ actor: "test", action: "site.purge", target: "m1b-1" });
      const v2 = { navigationItems: [{ id: "reg-m1b", title: "审计类目", enabled: true, items: [...v1.navigationItems[0].items, item("m1b-9", "新增", "https://m1b9.example.com")] }] };
      writeFileSync(mNavPath, JSON.stringify(v2));
      const result = await runBaselineImport(ctx, () => undefined, { dirs: [mDir] });
      expect(result.backfill.sitesInserted).toBe(1);
      expect(result.backfill.skippedPurged).toEqual([{ id: "m1b-1", title: "已删" }]);
      expect(result.navigation.count).toBe(2);
    } finally {
      await ctx.close();
    }
  });

  it("M2 同名类目复用：文件新二级与库里同父同名类目同名时复用已有的行，不建类目", async () => {
    const ctx = await makeCtx("backfill-m2.db");
    try {
      const v1 = { navigationItems: [{ id: "reg-m2", title: "复用类目", enabled: true, items: [item("m2-1", "存量", "https://m2-1.example.com")] }] };
      writeFileSync(mNavPath, JSON.stringify(v1));
      await writeNavigationData(ctx, v1 as never);
      await ctx.repo.createCategory({ id: "reg-m2-other", title: "新增二级", parentId: "reg-m2", sort: 5, source: "navsphere" });
      const v2 = {
        navigationItems: [{
          id: "reg-m2", title: "复用类目", enabled: true,
          items: [...v1.navigationItems[0].items],
          subCategories: [{ id: "reg-m2-new", title: "新增二级", parentId: "reg-m2", enabled: true, items: [item("m2-9", "新类目站", "https://m2-9.example.com")] }],
        }],
      };
      writeFileSync(mNavPath, JSON.stringify(v2));
      const result = await runBaselineImport(ctx, () => undefined, { dirs: [mDir] });
      expect(result.backfill.status).toBe("backfilled");
      expect(result.backfill.sitesInserted).toBe(1);
      expect(result.backfill.categoriesCreated).toBe(0);
      expect(result.backfill.reusedCategories).toEqual([{ fileId: "reg-m2-new", existingId: "reg-m2-other", title: "新增二级" }]);
      const rows = await ctx.repo.listAllSites(100, {});
      expect((rows.find((r: any) => r.id === "m2-9") as any)?.categoryId).toBe("reg-m2-other");
      const cats = await ctx.repo.listCategories();
      expect(cats.map((c: any) => c.id)).not.toContain("reg-m2-new");
    } finally {
      await ctx.close();
    }
  });

  it("M3 URL 冲突：撞活行与同批重复的站单独跳过，其余照常入库", async () => {
    const ctx = await makeCtx("backfill-m3.db");
    try {
      const v1 = { navigationItems: [{ id: "reg-m3", title: "冲突类目", enabled: true, items: [item("m3-1", "存量", "https://m3-1.example.com")] }] };
      writeFileSync(mNavPath, JSON.stringify(v1));
      await writeNavigationData(ctx, v1 as never);
      const v2 = {
        navigationItems: [{
          id: "reg-m3", title: "冲突类目", enabled: true,
          items: [
            ...v1.navigationItems[0].items,
            item("m3-9", "撞活行", "https://m3-1.example.com"),
            item("m3-10", "正常甲", "https://m3-10.example.com"),
            item("m3-11", "同批重复", "https://m3-10.example.com"),
            item("m3-12", "正常乙", "https://m3-12.example.com"),
          ],
        }],
      };
      writeFileSync(mNavPath, JSON.stringify(v2));
      const result = await runBaselineImport(ctx, () => undefined, { dirs: [mDir] });
      expect(result.backfill.status).toBe("backfilled");
      expect(result.backfill.sitesInserted).toBe(2);
      expect(result.backfill.skippedUrlConflict).toEqual([
        { id: "m3-9", title: "撞活行", url: "https://m3-1.example.com", reason: "live" },
        { id: "m3-11", title: "同批重复", url: "https://m3-10.example.com", reason: "batch" },
      ]);
      expect(result.navigation.count).toBe(3);
      const rows = await ctx.repo.listAllSites(100, {});
      expect(rows.map((r: any) => r.id)).toEqual(expect.arrayContaining(["m3-1", "m3-10", "m3-12"]));
      expect(rows.map((r: any) => r.id)).not.toContain("m3-9");
      expect(rows.map((r: any) => r.id)).not.toContain("m3-11");
    } finally {
      await ctx.close();
    }
  });

  it("M5 文件内重复类目 id：只建一次，整批不回滚，两站都入库", async () => {
    const ctx = await makeCtx("backfill-m5.db");
    try {
      const v1 = { navigationItems: [{ id: "reg-m5", title: "去重类目", enabled: true, items: [item("m5-1", "存量", "https://m5-1.example.com")] }] };
      writeFileSync(mNavPath, JSON.stringify(v1));
      await writeNavigationData(ctx, v1 as never);
      const dupSub = (id: string) => ({ id: "reg-m5-dup", title: "重复二级", parentId: "reg-m5", enabled: true, items: [item(id, "重复类目站", `https://${id}.example.com`)] });
      const v2 = {
        navigationItems: [{
          id: "reg-m5", title: "去重类目", enabled: true,
          items: [...v1.navigationItems[0].items],
          subCategories: [dupSub("m5-9"), dupSub("m5-10")],
        }],
      };
      writeFileSync(mNavPath, JSON.stringify(v2));
      const result = await runBaselineImport(ctx, () => undefined, { dirs: [mDir] });
      expect(result.backfill.status).toBe("backfilled");
      expect(result.backfill.sitesInserted).toBe(2);
      expect(result.backfill.categoriesCreated).toBe(1);
      expect(result.navigation.count).toBe(3);
      const snapshot = await buildNavigationData(ctx);
      const top = (snapshot.navigationItems ?? []).find((c: any) => c.id === "reg-m5") as any;
      expect((top.subCategories ?? []).map((c: any) => c.id)).toEqual(["reg-m5-dup"]);
      const sub = (top.subCategories ?? []).find((c: any) => c.id === "reg-m5-dup") as any;
      expect((sub.items ?? []).map((i: any) => i.id).sort()).toEqual(["m5-10", "m5-9"]);
    } finally {
      await ctx.close();
    }
  });
});
