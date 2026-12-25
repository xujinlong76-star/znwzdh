import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 品牌名收敛 + 缺 origin 时不输出分享图（2026-10-22）。
 *
 * 两件实测出来的事：
 * 1. **品牌漂移不是数据问题，是取数可达性问题**。`site.json` 的 `basic.title`
 *    有两条来源：中枢（后台可配）与 vendor 落下来的上游基线（值是上游品牌
 *    `NavSphere导航`）。同一套 title 模板因此在一轮全量审计里产出
 *    263 页「- NavHub 导航」与 288 页「- NavSphere导航」，`og:site_name` 一起漂。
 *    上游基线文件不在 git 里，改数据改不动，只能在代码里收敛。
 * 2. **缺 `NAVHUB_SITE_URL` 时 Next 用 `http://localhost:3000` 兜底 metadataBase**，
 *    于是 og:image 被绝对化成别人机器上的地址。带 `revalidate` 的页一个周期自愈，
 *    `revalidate=false` 的静态页是永久快照（实测 `/algorithms` 三连 HIT）。
 *    所以缺 origin 时宁可不输出图，也不要一个指向本机的图。
 */

vi.mock('next/cache', () => ({
  // Cache Components 的 cacheLife/cacheTag 只在 Next 运行时可用；vitest 直调
  // generateMetadata/服务端函数时无该运行时，桩为无操作（缓存分档不属本测试口径）
  cacheLife: () => {},
  cacheTag: () => {},
  revalidateTag: () => {},
  revalidatePath: () => {},
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
}))
vi.mock("@/lib/github", () => ({
  // 不给真实实现：测试环境默认 STORAGE_ADAPTER=http，真读一次会打 :8787，
  // 中枢在不在会让 siteName 的取值随环境漂移。
  // getFileContentWithStatus 是 site-config-source 的读口（带标签的缓存读），
  // 两个出口必须返回同一份假数据，否则品牌断言走的是另一条链路。
  getFileContent: vi.fn(async () => ({ basic: { title: "NavSphere导航" } })),
  getFileContentWithStatus: vi.fn(async () => ({
    data: { basic: { title: "NavSphere导航" } },
    degraded: false,
  })),
}));

const { FALLBACK_BRAND, loadNowMs, normalizeBrandName, pageShareMetadata } = await import("../src/lib/seo/metadata");

const HERE = dirname(fileURLToPath(import.meta.url));
const OVERLAY = resolve(HERE, "..");

function overlayFile(rel: string): string {
  const p = resolve(OVERLAY, rel);
  if (!existsSync(p)) throw new Error("找不到 overlay 文件：" + p);
  return readFileSync(p, "utf8");
}

const ORIGINAL_SITE_URL = process.env.NAVHUB_SITE_URL;

afterEach(() => {
  if (ORIGINAL_SITE_URL === undefined) delete process.env.NAVHUB_SITE_URL;
  else process.env.NAVHUB_SITE_URL = ORIGINAL_SITE_URL;
});

describe("品牌名收敛", () => {
  it("上游品牌与空值一律回落到统一口径", () => {
    expect(FALLBACK_BRAND).toBe("58q8");
    expect(normalizeBrandName("NavSphere导航")).toBe(FALLBACK_BRAND);
    expect(normalizeBrandName(" NavSphere 导航 ")).toBe(FALLBACK_BRAND);
    expect(normalizeBrandName("navsphere")).toBe(FALLBACK_BRAND);
    expect(normalizeBrandName("")).toBe(FALLBACK_BRAND);
    expect(normalizeBrandName(undefined)).toBe(FALLBACK_BRAND);
    expect(normalizeBrandName(null)).toBe(FALLBACK_BRAND);
  });

  it("后台真配的品牌名原样透出（收敛只针对漂移，不是覆盖人工配置）", () => {
    expect(normalizeBrandName("示例导航")).toBe("示例导航");
    expect(normalizeBrandName(" 示例导航 ")).toBe("示例导航");
  });

  it("取数结果为上游品牌时，工厂给出的 siteName 也是收敛后的值", async () => {
    process.env.NAVHUB_SITE_URL = "https://nav.example";
    const md = await pageShareMetadata({ url: "https://nav.example/sites", title: "站点目录", description: "描述" });
    expect(md.openGraph.siteName).toBe(FALLBACK_BRAND);
  });
});

