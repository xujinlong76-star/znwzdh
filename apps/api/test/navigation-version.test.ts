/**
 * D-02：navigation.json 乐观并发版本。
 *
 * 此前 readStorageVersion 对 navigation.json 恒回 null、写路径忽略
 * ifVersion，管理端整树写没有任何版本校验：两个管理员（或同一人
 * 两页签）先后保存，后写者用旧副本整包覆盖先写者的修改且无任何
 * 提示。版本取 sites/categories 的 MAX(updated_at) 指纹：任何站点/
 * 类目增删改都会推进它（同毫秒窗口除外），整树写带 ifVersion 时
 * 在写事务内比对，不符回 409。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { readStorageVersion, StorageVersionConflictError, writeStoragePath } from "../src/storage.ts";

let dir: string;
let ctx: AppContext;

const NAV = "src/navsphere/content/navigation.json";

function tree(title: string): string {
  return JSON.stringify({
    navigationItems: [
      {
        id: "nav-a",
        title,
        items: [{ id: "s1", title: "站点一", href: "https://example.com", enabled: true }],
      },
    ],
  });
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-nav-version-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "api.db"),
    embedding: { model: "Xenova/bge-small-zh-v1.5", endpoint: "https://hf-mirror.com", dtype: "q8", cacheDir: join(dir, "models"), dim: 512, enabled: false },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
    corsOrigins: ["*"],
  });
  ctx = await createContext(config);
  await writeStoragePath(ctx, NAV, tree("类目甲"));
});

afterAll(async () => {
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("navigation 版本指纹", () => {
  it("写入后版本非空", async () => {
    const version = await readStorageVersion(ctx, NAV);
    expect(typeof version).toBe("number");
  });

  it("带当前版本写成功且版本推进", async () => {
    const before = await readStorageVersion(ctx, NAV);
    expect(before).not.toBeNull();
    await new Promise((r) => setTimeout(r, 5));
    await writeStoragePath(ctx, NAV, tree("类目乙"), { ifVersion: before! });
    const after = await readStorageVersion(ctx, NAV);
    expect(after).not.toBeNull();
    expect(after!).toBeGreaterThan(before!);
  });

  it("带旧版本写回 409 冲突且数据不被覆盖", async () => {
    const current = await readStorageVersion(ctx, NAV);
    await expect(writeStoragePath(ctx, NAV, tree("类目丙"), { ifVersion: current! - 1000 })).rejects.toBeInstanceOf(
      StorageVersionConflictError,
    );
    const rows = (await ctx.repo.raw("SELECT title FROM categories WHERE id = ?", ["nav-a"])) as Array<{ title?: string }>;
    expect(rows[0]?.title).toBe("类目乙");
  });

  it("不带版本写保持兼容（旧调用方）", async () => {
    await writeStoragePath(ctx, NAV, tree("类目丁"));
    const rows = (await ctx.repo.raw("SELECT title FROM categories WHERE id = ?", ["nav-a"])) as Array<{ title?: string }>;
    expect(rows[0]?.title).toBe("类目丁");
  });
});
