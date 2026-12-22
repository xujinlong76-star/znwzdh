import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * /pub/[slug] 动态 OG 分享卡路由的真实调用覆盖（PR #1253 复核补测）。
 *
 * 此前 og-share-image.test.ts 只做源码字符串守卫（文件存在、含
 * ImageResponse），路由本体 0/33 行被执行，覆盖率 patch 门禁判红。
 * 这里 mock 掉取数（hubGetProbe）、构图（ogShareCard/ogBrandLabel）与
 * next/og 的 ImageResponse 后真调 default 导出，断言三态
 * （ok / miss / failed）与中文标题回退链产出的卡片文案：
 * 取不到出通用卡、不编造标题与条数；中文标题过滤后不足时回退 slug
 * 标签；两者都不可渲染时主标题放条目数且统计行不重复数字。
 */

const mocks = vi.hoisted(() => ({
  hubGetProbe: vi.fn(),
  ogShareCard: vi.fn((props: Record<string, unknown>) => ({ type: "og-card", props })),
  ogBrandLabel: vi.fn(async () => "58q8"),
}));

vi.mock("next/og", () => ({
  ImageResponse: class {
    element: unknown;
    options: unknown;
    constructor(element: unknown, options: unknown) {
      this.element = element;
      this.options = options;
    }
  },
}));

vi.mock("@/lib/server/hub", () => ({ hubGetProbe: mocks.hubGetProbe }));

vi.mock("@/lib/seo/og-card", () => ({
  ogShareCard: mocks.ogShareCard,
  ogBrandLabel: mocks.ogBrandLabel,
}));

import OpenGraphImage, {
  alt,
  contentType,
  size,
} from "../src/app/pub/[slug]/opengraph-image";

type Card = { element: { props: Record<string, unknown> }; options: unknown };

async function render(slug: string): Promise<Card> {
  return (await OpenGraphImage({ params: Promise.resolve({ slug }) })) as unknown as Card;
}

beforeEach(() => {
  mocks.hubGetProbe.mockReset();
  mocks.ogShareCard.mockClear();
});

afterAll(() => {
  vi.resetModules();
});

describe("/pub/[slug] opengraph-image 路由", () => {
  it("导出 Next 文件约定元数据（1200×630 / image/png / alt）", () => {
    expect(size).toEqual({ width: 1200, height: 630 });
    expect(contentType).toBe("image/png");
    expect(alt).toContain("公开导航页");
  });

  it("ok：英文标题作主标题，条目数进统计行，取数走 public-pages 端点", async () => {
    mocks.hubGetProbe.mockResolvedValue({
      status: "ok",
      data: {
        page: { title: "AI Tools Daily", slug: "ai-tools" },
        items: [{}, {}, {}],
      },
    });
    const card = await render("ai-tools");
    expect(mocks.hubGetProbe).toHaveBeenCalledWith("/api/public-pages/ai-tools", 60);
    expect(card.options).toEqual({ width: 1200, height: 630 });
    expect(card.element.props).toMatchObject({
      brand: "58q8",
      sectionLabel: "PUBLIC NAV PAGE",
      kindPill: "SHARED PAGE",
      hero: "AI Tools Daily",
      metaLine: "3 sites on this shared page",
      footnote: "Read-only, no sign-in needed",
      cta: "View page",
    });
  });

  it("ok：中文标题过滤后不足，回退 slug 标签", async () => {
    mocks.hubGetProbe.mockResolvedValue({
      status: "ok",
      data: { page: { title: "我的导航页", slug: "my-nav" }, items: [{}] },
    });
    const card = await render("my-nav");
    expect(card.element.props).toMatchObject({
      hero: "MY NAV",
      metaLine: "1 sites on this shared page",
    });
  });

  it("ok：标题与 slug 都不可渲染时主标题放条目数、统计行不重复数字；items 缺失按 0", async () => {
    mocks.hubGetProbe.mockResolvedValue({
      status: "ok",
      data: { page: { title: "导航页", slug: "" } },
    });
    const card = await render("导航页");
    expect(card.element.props).toMatchObject({
      hero: "0 SITES",
      metaLine: "a shared navigation page on Shanyanghu",
    });
  });

  it("miss：出通用卡（slug 作主标题），不编造标题与条数", async () => {
    mocks.hubGetProbe.mockResolvedValue({ status: "miss" });
    const card = await render("gone-page");
    expect(card.element.props).toMatchObject({
      hero: "gone-page",
      metaLine: "shared navigation pages",
    });
  });

  it("failed：同样出通用卡；编码 slug 先解码再 encodeURIComponent 拼端点", async () => {
    mocks.hubGetProbe.mockResolvedValue({ status: "failed" });
    const card = await render("a%20b");
    expect(mocks.hubGetProbe).toHaveBeenCalledWith("/api/public-pages/a%20b", 60);
    expect(card.element.props).toMatchObject({
      hero: "a b",
      metaLine: "shared navigation pages",
    });
  });

  it("miss 且 slug 不可渲染：主标题回退品牌名", async () => {
    mocks.hubGetProbe.mockResolvedValue({ status: "miss" });
    const card = await render("导航页");
    expect(card.element.props).toMatchObject({
      hero: "Shanyanghu",
      metaLine: "shared navigation pages",
    });
  });
});