describe("缺 NAVHUB_SITE_URL 时不输出分享图", () => {
  it("没有 origin：og/twitter 都不带 images，但四个根字段仍在", async () => {
    delete process.env.NAVHUB_SITE_URL;
    const md = await pageShareMetadata({ url: "/sites", title: "站点目录", description: "描述" });
    expect(md.openGraph.images).toBeUndefined();
    expect(md.twitter.images).toBeUndefined();
    // 整体替换语义的防线仍在：type/siteName/locale 不能因为「没图」一起消失
    expect(md.openGraph.type).toBe("website");
    expect(md.openGraph.locale).toBe("zh_CN");
    expect(md.openGraph.siteName).toBeTruthy();
    expect(md.twitter.card).toBe("summary_large_image");
  });

  it("配了 origin：出图，且逐页动态图 URL 优先于默认图", async () => {
    process.env.NAVHUB_SITE_URL = "https://nav.example";
    const withDefault = await pageShareMetadata({ url: "/sites", title: "站点目录", description: "描述" });
    expect(withDefault.openGraph.images?.[0]?.url).toBe("/og-default.png");
    expect(withDefault.twitter.images?.[0]?.url).toBe("/og-default.png");

    const withDynamic = await pageShareMetadata({
      url: "/site/abc",
      title: "某站点",
      description: "描述",
      imageUrl: "/site/abc/opengraph-image",
      imageAlt: "某站点 分享图",
    });
    expect(withDynamic.openGraph.images?.[0]?.url).toBe("/site/abc/opengraph-image");
    expect(withDynamic.openGraph.images?.[0]?.alt).toBe("某站点 分享图");
    expect(withDynamic.twitter.images?.[0]?.url).toBe("/site/abc/opengraph-image");
  });

  it("非法 origin（带路径/查询）不算有配置——避免拼出错误绝对地址", async () => {
    process.env.NAVHUB_SITE_URL = "https://nav.example/app?x=1";
    const md = await pageShareMetadata({ url: "/sites", title: "站点目录", description: "描述" });
    expect(md.openGraph.images).toBeUndefined();
  });
});

describe("源码钉子", () => {

  it("根布局与工厂都按 origin 门控图片，不无条件输出", () => {
    expect(overlayFile("src/lib/seo/metadata.ts")).toContain("configuredSiteOrigin() ? image : null");
    expect(overlayFile("src/app/layout.tsx")).toMatch(/\.\.\.\(origin \? \{ images:/);
  });
});


describe("noindex 页分享卡 og:url 守卫（#844）", () => {
  // 六页此前只有 title/description/robots，根 layout OG 无 url，
  // 分享卡缺 og:url（靠继承凑齐、静默漂移）。口径照 #909：
  // 经 pageShareMetadata 自指 og:url、robots 仍 noindex,follow、
  // 不新增 canonical（/search 原有 canonical /search 保留）。
  const PAGES: Array<[string, string]> = [
    ["src/app/search/page.tsx", "/search"],
    ["src/app/pack/layout.tsx", "/pack"],
    ["src/app/ask/page.tsx", "/ask"],
    ["src/app/custom/page.tsx", "/custom"],
    ["src/app/offline/page.tsx", "/offline"],
    ["src/app/import/page.tsx", "/import"],
  ];

  it("六页都经工厂补分享卡且 og:url 自指本页", () => {
    for (const [rel, url] of PAGES) {
      const src = overlayFile(rel);
      expect(src, rel + " 未接入 pageShareMetadata").toContain("pageShareMetadata({");
      expect(src, rel + " og:url 未自指 " + url).toMatch(
        new RegExp("pageShareMetadata\\(\\{\\s*url:\\s*['\"]" + url + "['\"]"),
      );
      expect(src, rel + " 不应裸写 openGraph 对象").not.toMatch(/^\s*openGraph:\s*\{/m);
    }
  });

  it("六页 robots 仍为 noindex,follow", () => {
    for (const [rel] of PAGES) {
      expect(overlayFile(rel), rel + " robots 口径漂移").toContain(
        "robots: { index: false, follow: true }",
      );
    }
  });

  it("除 /search 原有 canonical 外不新增 canonical", () => {
    for (const [rel, url] of PAGES) {
      const src = overlayFile(rel);
      if (url === "/search") {
        expect(src).toContain("alternates: { canonical: '/search' }");
      } else {
        expect(src, rel + " noindex 页不应写 alternates/canonical").not.toContain("alternates:");
      }
    }
  });
});

// mock 卫生（D2）：清除本文件的模块 mock 缓存，避免驻留同 worker 的后续文件
afterAll(() => {
  vi.resetModules();
});

describe("loadNowMs（#901 日期守卫时钟注入）", () => {
  it("返回当前时刻毫秒，供 site-dates 未来守卫注入（不直读渲染时钟）", async () => {
    const before = Date.now();
    const now = await loadNowMs();
    const after = Date.now();
    expect(now).toBeGreaterThanOrEqual(before);
    expect(now).toBeLessThanOrEqual(after);
  });
});
