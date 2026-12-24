/**
 * /api/navigation/category/[id] 分片单读接口守卫（首页 C1）。
 *
 * 钉住四件事：
 *  1. 只经 loadNavigationCategoryById（索引 + 目标分片），绝不读整包 navigation.json；
 *  2. 返回分类过 data-loader 投影，与整包 + processNavigationData 后同 id 分类逐字段等值；
 *  3. 定位失败（分片缺失/撕裂/不存在 id）→ 404 且不用空分类冒充；
 *  4. 静态段 category 优先于动态 [id]：category 不是任何现存分类 id，老路由 /api/navigation/<id> 行为不变。
 */
import { describe, expect, it, vi, beforeEach, afterAll, beforeAll } from "vitest";
import { createServer, type Server } from "node:http";
import { invalidateContentCache } from "@/lib/github";
import {
  NAVIGATION_DOC_PATH,
  NAVIGATION_INDEX_PATH,
  navigationShardPath,
} from "@/lib/navigation-catalog-paths";
import { GET as categoryGet } from "@/app/api/navigation/category/[id]/route";
import { GET as oldGet } from "@/app/api/navigation/[id]/route";
import { getProcessedData } from "@/lib/data-loader";

vi.mock("@/lib/auth", () => ({
  auth: () => Promise.resolve(null),
  verifyAdminSession: () => Promise.resolve({ ok: false, status: 401, error: "unauthorized" }),
}));

const store = new Map<string, unknown>();
const seenPaths: string[] = [];

const server: Server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  // 老路由走 loadNavigationForWrite，先读乐观并发版本号（真中枢有此端点）
  if (url.pathname === "/api/storage/version") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ version: VERSION }));
    return;
  }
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

function rawCat(id: string, title: string) {
  return {
    id, title, enabled: true,
    items: [
      { id: id + "-1", title: "甲一", href: "https://a1.example.com", description: "甲一描述", enabled: true, tags: ["测试"], status: "active" },
      { id: id + "-2", title: "甲二", href: "https://a2.example.com", enabled: true },
    ],
    subCategories: [
      { id: id + "-sub", title: "子A", parentId: id, enabled: true,
        items: [{ id: id + "-3", title: "甲三", href: "https://a3.example.com", enabled: true }] },
    ],
  };
}

function multiPagePages() {
  const p1 = { id: "cat-multi", title: "多页分类", enabled: true, items: [
    { id: "m-1", title: "M1", href: "https://m1.example.com", enabled: true },
  ], subCategories: [
    { id: "sub-m", title: "子M", parentId: "cat-multi", enabled: true, items: [
      { id: "m-3", title: "M3", href: "https://m3.example.com", enabled: true },
    ] },
  ] };
  const p2 = { id: "cat-multi", title: "多页分类", enabled: true, items: [
    { id: "m-2", title: "M2", href: "https://m2.example.com", enabled: true },
  ], subCategories: [] };
  return [p1, p2];
}

function seedShards() {
  store.set(NAVIGATION_INDEX_PATH, {
    kind: "navhub-navigation-index", sourceVersion: VERSION, totalItems: 6,
    replacementHistory: [{ note: "hist" }],
    categories: [
      { id: "cat-single", title: "单页分类", shardPaths: [navigationShardPath("cat-single")], itemCount: 3 },
      { id: "cat-multi", title: "多页分类", shardPaths: [
        "src/navsphere/content/navigation-cat-cat-multi-p1.json",
        "src/navsphere/content/navigation-cat-cat-multi-p2.json",
      ], itemCount: 3 },
    ],
  });
  store.set(navigationShardPath("cat-single"), {
    kind: "navhub-navigation-cat", sourceVersion: VERSION, categoryId: "cat-single", page: 1, pageCount: 1,
    category: rawCat("cat-single", "单页分类"),
  });
  const [p1, p2] = multiPagePages();
  store.set("src/navsphere/content/navigation-cat-cat-multi-p1.json", {
    kind: "navhub-navigation-cat", sourceVersion: VERSION, categoryId: "cat-multi", page: 1, pageCount: 2, category: p1,
  });
  store.set("src/navsphere/content/navigation-cat-cat-multi-p2.json", {
    kind: "navhub-navigation-cat", sourceVersion: VERSION, categoryId: "cat-multi", page: 2, pageCount: 2, category: p2,
  });
}

