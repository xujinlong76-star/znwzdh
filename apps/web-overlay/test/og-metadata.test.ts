import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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
  // 2026-12-28 维护轮：/brief/[date] 补分享卡接入工厂，登记防漂移。
  "brief/[date]/page.tsx",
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
  // 2026-12-23 fixall：/changelog 新页已接入 pageShareMetadata，登记防漂移。
  "changelog/page.tsx",
  // 2026-12-28 维护轮：en/page.tsx 早已接入工厂却未登记，自动发现断言在 main 必红，补登记。
  "en/page.tsx",
];

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else if (/\.(?:ts|tsx)$/.test(entry.name)) out.push(p);
  }
  return out;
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

  it("helper 始终带 type/siteName/locale/images，并输出大图卡 twitter", () => {
    const src = overlayFile("src/lib/seo/metadata.ts");
    expect(src).toContain("type: 'website'");
    expect(src).toContain("siteName,");
    expect(src).toContain("locale: 'zh_CN'");
    expect(src).toContain("images: [");
    expect(src).toContain("card: 'summary_large_image'");
    expect(src).toContain("/og-default.png");
  });

  it("已迁移页面全部走 pageShareMetadata，不再裸写 openGraph 对象", () => {
    for (const rel of MIGRATED) {
      const src = overlayFile("src/app/" + rel);
      expect(src, rel + " 未接入 pageShareMetadata").toContain("pageShareMetadata({");
      expect(src, rel + " 仍有裸 openGraph 字面量").not.toMatch(/^\s*openGraph:\s*\{/m);
    }
  });

  it("MIGRATED 清单覆盖全部 pageShareMetadata 使用者，不许再漂移", () => {
    const appDir = resolve(OVERLAY, "src/app");
    const users = walk(appDir)
      .filter((f) => readFileSync(f, "utf8").includes("pageShareMetadata({"))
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
      const src = readFileSync(file, "utf8");
      for (const m of src.matchAll(/pageShareMetadata\(\{([\s\S]*?)\}\)/g)) {
        const args = m[1];
        if (!/\btitle\b/.test(args) || !/\bdescription\b/.test(args)) {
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
      const src = overlayFile("src/app/" + rel);
      expect(src, rel + " 未接入 pageShareMetadata").toContain("pageShareMetadata({");
      expect(src, rel + " og:url 未自指 " + url).toMatch(
        new RegExp("pageShareMetadata\\(\\{ url: ['\"]" + url + "['\"]"),
      );
      expect(src, rel + " 不应裸写 openGraph 对象").not.toMatch(/^\s*openGraph:\s*\{/m);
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
