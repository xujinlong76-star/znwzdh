/**
 * /api/home/navigation 轻量形态守卫（2026-12-11 性能优化）。
 *
 * 钉住四件事：
 *  1. 无参仍返回整包原形（与改前同形：navigationItems + replacementHistory，
 *     s-maxage=300），默认行为一字不改；
 *  2. ?limit / ?offset 真正生效（此前被忽略、?limit=1 也返回 3.7MB 全量，
 *     线上实测 76.9 秒）；非法分页参数回退全量、不 400；
 *  3. ?summary=1 只读分片索引（几 KB）、不碰整包；索引缺失时回落整包派生；
 *  4. 降级数据（中枢无数据回退构建期基线）一律 no-store，不进 5 分钟 CDN 缓存。
 */
import { describe, expect, it, vi, beforeEach, afterAll, beforeAll } from "vitest";
import { createServer, type Server } from "node:http";
import { invalidateContentCache } from "@/lib/github";
import {
  NAVIGATION_DOC_PATH,
  NAVIGATION_INDEX_PATH,
  navigationShardPath,
} from "@/lib/navigation-catalog-paths";
import { GET as homeGet } from "@/app/api/home/navigation/route";

vi.mock("@/lib/auth", () => ({
  auth: () => Promise.resolve(null),
  verifyAdminSession: () => Promise.resolve({ ok: false, status: 401, error: "unauthorized" }),
}));

const store = new Map<string, unknown>();
const seenPaths: string[] = [];

const server: Server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (url.pathname !== "/api/storage") {
    res.writeHead(404).end();
    return;
  }
  const path = url.searchParams.get("path") ?? "";
  seenPaths.push(path);
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(store.has(path) ? JSON.stringify(store.get(path)) : "null");
});

const VERSION = 888;

function rawCat(id: string, title: string, direct: number, subItems: number) {
  return {
    id,
    title,
    enabled: true,
    items: Array.from({ length: direct }, (_, i) => ({
      id: `${id}-${i + 1}`,
      title: `${title}${i + 1}`,
      href: `https://${id}-${i + 1}.example.com`,
      enabled: true,
    })),
    subCategories: [
      {
        id: `${id}-sub`,
        title: `${title}子分类`,
        parentId: id,
        enabled: true,
        items: Array.from({ length: subItems }, (_, i) => ({
          id: `${id}-s${i + 1}`,
          title: `${title}子${i + 1}`,
          href: `https://${id}-s${i + 1}.example.com`,
          enabled: true,
        })),
      },
    ],
  };
}

// cat-a：2 直属 + 子 1 = 3；cat-b：1 直属 + 子 2 = 3；cat-c：4 直属 + 子 0 = 4；合计 10
function seedDoc() {
  store.set(NAVIGATION_DOC_PATH, {
    navigationItems: [rawCat("cat-a", "甲类", 2, 1), rawCat("cat-b", "乙类", 1, 2), rawCat("cat-c", "丙类", 4, 0)],
    replacementHistory: [{ note: "hist" }],
  });
}

function seedIndex() {
  store.set(NAVIGATION_INDEX_PATH, {
    kind: "navhub-navigation-index",
    sourceVersion: VERSION,
    totalItems: 10,
    replacementHistory: [{ note: "hist" }],
    categories: [
      { id: "cat-a", title: "甲类", shardPaths: [navigationShardPath("cat-a")], itemCount: 3 },
      { id: "cat-b", title: "乙类", shardPaths: [navigationShardPath("cat-b")], itemCount: 3 },
      { id: "cat-c", title: "丙类", shardPaths: [navigationShardPath("cat-c")], itemCount: 4 },
    ],
  });
}

function seedShardFor(catId: string) {
  const cat = (store.get(NAVIGATION_DOC_PATH) as { navigationItems: Array<Record<string, unknown>> }).navigationItems.find(
    (c) => c.id === catId,
  );
  store.set(navigationShardPath(catId), {
    kind: "navhub-navigation-cat",
    sourceVersion: VERSION,
    categoryId: catId,
    page: 1,
    pageCount: 1,
    category: cat,
  });
}

function json(res: Response): Promise<any> {
  return res.json();
}

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  process.env.STORAGE_ADAPTER = "http";
  process.env.NAVHUB_STORAGE_BASE_URL = "http://127.0.0.1:" + port;
});

afterAll(async () => {
  vi.resetModules();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  store.clear();
  seenPaths.length = 0;
  delete process.env.NAVHUB_NAVIGATION_READ_MODE;
  invalidateContentCache();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});

