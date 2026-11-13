/**
 * 插件市场列表的**载荷契约**回归。
 *
 * 背景（2026-10 实测）：`GET /api/plugins?limit=24` 的响应是 1.16MB，
 * 其中 730KB 是 site-pack 的完整 manifest —— 而列表页、卡片、安装弹窗
 * 都不读它（安装由服务端按 slug 读库，详情页走 `/api/plugins/:slug`）。
 * 现在默认精简：site-pack 不带 manifest，其余类型保持原样；
 * 需要完整清单的工具场景（Raycast 扩展的「复制 JSON」）显式带 `?manifest=1`。
 *
 * 这个测试锁的是三条：
 *  1. 默认：site-pack 无 manifest，但 summary 仍在（卡片计数依赖它）
 *  2. 默认：theme 等小清单类型不受影响（客户端安装要读 payload.tokens）
 *  3. `?manifest=1`：完整清单回来（否则工具场景静默拿到 undefined）
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateAndCleanPluginManifest } from "@navhub/core";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

function sitePack(name: string) {
  const raw = {
    manifestVersion: 1,
    kind: "site-pack",
    name,
    version: "1.0.0",
    description: "测试网址包",
    tags: ["测试"],
    payload: {
      categories: [{ title: "测试类目" }],
      sites: Array.from({ length: 12 }, (_, i) => ({
        url: `https://example-${i}.test/`,
        title: `站点 ${i}`,
        category: "测试类目",
      })),
    },
  } as const;
  const validated = validateAndCleanPluginManifest(raw as never);
  if (!validated.ok) throw new Error("清单不合法：" + validated.errors.join("; "));
  return validated.manifest;
}

function themePack(name: string) {
  const raw = {
    manifestVersion: 1,
    kind: "theme",
    name,
    version: "1.0.0",
    description: "测试主题",
    tags: ["测试"],
    payload: { accent: "violet", tokens: { "--primary": "262 83% 58%", "--primary-foreground": "0 0% 100%" } },
  } as const;
  const validated = validateAndCleanPluginManifest(raw as never);
  if (!validated.ok) throw new Error("清单不合法：" + validated.errors.join("; "));
  return validated.manifest;
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-plugin-payload-"));
  ctx = await createContext(loadConfig({ sqlitePath: join(dir, "payload.db"), embedding: { enabled: false } } as never));
  await ctx.repo.createPlugin(
    { manifest: sitePack("载荷测试网址包"), slug: "payload-site-pack", status: "published", source: "seed", author: "测试" },
    { actor: "test", actorKind: "system" },
  );
  await ctx.repo.createPlugin(
    { manifest: themePack("载荷测试主题"), slug: "payload-theme", status: "published", source: "seed", author: "测试" },
    { actor: "test", actorKind: "system" },
  );
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await ctx?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("GET /api/plugins 载荷契约", () => {
  it("默认：site-pack 不带 manifest，但 summary 保留", async () => {
    const res = await app.inject({ method: "GET", url: "/api/plugins?limit=50" });
    expect(res.statusCode).toBe(200);
    const items = res.json().items as Array<Record<string, any>>;
    const pack = items.find((i) => i.slug === "payload-site-pack");
    expect(pack).toBeTruthy();
    expect(pack!.manifest).toBeUndefined();
    expect(pack!.reviewNote).toBeUndefined();
    expect(pack!.pendingManifest).toBeUndefined();
    expect(pack!.summary.siteCount).toBe(12);
    expect(pack!.summary.categoryCount).toBe(1);
  });

  it("?slim=1&facets=1：theme 也剥离 manifest 并返回动态类型/标签分面", async () => {
    const res = await app.inject({ method: "GET", url: "/api/plugins?limit=50&slim=1&facets=1" });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      items: Array<Record<string, any>>;
      facets?: { totalPublished: number; byKind: Record<string, number>; topTags: Array<{ tag: string; count: number }> };
    };
    const theme = body.items.find((i) => i.slug === "payload-theme");
    expect(theme!.manifest).toBeUndefined();
    expect(body.facets).toBeTruthy();
    expect(body.facets!.totalPublished).toBeGreaterThanOrEqual(2);
    expect(body.facets!.topTags.some((t) => t.tag === "测试")).toBe(true);
  });

  it("默认：theme 的清单保留（客户端激活主题要读 payload.tokens）", async () => {
    const res = await app.inject({ method: "GET", url: "/api/plugins?limit=50" });
    const items = res.json().items as Array<Record<string, any>>;
    const theme = items.find((i) => i.slug === "payload-theme");
    expect(theme!.manifest).toBeTruthy();
    expect(theme!.manifest.kind).toBe("theme");
  });

  it("?manifest=1：site-pack 的完整清单回来", async () => {
    const res = await app.inject({ method: "GET", url: "/api/plugins?limit=50&manifest=1" });
    const items = res.json().items as Array<Record<string, any>>;
    const pack = items.find((i) => i.slug === "payload-site-pack");
    expect(pack!.manifest).toBeTruthy();
    expect(pack!.manifest.payload.sites).toHaveLength(12);
  });
});

/**
 * 列表的安装态标注（与详情页同口径）。
 *
 * 背景：列表以前从不带身份、也不标注 installed，卡片装完重取也拿不到已装态，
 * 按钮永远翻不过来（卡片本地态同步 effect 只能接住父级给的数据，给不到就白搭）。
 * 现在带 x-navhub-anon-id 时逐条标注；无身份/他人身份一律 false，不串台。
 */
