/**
 * A-03 v2：proxy 存在性闸的判定逻辑（lib/detail-gate.ts 纯函数层）。
 *
 * 纪律与页面 probe 逐字同口径：只有 hub 明确确认不存在（HTTP 404 /
 * 搜索成功但 0 命中 / 计数确认越界）才判 404；取数失败、超时、形状
 * 异常一律放行（pass），让页面走既有降级渲染，绝不把上游抖动误杀
 * 成 404。分类判定须与 loadCategoryPage 同口径（含整包 doc 回落：
 * 中枢缺类目但整包达标时放行，如 short-drama 22 站）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  decideCategoryGate,
  decideProbeGate,
  decideSiteGate,
  decideTagsGate,
  decideVideoGate,
  gateDetailRequest,
  planDetailGate,
} from "../src/lib/detail-gate";
import {
  resetGateVerdictCacheForTests,
  setGateCacheClockForTests,
} from "../src/lib/gate-verdict-cache";
import { notFoundHtml } from "../src/lib/not-found-html";

describe("planDetailGate：路径分诊与语法闸", () => {
  it("非详情路径放行", () => {
    expect(planDetailGate("/")).toEqual({ kind: "pass" });
    expect(planDetailGate("/sites")).toEqual({ kind: "pass" });
    expect(planDetailGate("/marketplace")).toEqual({ kind: "pass" });
    // 静态子路由不是插件 slug，必须放行（否则 probe 恒 404 误杀导入页等）
    for (const seg of ["import", "mine", "publish", "installed", "categories"]) {
      expect(planDetailGate("/marketplace/" + seg)).toEqual({ kind: "pass" });
    }
    expect(planDetailGate("/videos")).toEqual({ kind: "pass" });
    expect(planDetailGate("/hot")).toEqual({ kind: "pass" });
  });

  it("展示模式变体：非法 mode 与 standard 直接 404，合法变体放行", () => {
    // 页面守卫在 Suspense 内流式判定，非法 mode 是软 404（线上实测
    // /vm/bogus-mode、/vm/standard 均 200）；语法闸须与页面守卫同口径：
    // 只有 VIEW_MODE_IDS 的非 standard 模式放行，mini-chip 别名不放行。
    expect(planDetailGate("/vm/bogus-mode")).toEqual({ kind: "notfound" });
    expect(planDetailGate("/vm/standard")).toEqual({ kind: "notfound" });
    expect(planDetailGate("/vm/mini-chip")).toEqual({ kind: "notfound" });
    expect(planDetailGate("/vm/compact")).toEqual({ kind: "pass" });
    expect(planDetailGate("/vm/bento")).toEqual({ kind: "pass" });
    expect(planDetailGate("/vm/minimal")).toEqual({ kind: "pass" });
    // 无匹配路由的形态由 Next 自己回真 404，闸不拦
    expect(planDetailGate("/vm")).toEqual({ kind: "pass" });
    expect(planDetailGate("/vm/compact/extra")).toEqual({ kind: "pass" });
  });

  it("分页段语法非法直接 404，合法放行给页面跳转归一", () => {
    expect(planDetailGate("/sites/p/abc")).toEqual({ kind: "notfound" });
    expect(planDetailGate("/sites/p/0")).toEqual({ kind: "notfound" });
    expect(planDetailGate("/sites/p/01")).toEqual({ kind: "notfound" });
    expect(planDetailGate("/sites/p/2")).toEqual({ kind: "pass" });
    expect(planDetailGate("/sites/p/9999")).toEqual({ kind: "pass" });
  });

  it("分类深分页：语法非法与 offset 不可达直接 404", () => {
    expect(planDetailGate("/category/ai/p/abc")).toEqual({ kind: "notfound" });
    expect(planDetailGate("/category/ai/p/168")).toEqual({ kind: "notfound" });
    expect(planDetailGate("/category/ai/p/999")).toEqual({ kind: "notfound" });
    expect(planDetailGate("/category/ai/p/2")).toEqual({
      kind: "category",
      ref: "ai",
      page: 2,
    });
    expect(planDetailGate("/category/ai")).toEqual({
      kind: "category",
      ref: "ai",
      page: 1,
    });
  });

  it("插件目录页：首屏放行、无效码拒绝、深分页走计数探测", () => {
    expect(planDetailGate("/marketplace/categories")).toEqual({ kind: "pass" });
    expect(planDetailGate("/marketplace/categories/all/1")).toEqual({ kind: "pass" });
    expect(planDetailGate("/marketplace/categories/all/03")).toEqual({ kind: "notfound" });
    expect(planDetailGate("/marketplace/categories/all/251")).toEqual({ kind: "notfound" });
    expect(planDetailGate("/marketplace/categories/all/4")).toEqual({ kind: "marketplace-catalog", page: 4 });
  });

  it("作者 key 格式非法直接 404", () => {
    expect(planDetailGate("/marketplace/author/bad-key!")).toEqual({ kind: "notfound" });
    expect(planDetailGate("/marketplace/author/abc12345")).toEqual({
      kind: "probe",
      path: "/api/plugins/author/abc12345?limit=1",
    });
  });

  it("畸形百分号编码直接 404（坏 URL 不是 500）", () => {
    expect(planDetailGate("/site/%E0%A4%A")).toEqual({ kind: "notfound" });
    expect(planDetailGate("/tags/%")).toEqual({ kind: "notfound" });
  });

  it("probe 路径与页面 hubGetProbe 同源", () => {
    expect(planDetailGate("/site/abc")).toEqual({ kind: "site", segment: "abc" });
    expect(planDetailGate("/collections/foo")).toEqual({
      kind: "probe",
      path: "/api/collections/foo",
    });
    expect(planDetailGate("/marketplace/foo")).toEqual({
      kind: "probe",
      path: "/api/plugins/foo",
    });
    expect(planDetailGate("/marketplace/foo/preview")).toEqual({
      kind: "probe",
      path: "/api/plugins/foo",
    });
    // 静态子路由不是插件 slug：豁免探针，否则 import/publish 被误杀 404
    for (const seg of ["import", "publish", "installed", "mine", "categories", "author"]) {
      expect(planDetailGate(`/marketplace/${seg}`)).toEqual({ kind: "pass" });
    }
    expect(planDetailGate("/pub/foo")).toEqual({
      kind: "probe",
      path: "/api/public-pages/foo",
    });
    expect(planDetailGate("/pub/compare/foo")).toEqual({
      kind: "probe",
      path: "/api/compare/shares/foo",
    });
    expect(planDetailGate("/scenes/make-ppt")).toEqual({
      kind: "probe",
      path: "/api/scenes/make-ppt",
    });
    expect(planDetailGate("/scenes/gen-123")).toEqual({
      kind: "probe",
      path: "/api/scenes/g/gen-123",
    });
    expect(planDetailGate("/tags/ai")).toEqual({ kind: "tags", slug: "ai" });
    expect(planDetailGate("/videos/v/BV123")).toEqual({ kind: "video", id: "BV123" });
  });
});

describe("decideProbeGate：只有 hub 明确 404 才拦", () => {
  it("404 拦、其余放行", () => {
    expect(decideProbeGate(404)).toBe("notfound");
    expect(decideProbeGate(200)).toBe("pass");
    expect(decideProbeGate(401)).toBe("pass");
    expect(decideProbeGate(500)).toBe("pass");
    expect(decideProbeGate(null)).toBe("pass");
  });
});

describe("decideCategoryGate：与 loadCategoryPage 同口径（含 doc 回落）", () => {
  const cats = [
    { id: "reg-ai", slug: "ai", title: "AI", enabled: true, parentId: null },
    { id: "reg-thin", slug: "thin", title: "薄", enabled: true, parentId: null },
    { id: "cat-uncategorized", slug: "uncategorized", title: "未分类", enabled: true, parentId: null },
  ];

  it("分类列表取不到（中枢故障）放行降级", () => {
    expect(
      decideCategoryGate({
        categories: null,
        counts: null,
        search: null,
        doc: null,
        ref: "ai",
        page: 1,
      }),
    ).toBe("pass");
  });

  it("隐藏类目（未分类）404", () => {
    expect(
      decideCategoryGate({
        categories: cats,
        counts: new Map([["cat-uncategorized", 50]]),
        search: { activeSites: 50, hasMore: false },
        doc: null,
        ref: "uncategorized",
        page: 1,
      }),
    ).toBe("notfound");
  });

  it("中枢无此分类且整包也无 → 404", () => {
    expect(
      decideCategoryGate({
        categories: cats,
        counts: new Map(),
        search: { activeSites: 0, hasMore: false },
        doc: null,
        ref: "nope",
        page: 1,
      }),
    ).toBe("notfound");
  });

  it("中枢无此分类但整包达标（short-drama 22 站）→ 放行走 doc 回落", () => {
    expect(
      decideCategoryGate({
        categories: cats,
        counts: new Map(),
        search: { activeSites: 0, hasMore: false },
        doc: { total: 22 },
        ref: "short-drama",
        page: 1,
      }),
    ).toBe("pass");
  });

  it("中枢版太薄（2 站）但整包达标（8 站）→ 放行", () => {
    expect(
      decideCategoryGate({
        categories: cats,
        counts: new Map([["reg-thin", 2]]),
        search: { activeSites: 2, hasMore: false },
        doc: { total: 8 },
        ref: "thin",
        page: 1,
      }),
    ).toBe("pass");
  });

  it("中枢与整包都太薄 → 404", () => {
    expect(
      decideCategoryGate({
        categories: cats,
        counts: new Map([["reg-thin", 2]]),
        search: { activeSites: 2, hasMore: false },
        doc: { total: 3 },
        ref: "thin",
        page: 1,
      }),
    ).toBe("notfound");
  });

  it("达标分类放行；搜索抖动（degraded）时已知分类放行", () => {
    expect(
      decideCategoryGate({
        categories: cats,
        counts: new Map([["reg-ai", 120]]),
        search: { activeSites: 60, hasMore: true },
        doc: null,
        ref: "ai",
        page: 1,
      }),
    ).toBe("pass");
    expect(
      decideCategoryGate({
        categories: cats,
        counts: new Map([["reg-ai", 120]]),
        search: null,
        doc: null,
        ref: "ai",
        page: 1,
      }),
    ).toBe("pass");
  });

  it("深分页越界：计数确认无站点且整包也无 → 404；整包有 → 放行", () => {
    const base = {
      categories: cats,
      counts: new Map([["reg-ai", 100]]),
      search: { activeSites: 0, hasMore: false },
      ref: "ai",
      page: 3,
    };
    expect(decideCategoryGate({ ...base, doc: { total: 100 } })).toBe("notfound");
    expect(decideCategoryGate({ ...base, doc: { total: 200 } })).toBe("pass");
    expect(decideCategoryGate({ ...base, doc: null })).toBe("notfound");
  });

  it("offset 不可达的页码任何情况下 404", () => {
    expect(
      decideCategoryGate({
        categories: null,
        counts: null,
        search: null,
        doc: { total: 5000 },
        ref: "ai",
        page: 168,
      }),
    ).toBe("notfound");
  });
});

describe("decideTagsGate：搜索成功 0 命中才拦，别名放行给页面 308", () => {
  it("搜索失败放行；有命中放行", () => {
    expect(
      decideTagsGate({ searchOk: false, activeHits: 0, resolveTagSlug: null, isSynonymAlias: false, slug: "ai" }),
    ).toBe("pass");
    expect(
      decideTagsGate({ searchOk: true, activeHits: 3, resolveTagSlug: "ai", isSynonymAlias: false, slug: "ai" }),
    ).toBe("pass");
  });

  it("0 命中且无规范标签 → 404；同义词别名 → 放行", () => {
    expect(
      decideTagsGate({ searchOk: true, activeHits: 0, resolveTagSlug: null, isSynonymAlias: false, slug: "nope" }),
    ).toBe("notfound");
    expect(
      decideTagsGate({ searchOk: true, activeHits: 0, resolveTagSlug: "ai", isSynonymAlias: false, slug: "ai" }),
    ).toBe("notfound");
    expect(
      decideTagsGate({ searchOk: true, activeHits: 0, resolveTagSlug: "ai-coding", isSynonymAlias: true, slug: "ai编程" }),
    ).toBe("pass");
  });
});

describe("decideVideoGate：idmap 与索引版本一致时 miss 才拦", () => {
  it("doc 模式 / idmap 不可用 / 版本撕裂一律放行", () => {
    expect(decideVideoGate({ mode: "doc", idmapOk: true, versionsMatch: true, found: false })).toBe("pass");
    expect(decideVideoGate({ mode: "shard", idmapOk: false, versionsMatch: true, found: false })).toBe("pass");
    expect(decideVideoGate({ mode: "shard", idmapOk: true, versionsMatch: false, found: false })).toBe("pass");
  });

  it("版本一致：命中放行、未命中 404", () => {
    expect(decideVideoGate({ mode: "shard", idmapOk: true, versionsMatch: true, found: true })).toBe("pass");
    expect(decideVideoGate({ mode: "shard", idmapOk: true, versionsMatch: true, found: false })).toBe("notfound");
  });
});

describe("notFoundHtml：真 404 响应体", () => {
  it("路径转义后展示（防路径注入 HTML）", () => {
    const html = notFoundHtml('/site/<script>alert(1)</script>');
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("含 noindex、搜索表单与恢复链接", () => {
    const html = notFoundHtml("/site/nope");
    expect(html).toContain('content="noindex, follow"');
    expect(html).toContain('action="/search"');
    expect(html).toContain('name="q"');
    expect(html).toContain('href="/marketplace"');
    expect(html).toContain("页面未找到");
  });

  it("分类路径附薄分类说明、其他路径不附", () => {
    expect(notFoundHtml("/category/nope")).toContain("分类总览");
    expect(notFoundHtml("/site/nope")).not.toContain("分类页只对站点数达标");
  });
});

describe("decideSiteGate：旧 UUID 单跳 301 到 slug（2026-12-24 slug 化）", () => {
  const uuid = "11111111-1111-4111-8111-111111111111";
  it("UUID 段 + hub 回 slug → 301 目标为 slug 路径", () => {
    expect(decideSiteGate(uuid, 200, { id: uuid, slug: "baidu" })).toEqual({
      redirect: "/site/baidu",
    });
  });
  it("slug 段本身放行；大小写变体归一到小写 slug", () => {
    expect(decideSiteGate("baidu", 200, { slug: "baidu" })).toBe("pass");
    expect(decideSiteGate("Baidu", 200, { slug: "baidu" })).toEqual({
      redirect: "/site/baidu",
    });
  });
  it("hub 404 判真 404；取数失败/slug 缺失 fail-open 放行", () => {
    expect(decideSiteGate(uuid, 404, null)).toBe("notfound");
    expect(decideSiteGate(uuid, null, null)).toBe("pass");
    expect(decideSiteGate(uuid, 500, null)).toBe("pass");
    expect(decideSiteGate(uuid, 200, { id: uuid })).toBe("pass");
    expect(decideSiteGate(uuid, 200, { slug: null })).toBe("pass");
  });
  it("planDetailGate 把 /site/<段> 分诊为 site 判定", () => {
    expect(planDetailGate("/site/" + uuid)).toEqual({ kind: "site", segment: uuid });
    expect(planDetailGate("/site/baidu")).toEqual({ kind: "site", segment: "baidu" });
  });
});

/**
 * 线61 §5 守卫 gate 级 IO 组（线69）：fetch mock + 注入假时钟，
 * 断言五类探针经 verdict 缓存后的探针计数与抖动态判定。
 * 旧代码（898b606c）零缓存：G1 fetch 3 次、G2/G3 抖动回 pass、
 * G9 第二次仍 3 次 fetch——红探针证据见
 * verify-logs/cloud10-1225/69-gate-cache-impl/red-probe.log。
 */