describe("/api/home/navigation 轻量形态", () => {
  it("无参返回整包原形：navigationItems + replacementHistory，s-maxage=300", async () => {
    seedDoc();
    const res = await homeGet(new Request("http://x/api/home/navigation"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, s-maxage=300, stale-while-revalidate=3600");
    const body = await json(res);
    expect(body.navigationItems.map((c: { id: string }) => c.id)).toEqual(["cat-a", "cat-b", "cat-c"]);
    expect(body.replacementHistory).toEqual([{ note: "hist" }]);
    expect(body.total).toBeUndefined();
  });

  it("?limit=1 只返回 1 个分类并带 total/limit/offset", async () => {
    seedDoc();
    const res = await homeGet(new Request("http://x/api/home/navigation?limit=1"));
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.navigationItems.map((c: { id: string }) => c.id)).toEqual(["cat-a"]);
    expect(body.total).toBe(3);
    expect(body.limit).toBe(1);
    expect(body.offset).toBe(0);
    expect(body.replacementHistory).toEqual([{ note: "hist" }]);
  });

  it("?limit=2&offset=1 返回后两个分类", async () => {
    seedDoc();
    const res = await homeGet(new Request("http://x/api/home/navigation?limit=2&offset=1"));
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.navigationItems.map((c: { id: string }) => c.id)).toEqual(["cat-b", "cat-c"]);
    expect(body.total).toBe(3);
    expect(body.limit).toBe(2);
    expect(body.offset).toBe(1);
  });

  it("非法分页参数回退全量、不 400", async () => {
    seedDoc();
    for (const q of ["?limit=abc", "?limit=0", "?limit=1&offset=-1", "?limit=1.5"]) {
      invalidateContentCache();
      const res = await homeGet(new Request("http://x/api/home/navigation" + q));
      expect(res.status).toBe(200);
      const body = await json(res);
      expect(body.navigationItems).toHaveLength(3);
      expect(body.total).toBeUndefined();
    }
  });

  it("?summary=1 只读索引、不碰整包，返回分类结构", async () => {
    seedIndex();
    const res = await homeGet(new Request("http://x/api/home/navigation?summary=1"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, s-maxage=60, stale-while-revalidate=600");
    const body = await json(res);
    expect(body.totalItems).toBe(10);
    expect(body.sourceVersion).toBe(VERSION);
    expect(body.categories).toEqual([
      { id: "cat-a", title: "甲类", itemCount: 3 },
      { id: "cat-b", title: "乙类", itemCount: 3 },
      { id: "cat-c", title: "丙类", itemCount: 4 },
    ]);
    expect(seenPaths).toContain(NAVIGATION_INDEX_PATH);
    expect(seenPaths).not.toContain(NAVIGATION_DOC_PATH);
  });

  it("?summary=1&limit=2 分页结构档", async () => {
    seedIndex();
    const res = await homeGet(new Request("http://x/api/home/navigation?summary=1&limit=2"));
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.categories.map((c: { id: string }) => c.id)).toEqual(["cat-a", "cat-b"]);
    expect(body.total).toBe(3);
    expect(body.limit).toBe(2);
    expect(body.offset).toBe(0);
  });

  it("索引缺失时 summary 回落整包派生（sourceVersion null）", async () => {
    seedDoc();
    const res = await homeGet(new Request("http://x/api/home/navigation?summary=1"));
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.totalItems).toBe(10);
    expect(body.sourceVersion).toBeNull();
    expect(body.categories).toEqual([
      { id: "cat-a", title: "甲类", itemCount: 3 },
      { id: "cat-b", title: "乙类", itemCount: 3 },
      { id: "cat-c", title: "丙类", itemCount: 4 },
    ]);
    expect(seenPaths).toContain(NAVIGATION_DOC_PATH);
  });

  it("降级（中枢无数据）时整包 no-store，不进 CDN 缓存", async () => {
    const res = await homeGet(new Request("http://x/api/home/navigation"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("?category= 仍走分片单读（回归守卫）", async () => {
    seedDoc();
    seedIndex();
    seedShardFor("cat-a");
    const res = await homeGet(new Request("http://x/api/home/navigation?category=cat-a"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("s-maxage=60, stale-while-revalidate");
    const body = await json(res);
    expect(body.category.id).toBe("cat-a");
    expect(seenPaths).toContain(NAVIGATION_INDEX_PATH);
    expect(seenPaths).not.toContain(NAVIGATION_DOC_PATH);
  });

  it("?category= 分片未命中回落整包实时数据：仍 s-maxage=60（正常路径不变）", async () => {
    seedDoc();
    const res = await homeGet(new Request("http://x/api/home/navigation?category=cat-b"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("s-maxage=60, stale-while-revalidate");
    const body = await json(res);
    expect(body.category.id).toBe("cat-b");
  });

  it("?category= 回落整包已降级到构建期基线：no-store，不进共享缓存", async () => {
    // store 为空 = 中枢无数据，整包读回退基线（degraded）；reg-ai-tools 为基线真实分类
    const res = await homeGet(new Request("http://x/api/home/navigation?category=reg-ai-tools"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await json(res);
    expect(body.category.id).toBe("reg-ai-tools");
  });

  it("?category= 不存在：404 no-store，降级期查不到不缓存", async () => {
    const degradedRes = await homeGet(new Request("http://x/api/home/navigation?category=no-such-cat"));
    expect(degradedRes.status).toBe(404);
    expect(degradedRes.headers.get("cache-control")).toBe("no-store");
    seedDoc();
    invalidateContentCache();
    const liveRes = await homeGet(new Request("http://x/api/home/navigation?category=no-such-cat"));
    expect(liveRes.status).toBe(404);
    expect(liveRes.headers.get("cache-control")).toBe("no-store");
  });
});