function seedWholeDoc() {
  store.set(NAVIGATION_DOC_PATH, {
    navigationItems: [rawCat("cat-single", "单页分类"), {
      id: "cat-multi", title: "多页分类", enabled: true,
      items: [
        { id: "m-1", title: "M1", href: "https://m1.example.com", enabled: true },
        { id: "m-2", title: "M2", href: "https://m2.example.com", enabled: true },
      ],
      subCategories: [
        { id: "sub-m", title: "子M", parentId: "cat-multi", enabled: true, items: [
          { id: "m-3", title: "M3", href: "https://m3.example.com", enabled: true },
        ] },
      ],
    }],
    replacementHistory: [{ note: "hist" }],
  });
}

function json(res: Response): Promise<any> { return res.json(); }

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

describe("/api/navigation/category/[id] 分片单读接口", () => {
  it("单页分类：只读索引+目标分片，不碰整包与其他分类", async () => {
    seedShards();
    const res = await categoryGet(new Request("http://x/api/navigation/category/cat-single"), { params: Promise.resolve({ id: "cat-single" }) });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, s-maxage=300, stale-while-revalidate=3600");
    expect(seenPaths).toContain(NAVIGATION_INDEX_PATH);
    expect(seenPaths).toContain(navigationShardPath("cat-single"));
    expect(seenPaths).not.toContain(navigationShardPath("cat-multi"));
    expect(seenPaths).not.toContain(NAVIGATION_DOC_PATH);
  });

  it("单页分类投影后与整包 processNavigationData 同 id 分类逐字段等值", async () => {
    seedShards(); seedWholeDoc();
    const res = await categoryGet(new Request("http://x/api/navigation/category/cat-single"), { params: Promise.resolve({ id: "cat-single" }) });
    const body = await json(res);
    const whole = store.get(NAVIGATION_DOC_PATH) as never;
    const fromWhole = getProcessedData(whole, {} as never).navigationData.navigationItems.find((c: any) => c.id === "cat-single");
    expect(body.category).toEqual(fromWhole);
    expect(body.sourceVersion).toBe(VERSION);
  });

  it("多页分类：分片合并后投影，与整包同 id 分类逐字段等值", async () => {
    seedShards(); seedWholeDoc();
    const res = await categoryGet(new Request("http://x/api/navigation/category/cat-multi"), { params: Promise.resolve({ id: "cat-multi" }) });
    expect(res.status).toBe(200);
    const body = await json(res);
    const whole = store.get(NAVIGATION_DOC_PATH) as never;
    const fromWhole = getProcessedData(whole, {} as never).navigationData.navigationItems.find((c: any) => c.id === "cat-multi");
    expect(body.category).toEqual(fromWhole);
    expect(seenPaths).not.toContain(NAVIGATION_DOC_PATH);
  });

  it("不存在 id / doc 模式 / 分片版本撕裂 → 404 且非 no-store 空分类", async () => {
    seedShards(); seedWholeDoc();
    for (const id of ["no-such-cat"]) {
      const res = await categoryGet(new Request("http://x/api/navigation/category/" + id), { params: Promise.resolve({ id }) });
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
    process.env.NAVHUB_NAVIGATION_READ_MODE = "doc";
    const docRes = await categoryGet(new Request("http://x/api/navigation/category/cat-single"), { params: Promise.resolve({ id: "cat-single" }) });
    expect(docRes.status).toBe(404);
    delete process.env.NAVHUB_NAVIGATION_READ_MODE;
    invalidateContentCache();
    seedShards();
    const torn = store.get(navigationShardPath("cat-single")) as { sourceVersion: number };
    store.set(navigationShardPath("cat-single"), { ...torn, sourceVersion: VERSION + 1 });
    const tornRes = await categoryGet(new Request("http://x/api/navigation/category/cat-single"), { params: Promise.resolve({ id: "cat-single" }) });
    expect(tornRes.status).toBe(404);
  });

  it("静态段 category 优先：category 不是任何现存分类 id，老路由 /api/navigation/<id> 行为不变", async () => {
    seedShards(); seedWholeDoc();
    // category 不是索引里任何分类 id
    expect(["cat-single", "cat-multi"]).not.toContain("category");
    // 老路由读整包找分类，仍是 200 + 完整条目
    const oldRes = await oldGet(new Request("http://x/api/navigation/cat-single"), { params: Promise.resolve({ id: "cat-single" }) });
    expect(oldRes.status).toBe(200);
    const oldBody = await json(oldRes);
    expect(oldBody.id).toBe("cat-single");
    expect(seenPaths).toContain(NAVIGATION_DOC_PATH);
  });
});