describe("gateDetailRequest IO：verdict 缓存接线（G1/G2/G3/G5/G9/G12）", () => {
  let now = 1_700_000_000_000;

  function jsonResponse(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }

  beforeEach(() => {
    now = 1_700_000_000_000;
    resetGateVerdictCacheForTests();
    setGateCacheClockForTests(() => now);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setGateCacheClockForTests(null);
    resetGateVerdictCacheForTests();
  });

  it("G1 同 segment 连打 3 次 fetch 只调用 1 次", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, { slug: "baidu" }));
    vi.stubGlobal("fetch", fetchMock);
    for (let i = 0; i < 3; i++) {
      expect(await gateDetailRequest("/site/baidu")).toBe("pass");
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("G2 prime notfound 过期后探针失败仍真 404，且有 stale 不重试", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(404, { error: "not found" }))
      .mockRejectedValue(new Error("hub down"));
    vi.stubGlobal("fetch", fetchMock);
    expect(await gateDetailRequest("/site/nope-69")).toBe("notfound");
    now += 31_000; // 过负缓存 TTL，进 stale 窗口
    expect(await gateDetailRequest("/site/nope-69")).toBe("notfound");
    // prime 1 次 + stale 探针 1 次（有 stale 不重试，不付第二次超时）
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("G3 prime uuid redirect 过期后探针失败仍回 301 目标", async () => {
    const uuid = "22222222-2222-4222-8222-222222222222";
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(200, { id: uuid, slug: "baidu" }))
      .mockRejectedValue(new Error("hub down"));
    vi.stubGlobal("fetch", fetchMock);
    expect(await gateDetailRequest("/site/" + uuid)).toEqual({ redirect: "/site/baidu" });
    now += 86_401_000; // 过 redirect TTL，进 stale 窗口
    expect(await gateDetailRequest("/site/" + uuid)).toEqual({ redirect: "/site/baidu" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("G5 fail-open 不缓存：探针失败放行后 hub 恢复 404 立即真 404", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("hub down"))
      .mockRejectedValueOnce(new Error("hub down")) // 无 stale 时重试一次
      .mockResolvedValue(jsonResponse(404, { error: "not found" }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await gateDetailRequest("/site/flaky-69")).toBe("pass");
    expect(await gateDetailRequest("/site/flaky-69")).toBe("notfound");
  });

  it("G9 同分类页连打 2 次，第二次 fetch 0 次（首打 3 次）", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("/api/categories/counts")) {
        return jsonResponse(200, { counts: [{ categoryId: "reg-ai", sites: 120 }] });
      }
      if (url.includes("/api/categories")) {
        return jsonResponse(200, [
          { id: "reg-ai", slug: "ai", title: "AI", enabled: true, parentId: null },
        ]);
      }
      return jsonResponse(200, {
        hits: Array.from({ length: 60 }, () => ({ site: { status: "active" } })),
        hasMore: true,
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    expect(await gateDetailRequest("/category/ai")).toBe("pass");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(await gateDetailRequest("/category/ai")).toBe("pass");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("G12 大小写变体与规范 slug verdict 不串、fetch 各 1 次", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, { slug: "abc" }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await gateDetailRequest("/site/ABC")).toEqual({ redirect: "/site/abc" });
    expect(await gateDetailRequest("/site/abc")).toBe("pass");
    expect(await gateDetailRequest("/site/ABC")).toEqual({ redirect: "/site/abc" });
    expect(await gateDetailRequest("/site/abc")).toBe("pass");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("probe/tags/marketplace-catalog 三类探针同样命中缓存", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("/api/collections/")) return jsonResponse(404, { error: "not found" });
      if (url.includes("/api/search")) {
        return jsonResponse(200, { hits: [{ site: { status: "active" } }], hasMore: false });
      }
      if (url.includes("/api/tags/resolve")) {
        return jsonResponse(200, { tag: { slug: "ai" } });
      }
      if (url.includes("/api/plugins?")) {
        return jsonResponse(200, { items: [{ slug: "x" }], total: 500 });
      }
      return jsonResponse(500, { error: "unexpected " + url });
    });
    vi.stubGlobal("fetch", fetchMock);

    expect(await gateDetailRequest("/collections/nope-69")).toBe("notfound");
    expect(await gateDetailRequest("/collections/nope-69")).toBe("notfound");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    expect(await gateDetailRequest("/tags/ai")).toBe("pass");
    expect(await gateDetailRequest("/tags/ai")).toBe("pass");
    expect(fetchMock).toHaveBeenCalledTimes(3); // tags 首打 search+resolve 2 次

    expect(await gateDetailRequest("/marketplace/categories/all/4")).toBe("pass");
    expect(await gateDetailRequest("/marketplace/categories/all/4")).toBe("pass");
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
