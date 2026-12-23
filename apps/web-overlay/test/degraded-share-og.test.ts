import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 降级分支分享卡守卫（fixall 2026-12-22 12:17，#844）。
 *
 * 根布局 openGraph 无 url/title：generateMetadata 的降级/兜底分支若不走
 * pageShareMetadata 工厂，分享出去 og:url 缺失、卡片标题退回站点级。
 * /brief、/scenes、/scenes/[id]、/pub/compare/[slug] 四页正常分支已接入，
 * 降级分支此前漏网（pub/compare 注释明说「降级态分支不在本切片范围」）。
 * 本守卫钉住四页降级分支的工厂调用，防止回退。
 *
 * 除源码断言外，下半部分真实执行四页 generateMetadata 的降级分支
 * （只桩取数层与 next/cache、next/server、next/navigation，分享卡走
 * 真实 pageShareMetadata 工厂）：源码文本断言不执行页面行，patch 覆盖
 * 归零（PR #1254 覆盖率门禁实证），且断言不到 og:url/标题的真实产出。
 */

vi.mock("next/cache", () => ({
  cacheLife: () => {},
  cacheTag: () => {},
  revalidateTag: () => {},
  revalidatePath: () => {},
  io: async () => {},
}));

vi.mock("next/server", () => ({
  connection: async () => {},
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: () => {
    throw new Error("redirect");
  },
  permanentRedirect: () => {
    throw new Error("permanentRedirect");
  },
  useRouter: () => ({ push() {}, replace() {}, refresh() {}, back() {}, prefetch() {} }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({}),
}));

// pageShareMetadata 工厂经 loadBrandName/readSiteSettings 读 @/lib/github，
// 与 about-privacy-terms-seo.test.ts 同口径桩读口、走真实工厂。
vi.mock("@/lib/github", () => ({
  getFileContent: vi.fn(async () => ({ basic: { title: "58q8导航" } })),
  getFileContentWithStatus: vi.fn(async () => ({
    data: { basic: { title: "58q8导航" } },
    degraded: false,
  })),
}));

// 四页降级触发：取数层全部判失败/取不到（其余导出保留真实实现，
// 页面模块的其它 import 不因桩缺失而断）。
vi.mock("@/lib/server/brief", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/server/brief")>()),
  loadBriefTodayCached: vi.fn(async () => null),
}));

vi.mock("@/lib/server/scenes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/server/scenes")>()),
  loadScenes: vi.fn(async () => null),
  loadSceneDetail: vi.fn(async () => ({ status: "failed" as const })),
}));

vi.mock("@/lib/server/hub", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/server/hub")>()),
  hubGetProbe: vi.fn(async () => ({ status: "failed" as const })),
}));

const HERE = dirname(fileURLToPath(import.meta.url));
const OVERLAY = resolve(HERE, "..");

function overlayFile(rel: string): string {
  const p = resolve(OVERLAY, rel);
  if (!existsSync(p)) throw new Error("找不到 overlay 文件：" + p);
  return readFileSync(p, "utf8");
}

const CASES: Array<{ file: string; fallbackSnippet: string }> = [
  {
    file: "src/app/brief/page.tsx",
    // 降级标题现为存档日期模板形态（与本页 title 同源），不再是写死通用题
    fallbackSnippet: "url: '/brief',\n      title: brief ?",
  },
  {
    file: "src/app/scenes/page.tsx",
    fallbackSnippet: "url: CANONICAL,\n        title: INDEX_TITLE,",
  },
  {
    file: "src/app/scenes/[id]/page.tsx",
    fallbackSnippet: "pageShareMetadata({ url: canonical, title, description })",
  },
  {
    file: "src/app/pub/compare/[slug]/page.tsx",
    // 标题/描述抽共享 fallback 对象同源（seo-pub-compare-share 守卫锁
    // 写死通用题只许一处），工厂调用 spread 该对象。
    fallbackSnippet: "pageShareMetadata({ url: canonical, title: fallback.title, description: fallback.description })",
  },
];

