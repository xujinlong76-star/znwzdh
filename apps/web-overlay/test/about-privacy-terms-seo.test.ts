import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * about / privacy / terms 三页 SEO 元数据守卫（2026-12-18）。
 *
 * 背景：三页在 sitemap 静态清单里（lib/seo/sitemap-entries.ts STATIC_PATHS），
 * 但只有 title/description；无自指 canonical、无 og:url（生产实测 0/0），
 * 与 scripts/seo-audit.mjs 的「每页 canonical 齐全、canonical 与 og:url 同源同路径」不符。
 * 修复：三页照 /submit 的写法改为 generateMetadata + pageShareMetadata。
 *
 * 本测试走真实 pageShareMetadata 工厂（只桩 next/cache 与 @/lib/github 读口），
 * 断三页各自的 canonical 与 og:url 路径一致、均指向本页且只写相对路径。
 */

vi.mock("next/cache", () => ({
  cacheLife: () => {},
  cacheTag: () => {},
  revalidateTag: () => {},
  revalidatePath: () => {},
}));

vi.mock("@/lib/github", () => ({
  getFileContent: vi.fn(async () => ({ basic: { title: "58q8导航" } })),
  getFileContentWithStatus: vi.fn(async () => ({
    data: { basic: { title: "58q8导航" } },
    degraded: false,
  })),
}));

const PAGES = [
  { path: "/about", title: "关于", load: () => import("../src/app/about/page") },
  { path: "/privacy", title: "隐私政策", load: () => import("../src/app/privacy/page") },
  { path: "/terms", title: "服务条款", load: () => import("../src/app/terms/page") },
] as const;

const ORIGIN = "https://www.58q8.com";

// Next 的 Metadata 类型里 images 是 `T | T[]`、twitter 是联合类型，
// 直接取 .length / .card 在 tsc 下会报错。这里仅把断言用的视图转宽松结构，
// 断言的仍是工厂真实产出的字段值（不改被测行为）。
type LooseMetadata = {
  title?: unknown;
  description?: unknown;
  alternates?: { canonical?: unknown };
  openGraph?: Record<string, unknown>;
  twitter?: Record<string, unknown>;
};
function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value === undefined ? [] : [value];
}

let originalOrigin: string | undefined;

beforeAll(() => {
  originalOrigin = process.env.NAVHUB_SITE_URL;
  process.env.NAVHUB_SITE_URL = ORIGIN;
});

afterAll(() => {
  if (originalOrigin === undefined) delete process.env.NAVHUB_SITE_URL;
  else process.env.NAVHUB_SITE_URL = originalOrigin;
  // mock 卫生：跨模块 vi.mock 的文件在 isolate:false 下会污染同 worker 后续文件
  vi.resetModules();
});

describe("about / privacy / terms 三页 SEO 元数据", () => {
  it.each(PAGES)("$path 导出 generateMetadata 且真实调用 pageShareMetadata", async ({ load }) => {
    const mod = await load();
    expect(typeof mod.generateMetadata).toBe("function");
    // 不再保留静态 metadata 导出（静态对象无法等 pageShareMetadata）
    expect("metadata" in mod).toBe(false);
    const md = await mod.generateMetadata();
    expect(md.title).toBeTruthy();
    expect(typeof md.description).toBe("string");
    expect((md.description as string).length).toBeGreaterThan(0);
  });

  it.each(PAGES)("$path 的 canonical 与 og:url 同路径、自指、相对路径", async ({ path, load }) => {
    const mod = await load();
    const md = await mod.generateMetadata();
    const canonical = md.alternates?.canonical;
    const ogUrl = md.openGraph?.url;
    expect(canonical).toBe(path);
    expect(ogUrl).toBe(path);
    // 同路径：以 origin 解析后 pathname 相等
    expect(new URL(String(canonical), ORIGIN).pathname).toBe(new URL(String(ogUrl), ORIGIN).pathname);
    // 不允许硬编码域名（origin 交给 metadataBase）
    expect(String(canonical)).not.toMatch(/^https?:\/\//);
    expect(String(ogUrl)).not.toMatch(/^https?:\/\//);
  });

  it.each(PAGES)("$path 的分享卡字段齐全（siteName/locale/type/twitter card）", async ({ load }) => {
    const mod = await load();
    const md = await mod.generateMetadata();
    const loose = md as LooseMetadata;
    expect(loose.openGraph).toMatchObject({
      type: "website",
      locale: "zh_CN",
      siteName: "58q8导航",
    });
    expect(loose.openGraph?.title).toBeTruthy();
    expect(loose.openGraph?.description).toBeTruthy();
    expect(asArray(loose.openGraph?.images).length).toBeGreaterThan(0);
    expect(loose.twitter?.card).toBe("summary_large_image");
    expect(loose.twitter?.title).toBeTruthy();
    expect(loose.twitter?.description).toBeTruthy();
    expect(asArray(loose.twitter?.images).length).toBeGreaterThan(0);
  });

  it("/privacy description 不宣称收藏加密（分享卡与正文同口径）", async () => {
    const mod = await import("../src/app/privacy/page");
    const md = await mod.generateMetadata();
    expect(md.description).toContain("收藏同步");
    expect(md.description).not.toContain("收藏加密");
  });
});