describe("GET /api/plugins 安装态标注", () => {
  const OWNER = "anon-list-installed-a";
  const OTHER = "anon-list-installed-b";

  beforeAll(async () => {
    await ctx.repo.installPlugin("payload-theme", OWNER);
    await ctx.repo.starPlugin("payload-theme", OWNER);
  });

  it("带安装者身份：装过的 installed=true + 版本，未装的 false", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/plugins?limit=50",
      headers: { "x-navhub-anon-id": OWNER },
    });
    expect(res.statusCode).toBe(200);
    const items = res.json().items as Array<Record<string, any>>;
    const theme = items.find((i) => i.slug === "payload-theme");
    expect(theme!.installed).toBe(true);
    expect(theme!.installedVersion).toBe("1.0.0");
    expect(theme!.starred).toBe(true);
    const pack = items.find((i) => i.slug === "payload-site-pack");
    expect(pack!.installed).toBe(false);
    expect(pack!.installedVersion).toBeNull();
    expect(pack!.starred).toBe(false);
  });

  it("不带身份：全部 false，不谎称已装", async () => {
    const res = await app.inject({ method: "GET", url: "/api/plugins?limit=50" });
    const items = res.json().items as Array<Record<string, any>>;
    for (const item of items) {
      expect(item.installed).toBe(false);
      expect(item.installedVersion).toBeNull();
      expect(item.starred).toBe(false);
    }
  });

  it("他人身份：看不到安装者的已装态", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/plugins?limit=50",
      headers: { "x-navhub-anon-id": OTHER },
    });
    const items = res.json().items as Array<Record<string, any>>;
    const theme = items.find((i) => i.slug === "payload-theme");
    expect(theme!.installed).toBe(false);
    expect(theme!.installedVersion).toBeNull();
    expect(theme!.starred).toBe(false);
  });

  it("带身份的响应声明 Vary 身份头，不进共享缓存", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/plugins?limit=50",
      headers: { "x-navhub-anon-id": OWNER },
    });
    expect(String(res.headers["cache-control"] ?? "")).toContain("private");
    expect(String(res.headers["vary"] ?? "")).toContain("x-navhub-anon-id");
  });
});

/**
 * 搜索是「输入即请求」的高频路径：limit=5 时若每条都带完整 site-pack 清单，
 * 一次按键就是数百 KB。搜索面板/相似区/MCP 都只读 summary，因此同样裁剪。
 */
describe("GET /api/plugins/search 载荷契约", () => {
  it("site-pack 不带 manifest，theme 保留，summary 都还在", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/plugins/search?q=" + encodeURIComponent("载荷测试") + "&limit=10",
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { items: Array<Record<string, any>>; mode: string };
    expect(body.mode).toBe("keyword");

    const pack = body.items.find((i) => i.slug === "payload-site-pack");
    expect(pack).toBeTruthy();
    expect(pack!.manifest).toBeUndefined();
    expect(pack!.summary.siteCount).toBe(12);

    const theme = body.items.find((i) => i.slug === "payload-theme");
    expect(theme!.manifest).toBeTruthy();
    expect(theme!.manifest.kind).toBe("theme");
  });
});