describe("降级分支分享卡（og:url 不漏网）", () => {
  it.each(CASES)("$file 降级与正常分支都走 pageShareMetadata", ({ file, fallbackSnippet }) => {
    const src = overlayFile(file);
    const calls = src.match(/pageShareMetadata\(\{/g) ?? [];
    expect(calls.length, file + " 应有降级+正常两次工厂调用").toBeGreaterThanOrEqual(2);
    expect(src, file + " 降级分支工厂调用缺失").toContain(fallbackSnippet);
    expect(src, file + " 仍有裸 openGraph 字面量").not.toMatch(/^\s*openGraph:\s*\{/m);
  });
});

// Next 的 Metadata 类型里 openGraph/twitter 是联合类型，直接取字段在
// tsc 下会报错；这里仅把断言用的视图转宽松结构（同 about 三页守卫）。
type LooseMetadata = {
  title?: unknown;
  description?: unknown;
  alternates?: { canonical?: unknown };
  robots?: { index?: unknown; follow?: unknown };
  openGraph?: Record<string, unknown>;
  twitter?: Record<string, unknown>;
};

let originalOrigin: string | undefined;

beforeAll(() => {
  originalOrigin = process.env.NAVHUB_SITE_URL;
  process.env.NAVHUB_SITE_URL = "https://www.58q8.com";
});

afterAll(() => {
  if (originalOrigin === undefined) delete process.env.NAVHUB_SITE_URL;
  else process.env.NAVHUB_SITE_URL = originalOrigin;
  // mock 卫生：跨模块 vi.mock 的文件在 isolate:false 下会污染同 worker 后续文件
  vi.resetModules();
});

describe("降级分支 generateMetadata 真实产出分享卡", () => {
  it("/brief 取不到简报：og:url/title 与 canonical 同源、noindex", async () => {
    const mod = await import("../src/app/brief/page");
    const md = (await mod.generateMetadata()) as LooseMetadata;
    expect(md.title).toBe("每日简报");
    expect(md.alternates?.canonical).toBe("/brief");
    expect(md.robots).toEqual({ index: false, follow: true });
    expect(md.openGraph?.url).toBe("/brief");
    expect(md.openGraph?.title).toBe("每日简报");
    expect(md.openGraph?.description).toBe(md.description);
    expect(md.twitter?.title).toBe("每日简报");
  });

  it("/scenes 取不到场景：og:url/title 与 canonical 同源、noindex", async () => {
    const mod = await import("../src/app/scenes/page");
    const md = (await mod.generateMetadata()) as LooseMetadata;
    expect(md.alternates?.canonical).toBe("/scenes");
    expect(md.robots).toEqual({ index: false, follow: true });
    expect(md.openGraph?.url).toBe("/scenes");
    expect(md.openGraph?.title).toBe(md.title);
    expect(md.openGraph?.description).toBe(md.description);
    expect(md.twitter?.title).toBe(md.title);
  });

  it("/scenes/[id] 取数失败：og:url 为编码后 canonical、通用题不编造场景名", async () => {
    const mod = await import("../src/app/scenes/[id]/page");
    const md = (await mod.generateMetadata({
      params: Promise.resolve({ id: "ppt 制作" }),
    })) as LooseMetadata;
    const canonical = "/scenes/" + encodeURIComponent("ppt 制作");
    expect(md.title).toBe("场景包详情");
    expect(md.alternates?.canonical).toBe(canonical);
    expect(md.openGraph?.url).toBe(canonical);
    expect(md.openGraph?.title).toBe("场景包详情");
    expect(md.openGraph?.description).toBe(md.description);
    expect(md.twitter?.title).toBe("场景包详情");
  });

  it("/pub/compare/[slug] 取数失败：og:url 为 canonical、分享卡题与页题同源", async () => {
    const mod = await import("../src/app/pub/compare/[slug]/page");
    const md = (await mod.generateMetadata({
      params: Promise.resolve({ slug: "abc 123" }),
    })) as LooseMetadata;
    const canonical = "/pub/compare/" + encodeURIComponent("abc 123");
    expect(md.title).toBe("对照表分享");
    expect(md.alternates?.canonical).toBe(canonical);
    expect(md.robots).toEqual({ index: false, follow: true });
    expect(md.openGraph?.url).toBe(canonical);
    expect(md.openGraph?.title).toBe("对照表分享");
    expect(md.openGraph?.description).toBe(md.description);
    expect(md.twitter?.title).toBe("对照表分享");
  });
});
