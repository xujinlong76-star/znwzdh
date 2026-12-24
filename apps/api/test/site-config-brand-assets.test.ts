/**
 * 站点头部 Logo 死路径修复守卫（58q8 巡检 ④，中枢读侧）。
 *
 * 已落库的旧站点配置里可能存着上游死路径 /assets/images/alogo.webp
 * （从未进过仓库），默认值修复（Phase 2 批 E）救不了存量配置。
 * readSiteConfig 读出时把已知死路径映射到真实资产
 * /icons/icon-192.png；上传资产与外链原样保留。
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { readSiteConfig, repairDeadBrandAssets, writeSiteConfig } from "../src/storage.ts";

const dir = mkdtempSync(join(tmpdir(), "navhub-brand-assets-"));
let ctx: AppContext;

beforeAll(async () => {
  ctx = await createContext(
    loadConfig({
      mode: "lite" as const,
      embedding: { model: "m", endpoint: "https://hf-mirror.com", dtype: "q8" as const, cacheDir: join(dir, "models"), dim: 512, enabled: false },
      sqlitePath: join(dir, "brand.db"),
      corsOrigins: ["*"],
    }),
  );
});

afterAll(async () => {
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("repairDeadBrandAssets", () => {
  it("logo/favicon 死路径 → /icons/icon-192.png，其余字段不动", () => {
    const out = repairDeadBrandAssets({
      basic: { title: "测试站" },
      appearance: { logo: "/assets/images/alogo.webp", favicon: "/assets/images/favicon.webp", theme: "dark" },
    });
    expect((out.appearance as any).logo).toBe("/icons/icon-192.png");
    expect((out.appearance as any).favicon).toBe("/icons/icon-192.png");
    expect((out.appearance as any).theme).toBe("dark");
    expect((out.basic as any).title).toBe("测试站");
  });

  it("上传资产与外链原样保留；无 appearance 段不抛错", () => {
    const out = repairDeadBrandAssets({
      appearance: { logo: "/api/site/asset/logo-0123456789.png", favicon: "https://cdn.example.com/f.png" },
    });
    expect((out.appearance as any).logo).toBe("/api/site/asset/logo-0123456789.png");
    expect((out.appearance as any).favicon).toBe("https://cdn.example.com/f.png");
    expect(repairDeadBrandAssets({})).toEqual({});
  });
});

describe("readSiteConfig：存量旧配置读出即修复", () => {
  it("库里存着死路径时读出真实资产", async () => {
    await writeSiteConfig(ctx, {
      basic: { title: "旧站" },
      appearance: { logo: "/assets/images/alogo.webp", favicon: "/assets/images/favicon.webp", theme: "system" },
      navigation: { linkTarget: "_blank" },
    });
    const out = await readSiteConfig(ctx);
    expect((out.appearance as any).logo).toBe("/icons/icon-192.png");
    expect((out.appearance as any).favicon).toBe("/icons/icon-192.png");
  });
});
