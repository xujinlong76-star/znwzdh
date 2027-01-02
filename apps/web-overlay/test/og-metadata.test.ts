import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { pageShareMetadata } from "../src/lib/seo/metadata";

// 只隔离 Next 缓存上下文和配置 I/O；品牌规整、origin 判定和分享卡工厂走真实实现。
vi.mock("next/cache", () => ({ cacheLife: vi.fn(), cacheTag: vi.fn() }));
vi.mock("@/lib/github", () => ({ getFileContent: async () => ({ basic: { title: "分享测试站" } }) }));
vi.mock("@/lib/site-config-source", () => ({ readSiteSettings: async () => ({ basic: {} }) }));
afterEach(() => vi.unstubAllEnvs());
afterAll(() => vi.resetModules());

/**
 * G1：分享卡元信息统一（2026-10-22）。
 *
 * 根因：Next 对 openGraph 是整体替换不是深合并——页面级 `openGraph: { url }`
 * 会把根布局的 type/siteName/locale/images 整体顶掉，9 个主要模板 0 个
 * og:image。修复：页面级一律经 pageShareMetadata()，默认图必须真实存在。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const OVERLAY = resolve(HERE, "..");

function overlayFile(rel: string): string {
  const p = resolve(OVERLAY, rel);
  if (!existsSync(p)) throw new Error("找不到 overlay 文件：" + p);
  return readFileSync(p, "utf8");
}

const MIGRATED = [
  "page.tsx",
  "en/page.tsx",
  "graph/page.tsx",
  "hot/page.tsx",
  "videos/page.tsx",
  "videos/player/page.tsx",
  "category/page.tsx",
  "category/[slug]/page.tsx",
  "category/[slug]/p/[n]/page.tsx",
  "collections/layout.tsx",
  "collections/[slug]/page.tsx",
  "marketplace/layout.tsx",
  "marketplace/page.tsx",
  "marketplace/[slug]/page.tsx",
  "marketplace/author/[key]/page.tsx",
  "submit/page.tsx",
  "sites/page.tsx",
  "sites/p/[n]/page.tsx",
  "site/[id]/page.tsx",
  "tags/page.tsx",
  "tags/[slug]/page.tsx",
  "drama/page.tsx",
  "weather/page.tsx",
  // fixall 2026-12-22 10:17：/compare 分享卡补 og:url（noindex 页漏网，#844）
  "compare/layout.tsx",
  // 2026-12-22 fixall 补齐：以下 16 个文件早已接入 pageShareMetadata，
  // 却不在守卫清单内（about/brief/privacy/terms 还是 sitemap 静态页），
  // 裸写 openGraph 回潮时守卫抓不到。清单与实际使用者的差集由下方
  // 自动发现断言锁死，新页面接入未登记即红。
  "about/page.tsx",
  "admin/layout.tsx",
  "brief/page.tsx",
  "marketplace/(catalog)/categories/all/[page]/page.tsx",
  "marketplace/[slug]/preview/page.tsx",
  "marketplace/categories/page.tsx",
  "privacy/page.tsx",
  "pub/[slug]/page.tsx",
  "pub/compare/[slug]/page.tsx",
  "scenes/page.tsx",
  "scenes/[id]/page.tsx",
  "similar/page.tsx",
  "similar/[domain]/page.tsx",
  "terms/page.tsx",
  "videos/v/[id]/page.tsx",
  // 2026-12-23 fixall：清仓合并后 35 个文件已接入 pageShareMetadata
  // 却未登记（CI og-metadata 断言点名），补齐登记防裸 openGraph 回潮。
  "ask/page.tsx",
  "auth/forgot-password/layout.tsx",
  "auth/reset-password/layout.tsx",
  "auth/signin/layout.tsx",
  "auth/signup/layout.tsx",
  "auth/verify-email/layout.tsx",
  "cn-direct/page.tsx",
  "collections/page.tsx",
  "custom/page.tsx",
  "favorites/layout.tsx",
  "favorites/shelved/layout.tsx",
  "favorites/stale/layout.tsx",
  "favorites/trash/layout.tsx",
  "import/page.tsx",
  "marketplace/import/layout.tsx",
  "marketplace/installed/layout.tsx",
  "marketplace/mine/layout.tsx",
  "marketplace/publish/layout.tsx",
  "me/account/page.tsx",
  "me/annotations/layout.tsx",
  "me/data/layout.tsx",
  "me/feedback/page.tsx",
  "me/history/layout.tsx",
  "me/layout.tsx",
  "me/notifications/layout.tsx",
  "me/plugins/page.tsx",
  "me/settings/page.tsx",
  "me/sites/page.tsx",
  "me/vault/layout.tsx",
  "me/wanted/page.tsx",
  "me/watchlist/layout.tsx",
  "me/workspaces/layout.tsx",
  "offline/page.tsx",
  "pack/layout.tsx",
  "search/page.tsx",
  "changelog/page.tsx",
];

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else if (/\.(?:ts|tsx)$/.test(entry.name)) out.push(p);
  }
  return out;
}

function propertyName(p: ts.ObjectLiteralElementLike) {
  return p.name && (ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name)) ? p.name.text : undefined;
}

function literalField(input: ts.Expression | undefined, key: string) {
  if (!input || !ts.isObjectLiteralExpression(input)) return;
  const field = input.properties.find((p) => propertyName(p) === key);
  if (field && ts.isPropertyAssignment(field) && ts.isStringLiteralLike(field.initializer)) return field.initializer.text;
}

// 只看语法节点：注释、文案、类型声明都不是调用或裸对象，换行不影响判定。
function inspectMetadata(file: string) {
  const src = readFileSync(file, "utf8");
  const calls: ts.CallExpression[] = [];
  const openGraphs: ts.ObjectLiteralExpression[] = [];
  if (src.includes("pageShareMetadata") || src.includes("openGraph")) {
    const tree = ts.createSourceFile(file, src, ts.ScriptTarget.Latest);
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "pageShareMetadata") {
        calls.push(node);
      }
      if (ts.isPropertyAssignment(node) && propertyName(node) === "openGraph" && ts.isObjectLiteralExpression(node.initializer)) {
        openGraphs.push(node.initializer);
      }
      ts.forEachChild(node, visit);
    }
    visit(tree);
  }
  return { calls, openGraphs };
}

describe("分享元信息（G1）", () => {
  it("默认分享图真实存在，PNG 头宽高为 1200×630", () => {
    const p = resolve(OVERLAY, "public/og-default.png");
    expect(existsSync(p), "public/og-default.png 缺失会让 og:image 404").toBe(true);
    const buf = readFileSync(p);
    expect(buf.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(buf.readUInt32BE(16)).toBe(1200);
    expect(buf.readUInt32BE(20)).toBe(630);
  });

  it("工厂返回的 openGraph 显式接入 locale，英文页传 en_US", () => {
    const helper = inspectMetadata(resolve(OVERLAY, "src/lib/seo/metadata.ts"));
    expect(helper.openGraphs).toHaveLength(1);
    expect(helper.openGraphs[0].properties.map(propertyName)).toEqual(expect.arrayContaining(["type", "siteName", "locale", "url"]));
    const en = inspectMetadata(resolve(OVERLAY, "src/app/en/page.tsx"));
    expect(en.calls.map((call) => literalField(call.arguments[0], "locale"))).toEqual(["en_US"]);
  });

  it.each([
    [{ url: "/" }, "zh_CN"],
    [{ url: "/en", locale: "en_US" }, "en_US"],
  ] as const)("配置 origin 时工厂输出完整的分享卡：%j → %s", async (input, locale) => {
    vi.stubEnv("NAVHUB_SITE_URL", "https://share.example.com");
    const copy = { title: "示例标题", description: "示例描述" };
    const { openGraph, twitter } = await pageShareMetadata({ ...input, ...copy });
    const image = { url: "/og-default.png", alt: "分享测试站" };
    expect(openGraph).toMatchObject({
      ...copy, type: "website", siteName: "分享测试站", locale, url: input.url,
      images: [{ ...image, width: 1200, height: 630 }],
    });
    expect(twitter).toMatchObject({ ...copy, card: "summary_large_image", images: [image] });
  });

  it("未配置 origin 时两种分享卡都省略图片，避免生成指向本机的地址", async () => {
    vi.stubEnv("NAVHUB_SITE_URL", undefined);
    const { openGraph, twitter } = await pageShareMetadata({ url: "/" });
    expect(openGraph).not.toHaveProperty("images");
    expect(twitter).not.toHaveProperty("images");
  });

  it("已迁移页面全部走 pageShareMetadata，不再裸写 openGraph 对象", () => {
    for (const rel of MIGRATED) {
      const { calls, openGraphs } = inspectMetadata(resolve(OVERLAY, "src/app", rel));
      expect.soft(openGraphs.length, rel + " 仍有裸 openGraph 字面量").toBe(0);
      expect.soft(calls.length, rel + " 未接入 pageShareMetadata").toBeGreaterThan(0);
    }
  });

  it("MIGRATED 清单覆盖全部 pageShareMetadata 使用者，不许再漂移", () => {
    const appDir = resolve(OVERLAY, "src/app");
    const users = walk(appDir)
      .filter((f) => inspectMetadata(f).calls.length > 0)
      .map((f) => f.slice(appDir.length + 1).split("\\").join("/"))
      .sort();
    const missing = users.filter((u) => !MIGRATED.includes(u));
    expect(
      missing,
      "这些文件已接入 pageShareMetadata 但未登记进 MIGRATED 守卫清单：" +
        missing.join(", "),
    ).toEqual([]);
    const stale = MIGRATED.filter((m) => !users.includes(m));
    expect(
      stale,
      "MIGRATED 清单里有已不再使用 pageShareMetadata 的过期条目：" +
        stale.join(", "),
    ).toEqual([]);
  });

  it("根布局默认 OG 是 1200×630 大图卡，Twitter 升级为 summary_large_image", () => {
    const src = overlayFile("src/app/layout.tsx");
    expect(src).toContain("DEFAULT_OG_IMAGE");
    expect(src).toContain("card: 'summary_large_image'");
    // 512 方图只能进 summary 小卡，且 <meta name="twitter:card"> 不能退回 summary
    expect(src).not.toContain("/icons/icon-512.png");
    expect(src).not.toMatch(/card:\s*'summary'/);
  });

  it("所有 pageShareMetadata 调用都显式传 title/description，og:title 不落空", () => {
    const files = walk(resolve(OVERLAY, "src"));
    const offenders: string[] = [];
    for (const file of files) {
      for (const call of inspectMetadata(file).calls) {
        const input = call.arguments[0];
        const keys = input && ts.isObjectLiteralExpression(input) ? input.properties.map(propertyName) : [];
        if (!keys.includes("title") || !keys.includes("description")) {
          offenders.push(file.replace(OVERLAY, ""));
        }
      }
    }
    expect(offenders, "这些调用缺 title/description：" + offenders.join(", ")).toEqual([]);
  });
});

describe("favorites 四页分享卡 og:url 守卫（#844）", () => {
  // 四页此前只有 title/description/robots，根 layout OG 无 url，分享卡
  // 缺 og:url，与 #909/#914/#916 同病。口径一致：经 pageShareMetadata
  // 自指 og:url、robots 仍 noindex,follow、不新增 canonical；文案静态
  // 通用、零回显用户收藏（工具名/数量/用户名不得进分享卡）。
  const PAGES: Array<[string, string]> = [
    ["favorites/layout.tsx", "/favorites"],
    ["favorites/shelved/layout.tsx", "/favorites/shelved"],
    ["favorites/stale/layout.tsx", "/favorites/stale"],
    ["favorites/trash/layout.tsx", "/favorites/trash"],
  ];

  it("四页都经工厂补分享卡且 og:url 自指本页", () => {
    for (const [rel, url] of PAGES) {
      const { calls, openGraphs } = inspectMetadata(resolve(OVERLAY, "src/app", rel));
      expect(calls.map((call) => literalField(call.arguments[0], "url")), rel + " og:url 未自指 " + url).toEqual([url]);
      expect(openGraphs, rel + " 不应裸写 openGraph 对象").toHaveLength(0);
    }
  });

  it("四页 robots 仍为 noindex,follow 且不新增 canonical", () => {
    for (const [rel] of PAGES) {
      const src = overlayFile("src/app/" + rel);
      expect(src, rel + " robots 口径漂移").toContain(
        "robots: { index: false, follow: true }",
      );
      expect(src, rel + " 不应新增 canonical").not.toMatch(/canonical\s*:/);
    }
  });
});
